import { AxiosError, AxiosRequestHeaders } from "axios";
import { DFSPCoreConnectorAggregate, ICbsClient, ISDKClient, logger, TCbsSendMoneyRequest, TCBSConfig } from "../../src";
import { AxiosClientFactory } from "../../src/infra";
import { MockCBSClient } from "../mocks";
import { dfspConfig, reserveTransferDTO, sdkInitiateTransferResponseDto, sendMoneyReqDTO } from "../fixtures";

type TBlueBankConfig = {
    BLUE_BANK_URL: string;
    BLUE_BANK_CLIENT_ID: string;
    BLUE_BANK_CLIENT_SECRET: string;
};

const cbsConfig = dfspConfig.cbs as TCBSConfig<TBlueBankConfig>;

const sdkClientStub = (): jest.Mocked<ISDKClient> => ({
    initiateTransfer: jest.fn(),
    updateTransfer: jest.fn(),
    getTransfers: jest.fn(),
    postAccounts: jest.fn(),
    deleteAccounts: jest.fn(),
});

const build = (
    sdkClient: ISDKClient,
    cbsClient: ICbsClient = new MockCBSClient<TBlueBankConfig>(cbsConfig, AxiosClientFactory.createAxiosClientInstance(), logger),
    config: TCBSConfig<TBlueBankConfig> = cbsConfig,
) => new DFSPCoreConnectorAggregate<TBlueBankConfig>(sdkClient, cbsClient, config, logger);

