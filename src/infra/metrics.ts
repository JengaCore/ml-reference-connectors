/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
 ******/

'use strict';

/**
 * A dependency-free RED metrics registry rendering Prometheus text format.
 *
 * Deliberately in-house: the audit's dependency findings argue against adding a
 * further runtime package for three counters and a histogram.
 */

export const DEFAULT_BUCKETS_MS = Object.freeze([5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000]);

type TLabels = Record<string, string>;

const renderLabels = (labels: TLabels): string => {
    const entries = Object.entries(labels);
    if (entries.length === 0) return '';
    const body = entries
        .map(([key, value]) => `${key}="${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
        .join(',');
    return `{${body}}`;
};

const keyOf = (labels: TLabels): string =>
    Object.keys(labels)
        .sort()
        .map((key) => `${key}=${labels[key]}`)
        .join(',');

class Counter {
    private readonly values = new Map<string, { labels: TLabels; value: number }>();

    constructor(
        readonly name: string,
        readonly help: string,
    ) {}

    inc(labels: TLabels = {}, amount: number = 1): void {
        const key = keyOf(labels);
        const current = this.values.get(key) ?? { labels, value: 0 };
        current.value += amount;
        this.values.set(key, current);
    }

    render(): string {
        const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
        for (const { labels, value } of this.values.values()) {
            lines.push(`${this.name}${renderLabels(labels)} ${value}`);
        }
        return lines.join('\n');
    }
}

class Histogram {
    private readonly series = new Map<string, { labels: TLabels; counts: number[]; sum: number; count: number }>();

    constructor(
        readonly name: string,
        readonly help: string,
        readonly buckets: readonly number[] = DEFAULT_BUCKETS_MS,
    ) {}

    observe(value: number, labels: TLabels = {}): void {
        const key = keyOf(labels);
        const entry = this.series.get(key) ?? {
            labels,
            counts: new Array(this.buckets.length).fill(0),
            sum: 0,
            count: 0,
        };
        this.buckets.forEach((bound, index) => {
            if (value <= bound) entry.counts[index] += 1;
        });
        entry.sum += value;
        entry.count += 1;
        this.series.set(key, entry);
    }

    render(): string {
        const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
        for (const { labels, counts, sum, count } of this.series.values()) {
            let cumulative = 0;
            this.buckets.forEach((bound, index) => {
                cumulative += counts[index];
                lines.push(`${this.name}_bucket${renderLabels({ ...labels, le: String(bound) })} ${cumulative}`);
            });
            lines.push(`${this.name}_bucket${renderLabels({ ...labels, le: '+Inf' })} ${count}`);
            lines.push(`${this.name}_sum${renderLabels(labels)} ${sum}`);
            lines.push(`${this.name}_count${renderLabels(labels)} ${count}`);
        }
        return lines.join('\n');
    }
}

export class MetricsRegistry {
    readonly requests = new Counter('cc_http_requests_total', 'Requests served, by route and status.');
    readonly errors = new Counter('cc_http_request_errors_total', 'Requests served with a 4xx or 5xx status.');
    readonly duration = new Histogram(
        'cc_http_request_duration_ms',
        'Request duration in milliseconds, by route.',
    );
    readonly downstreamRequests = new Counter(
        'cc_downstream_requests_total',
        'Calls to a downstream dependency, by dependency and outcome.',
    );
    readonly downstreamDuration = new Histogram(
        'cc_downstream_duration_ms',
        'Downstream call duration in milliseconds, by dependency.',
    );

    observeRequest(route: string, method: string, statusCode: number, durationMs: number): void {
        const labels = { route, method, status: String(statusCode) };
        this.requests.inc(labels);
        if (statusCode >= 400) this.errors.inc(labels);
        this.duration.observe(durationMs, { route, method });
    }

    observeDownstream(dependency: string, outcome: 'success' | 'failure', durationMs: number): void {
        this.downstreamRequests.inc({ dependency, outcome });
        this.downstreamDuration.observe(durationMs, { dependency });
    }

    render(): string {
        return [
            this.requests.render(),
            this.errors.render(),
            this.duration.render(),
            this.downstreamRequests.render(),
            this.downstreamDuration.render(),
        ].join('\n\n');
    }
}

/** The process-wide registry the HTTP plugin and the clients write to. */
export const metrics = new MetricsRegistry();
