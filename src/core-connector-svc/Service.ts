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

import { Server } from '@hapi/hapi';
import { ICbsClient, IDFSPCoreConnectorAggregate, IHTTPClient, ILogger, IService } from '../domain';
import { DFSPCoreConnectorAggregate } from '../domain';
import { AxiosClientFactory } from '../infra/axiosHttpClient';
import { SDKCoreConnectorRoutes } from './sdkCoreConnectorRoutes';
import { logger } from '../infra';
import { createPlugins } from '../plugins';
import { ISDKClient, SDKClientFactory } from '../domain/SDKClient';
import { DFSPCoreConnectorRoutes } from './dfspCoreConnectorRoutes';
import { IConnectorConfigSchema } from '../domain';
import { IFXPClient } from '../domain/FXPClient';
import { IFxpCoreConnectorAgg } from '../domain/FXPClient';
import { ServiceError } from './errors';
import { FXPCoreConnectorAggregate } from '../domain/fxpCoreConnectorAgg';
import { FXPCoreConnectorRoutes } from './fxpCoreConnectorRoutes';
import { HealthCheck } from './healthCheck';
import path from 'path';

/** Hapi takes milliseconds. Sixty of them is not a drain. */
export const DEFAULT_DRAIN_TIMEOUT_MS = 30000;
/** Hapi's accidental 1 MB default, stated deliberately. */
export const DEFAULT_MAX_PAYLOAD_BYTES = 1048576;
/** Beneath the switch's own timeout, so the connector answers first. */
export const DEFAULT_SERVER_TIMEOUT_MS = 30000;

export type TCoreConnectorServiceDeps<D, F> = {
    httpClient?: IHTTPClient;
    dfspServer?: Server;
    fxpServer?: Server;
    config: IConnectorConfigSchema<D, F>;
    coreConnectorAggregate?: IDFSPCoreConnectorAggregate<D>;
    sdkServer?: Server;
    sdkClient?: ISDKClient;
    logger?: ILogger;
    cbsClient?: ICbsClient;
    fxpCoreConnectorAggregate?: IFxpCoreConnectorAgg<F>;
    fxpClient?: IFXPClient;
    sdkApiSpec?: string;
    dfspApiSpec?: string;
    /** How long in-flight requests are given to finish on shutdown, in ms. */
    drainTimeoutMs?: number;
    /** Largest request body either server accepts, in bytes. */
    maxPayloadBytes?: number;
    /** Server-side request timeout, in ms. Zero disables it. */
    serverTimeoutMs?: number;
    /** Installs SIGTERM and SIGINT handlers that drain, then exit. Default true. */
    handleSignals?: boolean;
};

export const coreConnectorServiceFactory = <D, F>(deps: TCoreConnectorServiceDeps<D, F>) => {
    return new CoreConnectorService(deps);
};

export class CoreConnectorService<D, F> implements IService<D, F> {
    httpClient: IHTTPClient | undefined;
    dfspServer: Server | undefined;
    config: IConnectorConfigSchema<D, F>;
    dfspCoreConnectorAggregate: IDFSPCoreConnectorAggregate<D> | undefined;
    sdkServer: Server | undefined;
    fxpServer: Server | undefined;
    logger: ILogger | undefined;
    cbsClient: ICbsClient | undefined;
    fxpCoreConnectorAggregate: IFxpCoreConnectorAgg<F> | undefined;
    fxpClient: IFXPClient | undefined;
    sdkClient: ISDKClient | undefined;
    sdkApiSpec: string | undefined;
    dfspApiSpec: string | undefined;
    readonly healthCheck: HealthCheck = new HealthCheck();
    private readonly drainTimeoutMs: number;
    private readonly maxPayloadBytes: number;
    private readonly serverTimeoutMs: number;
    private readonly handleSignals: boolean;
    private signalHandlersInstalled = false;
    private stopping: Promise<void> | undefined;

    constructor(deps: TCoreConnectorServiceDeps<D, F>) {
        this.drainTimeoutMs = deps.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
        this.maxPayloadBytes = deps.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
        this.serverTimeoutMs = deps.serverTimeoutMs ?? DEFAULT_SERVER_TIMEOUT_MS;
        this.handleSignals = deps.handleSignals ?? true;
        this.httpClient = deps.httpClient;
        this.dfspServer = deps.dfspServer;
        this.config = deps.config;
        this.dfspCoreConnectorAggregate = deps.coreConnectorAggregate;
        this.fxpCoreConnectorAggregate = deps.fxpCoreConnectorAggregate;
        this.sdkServer = deps.sdkServer;
        this.logger = deps.logger;
        this.cbsClient = deps.cbsClient;
        this.fxpClient = deps.fxpClient;
        this.fxpServer = deps.fxpServer;
        this.sdkClient = deps.sdkClient;
        this.sdkApiSpec = deps.sdkApiSpec;
        this.dfspApiSpec = deps.dfspApiSpec;
    }

