import {
    parseMerchantPaymentRequest,
    parseSendMoneyRequest,
    parseUpdateSendMoneyRequest,
} from "../../src/domain/CBSClient";

const sendMoneyBody = () => ({
    homeTransactionId: "HTX1",
    payeeId: "16135551212",
    payeeIdType: "MSISDN",
    sendAmount: "150.00",
    sendCurrency: "UGX",
    receiveCurrency: "KES",
    purposeCode: "MP2P",
    transactionType: "TRANSFER",
    payer: { name: "John Doe", payerId: "9876543210" },
});

describe("M-12 — payloads are parsed, not asserted", () => {
    describe("send money", () => {
        test("parses a well-formed body", () => {
            const parsed = parseSendMoneyRequest(sendMoneyBody());
            expect(parsed.sendAmount).toEqual("150.00");
            expect(parsed.payer.name).toEqual("John Doe");
            expect(parsed.payer.DateAndPlaceOfBirth).toBeUndefined();
        });

        test("accepts an absent receiveCurrency, as the specification does", () => {
            const body = sendMoneyBody();
            delete (body as { receiveCurrency?: string }).receiveCurrency;
            expect(parseSendMoneyRequest(body).receiveCurrency).toBeUndefined();
        });

        test.each([
            ["a missing payeeId", { payeeId: undefined }],
            ["a non-string payeeId", { payeeId: 42 }],
            ["a missing payer", { payer: undefined }],
            ["a missing payer name", { payer: { payerId: "1" } }],
            ["a malformed amount", { sendAmount: "1e309" }],
            ["a negative amount", { sendAmount: "-1" }],
            ["a missing amount", { sendAmount: undefined }],
        ])("rejects %s", (_label, override) => {
            expect(() => parseSendMoneyRequest({ ...sendMoneyBody(), ...override })).toThrow();
        });

        test("rejects a non-object body", () => {
            expect(() => parseSendMoneyRequest("not json")).toThrow();
            expect(() => parseSendMoneyRequest(null)).toThrow();
            expect(() => parseSendMoneyRequest([])).toThrow();
        });

        test("carries structured name parts through", () => {
            const body = { ...sendMoneyBody(), payer: { name: "John Doe", payerId: "1", firstName: "John", lastName: "Doe" } };
            const parsed = parseSendMoneyRequest(body);
            expect(parsed.payer.firstName).toEqual("John");
            expect(parsed.payer.lastName).toEqual("Doe");
        });

        test("requires the mandatory birth fields when the block is present", () => {
            const body = {
                ...sendMoneyBody(),
                payer: {
                    name: "John Doe",
                    payerId: "1",
                    DateAndPlaceOfBirth: { BirthDt: "20-09-2001", CityOfBirth: "Kampala" },
                },
            };
            expect(() => parseSendMoneyRequest(body)).toThrow(/CtryOfBirth/);
        });
    });

    describe("merchant payment", () => {
        test("parses a well-formed body", () => {
            const body = { ...sendMoneyBody(), receiveAmount: "150.00" };
            delete (body as { sendAmount?: string }).sendAmount;
            expect(parseMerchantPaymentRequest(body).receiveAmount).toEqual("150.00");
        });

        test("requires receiveCurrency", () => {
            const body = { ...sendMoneyBody(), receiveAmount: "150.00" };
            delete (body as { receiveCurrency?: string }).receiveCurrency;
            expect(() => parseMerchantPaymentRequest(body)).toThrow(/receiveCurrency/);
        });
    });

    describe("confirmation", () => {
        test("parses a well-formed body", () => {
            expect(parseUpdateSendMoneyRequest({ acceptQuote: true, homeTransactionId: "HTX1" })).toEqual({
                acceptQuote: true,
                homeTransactionId: "HTX1",
            });
        });

        test.each([
            [{ acceptQuote: "true", homeTransactionId: "HTX1" }],
            [{ acceptQuote: true }],
            [{ homeTransactionId: "HTX1" }],
        ])("rejects %p", (body) => {
            expect(() => parseUpdateSendMoneyRequest(body)).toThrow();
        });
    });
});
