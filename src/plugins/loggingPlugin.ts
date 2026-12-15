import { Plugin, Request, ResponseToolkit } from '@hapi/hapi';
import { ILogger } from '../domain';
import { ReqAppState } from './types';
import { metrics } from '../infra/metrics';
import {
    adoptTraceparent,
    CORRELATION_ID_HEADER,
    correlationIdFrom,
    runWithContext,
    TRACEPARENT_HEADER,
} from '../infra/requestContext';

export type LoggingPluginOptions = {
    logger: ILogger;
};

/**
 * Establishes the request-scoped trace context, logs the request and the
 * response, and records RED metrics for each.
 *
 * The context is entered in `onRequest`, so every frame the handler awaits —
 * including the downstream HTTP calls — can read the correlation id without it
 * being threaded through every signature.
 */
export const loggingPlugin: Plugin<LoggingPluginOptions> = {
    name: 'loggingPlugin',
    version: '1.0.0',
    once: true,
    register: async (server, options) => {
        const { logger } = options;

        server.ext({
            type: 'onRequest',
            method: (req: Request, h: ResponseToolkit) => {
                const traceparent = adoptTraceparent(req.headers[TRACEPARENT_HEADER]);
                const correlationId =
                    typeof req.headers[CORRELATION_ID_HEADER] === 'string'
                        ? req.headers[CORRELATION_ID_HEADER]
                        : correlationIdFrom(traceparent);
                Object.assign(req.app, { trace: { traceparent, correlationId } });
                return runWithContext({ traceparent, correlationId }, () => h.continue);
            },
        });

        server.ext({
            type: 'onPreHandler',
            method: (req: Request, h: ResponseToolkit) => {
                const { path, method, info } = req;
                const { id, remoteAddress, received } = info;
                const context = {
                    id,
                    remoteAddress,
                    path,
                    method,
                    received,
                };
                Object.assign(req.app, { context });
                logger.info(`[==> req] ${method.toUpperCase()} ${path}`, context);

                return h.continue;
            },
        });

        server.ext({
            type: 'onPreResponse',
            method: (req: Request, h: ResponseToolkit) => {
                const { path, method, response } = req;
                const { context } = req.app as ReqAppState; // todo: think, how to specify req.app type
                const received = context?.received ?? req.info.received;
                const durationMs = Date.now() - received;
                const responseTimeSec = (durationMs / 1000).toFixed(3);

                const statusCode = response instanceof Error ? response.output.statusCode : response.statusCode;
                // The route template, not the path, so an id in the path does not
                // mint a fresh time series per transfer.
                const route = req.route?.path ?? path;
                metrics.observeRequest(route, method.toUpperCase(), statusCode, durationMs);
                logger.info(`[<== ${statusCode}][${responseTimeSec} s] ${method.toUpperCase()} ${path}`, context);

                return h.continue;
            },
        });
    },
};
