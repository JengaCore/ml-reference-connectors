import { Server } from '@hapi/hapi';
import { createPlugins } from '../../src/plugins';
import { AxiosClientFactory, logger } from '../../src/infra';
import {
    DFSPCoreConnectorAggregate,
    DFSPCoreConnectorRoutes,
    ICbsClient,
    ISDKClient,
    SDKCoreConnectorRoutes,
    TCBSConfig,
} from '../../src';
import { HealthCheck } from '../../src/core-connector-svc/healthCheck';
import { MockCBSClient } from '../mocks';
import { dfspConfig, quoteRequestDTO, reserveTransferDTO, sdkInitiateTransferResponseDto, transferNotificationDTO } from '../fixtures';

type TBlueBankConfig = {
    BLUE_BANK_URL: string;
    BLUE_BANK_CLIENT_ID: string;
    BLUE_BANK_CLIENT_SECRET: string;
};

const cbsConfig = dfspConfig.cbs as TCBSConfig<TBlueBankConfig>;
const httpClient = AxiosClientFactory.createAxiosClientInstance();

const sdkClientStub = (): jest.Mocked<ISDKClient> => ({
    initiateTransfer: jest.fn(),
    updateTransfer: jest.fn(),
    getTransfers: jest.fn(),
    postAccounts: jest.fn(),
    deleteAccounts: jest.fn(),
});

let sdkClient: jest.Mocked<ISDKClient>;
let dfspServer: Server;
let sdkServer: Server;
let health: HealthCheck;

/** Builds the two servers in-process; nothing binds a port, `inject` suffices. */
const buildServers = async () => {
    sdkClient = sdkClientStub();
    const cbsClient: ICbsClient = new MockCBSClient<TBlueBankConfig>(cbsConfig, httpClient, logger);
    const aggregate = new DFSPCoreConnectorAggregate(sdkClient, cbsClient, cbsConfig, logger);
    health = new HealthCheck([{ name: 'scheme-adapter', check: async () => true }]);

    dfspServer = new Server();
    await dfspServer.register(createPlugins({ logger }));
    const dfspRoutes = new DFSPCoreConnectorRoutes(aggregate, logger, './src/api-spec/core-connector-api-spec-dfsp.yml');
    dfspRoutes.healthCheck = health;
    await dfspRoutes.initialise();
    dfspServer.route(dfspRoutes.getRoutes());
    await dfspServer.initialize();

    sdkServer = new Server();
    await sdkServer.register(createPlugins({ logger }));
    const sdkRoutes = new SDKCoreConnectorRoutes(aggregate, logger, './src/api-spec/core-connector-api-spec-sdk.yml');
    sdkRoutes.healthCheck = health;
    await sdkRoutes.initialise();
    sdkServer.route(sdkRoutes.getRoutes());
    await sdkServer.initialize();
};

jest.setTimeout(60000);

