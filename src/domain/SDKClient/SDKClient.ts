/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.


 Contributors
 --------------
 This is the official list (alphabetical ordering) of the Mojaloop project contributors for this file.
 Names of the original copyright holders (individuals or organizations)
 should be listed with a '*' in the first column. People who have
 contributed from an organization can be listed under the organization
 that actually holds the copyright for their contributions (see the
 Gates Foundation organization for an example). Those individuals should have
 their names indented and be marked with a '-'. Email address can be added
 optionally within square brackets <email>.


 - Okello Ivan Elijah <elijahokello90@gmail.com>

 --------------
 ******/
'use strict';

import {
    ISDKClient,
    TSDKClientDeps,
    TtransferContinuationResponse,
    TSDKOutboundTransferRequest,
    TSDKTransferContinuationRequest,
    TSDKOutboundTransferResponse,
    TGetTransfersResponse,
    TAccountCreationRequest,
    TAccountCreationResponse,
} from './types';
import { IHTTPClient, ILogger, THttpResponse, TJson } from '../interfaces';
import { SDKClientError } from './errors';
import { AxiosError } from 'axios';
import { assertValidOutboundTransferResponse, assertValidTransferStatusResponse } from './responseValidation';
import { backoffDelay, Bulkhead, CircuitBreaker, sleep } from '../resilience';

/** HTTP methods whose repetition is safe without an idempotency key. */
const IDEMPOTENT_METHODS = Object.freeze(['GET', 'PUT', 'DELETE']);