    async start() {
        if (!this.httpClient) {
            this.httpClient = AxiosClientFactory.createAxiosClientInstance(this.config.sdkSchemeAdapter.HTTP_TIMEOUT);
        }
        if (!this.logger) {
            this.logger = logger.child({ component: this.config.server.CBS_NAME });
        }
        this.sdkApiSpec = this.sdkApiSpec || path.resolve(__dirname, '../api-spec', 'core-connector-api-spec-sdk.yml');
        this.dfspApiSpec =
            this.dfspApiSpec || path.resolve(__dirname, '../api-spec', 'core-connector-api-spec-dfsp.yml');

        if (this.checkAndValidateMode() === 'dfsp') {
            if (!this.cbsClient) {
                throw ServiceError.invalidConfigurationError('CBS Client is undefined in DFSP Mode', '0', 0);
            }
            await this.startInDFSPMode(this.logger, this.httpClient, this.cbsClient);
        } else {
            if (!this.fxpClient) {
                throw ServiceError.invalidConfigurationError('FXP Client is undefined in FXP Mode', '0', 0);
            }
            await this.startInFXPMode(this.fxpClient, this.logger);
        }
        this.installSignalHandlers();
        this.registerHealthProbes();
        this.logger.info('Core Connector Server started');
    }

    async startInFXPMode(fxpClient: IFXPClient, logger: ILogger) {
        if (!this.fxpCoreConnectorAggregate && this.config.fxpConfig !== undefined) {
            this.fxpCoreConnectorAggregate = new FXPCoreConnectorAggregate(fxpClient, logger, this.config.fxpConfig);
        }

        await this.setupAndStartUpServer(logger, undefined, this.fxpCoreConnectorAggregate);
    }

    async startInDFSPMode(logger: ILogger, httpClient: IHTTPClient, cbsClient: ICbsClient, sdkClient?: ISDKClient) {
        if (!sdkClient) {
            sdkClient = SDKClientFactory.getSDKClientInstance(
                logger,
                httpClient,
                this.config.sdkSchemeAdapter.SDK_BASE_URL,
                this.config.sdkSchemeAdapter.WAIT_TIME,
                this.config.sdkSchemeAdapter.TRANSACTION_EXECUTION_RETRIES,
                this.config.sdkSchemeAdapter.HTTP_TIMEOUT,
                {
                    maxBackoffMs: this.config.sdkSchemeAdapter.MAX_BACKOFF,
                    maxElapsedMs: this.config.sdkSchemeAdapter.MAX_ELAPSED,
                    retryUnsafeMethods: this.config.sdkSchemeAdapter.RETRY_UNSAFE_METHODS,
                    maxConcurrentRequests: this.config.sdkSchemeAdapter.MAX_CONCURRENT_REQUESTS,
                    circuitBreakerFailureThreshold:
                        this.config.sdkSchemeAdapter.CIRCUIT_BREAKER_FAILURE_THRESHOLD,
                    circuitBreakerResetTimeoutMs:
                        this.config.sdkSchemeAdapter.CIRCUIT_BREAKER_RESET_TIMEOUT,
                },
            );
            this.sdkClient = sdkClient;
        }

        if (!this.dfspCoreConnectorAggregate && this.config.cbs !== undefined) {
            this.dfspCoreConnectorAggregate = new DFSPCoreConnectorAggregate(
                sdkClient,
                cbsClient,
                this.config.cbs,
                logger,
            );
        }

        await this.setupAndStartUpServer(logger, this.dfspCoreConnectorAggregate, undefined);
    }

