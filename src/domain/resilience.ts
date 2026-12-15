/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
 ******/

'use strict';

import { BasicError } from './interfaces/errors';

export class ResilienceError extends BasicError {
    static bulkheadFullError(name: string) {
        return new ResilienceError(`Concurrency ceiling reached for ${name}`, { httpCode: 503, mlCode: '2003' });
    }

    static circuitOpenError(name: string) {
        return new ResilienceError(`Circuit breaker open for ${name}`, { httpCode: 503, mlCode: '2003' });
    }
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Exponential back-off with full jitter, bounded by a ceiling.
 */
export const backoffDelay = (attempt: number, baseMs: number, maxMs: number): number => {
    const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
    return Math.floor(Math.random() * exponential);
};

/**
 * A counting semaphore that refuses rather than queues once full, so a slow
 * downstream sheds load instead of accumulating handlers.
 */
export class Bulkhead {
    private inFlight = 0;

    constructor(
        readonly name: string,
        readonly limit: number,
    ) {}

    get active(): number {
        return this.inFlight;
    }

    async run<T>(operation: () => Promise<T>): Promise<T> {
        if (this.limit > 0 && this.inFlight >= this.limit) {
            throw ResilienceError.bulkheadFullError(this.name);
        }
        this.inFlight += 1;
        try {
            return await operation();
        } finally {
            this.inFlight -= 1;
        }
    }
}

export type TCircuitBreakerOptions = {
    name: string;
    /** Consecutive failures that trip the breaker. Zero disables it. */
    failureThreshold: number;
    /** How long the breaker stays open before admitting a probe, in ms. */
    resetTimeoutMs: number;
};

export type TCircuitState = 'closed' | 'open' | 'half-open';

/**
 * Fails fast with a Mojaloop error once a downstream has failed repeatedly,
 * rather than enqueuing work against it.
 */
export class CircuitBreaker {
    private failures = 0;
    private openedAt = 0;
    private halfOpenInFlight = false;

    constructor(private readonly options: TCircuitBreakerOptions) {}

    get state(): TCircuitState {
        if (this.options.failureThreshold <= 0) return 'closed';
        if (this.failures < this.options.failureThreshold) return 'closed';
        if (Date.now() - this.openedAt >= this.options.resetTimeoutMs) return 'half-open';
        return 'open';
    }

    private onSuccess(): void {
        this.failures = 0;
        this.halfOpenInFlight = false;
    }

    private onFailure(): void {
        this.failures += 1;
        this.halfOpenInFlight = false;
        if (this.failures >= this.options.failureThreshold) {
            this.openedAt = Date.now();
        }
    }

    async run<T>(operation: () => Promise<T>): Promise<T> {
        const state = this.state;
        if (state === 'open') {
            throw ResilienceError.circuitOpenError(this.options.name);
        }
        if (state === 'half-open') {
            if (this.halfOpenInFlight) throw ResilienceError.circuitOpenError(this.options.name);
            this.halfOpenInFlight = true;
        }
        try {
            const result = await operation();
            this.onSuccess();
            return result;
        } catch (error: unknown) {
            this.onFailure();
            throw error;
        }
    }
}
