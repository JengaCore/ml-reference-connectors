import { backoffDelay, Bulkhead, CircuitBreaker, ResilienceError } from "../../src/domain/resilience";

describe("Resilience primitives", () => {
    describe("back-off", () => {
        test("grows exponentially and respects the ceiling", () => {
            for (let i = 0; i < 100; i += 1) {
                expect(backoffDelay(1, 100, 2000)).toBeLessThanOrEqual(100);
                expect(backoffDelay(2, 100, 2000)).toBeLessThanOrEqual(200);
                expect(backoffDelay(10, 100, 2000)).toBeLessThanOrEqual(2000);
            }
        });

        test("is jittered, not fixed", () => {
            const samples = new Set(Array.from({ length: 50 }, () => backoffDelay(5, 100, 2000)));
            expect(samples.size).toBeGreaterThan(1);
        });
    });

    describe("bulkhead", () => {
        test("refuses rather than queues once full", async () => {
            const bulkhead = new Bulkhead("cbs", 1);
            let release: () => void = () => undefined;
            const held = bulkhead.run(() => new Promise<void>((resolve) => { release = resolve; }));
            await expect(bulkhead.run(async () => "second")).rejects.toBeInstanceOf(ResilienceError);
            release();
            await held;
            await expect(bulkhead.run(async () => "third")).resolves.toEqual("third");
        });

        test("a limit of zero disables it", async () => {
            const bulkhead = new Bulkhead("cbs", 0);
            await expect(bulkhead.run(async () => "ok")).resolves.toEqual("ok");
        });
    });

    describe("circuit breaker", () => {
        const boom = async () => { throw new Error("downstream down"); };

        test("opens after the threshold and then fails fast", async () => {
            const breaker = new CircuitBreaker({ name: "cbs", failureThreshold: 2, resetTimeoutMs: 10000 });
            await expect(breaker.run(boom)).rejects.toThrow("downstream down");
            await expect(breaker.run(boom)).rejects.toThrow("downstream down");
            expect(breaker.state).toEqual("open");
            await expect(breaker.run(async () => "never")).rejects.toBeInstanceOf(ResilienceError);
        });

        test("admits a probe after the reset interval and closes on success", async () => {
            const breaker = new CircuitBreaker({ name: "cbs", failureThreshold: 1, resetTimeoutMs: 5 });
            await expect(breaker.run(boom)).rejects.toThrow();
            expect(breaker.state).toEqual("open");
            await new Promise((r) => setTimeout(r, 10));
            expect(breaker.state).toEqual("half-open");
            await expect(breaker.run(async () => "ok")).resolves.toEqual("ok");
            expect(breaker.state).toEqual("closed");
        });

        test("a threshold of zero disables it", async () => {
            const breaker = new CircuitBreaker({ name: "cbs", failureThreshold: 0, resetTimeoutMs: 1 });
            await expect(breaker.run(boom)).rejects.toThrow();
            expect(breaker.state).toEqual("closed");
        });
    });
});