    async setupAndStartUpServer(
        logger: ILogger,
        dfspAggregate: IDFSPCoreConnectorAggregate<D> | undefined,
        fxpAggregate: IFxpCoreConnectorAgg<F> | undefined,
    ) {
        if (dfspAggregate !== undefined && this.sdkApiSpec && this.dfspApiSpec) {
            if (!this.sdkServer) {
                this.sdkServer = new Server({
                    host: this.config.server.SDK_SERVER_HOST,
                    port: this.config.server.SDK_SERVER_PORT,
                    routes: this.routeDefaults(),
                });
                await this.sdkServer.register(createPlugins({ logger }));
                const sdkCoreConnectorRoutes = new SDKCoreConnectorRoutes<D>(dfspAggregate, logger, this.sdkApiSpec);
                sdkCoreConnectorRoutes.healthCheck = this.healthCheck;
                await sdkCoreConnectorRoutes.initialise();
                this.sdkServer.route(sdkCoreConnectorRoutes.getRoutes());
            }

            if (!this.dfspServer) {
                this.dfspServer = new Server({
                    host: this.config.server.DFSP_SERVER_HOST,
                    port: this.config.server.DFSP_SERVER_PORT,
                    routes: this.routeDefaults(),
                });
                await this.dfspServer.register(createPlugins({ logger }));
                const dfspCoreConnectorRoutes = new DFSPCoreConnectorRoutes<D>(dfspAggregate, logger, this.dfspApiSpec);
                dfspCoreConnectorRoutes.healthCheck = this.healthCheck;
                await dfspCoreConnectorRoutes.initialise();
                this.dfspServer.route(dfspCoreConnectorRoutes.getRoutes());
            }

            await this.sdkServer.start();
            logger.info(`SDK Core Connector Server running at ${this.sdkServer.info.uri}`);
            await this.dfspServer.start();
            logger.info(`DFSP Core Connector Server running at ${this.dfspServer.info.uri}`);
        } else if (fxpAggregate !== undefined && this.sdkApiSpec) {
            if (!this.fxpServer) {
                this.fxpServer = new Server({
                    host: this.config.server.SDK_SERVER_HOST,
                    port: this.config.server.SDK_SERVER_PORT,
                    routes: this.routeDefaults(),
                });
                await this.fxpServer.register(createPlugins({ logger }));
                const fxpCoreConnectorRoutes = new FXPCoreConnectorRoutes(fxpAggregate, logger, this.sdkApiSpec);
                fxpCoreConnectorRoutes.healthCheck = this.healthCheck;
                await fxpCoreConnectorRoutes.initialise();

                this.fxpServer.route(fxpCoreConnectorRoutes.getRoutes());
            }
            
            await this.fxpServer.start();
            logger.info(`FXP Core Connector Server running at ${this.fxpServer.info.uri}`);
        } else {
            throw ServiceError.invalidConfigurationError(
                'Invalid Configuration. Check Mode. Library may not have API specifications',
                '0',
                0,
            );
        }
    }

    /**
     * Registers the readiness probes. The core banking client contributes one
     * only when it implements the optional `healthCheck`.
     */
    private registerHealthProbes(): void {
        const cbsClient = this.cbsClient;
        if (cbsClient?.healthCheck) {
            this.healthCheck.addProbe({
                name: 'cbs',
                check: () => cbsClient.healthCheck!(),
            });
        }
        const sdkClient = this.sdkClient;
        if (sdkClient) {
            this.healthCheck.addProbe({
                name: 'scheme-adapter',
                check: async () => {
                    try {
                        // A lookup for a transfer that cannot exist: a response of
                        // any kind proves reachability without moving money.
                        await sdkClient.getTransfers('00000000-0000-1000-8000-000000000000');
                        return true;
                    } catch (error: unknown) {
                        return error instanceof Error && !/ECONN|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(error.message);
                    }
                },
            });
        }
    }

    checkAndValidateMode(): 'fxp' | 'dfsp' {
        if (this.config.server.MODE === 'fxp' && this.config.fxpConfig !== undefined) {
            return 'fxp';
        } else if (this.config.server.MODE === 'dfsp' && this.config.cbs !== undefined) {
            return 'dfsp';
        }
        throw ServiceError.invalidConfigurationError('Failed to determine connector mode. FXP or DFSP', '0', 0);
    }

    /**
     * Stops whichever servers exist, draining first.
     *
     * The FXP server was previously never stopped, and the drain timeout was 60
     * milliseconds, which is not a drain. Readiness is failed before the drain
     * begins, so the orchestrator stops routing payment traffic before the
     * listeners close.
     */
    async stop(): Promise<void> {
        if (this.stopping) return this.stopping;
        this.stopping = this.drainAndStop();
        return this.stopping;
    }

    private async drainAndStop(): Promise<void> {
        this.healthCheck.beginDraining();
        const servers = [this.sdkServer, this.dfspServer, this.fxpServer].filter(
            (server): server is Server => server !== undefined,
        );
        await Promise.all(
            servers.map(async (server) => {
                try {
                    await server.stop({ timeout: this.drainTimeoutMs });
                } catch (error: unknown) {
                    this.logger?.error('Error stopping server', { message: (error as Error)?.message });
                }
            }),
        );
        if (this.logger) {
            this.logger.info('Service Stopped');
        }
    }

    private routeDefaults() {
        return {
            payload: { maxBytes: this.maxPayloadBytes },
            timeout: { server: this.serverTimeoutMs > 0 ? this.serverTimeoutMs : false as const },
        };
    }

    /**
     * Ceases accepting, drains, then exits. Without this a rolling update kills
     * the process mid-transfer, funds reserved and uncommitted.
     */
    private installSignalHandlers(): void {
        if (!this.handleSignals || this.signalHandlersInstalled) return;
        this.signalHandlersInstalled = true;
        const onSignal = (signal: NodeJS.Signals) => {
            this.logger?.info(`Received ${signal}; draining`);
            this.stop()
                .then(() => process.exit(0))
                .catch(() => process.exit(1));
        };
        process.once('SIGTERM', onSignal);
        process.once('SIGINT', onSignal);
    }
}
