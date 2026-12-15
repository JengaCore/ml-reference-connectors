import {
    IHTTPClient,
    ILogger,
    Party,
    TPayeeExtensionListEntry,
    TQuoteRequest,
    TQuoteResponse,
    TtransferPatchNotificationRequest,
    TtransferRequest,
    TtransferResponse,
} from '../interfaces';
import { components } from '@mojaloop/api-snippets/lib/sdk-scheme-adapter/v2_1_0/outbound/openapi';
import { TtransferErrorResponse } from '../SDKClient';

export enum IdType {
    MSISDN = 'MSISDN',
    IBAN = 'IBAN',
    ACCOUNT_NO = 'ACCOUNT_NO',
    EMAIL = 'EMAIL',
    PERSONAL_ID = 'PERSONAL_ID',
    BUSINESS = 'BUSINESS',
    DEVICE = 'DEVICE',
    ACCOUNT_ID = 'ACCOUNT_ID',
    ALIAS = 'ALIAS',
}

export type TCBSClientFactoryDeps<C> = {
    cbsConfig: TCBSConfig<C>;
    httpClient: IHTTPClient;
    logger: ILogger;
};

export type TCBSConfig<C> = {
    FSP_ID: string;
    LEI: string;
    CURRENCY: components['schemas']['Currency'];
    SUPPORTED_ID_TYPE: components['schemas']['PartyIdType'];
    config: C;
    CURRENCY_MODE?: "multiple" | "single";
    /**
     * Rejects a quote or reserve request whose extensionLists are incomplete.
     * Absent or false, the shortfall is logged and the request proceeds, which
     * is the behaviour this library shipped with.
     */
    ENFORCE_EXTENSION_LISTS?: boolean;
};

/**
 * The payer as the DFSP-facing specification describes it.
 *
 * Optionality here mirrors the specification exactly. Fields the specification
 * permits absent are optional in the type, so the compiler can no longer be told
 * a value is present that the validator admits missing.
 */
export type TCbsPayer = {
    name: string;
    payerId: string;
    firstName?: string;
    middleName?: string;
    lastName?: string;
    DateAndPlaceOfBirth?: {
        BirthDt: string;
        PrvcOfBirth?: string;
        CityOfBirth: string;
        CtryOfBirth: string;
    };
};

export type TCbsSendMoneyRequest = {
    homeTransactionId?: string;
    subId?: string;
    payeeId: string;
    payeeIdType: components['schemas']['PartyIdType'];
    sendAmount: string;
    sendCurrency: components['schemas']['Currency'];
    receiveCurrency?: components['schemas']['Currency'];
    purposeCode?: string;
    transactionType: components['schemas']['transferTransactionType'];
    payer: TCbsPayer;
};

export type TCbsMerchantPaymentRequest = {
    homeTransactionId?: string;
    subId?: string;
    payeeId: string;
    payeeIdType: components['schemas']['PartyIdType'];
    sendCurrency: components['schemas']['Currency'];
    receiveAmount: string;
    receiveCurrency: components['schemas']['Currency'];
    purposeCode?: string;
    transactionType: components['schemas']['transferTransactionType'];
    payer: TCbsPayer;
};

export type TCbsSendMoneyResponse = {
    payeeDetails: {
        idType: string;
        idValue: string;
        fspId: string;
        fspLEI: string;
        name: string;
    };
    sendAmount: string;
    sendCurrency: string;
    receiveAmount: string;
    receiveCurrency: string;
    targetFees: string;
    sourceFees: string;
    transactionId: string;
    homeTransactionId: string;
};

export type TMerchantPaymentResponse = TCbsSendMoneyResponse;

export type TCBSUpdateSendMoneyRequest = {
    acceptQuote: boolean;
    homeTransactionId: string;
};

export type TCBSUpdateSendMoneyResponse = {
    transferId: string;
};

export type TGetKycArgs = {
    accountId: string;
    subId?: string;
};

export interface ICbsClient {
    logger: ILogger;
    /**
     * Optional readiness probe. Implement it to have the core connector report
     * the core banking system's reachability on GET /ready.
     */
    healthCheck?(): Promise<boolean>;
    getAccountInfo(deps: TGetKycArgs): Promise<Party>;
    getAccountDiscoveryExtensionLists(): TPayeeExtensionListEntry[];
    getQuote(quoteRequest: TQuoteRequest): Promise<TQuoteResponse>;
    reserveFunds(transfer: TtransferRequest): Promise<TtransferResponse>;
    unreserveFunds(transferUpdate: TtransferPatchNotificationRequest): Promise<void>;
    commitReservedFunds(transferUpdate: TtransferPatchNotificationRequest): Promise<void>;
    handleRefund(
        updateSendMoneyDeps: TCBSUpdateSendMoneyRequest,
        transferId: string,
        transferRes: TtransferErrorResponse,
    ): Promise<void>;
}
