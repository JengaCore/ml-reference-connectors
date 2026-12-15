/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
 ******/

'use strict';

import { Money } from '../money';
import { SDKClientError } from './errors';
import { TSDKOutboundTransferResponse } from './types';

/**
 * Structural validation of scheme-adapter responses.
 *
 * `openapi-backend` validates inbound requests only, so every response the
 * connector consumes was, until now, a bare cast. These guards fail closed: an
 * unrecognised discriminant, a missing required field or a malformed amount is
 * rejected at the client boundary rather than carried into the aggregate.
 */

const AMOUNT_TYPES = Object.freeze(['SEND', 'RECEIVE']);
const TRANSFER_STATES = Object.freeze([
    'ERROR_OCCURRED',
    'WAITING_FOR_PARTY_ACCEPTANCE',
    'WAITING_FOR_QUOTE_ACCEPTANCE',
    'WAITING_FOR_CONVERSION_ACCEPTANCE',
    'COMPLETED',
]);

const reject = (reason: string): never => {
    throw SDKClientError.invalidSchemeAdapterResponseError(`Scheme adapter response rejected: ${reason}`);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const requireString = (value: unknown, field: string): string => {
    if (typeof value !== 'string' || value.length === 0) reject(`${field} is absent or not a string`);
    return value as string;
};

const requireAmount = (value: unknown, field: string): void => {
    if (!Money.isValid(value)) reject(`${field} "${String(value)}" is not a well-formed amount`);
};

const validateAmountBlock = (value: unknown, field: string): void => {
    if (!isRecord(value)) reject(`${field} is absent or not an object`);
    const block = value as Record<string, unknown>;
    requireAmount(block.amount, `${field}.amount`);
    requireString(block.currency, `${field}.currency`);
};

/**
 * Validates an outbound transfer (or transfer continuation) response.
 *
 * @throws SDKClientError when the body cannot be trusted.
 */
export const assertValidOutboundTransferResponse = (body: unknown): TSDKOutboundTransferResponse => {
    if (!isRecord(body)) reject('body is not a JSON object');
    const res = body as Record<string, unknown>;

    if (!AMOUNT_TYPES.includes(String(res.amountType))) {
        reject(`unrecognised amountType "${String(res.amountType)}"`);
    }
    requireAmount(res.amount, 'amount');
    requireString(res.currency, 'currency');
    if (!isRecord(res.to)) reject('to is absent or not an object');
    if (!isRecord(res.from)) reject('from is absent or not an object');
    if (res.currentState !== undefined && !TRANSFER_STATES.includes(String(res.currentState))) {
        reject(`unrecognised currentState "${String(res.currentState)}"`);
    }

    if (res.quoteResponse !== undefined) {
        if (!isRecord(res.quoteResponse) || !isRecord(res.quoteResponse.body)) {
            reject('quoteResponse.body is absent or not an object');
        }
        const quote = (res.quoteResponse as Record<string, unknown>).body as Record<string, unknown>;
        validateAmountBlock(quote.transferAmount, 'quoteResponse.body.transferAmount');
        if (quote.payeeReceiveAmount !== undefined) {
            validateAmountBlock(quote.payeeReceiveAmount, 'quoteResponse.body.payeeReceiveAmount');
        }
        if (quote.payeeFspFee !== undefined) {
            validateAmountBlock(quote.payeeFspFee, 'quoteResponse.body.payeeFspFee');
        }
        if (quote.payeeFspCommission !== undefined) {
            validateAmountBlock(quote.payeeFspCommission, 'quoteResponse.body.payeeFspCommission');
        }
    }

    if (res.fxQuoteResponse !== undefined) {
        if (!isRecord(res.fxQuoteResponse) || !isRecord(res.fxQuoteResponse.body)) {
            reject('fxQuoteResponse.body is absent or not an object');
        }
        const fxBody = (res.fxQuoteResponse as Record<string, unknown>).body as Record<string, unknown>;
        if (!isRecord(fxBody.conversionTerms)) reject('fxQuoteResponse.body.conversionTerms is absent');
        const terms = fxBody.conversionTerms as Record<string, unknown>;
        validateAmountBlock(terms.sourceAmount, 'fxQuoteResponse.body.conversionTerms.sourceAmount');
        validateAmountBlock(terms.targetAmount, 'fxQuoteResponse.body.conversionTerms.targetAmount');
        if (terms.charges !== undefined) {
            if (!Array.isArray(terms.charges)) reject('fxQuoteResponse.body.conversionTerms.charges is not an array');
            (terms.charges as unknown[]).forEach((charge, index) => {
                if (!isRecord(charge)) reject(`conversionTerms.charges[${index}] is not an object`);
                const entry = charge as Record<string, unknown>;
                if (entry.sourceAmount !== undefined) {
                    validateAmountBlock(entry.sourceAmount, `conversionTerms.charges[${index}].sourceAmount`);
                }
                if (entry.targetAmount !== undefined) {
                    validateAmountBlock(entry.targetAmount, `conversionTerms.charges[${index}].targetAmount`);
                }
            });
        }
    }

    return body as TSDKOutboundTransferResponse;
};

/**
 * Validates a transfer status response.
 *
 * @throws SDKClientError when the body cannot be trusted.
 */
export const assertValidTransferStatusResponse = <R>(body: unknown): R => {
    if (!isRecord(body)) reject('body is not a JSON object');
    const res = body as Record<string, unknown>;
    requireString(res.transferId, 'transferId');
    if (!TRANSFER_STATES.includes(String(res.currentState))) {
        reject(`unrecognised currentState "${String(res.currentState)}"`);
    }
    return body as R;
};
