import { Server } from '@hapi/hapi';
import { createPlugins } from '../../src/plugins';
import { AxiosClientFactory, logger } from '../../src/infra';
import { FXPCoreConnectorAggregate } from '../../src/domain/fxpCoreConnectorAgg';
import { FXPCoreConnectorRoutes } from '../../src/core-connector-svc/fxpCoreConnectorRoutes';
import { IFXPClient, TFxpConfig } from '../../src/domain/FXPClient';
import { MockFXPClient } from '../mocks';
import { fxpConfig, fxQuotesReqDTO, fxTransferDTO, fxTransferNotificationDTO } from '../fixtures';

type TBlueBankFXPConfig = {
    BLUE_BANK_URL: string;
    BLUE_BANK_CLIENT_ID: string;
    BLUE_BANK_CLIENT_SECRET: string;
};

const config = fxpConfig.fxpConfig as TFxpConfig<TBlueBankFXPConfig>;

let server: Server;
let fxpClient: IFXPClient;

jest.setTimeout(60000);

describe('FXP HTTP surface', () => {
    beforeAll(async () => {
        fxpClient = new MockFXPClient<TBlueBankFXPConfig>(
            AxiosClientFactory.createAxiosClientInstance(),
            logger,
            config,
        );
        const aggregate = new FXPCoreConnectorAggregate(fxpClient, logger, config);
        server = new Server();
        await server.register(createPlugins({ logger }));
        const routes = new FXPCoreConnectorRoutes(aggregate, logger, './src/api-spec/core-connector-api-spec-sdk.yml');
        await routes.initialise();
        server.route(routes.getRoutes());
        await server.initialize();
    });

    afterAll(async () => {
        await server.stop();
    });

    test('an fxQuote is served', async () => {
        const res = await server.inject({ method: 'POST', url: '/fxQuotes', payload: fxQuotesReqDTO() });
        expect(res.statusCode).toEqual(200);
        expect(JSON.parse(res.payload).conversionTerms).toBeDefined();
    });

    test('an fxTransfer confirmation is served', async () => {
        // The shared fixture's `condition` predates the spec's 43-character
        // ILP fulfilment pattern, so it is supplied here.
        const payload = { ...fxTransferDTO(), condition: 'WLctttbu2HvTsa1XWvUoGRcQozHsqeu9Ahl2JW9Bsu8' };
        const res = await server.inject({ method: 'POST', url: '/fxTransfers', payload });
        expect(res.statusCode).toEqual(200);
    });

    test('L-3 — the commit notification answers a bodiless 200 deliberately', async () => {
        const res = await server.inject({
            method: 'PUT',
            url: '/fxTransfers/b51ec534-ee48-4575-b6a9-ead2955b8069',
            payload: fxTransferNotificationDTO(),
        });
        expect(res.statusCode).toEqual(200);
        expect(res.payload).toEqual('');
    });

    test('an fxQuote missing the SEND source amount is rejected', async () => {
        const payload = fxQuotesReqDTO();
        payload.conversionTerms.amountType = 'SEND';
        payload.conversionTerms.sourceAmount.amount = '';
        const res = await server.inject({ method: 'POST', url: '/fxQuotes', payload });
        expect(res.statusCode).toEqual(400);
    });

    test('a malformed fxQuote is rejected by the specification', async () => {
        const res = await server.inject({ method: 'POST', url: '/fxQuotes', payload: { nonsense: true } });
        expect(res.statusCode).toEqual(400);
    });
});
