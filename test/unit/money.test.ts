import { amountsEqual, Money, MoneyError, normaliseAmount, sumAmounts, MOJALOOP_MONEY_PATTERN } from "../../src/domain/money";

describe("Money", () => {
    describe("the cases IEEE-754 rejected", () => {
        // Each of these was rejected by the float comparison the audit records.
        test.each([
            ["100.10", "100.20", "0.10"],
            ["0.30", "0.70", "0.40"],
            ["1.005", "2.015", "1.01"],
            ["10.35", "10.45", "0.10"],
        ])("amount %s equals transferAmount %s minus commission %s", (amount, transferAmount, commission) => {
            expect(
                Money.parse(amount).equals(Money.parse(transferAmount).subtract(Money.parse(commission))),
            ).toBe(true);
        });

        test("the float comparison would have failed three of those four", () => {
            const failures = [
                ["100.10", "100.20", "0.10"],
                ["0.30", "0.70", "0.40"],
                ["1.005", "2.015", "1.01"],
            ].filter(([a, t, c]) => parseFloat(a) !== parseFloat(t) - parseFloat(c));
            expect(failures).toHaveLength(3);
        });
    });

    describe("precision beyond Number.MAX_SAFE_INTEGER", () => {
        test("distinguishes amounts a float conflates", () => {
            expect(parseFloat("10000000000000001")).toEqual(parseFloat("10000000000000000"));
            expect(Money.parse("10000000000000001").equals(Money.parse("10000000000000000"))).toBe(false);
        });

        test("the full eighteen integer digits round-trip", () => {
            expect(Money.parse("999999999999999999").toString()).toEqual("999999999999999999");
        });
    });

    describe("grammar", () => {
        test.each(["-500", "1e309", "NaN", "100abc", " 100", "0x10", "", "1.00005", "+1"])(
            "rejects %s",
            (raw) => {
                expect(() => Money.parse(raw)).toThrow(MoneyError);
                expect(Money.isValid(raw)).toBe(false);
            },
        );

        test("rejects a non-string", () => {
            expect(() => Money.parse(100 as unknown)).toThrow(MoneyError);
        });

        test.each(["0", "150", "150.00", "150.5", "0.0001", "1.0000"])("accepts %s", (raw) => {
            expect(Money.isValid(raw)).toBe(true);
        });
    });

    describe("normalisation", () => {
        test.each([
            ["150.00", "150"],
            ["150.50", "150.5"],
            ["0.0100", "0.01"],
            ["0", "0"],
            ["1.0000", "1"],
        ])("normalises %s to %s", (raw, expected) => {
            expect(normaliseAmount(raw)).toEqual(expected);
        });

        test("every normalised amount matches the Mojaloop money grammar", () => {
            const samples = ["0", "1", "150.00", "99.999", "0.0001", "999999999999999999", "123456789.1234"];
            for (const sample of samples) {
                expect(MOJALOOP_MONEY_PATTERN.test(normaliseAmount(sample))).toBe(true);
            }
        });

        test("property: a generated amount round-trips through parse and render", () => {
            for (let i = 0; i < 200; i += 1) {
                const integer = String(Math.floor(Math.random() * 1e12));
                const fraction = String(Math.floor(Math.random() * 10000)).padStart(4, "0");
                const raw = `${integer}.${fraction}`;
                const normalised = normaliseAmount(raw);
                expect(MOJALOOP_MONEY_PATTERN.test(normalised)).toBe(true);
                expect(Money.parse(normalised).equals(Money.parse(raw))).toBe(true);
            }
        });
    });

    describe("arithmetic", () => {
        test("adds exactly across differing scales", () => {
            expect(Money.parse("0.1").add(Money.parse("0.2")).toString()).toEqual("0.3");
        });

        test("sums charges exactly", () => {
            expect(sumAmounts(["0.1", "0.2", "123.45", undefined])).toEqual("123.75");
        });

        test("treats an absent amount as zero", () => {
            expect(amountsEqual(undefined, "0")).toBe(true);
            expect(amountsEqual(undefined, "0.01")).toBe(false);
        });

        test("renders a negative difference", () => {
            expect(Money.parse("1").subtract(Money.parse("2")).toString()).toEqual("-1");
            expect(Money.parse("1").subtract(Money.parse("2")).isNegative()).toBe(true);
        });
    });
});