describe("DFSP aggregate remediation", () => {
    describe("C-2 — decimal money", () => {
        test.each([
            ["100.10", "100.20", "0.10", "100.10"],
            ["0.30", "0.70", "0.40", "0.30"],
            ["1.005", "2.015", "1.01", "1.005"],
        ])(
            "accepts a valid SEND quote with amount %s, which the float comparison rejected",
            async (amount, transferAmount, commission, receive) => {
                const transfer = reserveTransferDTO(amount);
                transfer.quote.transferAmount = transferAmount;
                transfer.quote.payeeFspCommissionAmount = commission;
                transfer.quote.payeeFspFeeAmount = "0";
                transfer.quote.payeeReceiveAmount = transferAmount;
                void receive;
                await expect(build(sdkClientStub()).receiveAndReserveTransfer(transfer)).resolves.toBeDefined();
            },
        );

        test("still rejects a genuinely wrong quote", async () => {
            const transfer = reserveTransferDTO("100.10");
            transfer.quote.transferAmount = "100.20";
            transfer.quote.payeeFspCommissionAmount = "0.20";
            transfer.quote.payeeFspFeeAmount = "0";
            transfer.quote.payeeReceiveAmount = "100.20";
            await expect(build(sdkClientStub()).receiveAndReserveTransfer(transfer)).rejects.toThrow();
        });

        test("rejects a malformed amount rather than truncating it", async () => {
            const transfer = reserveTransferDTO("100abc");
            await expect(build(sdkClientStub()).receiveAndReserveTransfer(transfer)).rejects.toThrow();
        });
    });

    describe("C-3 — unrecognised amountType", () => {
        test("the inbound validator rejects rather than passes vacuously", async () => {
            const transfer = reserveTransferDTO("103");
            (transfer as unknown as { amountType: string }).amountType = "SEND_AND_RECEIVE";
            await expect(build(sdkClientStub()).receiveAndReserveTransfer(transfer))
                .rejects.toThrow(/Unsupported amountType/);
        });

        test("the returned-quote validator rejects an unrecognised discriminant", async () => {
            const sdkClient = sdkClientStub();
            const response = sdkInitiateTransferResponseDto("90030343", "WAITING_FOR_QUOTE_ACCEPTANCE");
            sdkClient.initiateTransfer.mockResolvedValue(response);
            const continuation = sdkInitiateTransferResponseDto("90030343", "COMPLETED");
            (continuation.data as unknown as { amountType: string }).amountType = "SEND_AND_RECEIVE";
            sdkClient.updateTransfer.mockResolvedValue(continuation);

            await expect(build(sdkClient).sendMoney(sendMoneyReqDTO(), "SEND"))
                .rejects.toThrow(/amountType/);
            // Crucially, acceptance was never posted against an unverified quote.
            expect(sdkClient.updateTransfer).toHaveBeenCalledTimes(1);
        });
    });

    describe("M-6 — the extension list", () => {
        const extensionsOf = async (request: TCbsSendMoneyRequest) => {
            const sdkClient = sdkClientStub();
            sdkClient.initiateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto("90030343", "WAITING_FOR_CONVERSION_ACCEPTANCE"),
            );
            sdkClient.updateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto("90030343", "COMPLETED"),
            );
            await build(sdkClient).sendMoney(request, "SEND").catch(() => undefined);
            const sent = sdkClient.initiateTransfer.mock.calls[0][0];
            return (sent.quoteRequestExtensions ?? []) as { key: string; value: string }[];
        };

        test("emits the debtor name and purpose code when the birth details are absent", async () => {
            const request = sendMoneyReqDTO();
            delete (request.payer as { DateAndPlaceOfBirth?: unknown }).DateAndPlaceOfBirth;
            const keys = (await extensionsOf(request)).map((e) => e.key);
            expect(keys).toContain("CdtTrfTxInf.Dbtr.Nm");
            expect(keys).toContain("CdtTrfTxInf.Purp.Cd");
        });

        test("emits the full list when the birth details are present", async () => {
            const keys = (await extensionsOf(sendMoneyReqDTO())).map((e) => e.key);
            expect(keys).toHaveLength(6);
            expect(keys).toContain("CdtTrfTxInf.Dbtr.Id.PrvtId.DtAndPlcOfBirth.BirthDt");
            expect(keys).toContain("CdtTrfTxInf.Purp.Cd");
        });

        test("M-8 — does not copy the display name into every name part", async () => {
            const sdkClient = sdkClientStub();
            sdkClient.initiateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto("90030343", "WAITING_FOR_CONVERSION_ACCEPTANCE"),
            );
            sdkClient.updateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto("90030343", "COMPLETED"),
            );
            await build(sdkClient).sendMoney(sendMoneyReqDTO(), "SEND").catch(() => undefined);
            const from = sdkClient.initiateTransfer.mock.calls[0][0].from;
            expect(from.displayName).toEqual("John Doe");
            expect(from.firstName).toBeUndefined();
            expect(from.middleName).toBeUndefined();
            expect(from.lastName).toBeUndefined();
        });

        test("M-8 — forwards structured parts when the caller supplies them", async () => {
            const sdkClient = sdkClientStub();
            sdkClient.initiateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto("90030343", "WAITING_FOR_CONVERSION_ACCEPTANCE"),
            );
            sdkClient.updateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto("90030343", "COMPLETED"),
            );
            const request = sendMoneyReqDTO();
            request.payer.firstName = "John";
            request.payer.lastName = "Doe";
            await build(sdkClient).sendMoney(request, "SEND").catch(() => undefined);
            const from = sdkClient.initiateTransfer.mock.calls[0][0].from;
            expect(from.firstName).toEqual("John");
            expect(from.lastName).toEqual("Doe");
            expect(from.middleName).toBeUndefined();
        });

        test("normalises the outbound amount to the canonical grammar", async () => {
            const sdkClient = sdkClientStub();
            sdkClient.initiateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto("90030343", "WAITING_FOR_CONVERSION_ACCEPTANCE"),
            );
            sdkClient.updateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto("90030343", "COMPLETED"),
            );
            await build(sdkClient).sendMoney(sendMoneyReqDTO(), "SEND").catch(() => undefined);
            expect(sdkClient.initiateTransfer.mock.calls[0][0].amount).toEqual("150");
        });
    });

    describe("M-7 — the extension-list policy", () => {
        test("warns and proceeds by default", async () => {
            // transferAmount 103 less a fee of 3 leaves 100; the quote is sound.
            const transfer = reserveTransferDTO("103");
            await expect(build(sdkClientStub()).receiveAndReserveTransfer(transfer)).resolves.toBeDefined();
        });

        test("rejects when ENFORCE_EXTENSION_LISTS is set", async () => {
            const strict = { ...cbsConfig, ENFORCE_EXTENSION_LISTS: true };
            const cbsClient = new MockCBSClient<TBlueBankConfig>(
                strict,
                AxiosClientFactory.createAxiosClientInstance(),
                logger,
            );
            const transfer = reserveTransferDTO("103");
            await expect(build(sdkClientStub(), cbsClient, strict).receiveAndReserveTransfer(transfer))
                .rejects.toThrow(/extensionList/);
        });
    });

    describe("H-7 — an indeterminate commit", () => {
        const indeterminate = () => {
            const error = new AxiosError("socket hang up");
            error.code = "ECONNRESET";
            return error;
        };

        const determinate = () =>
            new AxiosError("Bad Request", undefined, undefined, undefined, {
                status: 400,
                statusText: "Bad Request",
                headers: {},
                config: { headers: {} as unknown as AxiosRequestHeaders },
                data: { statusCode: "3100" },
            });

        const withRefundSpy = () => {
            const cbsClient = new MockCBSClient<TBlueBankConfig>(
                cbsConfig,
                AxiosClientFactory.createAxiosClientInstance(),
                logger,
            );
            const handleRefund = jest.fn().mockResolvedValue(undefined);
            cbsClient.handleRefund = handleRefund;
            return { cbsClient, handleRefund };
        };

        test("reconciles rather than assuming, and refunds nothing when the switch completed", async () => {
            const sdkClient = sdkClientStub();
            sdkClient.updateTransfer.mockRejectedValue(indeterminate());
            sdkClient.getTransfers.mockResolvedValue({ currentState: "COMPLETED" } as never);
            const { cbsClient, handleRefund } = withRefundSpy();

            await expect(
                build(sdkClient, cbsClient).updateSendMoney(
                    { acceptQuote: true, homeTransactionId: "HTX1" },
                    "transfer-1",
                ),
            ).rejects.toThrow(/completed in the switch/);
            expect(sdkClient.getTransfers).toHaveBeenCalledWith("transfer-1");
            expect(handleRefund).not.toHaveBeenCalled();
        });

        test("refunds when reconciliation shows the switch did not complete", async () => {
            const sdkClient = sdkClientStub();
            sdkClient.updateTransfer.mockRejectedValue(indeterminate());
            sdkClient.getTransfers.mockResolvedValue({ currentState: "ERROR_OCCURRED" } as never);
            const { cbsClient, handleRefund } = withRefundSpy();

            await expect(
                build(sdkClient, cbsClient).updateSendMoney(
                    { acceptQuote: true, homeTransactionId: "HTX1" },
                    "transfer-2",
                ),
            ).rejects.toThrow(/refund was triggered/);
            expect(handleRefund).toHaveBeenCalledTimes(1);
        });

        test("says so plainly when reconciliation itself fails", async () => {
            const sdkClient = sdkClientStub();
            sdkClient.updateTransfer.mockRejectedValue(indeterminate());
            sdkClient.getTransfers.mockRejectedValue(new Error("unreachable"));
            const { cbsClient, handleRefund } = withRefundSpy();

            await expect(
                build(sdkClient, cbsClient).updateSendMoney(
                    { acceptQuote: true, homeTransactionId: "HTX1" },
                    "transfer-3",
                ),
            ).rejects.toThrow(/could not be reconciled/);
            expect(handleRefund).not.toHaveBeenCalled();
        });

        test("refunds directly on a determinate rejection", async () => {
            const sdkClient = sdkClientStub();
            sdkClient.updateTransfer.mockRejectedValue(determinate());
            const { cbsClient, handleRefund } = withRefundSpy();

            await expect(
                build(sdkClient, cbsClient).updateSendMoney(
                    { acceptQuote: true, homeTransactionId: "HTX1" },
                    "transfer-4",
                ),
            ).rejects.toThrow(/switch rejected the transfer/);
            expect(handleRefund).toHaveBeenCalledTimes(1);
            expect(sdkClient.getTransfers).not.toHaveBeenCalled();
        });
    });

    describe("M-13 — no placeholder monetary strings", () => {
        test("fails rather than returning 'No payee receive amount'", async () => {
            const sdkClient = sdkClientStub();
            const response = sdkInitiateTransferResponseDto("90030343", "WAITING_FOR_CONVERSION_ACCEPTANCE");
            sdkClient.initiateTransfer.mockResolvedValue(response);
            const continuation = sdkInitiateTransferResponseDto("90030343", "COMPLETED");
            delete continuation.data.quoteResponse!.body.payeeReceiveAmount;
            sdkClient.updateTransfer.mockResolvedValue(continuation);

            await expect(build(sdkClient).sendMoney(sendMoneyReqDTO(), "SEND")).rejects.toThrow();
        });
    });
});
