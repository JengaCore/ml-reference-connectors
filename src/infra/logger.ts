/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
 ******/

'use strict';

import { loggerFactory } from '@mojaloop/central-services-logger/src/contextLogger';
import { ILogger } from '../domain/interfaces/infrastructure';
import { TJson } from '../domain/interfaces/types';
import { redact } from './redact';
import { getCorrelationId } from './requestContext';

const LEVELS = Object.freeze(['error', 'warn', 'info', 'verbose', 'debug', 'silly']);

export const DEFAULT_LOG_LEVEL = 'info';

/** Reads the level from `LOG_LEVEL`, falling back to `info`, never to `debug`. */
export const resolveLogLevel = (raw: string | undefined = process.env.LOG_LEVEL): string => {
    const candidate = (raw ?? '').trim().toLowerCase();
    return LEVELS.includes(candidate) ? candidate : DEFAULT_LOG_LEVEL;
};

type TBaseLogger = ILogger & { setLevel?: (level: string) => void };

/**
 * Wraps a logger so that every `meta` argument passes through the redaction
 * serialiser, and every line carries the request's correlation id when one is
 * in scope.
 */
export const withRedaction = (base: ILogger): ILogger => {
    const wrapMethod =
        (level: 'error' | 'warn' | 'trace' | 'info' | 'verbose' | 'debug' | 'silly') =>
        (message: string | Error, meta?: unknown): void => {
            const correlationId = getCorrelationId();
            const safeMeta = meta === undefined ? undefined : redact(meta);
            const payload =
                correlationId === undefined
                    ? safeMeta
                    : { correlationId, ...(safeMeta !== undefined ? { meta: safeMeta } : {}) };
            base[level](message instanceof Error ? message : message, payload);
        };

    return {
        error: wrapMethod('error'),
        warn: wrapMethod('warn'),
        trace: wrapMethod('trace'),
        info: wrapMethod('info'),
        verbose: wrapMethod('verbose'),
        debug: wrapMethod('debug'),
        silly: wrapMethod('silly'),
        child: (context?: TJson) => withRedaction(base.child(context)),
    };
};

const baseLogger = loggerFactory('CC') as TBaseLogger;
baseLogger.setLevel?.(resolveLogLevel());

const logger: ILogger = withRedaction(baseLogger);

export { logger };
