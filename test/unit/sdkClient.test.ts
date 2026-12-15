import { AxiosError, AxiosRequestHeaders } from "axios";
import { AxiosClientFactory, IHTTPClient, ISDKClient, logger, SDKClientError, SDKClientFactory } from "../../src";
import { SDKClient } from "../../src/domain/SDKClient/SDKClient";
import { getSDKOutboundTransferRequestDTO, sdkInitiateTransferResponseDto } from "../fixtures";

const httpClient: IHTTPClient = AxiosClientFactory.createAxiosClientInstance();
const sdkClient: ISDKClient = SDKClientFactory.getSDKClientInstance(
    logger,
    httpClient,
    "http://localhost:14040",
    1,  // waitTime: keep the tests quick
    2,  // retries
);

const gatewayTimeout = () =>
    new AxiosError('Gateway Timeout', undefined, undefined, undefined, {
        status: 504,
        statusText: 'Gateway timeout',
        headers: {},
        config: {
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
            } as unknown as AxiosRequestHeaders,
        },
        data: 'Gateway TimeOut',
    });

const socketTimeout = () => {
    const error = new AxiosError('timeout of 5000ms exceeded');
    error.code = 'ECONNABORTED';
    return error;
};

const badRequest = () =>
    new AxiosError('Bad Request', undefined, undefined, undefined, {
        status: 400,
        statusText: 'Bad Request',
        headers: {},
        config: { headers: {} as unknown as AxiosRequestHeaders },
        data: { statusCode: '3100' },
    });

jest.setTimeout(30000);

describe("SDK Client Tests", () => {
    test("test successful transfer initiation", async () => {
        httpClient.send = jest.fn().mockResolvedValueOnce(
            sdkInitiateTransferResponseDto("90030343", "WAITING_FOR_QUOTE_ACCEPTANCE")
        );
        const res = await sdkClient.initiateTransfer(getSDKOutboundTransferRequestDTO());
        expect(res.data.transferId).toBeDefined();
        expect(res.data.currentState).toEqual("WAITING_FOR_QUOTE_ACCEPTANCE");
    });

    test("a 202 Accepted is a success, not a transfer failure", async () => {
        httpClient.send = jest.fn().mockResolvedValueOnce({
            ...sdkInitiateTransferResponseDto("90030343", "WAITING_FOR_QUOTE_ACCEPTANCE"),
            statusCode: 202,
        });
        const res = await sdkClient.initiateTransfer(getSDKOutboundTransferRequestDTO());
        expect(res.statusCode).toEqual(202);
    });

    test("test successful transfer update", async () => {
        httpClient.send = jest.fn().mockResolvedValueOnce(
            sdkInitiateTransferResponseDto("90030343", "COMPLETED")
        );
        const res = await sdkClient.updateTransfer({ acceptQuote: true }, crypto.randomUUID());
        expect(res.data.transferId).toBeDefined();
        expect(res.data.currentState).toEqual("COMPLETED");
    });

    describe("retry classification", () => {
        const client = new SDKClient({
            logger,
            httpClient,
            schemeAdapterUrl: "http://localhost:14040",
            waitTime: 1,
        });

        test("a 504 on an idempotent method is retryable", () => {
            expect(client.shouldRetry(gatewayTimeout(), 'PUT').retry).toBe(true);
        });

        test("a socket timeout on an idempotent method is retryable", () => {
            expect(client.shouldRetry(socketTimeout(), 'PUT').retry).toBe(true);
        });

        test("a 400 is terminal", () => {
            expect(client.shouldRetry(badRequest(), 'PUT').retry).toBe(false);
        });

        test("POST is never retried without an idempotency key", () => {
            const decision = client.shouldRetry(gatewayTimeout(), 'POST');
            expect(decision.retry).toBe(false);
            expect(decision.reason).toContain('idempotency key');
        });

        test("POST is retried once the operator opts in", () => {
            const opted = new SDKClient({
                logger,
                httpClient,
                schemeAdapterUrl: "http://localhost:14040",
                waitTime: 1,
                retryUnsafeMethods: true,
            });
            expect(opted.shouldRetry(gatewayTimeout(), 'POST').retry).toBe(true);
        });
    });

    test("a retryable failure on PUT is retried, then reported", async () => {
        const send = jest.fn().mockImplementation(() => { throw gatewayTimeout(); });
        httpClient.send = send;
        await expect(sdkClient.updateTransfer({ acceptQuote: true }, crypto.randomUUID()))
            .rejects.toBeInstanceOf(SDKClientError);
        // One initial attempt plus two retries.
        expect(send).toHaveBeenCalledTimes(3);
    });

    test("a retryable failure on PUT succeeds on a later attempt", async () => {
        const send = jest.fn()
            .mockImplementationOnce(() => { throw gatewayTimeout(); })
            .mockResolvedValueOnce(sdkInitiateTransferResponseDto("90030343", "COMPLETED"));
        httpClient.send = send;
        const res = await sdkClient.updateTransfer({ acceptQuote: true }, crypto.randomUUID());
        expect(res.data.currentState).toEqual("COMPLETED");
        expect(send).toHaveBeenCalledTimes(2);
    });

    test("a terminal failure on POST is not retried", async () => {
        const send = jest.fn().mockImplementation(() => { throw badRequest(); });
        httpClient.send = send;
        await expect(sdkClient.initiateTransfer(getSDKOutboundTransferRequestDTO())).rejects.toThrow();
        expect(send).toHaveBeenCalledTimes(1);
    });

    test("the success path pays no back-off", async () => {
        httpClient.send = jest.fn().mockResolvedValueOnce(
            sdkInitiateTransferResponseDto("90030343", "COMPLETED")
        );
        const startedAt = Date.now();
        await sdkClient.initiateTransfer(getSDKOutboundTransferRequestDTO());
        expect(Date.now() - startedAt).toBeLessThan(500);
    });

    test("a response carrying an unrecognised amountType is rejected", async () => {
        const body = sdkInitiateTransferResponseDto("90030343", "COMPLETED");
        httpClient.send = jest.fn().mockResolvedValueOnce({
            ...body,
            data: { ...body.data, amountType: 'SEND_AND_RECEIVE' },
        });
        await expect(sdkClient.initiateTransfer(getSDKOutboundTransferRequestDTO()))
            .rejects.toThrow(/unrecognised amountType/);
    });

    test("a response carrying a malformed amount is rejected", async () => {
        const body = sdkInitiateTransferResponseDto("90030343", "COMPLETED");
        httpClient.send = jest.fn().mockResolvedValueOnce({
            ...body,
            data: { ...body.data, amount: '1e309' },
        });
        await expect(sdkClient.initiateTransfer(getSDKOutboundTransferRequestDTO()))
            .rejects.toThrow(/not a well-formed amount/);
    });
});
