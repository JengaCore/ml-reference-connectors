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

import { Request, ResponseToolkit, ServerRoute } from '@hapi/hapi';
import { ResponseValue } from 'hapi';
import { BasicError, TJson } from '../domain';
import { AxiosError } from 'axios';
import { logger } from '../infra';
import { metrics } from '../infra/metrics';
import { getCorrelationId } from '../infra/requestContext';
import OpenAPIBackend, { Handler } from 'openapi-backend';
import { HealthCheck } from './healthCheck';

type ErrorResponseDetails = {
    message: string;
    status: string; // mlCode
    httpCode: number;
    details?: TJson;
};

/** The only statuses this connector will ever return for a failure. */
const PERMITTED_ERROR_STATUSES = Object.freeze([400, 401, 403, 404, 409, 422, 500, 502, 503, 504]);

/**
 * Clamps a status to the permitted set.
 *
 * A defective upstream can otherwise hand Hapi a non-standard code, which makes
 * `.code()` throw inside the very handler that exists to prevent throwing.
 */
export const clampHttpCode = (httpCode: unknown): number =>
    typeof httpCode === 'number' && PERMITTED_ERROR_STATUSES.includes(httpCode) ? httpCode : 500;

/**
 * Derives the response for an error.
 *
 * Upstream statuses and bodies are never relayed. A core banking system's
 * payload routinely carries account numbers, internal customer references,
 * stack frames and backend hostnames; relaying its status furnishes an oracle
 * for probing it. The detail is logged against the correlation id instead, and
 * only that identifier is returned.
 */
const getErrorDetails = (error: unknown): ErrorResponseDetails => {
    if (error instanceof TypeError) {
        const { message, cause } = error;
        return {
            message: cause ? `${message}: ${cause}` : message,
            status: '2000',
            httpCode: 500,
        };
    }
    if (error instanceof BasicError) {
        const { message, mlCode = '2000', httpCode = 500, details } = error;
        return {
            message,
            status: mlCode,
            httpCode: clampHttpCode(httpCode),
            details,
        };
    }

    if (error instanceof AxiosError) {
        // Mapped onto a fixed set, never passed through.
        const upstream = error.response?.status;
        const httpCode = upstream !== undefined && upstream >= 400 && upstream < 500 ? 502 : 503;
        return {
            message: 'An upstream dependency did not complete the request',
            status: '2003',
            httpCode,
        };
    }

    return {
        message: error instanceof Error ? error.message : 'Unknown Error',
        status: '2000',
        httpCode: 500,
    };
};

export type THandlers = {
    notFound?: Handler;
    notImplemented?: Handler;
    validationFail?: Handler;
    [handler: string]: Handler | undefined;
}

export class BaseRoutes {
    apiSpecFile: string = "";
    routes: ServerRoute[] = [];
    healthCheck: HealthCheck = new HealthCheck();

    async init(handlers: THandlers) {
        // initialise openapi backend with validation
        const api = new OpenAPIBackend({
            definition: this.apiSpecFile,
            handlers: handlers,
        });

        await api.init();

        this.routes.push({
            method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
            path: '/{path*}',
            handler: (req: Request, h: ResponseToolkit) =>
                api.handleRequest(
                    {
                        method: req.method,
                        path: req.path,
                        body: req.payload,
                        query: req.query,
                        headers: req.headers,
                    },
                    req,
                    h,
                ),
        });

        // Liveness: the process is up and the event loop turns. It says nothing
        // about dependencies, so a restart is not triggered by a CBS outage.
        this.routes.push({
            method: ['GET'],
            path: '/health',
            handler: async (req: Request, h: ResponseToolkit) =>
                h.response({ success: true, status: 'alive' }).code(200),
        });

        // Readiness: dependencies reachable within budget, and not draining.
        this.routes.push({
            method: ['GET'],
            path: '/ready',
            handler: async (req: Request, h: ResponseToolkit) => {
                const report = await this.healthCheck.readiness();
                return h.response({ success: report.ready, ...report }).code(report.ready ? 200 : 503);
            },
        });

        this.routes.push({
            method: ['GET'],
            path: '/metrics',
            handler: async (req: Request, h: ResponseToolkit) =>
                h.response(metrics.render()).type('text/plain; version=0.0.4').code(200),
        });
    }

    getRoutes(): ServerRoute[] {
        return this.routes;
    }

    protected handleResponse(data: unknown, h: ResponseToolkit, statusCode: number = 200) {
        return h.response(data as ResponseValue).code(statusCode);
    }

    protected handleError(error: unknown, h: ResponseToolkit) {
        const { message, status, httpCode, details } = getErrorDetails(error);
        const { method, path } = h.request;
        const correlationId = getCorrelationId();
        // The detail is logged here and nowhere else; the caller receives the
        // identifier with which to find it.
        logger.error(`error in handling incoming request: `, {
            method,
            path,
            message,
            status,
            httpCode,
            details,
            cause: error instanceof Error ? error.message : String(error),
        });
        return h.response({ status, message, correlationId }).code(clampHttpCode(httpCode));
    }
}