/** Transport-level codes that denote a request that may never have been served. */
const RETRYABLE_CODES = Object.freeze(['ECONNABORTED', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN']);

/** Upstream statuses worth a second attempt. */
const RETRYABLE_STATUSES = Object.freeze([502, 503, 504]);

export type TRetryDecision = { retry: boolean; reason: string };

export const SDK_ROUTES = Object.freeze({
    transfers: 'transfers',
});

export class SDKClient implements ISDKClient {
    private readonly logger: ILogger;
    private readonly httpClient: IHTTPClient;
    private readonly SDK_SCHEME_ADAPTER_BASE_URL: string;
    private readonly waitTime: number;
    private readonly retries: number;
    private readonly httpTimeout: number;
    private readonly maxBackoffMs: number;
    private readonly maxElapsedMs: number;
    private readonly retryUnsafeMethods: boolean;
    private readonly bulkhead: Bulkhead;
    private readonly breaker: CircuitBreaker;

    constructor(deps: TSDKClientDeps) {
        this.logger = deps.logger;
        this.httpClient = deps.httpClient;
        this.SDK_SCHEME_ADAPTER_BASE_URL = deps.schemeAdapterUrl;
        // `?? ` rather than `!x`, so an explicit 0 is honoured instead of being
        // silently replaced by the default.
        this.waitTime = deps.waitTime ?? 250;
        this.retries = deps.retries ?? 3;
        this.httpTimeout = deps.httpTimeout ?? 5000;
        this.maxBackoffMs = deps.maxBackoffMs ?? 2000;
        this.maxElapsedMs = deps.maxElapsedMs ?? 15000;
        // Repeating a POST /transfers without an idempotency key can initiate a
        // second payment, so unsafe methods are not retried unless the operator
        // opts in, having supplied deduplication of their own.
        this.retryUnsafeMethods = deps.retryUnsafeMethods ?? false;
        this.bulkhead = new Bulkhead('sdk-scheme-adapter', deps.maxConcurrentRequests ?? 0);
        this.breaker = new CircuitBreaker({
            name: 'sdk-scheme-adapter',
            failureThreshold: deps.circuitBreakerFailureThreshold ?? 0,
            resetTimeoutMs: deps.circuitBreakerResetTimeoutMs ?? 30000,
        });
    }

    /** Decides whether an error warrants another attempt. Classify first, act second. */
    shouldRetry(error: unknown, method: string): TRetryDecision {
        if (!IDEMPOTENT_METHODS.includes(method) && !this.retryUnsafeMethods) {
            return { retry: false, reason: `${method} is not safe to repeat without an idempotency key` };
        }
        if (!(error instanceof AxiosError)) {
            return { retry: false, reason: 'not a transport error' };
        }
        const status = error.response?.status;
        if (status === undefined) {
            if (error.code !== undefined && RETRYABLE_CODES.includes(error.code)) {
                return { retry: true, reason: `transport error ${error.code}` };
            }
            return { retry: true, reason: 'no response received' };
        }
        if (RETRYABLE_STATUSES.includes(status)) {
            return { retry: true, reason: `upstream status ${status}` };
        }
        return { retry: false, reason: `terminal upstream status ${status}` };
    }

    private async guarded<T>(operation: () => Promise<T>): Promise<T> {
        return this.bulkhead.run(() => this.breaker.run(operation));
    }

    async initiateTransfer(
        transfer: TSDKOutboundTransferRequest,
    ): Promise<THttpResponse<TSDKOutboundTransferResponse>> {
        this.logger.info('SDKClient initiate transfer', { homeTransactionId: transfer.homeTransactionId });

        const res = await this.makeRequestWithRetries<TSDKOutboundTransferRequest, TSDKOutboundTransferResponse>(
            `${this.SDK_SCHEME_ADAPTER_BASE_URL}/${SDK_ROUTES.transfers}`,
            transfer,
            'POST',
        );
        // Responses are never schema-checked by openapi-backend; validate here.
        assertValidOutboundTransferResponse(res.data);
        return res;
    }

    async updateTransfer(
        transferAccept: TSDKTransferContinuationRequest,
        id: string,
    ): Promise<THttpResponse<TtransferContinuationResponse>> {
        this.logger.info('SDKClient update transfer', { transferId: id });

        const res = await this.makeRequestWithRetries<TSDKTransferContinuationRequest, TtransferContinuationResponse>(
            `${this.SDK_SCHEME_ADAPTER_BASE_URL}/${SDK_ROUTES.transfers}/${id}`,
            transferAccept,
            'PUT',
        );
        assertValidOutboundTransferResponse(res.data);
        return res;
    }

    /**
     * Issues a request, retrying only what classification says is retryable.
     *
     * The back-off sleep lives inside the retry branch, so a successful call
     * returns immediately rather than paying an unconditional two-second floor.
     * Total elapsed time is bounded, not merely the attempt count.
     */
    private async makeRequestWithRetries<Req extends TJson, Res extends TJson>(
        url: string,
        data: Req,
        method: 'POST' | 'PUT' | 'GET' | 'PATCH' | 'DELETE',
    ): Promise<THttpResponse<Res>> {
        const startedAt = Date.now();
        const errorsOccured: string[] = [];
        let attempts = 0;

        for (;;) {
            attempts += 1;
            try {
                const res = await this.guarded(() =>
                    this.httpClient.send<Res>({
                        url: url,
                        data: data,
                        method: method,
                        headers: {
                            'Content-Type': 'application/json',
                        },
                        timeout: this.httpTimeout,
                    }),
                );
                // The whole 2xx range is a success; a 202 is not a failure.
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    return res;
                }
                errorsOccured.push(`Unexpected status ${res.statusCode}`);
                throw SDKClientError.genericTransferError(
                    `Scheme adapter returned status ${res.statusCode} for ${method} ${url}`,
                );
            } catch (error: unknown) {
                const errMessage = (error as Error).message || 'Unknown Error';
                const decision = this.shouldRetry(error, method);
                this.logger.error(`Error calling the scheme adapter: ${errMessage}`, {
                    method,
                    attempt: attempts,
                    retry: decision.retry,
                    reason: decision.reason,
                });
                errorsOccured.push(errMessage);

                const elapsed = Date.now() - startedAt;
                if (!decision.retry || attempts > this.retries || elapsed >= this.maxElapsedMs) {
                    if (error instanceof SDKClientError) throw error;
                    if (!decision.retry) throw error;
                    throw SDKClientError.genericTransferError(
                        `Performing transaction failed after ${attempts} attempts. Errors ==> ${errorsOccured.toString()}`,
                    );
                }

                const delay = Math.min(
                    backoffDelay(attempts, this.waitTime, this.maxBackoffMs),
                    Math.max(0, this.maxElapsedMs - elapsed),
                );
                await sleep(delay);
            }
        }
    }

    async getTransfers(transferId: string): Promise<TGetTransfersResponse> {
        this.logger.debug(`SDK Client get transfers with id ${transferId}`);
        try {
            const res = await this.guarded(() =>
                this.httpClient.get<TGetTransfersResponse>(
                    `${this.SDK_SCHEME_ADAPTER_BASE_URL}/transfers/${transferId}`,
                ),
            );
            if (res.statusCode !== 200) {
                const { statusCode, data, error } = res;
                const errMessage = 'SDKClient get transfer failed';
                this.logger.warn(errMessage, { statusCode, data, error });
                throw SDKClientError.getTransfersError(errMessage, { httpCode: statusCode });
            }
            return assertValidTransferStatusResponse<TGetTransfersResponse>(res.data);
        } catch (error: unknown) {
            if (error instanceof SDKClientError) throw error;
            let errMessage = `SDKClient get transfers error: ${(error as Error)?.message}`;
            this.logger.error(errMessage, { error });
            if (error instanceof AxiosError) {
                this.logger.error('Error from SDK', error.response?.data);
                errMessage = JSON.stringify(error.response?.data);
            }
            throw SDKClientError.getTransfersError(errMessage, { httpCode: 500, mlCode: '2000' });
        }
    }

    async postAccounts(accounts: TAccountCreationRequest): Promise<TAccountCreationResponse> {
        this.logger.debug(`SDK Client post accounts`, { count: accounts.length });
        try {
            const res = await this.guarded(() =>
                this.httpClient.post<TAccountCreationRequest, TAccountCreationResponse>(
                    `${this.SDK_SCHEME_ADAPTER_BASE_URL}/accounts`,
                    accounts,
                ),
            );
            if (res.statusCode !== 200) {
                const { statusCode, data, error } = res;
                const errMessage = 'SDKClient create accounts failed';
                this.logger.warn(errMessage, { statusCode, data, error });
                throw SDKClientError.postAccountsError(errMessage, { httpCode: statusCode });
            }
            return res.data;
        } catch (error: unknown) {
            if (error instanceof SDKClientError) throw error;
            let errMessage = `SDKClient create accounts error: ${(error as Error)?.message}`;
            this.logger.error(errMessage, { error });
            if (error instanceof AxiosError) {
                this.logger.error('Error from SDK', error.response?.data);
                errMessage = JSON.stringify(error.response?.data);
            }
            throw SDKClientError.postAccountsError(errMessage, { httpCode: 500, mlCode: '2000' });
        }
    }

    async deleteAccounts(id: string, idType: string): Promise<void> {
        this.logger.debug(`SDK Client delete accounts`, { Type: idType, Id: id });
        try {
            const res = await this.guarded(() =>
                this.httpClient.send<unknown>({
                    url: `${this.SDK_SCHEME_ADAPTER_BASE_URL}/accounts/${idType}/${id}`,
                    method: 'DELETE',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                }),
            );
            if (res.statusCode !== 200) {
                const { statusCode, data, error } = res;
                const errMessage = 'SDKClient delete account failed';
                this.logger.warn(errMessage, { statusCode, data, error });
                throw SDKClientError.deleteAccountsError(errMessage, { httpCode: statusCode });
            }
        } catch (error: unknown) {
            if (error instanceof SDKClientError) throw error;
            let errMessage = `SDKClient delete account error: ${(error as Error)?.message}`;
            this.logger.error(errMessage, { error });
            if (error instanceof AxiosError) {
                this.logger.error('Error from SDK', error.response?.data);
                errMessage = JSON.stringify(error.response?.data);
            }
            throw SDKClientError.deleteAccountsError(errMessage, { httpCode: 500, mlCode: '2000' });
        }
    }
}
