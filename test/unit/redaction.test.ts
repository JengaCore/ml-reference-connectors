import { redact, REDACTED } from "../../src/infra/redact";
import { resolveLogLevel, DEFAULT_LOG_LEVEL } from "../../src/infra/logger";

describe("Logging hygiene", () => {
    describe("log level", () => {
        test("defaults to info, never debug", () => {
            expect(resolveLogLevel(undefined)).toEqual(DEFAULT_LOG_LEVEL);
            expect(resolveLogLevel("")).toEqual("info");
            expect(resolveLogLevel("nonsense")).toEqual("info");
        });

        test("honours a valid LOG_LEVEL", () => {
            expect(resolveLogLevel("debug")).toEqual("debug");
            expect(resolveLogLevel(" WARN ")).toEqual("warn");
        });
    });

    describe("redaction", () => {
        test("masks the party details an outbound transfer carries", () => {
            const out = redact({
                transferId: "abc",
                payer: { name: "John Doe", payerId: "9876543210" },
                amount: "100.00",
            }) as Record<string, unknown>;
            expect(out.payer).toEqual(REDACTED);
            expect(out.transferId).toEqual("abc");
            expect(out.amount).toEqual("100.00");
        });

        test("masks the date and place of birth the extension list carries", () => {
            const out = redact({
                extension: {
                    BirthDt: "20-09-2001",
                    CityOfBirth: "Lilongwe",
                    CtryOfBirth: "Malawi",
                    key: "CdtTrfTxInf.Purp.Cd",
                },
            }) as Record<string, Record<string, unknown>>;
            expect(out.extension.BirthDt).toEqual(REDACTED);
            expect(out.extension.CityOfBirth).toEqual(REDACTED);
            expect(out.extension.CtryOfBirth).toEqual(REDACTED);
            expect(out.extension.key).toEqual("CdtTrfTxInf.Purp.Cd");
        });

        test("masks credentials regardless of case", () => {
            const out = redact({ Authorization: "Bearer x", API_KEY: "y" }) as Record<string, unknown>;
            expect(out.Authorization).toEqual(REDACTED);
            expect(out.API_KEY).toEqual(REDACTED);
        });

        test("bounds depth, breadth and string length", () => {
            const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
            expect(JSON.stringify(redact(deep))).toContain("[Truncated]");

            const wide = redact(new Array(50).fill("x")) as unknown[];
            expect(wide).toHaveLength(21);

            const long = redact("y".repeat(1000)) as string;
            expect(long.endsWith("[truncated]")).toBe(true);
        });

        test("survives a cycle", () => {
            const cyclic: Record<string, unknown> = { id: "1" };
            cyclic.self = cyclic;
            expect((redact(cyclic) as Record<string, unknown>).self).toEqual("[Circular]");
        });

        test("reduces an Error to name and message", () => {
            expect(redact(new TypeError("boom"))).toEqual({ name: "TypeError", message: "boom" });
        });
    });
});
