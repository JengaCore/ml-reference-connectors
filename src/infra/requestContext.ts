/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
 ******/

'use strict';

import { AsyncLocalStorage } from 'async_hooks';
import { randomBytes } from 'crypto';

export const CORRELATION_ID_HEADER = 'x-correlation-id';
export const TRACEPARENT_HEADER = 'traceparent';

export type TRequestContext = {
    correlationId: string;
    traceparent: string;
};

const storage = new AsyncLocalStorage<TRequestContext>();

const hex = (bytes: number): string => randomBytes(bytes).toString('hex');

/** W3C `traceparent`: version 00, sampled. */
export const mintTraceparent = (): string => `00-${hex(16)}-${hex(8)}-01`;

const TRACEPARENT_PATTERN = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

/** Accepts an inbound `traceparent` when well formed, else mints a fresh one. */
export const adoptTraceparent = (inbound: string | undefined): string =>
    typeof inbound === 'string' && TRACEPARENT_PATTERN.test(inbound) ? inbound : mintTraceparent();

/** Derives the correlation id from a traceparent's trace-id. */
export const correlationIdFrom = (traceparent: string): string => traceparent.split('-')[1];

/** Runs `operation` with the given context in scope for every awaited frame. */
export const runWithContext = <T>(context: TRequestContext, operation: () => T): T =>
    storage.run(context, operation);

export const getRequestContext = (): TRequestContext | undefined => storage.getStore();

export const getCorrelationId = (): string | undefined => storage.getStore()?.correlationId;

/** Headers to attach to every outbound call, so the thread survives the hop. */
export const outboundTraceHeaders = (): Record<string, string> => {
    const context = storage.getStore();
    if (!context) return {};
    return {
        [TRACEPARENT_HEADER]: context.traceparent,
        [CORRELATION_ID_HEADER]: context.correlationId,
    };
};
