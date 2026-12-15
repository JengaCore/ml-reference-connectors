/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
 ******/

'use strict';

export type TDependencyProbe = {
    name: string;
    check: () => Promise<boolean>;
};

export type TReadinessReport = {
    ready: boolean;
    draining: boolean;
    dependencies: Record<string, 'up' | 'down'>;
};

/**
 * Readiness, bifurcated from liveness.
 *
 * Liveness asks only whether the event loop still turns. Readiness interrogates
 * each dependency within a budget and reports not ready while the process
 * drains, so Kubernetes stops routing payment traffic at the right moment.
 *
 * The probe result is cached for a few seconds, so the check is not itself load
 * on the core banking system. The cache is process-local and derived — it holds
 * no transfer state and survives nothing, so instances remain interchangeable.
 */
export class HealthCheck {
    private draining = false;
    private cached: { at: number; report: TReadinessReport } | undefined;

    constructor(
        private readonly probes: TDependencyProbe[] = [],
        private readonly cacheTtlMs: number = 5000,
        private readonly probeTimeoutMs: number = 2000,
    ) {}

    addProbe(probe: TDependencyProbe): void {
        this.probes.push(probe);
    }

    /** Marks the process as draining; readiness fails from this point on. */
    beginDraining(): void {
        this.draining = true;
        this.cached = undefined;
    }

    get isDraining(): boolean {
        return this.draining;
    }

    private async withTimeout(probe: TDependencyProbe): Promise<boolean> {
        let timer: NodeJS.Timeout | undefined;
        try {
            return await Promise.race([
                probe.check(),
                new Promise<boolean>((resolve) => {
                    timer = setTimeout(() => resolve(false), this.probeTimeoutMs);
                }),
            ]);
        } catch {
            return false;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    async readiness(): Promise<TReadinessReport> {
        if (this.draining) {
            return { ready: false, draining: true, dependencies: {} };
        }
        const now = Date.now();
        if (this.cached && now - this.cached.at < this.cacheTtlMs) {
            return this.cached.report;
        }
        const results = await Promise.all(this.probes.map((probe) => this.withTimeout(probe)));
        const dependencies: Record<string, 'up' | 'down'> = {};
        this.probes.forEach((probe, index) => {
            dependencies[probe.name] = results[index] ? 'up' : 'down';
        });
        const report: TReadinessReport = {
            ready: results.every(Boolean),
            draining: false,
            dependencies,
        };
        this.cached = { at: now, report };
        return report;
    }
}