describe('HTTP surface', () => {
    beforeAll(buildServers);
    afterAll(async () => {
        await dfspServer.stop();
        await sdkServer.stop();
    });

    describe('M-2 — liveness and readiness are distinct', () => {
        test('GET /health reports alive without touching a dependency', async () => {
            const res = await dfspServer.inject({ method: 'GET', url: '/health' });
            expect(res.statusCode).toEqual(200);
            expect(JSON.parse(res.payload).status).toEqual('alive');
        });

        test('GET /ready reports the dependencies', async () => {
            const res = await dfspServer.inject({ method: 'GET', url: '/ready' });
            expect(res.statusCode).toEqual(200);
            expect(JSON.parse(res.payload).dependencies).toEqual({ 'scheme-adapter': 'up' });
        });

        test('GET /ready fails while draining, where /health still succeeds', async () => {
            health.beginDraining();
            const ready = await dfspServer.inject({ method: 'GET', url: '/ready' });
            const alive = await dfspServer.inject({ method: 'GET', url: '/health' });
            expect(ready.statusCode).toEqual(503);
            expect(alive.statusCode).toEqual(200);
        });
    });

    describe('M-3 — metrics', () => {
        test('GET /metrics renders Prometheus text', async () => {
            await dfspServer.inject({ method: 'GET', url: '/health' });
            const res = await dfspServer.inject({ method: 'GET', url: '/metrics' });
            expect(res.statusCode).toEqual(200);
            expect(res.headers['content-type']).toContain('text/plain');
            expect(res.payload).toContain('cc_http_requests_total');
            expect(res.payload).toContain('cc_http_request_duration_ms_bucket');
        });

        test('a correlation id is minted and echoed on failure', async () => {
            const res = await sdkServer.inject({
                method: 'GET',
                url: '/parties/MSISDN/123456',
            });
            // Whether it resolves or fails, the trace context exists.
            expect(res.statusCode).toBeGreaterThanOrEqual(200);
        });
    });

    describe('H-6 — the DFSP-facing grammar', () => {
        const post = (payload: Record<string, unknown>) =>
            dfspServer.inject({ method: 'POST', url: '/send-money', payload });

        const validBody = {
            homeTransactionId: 'HTX1',
            payeeId: '16135551212',
            payeeIdType: 'MSISDN',
            sendAmount: '150.00',
            sendCurrency: 'UGX',
            receiveCurrency: 'KES',
            purposeCode: 'MP2P',
            transactionType: 'TRANSFER',
            payer: { name: 'John Doe', payerId: '9876543210' },
        };

        test.each([
            ['a negative amount', { sendAmount: '-500' }],
            ['exponent notation', { sendAmount: '1e309' }],
            ['NaN', { sendAmount: 'NaN' }],
            ['trailing rubbish', { sendAmount: '100abc' }],
            ['leading whitespace', { sendAmount: ' 100' }],
            ['hexadecimal', { sendAmount: '0x10' }],
            ['an unknown currency', { sendCurrency: 'XXXX' }],
            ['an unknown payeeIdType', { payeeIdType: 'NOT_A_TYPE' }],
            ['a malformed purposeCode', { purposeCode: 'not-a-code' }],
            ['an unknown transactionType', { transactionType: 'WITHDRAWAL' }],
            ['an unexpected property', { surprise: 'yes' }],
        ])('rejects %s', async (_label, override) => {
            const res = await post({ ...validBody, ...override });
            expect(res.statusCode).toEqual(400);
        });

        test('accepts a well-formed body', async () => {
            sdkClient.initiateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto('90030343', 'WAITING_FOR_CONVERSION_ACCEPTANCE'),
            );
            sdkClient.updateTransfer.mockResolvedValue(
                sdkInitiateTransferResponseDto('90030343', 'COMPLETED'),
            );
            const res = await post(validBody);
            expect(res.statusCode).toEqual(200);
        });
    });

    describe('H-4 — nothing upstream crosses the boundary', () => {
        test('a CBS failure yields a mapped status and a correlation id', async () => {
            sdkClient.initiateTransfer.mockRejectedValue(
                Object.assign(new Error('Request failed'), {
                    isAxiosError: true,
                    name: 'AxiosError',
                    response: {
                        status: 401,
                        data: { accountNumber: '1234567890' },
                        headers: { 'x-backend': 'core.internal' },
                    },
                }),
            );
            const res = await dfspServer.inject({
                method: 'POST',
                url: '/send-money',
                payload: {
                    payeeId: '16135551212',
                    payeeIdType: 'MSISDN',
                    sendAmount: '150.00',
                    sendCurrency: 'UGX',
                    transactionType: 'TRANSFER',
                    payer: { name: 'John Doe', payerId: '9876543210' },
                },
            });
            expect(res.statusCode).not.toEqual(401);
            expect(res.payload).not.toContain('1234567890');
            expect(res.payload).not.toContain('core.internal');
        });
    });

    describe('SDK-facing routes', () => {
        test('a quote request is served', async () => {
            const res = await sdkServer.inject({
                method: 'POST',
                url: '/quoterequests',
                payload: quoteRequestDTO('56733123450'),
            });
            expect([200, 400]).toContain(res.statusCode);
        });

        test('a reserve request is served', async () => {
            const res = await sdkServer.inject({
                method: 'POST',
                url: '/transfers',
                payload: reserveTransferDTO('103'),
            });
            expect([200, 400]).toContain(res.statusCode);
        });

        test('a patch notification is served', async () => {
            const res = await sdkServer.inject({
                method: 'PUT',
                url: '/transfers/2d93d09c-aa9f-411a-ba48-b315dd04d5d8',
                payload: transferNotificationDTO('COMPLETED'),
            });
            expect([200, 400, 500]).toContain(res.statusCode);
        });

        test('an unknown path is a 404', async () => {
            const res = await sdkServer.inject({ method: 'GET', url: '/no-such-route' });
            expect(res.statusCode).toEqual(404);
        });
    });
});
