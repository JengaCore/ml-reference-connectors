import { HealthCheck } from "../../src/core-connector-svc/healthCheck";

describe("HealthCheck", () => {
    test("is ready when every dependency answers", async () => {
        const health = new HealthCheck([
            { name: "cbs", check: async () => true },
            { name: "scheme-adapter", check: async () => true },
        ]);
        const report = await health.readiness();
        expect(report.ready).toBe(true);
        expect(report.dependencies).toEqual({ cbs: "up", "scheme-adapter": "up" });
    });

    test("is not ready when a dependency is unreachable", async () => {
        const health = new HealthCheck([
            { name: "cbs", check: async () => false },
            { name: "scheme-adapter", check: async () => true },
        ]);
        const report = await health.readiness();
        expect(report.ready).toBe(false);
        expect(report.dependencies.cbs).toEqual("down");
    });

    test("treats a probe that throws as down", async () => {
        const health = new HealthCheck([
            { name: "cbs", check: async () => { throw new Error("ECONNREFUSED"); } },
        ]);
        expect((await health.readiness()).ready).toBe(false);
    });

    test("treats a probe that hangs as down, within the budget", async () => {
        const health = new HealthCheck(
            [{ name: "cbs", check: () => new Promise<boolean>(() => undefined) }],
            5000,
            20,
        );
        const startedAt = Date.now();
        expect((await health.readiness()).ready).toBe(false);
        expect(Date.now() - startedAt).toBeLessThan(500);
    });

    test("caches, so the probe is not itself load", async () => {
        const check = jest.fn().mockResolvedValue(true);
        const health = new HealthCheck([{ name: "cbs", check }], 5000);
        await health.readiness();
        await health.readiness();
        await health.readiness();
        expect(check).toHaveBeenCalledTimes(1);
    });

    test("is not ready while draining", async () => {
        const health = new HealthCheck([{ name: "cbs", check: async () => true }]);
        expect((await health.readiness()).ready).toBe(true);
        health.beginDraining();
        const report = await health.readiness();
        expect(report.ready).toBe(false);
        expect(report.draining).toBe(true);
    });
});
