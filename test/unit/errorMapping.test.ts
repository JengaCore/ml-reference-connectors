import { AxiosError, AxiosRequestHeaders } from "axios";
import { ResponseToolkit } from "@hapi/hapi";
import { clampHttpCode } from "../../src/core-connector-svc/BaseRoutes";
import { BaseRoutes } from "../../src/core-connector-svc/BaseRoutes";
import { AggregateError } from "../../src/domain";

class TestRoutes extends BaseRoutes {
    expose(error: unknown, h: ResponseToolkit) {
        return this.handleError(error, h);
    }
}

const toolkit = () => {
    const captured: { payload?: Record<string, unknown>; code?: number } = {};
    const h = {
        request: { method: "post", path: "/send-money" },
        response: (payload: Record<string, unknown>) => {
            captured.payload = payload;
            return {
                code: (code: number) => {
                    captured.code = code;
                    return captured;
                },
            };
        },
    } as unknown as ResponseToolkit;
    return { h, captured };
};

const cbsFailure = (status: number) =>
    new AxiosError("Request failed", undefined, undefined, undefined, {
        status,
        statusText: "failed",
        headers: { "x-backend-host": "core.internal" },
        config: { headers: {} as unknown as AxiosRequestHeaders },
        data: { accountNumber: "1234567890", stack: "at Bank.debit (/opt/cbs/bank.js:19)" },
    });

describe("Error mapping across the trust boundary", () => {
    const routes = new TestRoutes();

    test("does not relay an upstream body", () => {
        const { h, captured } = toolkit();
        routes.expose(cbsFailure(500), h);
        const serialised = JSON.stringify(captured.payload);
        expect(serialised).not.toContain("1234567890");
        expect(serialised).not.toContain("core.internal");
        expect(serialised).not.toContain("bank.js");
    });

    test("does not relay an upstream status", () => {
        const { h, captured } = toolkit();
        routes.expose(cbsFailure(401), h);
        expect(captured.code).not.toEqual(401);
        expect(captured.code).toEqual(502);
    });

    test("maps a 5xx upstream onto 503", () => {
        const { h, captured } = toolkit();
        routes.expose(cbsFailure(500), h);
        expect(captured.code).toEqual(503);
    });

    test("preserves the connector's own mapped errors", () => {
        const { h, captured } = toolkit();
        routes.expose(AggregateError.unsupportedIdTypeError(), h);
        expect(captured.code).toEqual(400);
        expect(captured.payload?.status).toEqual("3100");
    });

    describe("status clamping", () => {
        test.each([[0], [99], [200], [600], [NaN], ["418"], [undefined]])(
            "clamps %p to 500",
            (code) => {
                expect(clampHttpCode(code)).toEqual(500);
            },
        );

        test.each([[400], [404], [500], [503]])("permits %p", (code) => {
            expect(clampHttpCode(code)).toEqual(code);
        });
    });
});
