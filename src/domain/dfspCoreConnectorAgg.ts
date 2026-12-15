/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.


 Contributors
 --------------
 This is the official list (alphabetical ordering) of the Mojaloop project contributors for this file.
 Names of the original copyright holders (individuals or organizations)
 should be listed with a '*' in the first column. People who have
 contributed from an organization can be listed under the organization
 that actually holds the copyright for their contributions (see the
 Gates Foundation organization for an example). Those individuals should have
 their names indented and be marked with a '-'. Email address can be added
 optionally within square brackets <email>.


 - Okello Ivan Elijah <elijahokello90@gmail.com>

 --------------
 ******/

'use strict';

import {
    ICbsClient,
    TCBSConfig,
    TCbsMerchantPaymentRequest,
    TCbsSendMoneyRequest,
    TCbsSendMoneyResponse,
    TCBSUpdateSendMoneyRequest,
    TCBSUpdateSendMoneyResponse,
} from './CBSClient';
import {
    ILogger,
    TQuoteResponse,
    TQuoteRequest,
    TtransferResponse,
    TtransferRequest,
    IDFSPCoreConnectorAggregate,
    TtransferPatchNotificationRequest,
    THttpResponse,
    AggregateError,
    Party,
    TPayerExtensionListEntry,
    TValidationResponse,
} from './interfaces';
import {
    ISDKClient,
    SDKClientError,
    TAccountCreationRequest,
    TAccountCreationResponse,
    TGetTransfersResponse,
    TSDKOutboundTransferRequest,
    TSDKOutboundTransferResponse,
    TtransferContinuationResponse,
    TtransferErrorResponse,
} from './SDKClient';
import { isAxiosLikeError } from './utils';
import { amountsEqual, Money, normaliseAmount, sumAmounts } from './money';

export const aggregateFactory = <D>(
    cbsConfig: TCBSConfig<D>,
    cbsClient: ICbsClient,
    sdkClient: ISDKClient,
    logger: ILogger,
): IDFSPCoreConnectorAggregate<D> => {
    return new DFSPCoreConnectorAggregate<D>(sdkClient, cbsClient, cbsConfig, logger);
};

export class DFSPCoreConnectorAggregate<D> implements IDFSPCoreConnectorAggregate<D> {
    IdType: string;
    logger: ILogger;
    DATE_FORMAT = 'dd MM yy';

    constructor(
        readonly sdkClient: ISDKClient,
        readonly cbsClient: ICbsClient,
        readonly cbsConfig: TCBSConfig<D>,
        logger: ILogger,
    ) {
        this.IdType = this.cbsConfig.SUPPORTED_ID_TYPE;
        this.logger = logger;
    }

    //Payee
    async getParties(id: string, IdType: string, idSubValue?: string): Promise<Party> {
        this.logger.info(`Getting party information for idType ${IdType}`);
        if (!(IdType === this.cbsConfig.SUPPORTED_ID_TYPE)) {
            throw AggregateError.unsupportedIdTypeError();
        }
        return await this.cbsClient.getAccountInfo({ accountId: id, subId: idSubValue });
    }

    async quoteRequest(quoteRequest: TQuoteRequest): Promise<TQuoteResponse> {
        this.logger.info('Calculating quote', { transactionId: quoteRequest.transactionId });
        if (quoteRequest.to.idType !== this.cbsConfig.SUPPORTED_ID_TYPE) {
            throw AggregateError.unsupportedIdTypeError();
        }
        if (quoteRequest.currency !== this.cbsConfig.CURRENCY) {
            throw AggregateError.unsupportedCurrencyError();
        }
        this.enforceExtensionLists(
            this.hasCompleteQuoteExtensionLists(quoteRequest),
            'quote',
            quoteRequest.transactionId,
        );
        return await this.cbsClient.getQuote(quoteRequest);
    }

    /**
     * Applies the extension-list policy. Absent lists are a hard failure when
     * `ENFORCE_EXTENSION_LISTS` is set, and a warning carrying an identifier —
     * never the payload — otherwise.
     */
    private enforceExtensionLists(complete: boolean, stage: string, correlationId?: string): void {
        if (complete) return;
        if (this.cbsConfig.ENFORCE_EXTENSION_LISTS) {
            throw AggregateError.invalidExtensionListsError(
                `Mandatory extensionList entries are absent on the ${stage} request`,
                '3100',
                400,
            );
        }
        this.logger.warn(`Incomplete extensionLists on the ${stage} request`, { correlationId });
    }

    private hasCompleteQuoteExtensionLists(quoteRequest: TQuoteRequest): boolean {
        return !!(
            quoteRequest.to.extensionList &&
            quoteRequest.from.extensionList &&
            quoteRequest.to.extensionList.length > 0 &&
            quoteRequest.from.extensionList.length > 0
        );
    }

    async receiveAndReserveTransfer(transfer: TtransferRequest): Promise<TtransferResponse> {
        this.logger.info('Received transfer request', { transferId: transfer.transferId });
        if (transfer.to.idType != this.IdType) {
            throw AggregateError.unsupportedIdTypeError();
        }
        if (transfer.currency !== this.cbsConfig.CURRENCY) {
            throw AggregateError.unsupportedCurrencyError();
        }
        this.enforceExtensionLists(
            this.hasCompletePayeeTransferExtensionLists(transfer),
            'reserve',
            transfer.transferId,
        );
        const validateQuoteRes = this.validateQuote(transfer);
        if (!validateQuoteRes.result) {
            throw AggregateError.invalidQuoteError(validateQuoteRes.message.toString());
        }
        return await this.cbsClient.reserveFunds(transfer);
    }

    private hasCompletePayeeTransferExtensionLists(transfer: TtransferRequest): boolean {
        return !!(
            transfer.to.extensionList &&
            transfer.from.extensionList &&
            transfer.to.extensionList.length > 0 &&
            transfer.from.extensionList.length > 0
        );
    }

    private validateQuote(transfer: TtransferRequest): TValidationResponse {
        this.logger.info(`Validating quote for transfer ${transfer.transferId}`);
        switch (transfer.amountType) {
            case 'SEND':
                return this.checkSendAmounts(transfer);
            case 'RECEIVE':
                return this.checkReceiveAmounts(transfer);
            default:
                // An unrecognised discriminant is rejected, never waved through.
                throw AggregateError.invalidQuoteError(
                    `Unsupported amountType "${String(transfer.amountType)}" on the inbound transfer`,
                );
        }
    }

    private checkSendAmounts(transfer: TtransferRequest): TValidationResponse {
        this.logger.info('Validating Type Send Quote', { transferId: transfer.transferId });
        let result = true;
        const message: string[] = [];
        const transferAmount = Money.parse(transfer.quote.transferAmount, 'quote.transferAmount');
        const commission = Money.parseOptional(
            transfer.quote.payeeFspCommissionAmount,
            'quote.payeeFspCommissionAmount',
        );
        if (!Money.parse(transfer.amount, 'amount').equals(transferAmount.subtract(commission))) {
            result = false;
            message.push(
                `transfer.amount ${transfer.amount} did not equal transfer.quote.transferAmount ${transfer.quote.transferAmount} minus transfer.quote.payeeFspCommissionAmount ${transfer.quote.payeeFspCommissionAmount} `,
            );
        }

        if (!transfer.quote.payeeReceiveAmount || !transfer.quote.payeeFspFeeAmount) {
            throw AggregateError.notEnoughInformationError(
                'transfer.quote.payeeReceiveAmount or !transfer.quote.payeeFspFeeAmount not defined',
                '5000',
            );
        }

        const fee = Money.parse(transfer.quote.payeeFspFeeAmount, 'quote.payeeFspFeeAmount');
        if (
            !Money.parse(transfer.quote.payeeReceiveAmount, 'quote.payeeReceiveAmount').equals(
                transferAmount.subtract(fee),
            )
        ) {
            result = false;
            message.push(
                `transfer.quote.payeeReceiveAmount ${transfer.quote.payeeReceiveAmount} is equal to transfer.quote.transferAmount ${transfer.quote.transferAmount} minus transfer.quote.payeeFspFeeAmount ${transfer.quote.payeeFspFeeAmount} `,
            );
        }
        return { result, message };
    }

    private checkReceiveAmounts(transfer: TtransferRequest): TValidationResponse {
        this.logger.info('Validating Type Receive Quote', { transferId: transfer.transferId });
        let result = true;
        const message: string[] = [];
        if (!transfer.quote.payeeFspFeeAmount || !transfer.quote.payeeReceiveAmount) {
            throw AggregateError.notEnoughInformationError(
                'transfer.quote.payeeFspFeeAmount or transfer.quote.payeeReceiveAmount not defined',
                '5000',
            );
        }
        const transferAmount = Money.parse(transfer.quote.transferAmount, 'quote.transferAmount');
        const commission = Money.parseOptional(
            transfer.quote.payeeFspCommissionAmount,
            'quote.payeeFspCommissionAmount',
        );
        const fee = Money.parse(transfer.quote.payeeFspFeeAmount, 'quote.payeeFspFeeAmount');
        if (!Money.parse(transfer.amount, 'amount').equals(transferAmount.subtract(commission).add(fee))) {
            result = false;
            message.push(
                `transfer.amount ${transfer.amount} is equal to transfer.quote.transferAmount ${transfer.quote.transferAmount} minus transfer.quote.payeeFspCommissionAmount || 0 ${transfer.quote.payeeFspCommissionAmount} plus transfer.quote.payeeFspFeeAmount ${transfer.quote.payeeFspFeeAmount}`,
            );
        }

        if (!Money.parse(transfer.quote.payeeReceiveAmount, 'quote.payeeReceiveAmount').equals(transferAmount)) {
            result = false;
            message.push(
                `transfer.quote.payeeReceiveAmount ${transfer.quote.payeeReceiveAmount} is equal to transfer.quote.transferAmount ${transfer.quote.transferAmount}`,
            );
        }
        return { result, message };
    }

    async updateAndCommitTransferOnPatchNotification(
        updateTransferPayload: TtransferPatchNotificationRequest,
        transferId: string,
    ): Promise<void> {
        this.logger.info(
            `Committing transfer on patch notification for ${updateTransferPayload.quoteRequest?.body.payee.partyIdInfo.partyIdentifier} and transfer id ${transferId}`,
        );
        if (updateTransferPayload.currentState !== 'COMPLETED') {
            await this.cbsClient.unreserveFunds(updateTransferPayload);
            throw AggregateError.transferNotCompletedError();
        }
        return await this.cbsClient.commitReservedFunds(updateTransferPayload);
    }

    // Payer
    async sendMoney(
        transfer: TCbsSendMoneyRequest | TCbsMerchantPaymentRequest,
        amountType: 'SEND' | 'RECEIVE',
    ): Promise<TCbsSendMoneyResponse> {
        this.logger.info('Received send money request', { homeTransactionId: transfer.homeTransactionId });
        if (this.cbsConfig.CURRENCY_MODE === 'single') {
            if (!!transfer.receiveCurrency && transfer.receiveCurrency !== transfer.sendCurrency) {
                throw AggregateError.unsupportedCurrencyError('Receive Currency and Send Currency are different.');
            }
        }
        const res = await this.sdkClient.initiateTransfer(
            await this.getTSDKOutboundTransferRequest(transfer, amountType),
        );
        this.logger.info(`Handling Send Money in ${this.cbsConfig.CURRENCY_MODE} Currency`);
        if (this.cbsConfig.CURRENCY_MODE === 'multiple' || !this.cbsConfig.CURRENCY_MODE) {
            return this.handleMultiCurrency(res.data, transfer.homeTransactionId);
        } else {
            return this.handleSingleCurrency(res.data, transfer.homeTransactionId);
        }
    }

    async handleSingleCurrency(
        res: TSDKOutboundTransferResponse,
        homeTransactionId?: string,
    ): Promise<TCbsSendMoneyResponse> {
        return this.getTCbsSendMoneyResponse(res, homeTransactionId);
    }

    async handleMultiCurrency(
        res: TSDKOutboundTransferResponse,
        homeTransactionId?: string,
    ): Promise<TCbsSendMoneyResponse> {
        if (res.currentState === 'WAITING_FOR_CONVERSION_ACCEPTANCE') {
            return this.handleSendTransferRes(res, homeTransactionId);
        } else if (res.currentState === 'WAITING_FOR_QUOTE_ACCEPTANCE') {
            return this.handleReceiveTransferRes(res, homeTransactionId);
        } else {
            throw SDKClientError.returnedCurrentStateUnsupported(
                `Returned currentStateUnsupported. ${res.currentState}`,
                { httpCode: 500, mlCode: '2000' },
            );
        }
    }

    private async handleSendTransferRes(
        res: TSDKOutboundTransferResponse,
        homeTransactionId: string | undefined,
    ): Promise<TCbsSendMoneyResponse> {
        /*
            check fxQuote
            respond to conversion terms
            receive response from sdk
            check return quote
            return normalQuote in required format for customer to review 
        */
        let acceptRes: THttpResponse<TtransferContinuationResponse>;
        if (!res.transferId) {
            throw AggregateError.transferIdNotDefinedError('Transfer Id not defined in transfer response', '4000', 500);
        }
        const validateFxRes = this.validateConversionTerms(res);
        if (!validateFxRes.result) {
            acceptRes = await this.sdkClient.updateTransfer(
                {
                    acceptConversion: false,
                },
                res.transferId,
            );
            throw AggregateError.invalidConversionQuoteError(validateFxRes.message.toString(), '4000', 500);
        }
        acceptRes = await this.sdkClient.updateTransfer(
            {
                acceptConversion: true,
            },
            res.transferId,
        );
        const validateQuoteRes = this.validateReturnedQuote(acceptRes.data);
        if (!validateQuoteRes.result) {
            throw AggregateError.invalidReturnedQuoteError(validateQuoteRes.message.toString());
        }
        return this.getTCbsSendMoneyResponse(acceptRes.data, homeTransactionId);
    }

    private async handleReceiveTransferRes(
        res: TSDKOutboundTransferResponse,
        homeTransactionId: string | undefined,
    ): Promise<TCbsSendMoneyResponse> {
        /*
            check returned normalQuote
            respond to quote 
            receive response from sdk
            check fxQuote
            return returned quote in format specified for customer to review 
        */
        let acceptRes: THttpResponse<TtransferContinuationResponse>;
        if (!res.transferId) {
            throw AggregateError.transferIdNotDefinedError('Transfer Id not defined in transfer response', '4000', 500);
        }
        const validateQuoteRes = this.validateReturnedQuote(res);
        if (!validateQuoteRes.result) {
            acceptRes = await this.sdkClient.updateTransfer(
                {
                    acceptQuote: false,
                },
                res.transferId,
            );
            throw AggregateError.invalidReturnedQuoteError(validateQuoteRes.message.toString());
        }
        acceptRes = await this.sdkClient.updateTransfer(
            {
                acceptQuote: true,
            },
            res.transferId,
        );
        const validateFxRes = this.validateConversionTerms(acceptRes.data);
        if (!validateFxRes.result) {
            throw AggregateError.invalidConversionQuoteError(validateFxRes.message.toString(), '4000', 500);
        }
        return this.getTCbsSendMoneyResponse(acceptRes.data, homeTransactionId);
    }

    private validateConversionTerms(transferRes: TSDKOutboundTransferResponse): TValidationResponse {
        this.logger.info(`Validating Conversion Terms with transfer response amount ${transferRes.amount}`);
        let result = true;
        const message: string[] = [];
        if (!(this.cbsConfig.CURRENCY === transferRes.fxQuoteResponse?.body.conversionTerms.sourceAmount.currency)) {
            result = false;
            message.push(
                `cbsConfig.CURRENCY ${this.cbsConfig.CURRENCY} did not match currency returned in transferRes.fxQuotesResponse?.body.conversionTerms.sourceAmount.currency ${transferRes.fxQuoteResponse?.body.conversionTerms.sourceAmount.currency}`,
            );
        }
        if (transferRes.amountType === 'SEND') {
            if (!amountsEqual(transferRes.amount, transferRes.fxQuoteResponse?.body.conversionTerms.sourceAmount.amount)) {
                result = false;
                message.push(
                    `transferRes.amount ${transferRes.amount} did not equal transferRes.fxQuotesResponse?.body.conversionTerms.sourceAmount.amount ${transferRes.fxQuoteResponse?.body.conversionTerms.sourceAmount.amount}}`,
                );
            }
            if (transferRes.to.supportedCurrencies) {
                if (
                    !transferRes.to.supportedCurrencies.some(
                        (value) => value === transferRes.quoteResponse?.body.transferAmount.currency,
                    )
                ) {
                    result = false;
                    message.push(
                        `transferRes.to.supportedCurrencies ${transferRes.to.supportedCurrencies.toString()} did not contain transferRes.quoteResponse?.body.transferAmount.currency ${transferRes.quoteResponse?.body.transferAmount.currency} `,
                    );
                }
            }
            if (!(transferRes.currency === transferRes.fxQuoteResponse?.body.conversionTerms.sourceAmount.currency)) {
                result = false;
                message.push(
                    `transferRes.currency ${transferRes.currency} did not equal transferRes.fxQuotesResponse?.body.conversionTerms.sourceAmount.currency ${transferRes.fxQuoteResponse?.body.conversionTerms.sourceAmount.currency}`,
                );
            }
        } else if (transferRes.amountType === 'RECEIVE') {
            if (!amountsEqual(transferRes.amount, transferRes.fxQuoteResponse?.body.conversionTerms.targetAmount.amount)) {
                result = false;
                message.push(
                    `transferRes.amount ${transferRes.amount} did not equal transferRes.fxQuotesResponse?.body.conversionTerms.targetAmount.amount ${transferRes.fxQuoteResponse?.body.conversionTerms.targetAmount.amount}`,
                );
            }
            if (!(transferRes.currency === transferRes.quoteResponse?.body.transferAmount.currency)) {
                result = false;
                message.push(
                    `transferRes.currency ${transferRes.currency} did not equal transferRes.quoteResponse?.body.transferAmount.currency ${transferRes.quoteResponse?.body.transferAmount.currency}`,
                );
            }
        } else {
            // Default to reject on an unrecognised discriminant.
            throw SDKClientError.genericQuoteValidationError(
                `Unsupported amountType "${String(transferRes.amountType)}" in the conversion terms`,
                { httpCode: 500, mlCode: '4000' },
            );
        }
        return { result, message };
    }

    private validateReturnedQuote(outboundTransferRes: TSDKOutboundTransferResponse): TValidationResponse {
        this.logger.info(`Validating Retunred Quote with transfer response amount${outboundTransferRes.amount}`);
        let result = true;
        const message: string[] = [];
        if (outboundTransferRes.amountType === 'SEND') {
            const validateFxRes = this.validateConversionTerms(outboundTransferRes);
            if (!validateFxRes.result) {
                result = false;
                message.push(...validateFxRes.message);
            }
        }
        const quoteResponseBody = outboundTransferRes.quoteResponse?.body;
        const fxQuoteResponseBody = outboundTransferRes.fxQuoteResponse?.body;
        if (!quoteResponseBody) {
            throw SDKClientError.noQuoteReturnedError();
        }
        if (outboundTransferRes.amountType === 'SEND') {
            const quoteRequestAmount: string = outboundTransferRes.fxQuoteResponse?.body?.conversionTerms?.targetAmount
                ?.amount
                ? outboundTransferRes.fxQuoteResponse?.body?.conversionTerms?.targetAmount?.amount
                : outboundTransferRes.amount;
            const transferAmount = Money.parse(quoteResponseBody.transferAmount.amount, 'quote.transferAmount');
            const commission = Money.parseOptional(
                quoteResponseBody.payeeFspCommission?.amount,
                'quote.payeeFspCommission',
            );
            if (!Money.parse(quoteRequestAmount, 'quoteRequestAmount').equals(transferAmount.subtract(commission))) {
                result = false;
                message.push(
                    `outboundTransferRes.amount ${outboundTransferRes.amount} did not equal quoteResponseBody.transferAmount.amount ${quoteResponseBody.transferAmount.amount} minus quoteResponseBody.payeeFspCommission?.amount ${quoteResponseBody.payeeFspCommission?.amount}`,
                );
            }
            if (!quoteResponseBody.payeeReceiveAmount) {
                throw SDKClientError.genericQuoteValidationError('Payee Receive Amount not defined', {
                    httpCode: 500,
                    mlCode: '4000',
                });
            }
            if (
                !Money.parse(quoteResponseBody.payeeReceiveAmount.amount, 'quote.payeeReceiveAmount').equals(
                    transferAmount.subtract(commission),
                )
            ) {
                result = false;
                message.push(
                    `quoteResponseBody.payeeReceiveAmount.amount ${quoteResponseBody.payeeReceiveAmount.amount} did not equal quoteResponseBody.transferAmount.amount ${quoteResponseBody.transferAmount.amount} minus quoteResponseBody.payeeFspCommission?.amount ${quoteResponseBody.payeeFspCommission?.amount}`,
                );
            }
            if (
                !fxQuoteResponseBody ||
                !amountsEqual(
                    fxQuoteResponseBody.conversionTerms.targetAmount.amount,
                    quoteResponseBody.transferAmount.amount,
                )
            ) {
                result = false;
                message.push(
                    `fxQuoteResponseBody?.conversionTerms.targetAmount.amount ${fxQuoteResponseBody?.conversionTerms.targetAmount.amount} did not equal quoteResponseBody.transferAmount.amount ${quoteResponseBody.transferAmount.amount}`,
                );
            }
        } else if (outboundTransferRes.amountType === 'RECEIVE') {
            if (!outboundTransferRes.quoteResponse) {
                throw SDKClientError.noQuoteReturnedError();
            }
            const transferAmount = Money.parse(quoteResponseBody.transferAmount.amount, 'quote.transferAmount');
            const commission = Money.parseOptional(
                quoteResponseBody.payeeFspCommission?.amount,
                'quote.payeeFspCommission',
            );
            const fee = Money.parseOptional(quoteResponseBody.payeeFspFee?.amount, 'quote.payeeFspFee');
            if (
                !Money.parse(outboundTransferRes.amount, 'amount').equals(
                    transferAmount.subtract(commission).add(fee),
                )
            ) {
                result = false;
                message.push(
                    `outboundTransferRes.amount ${outboundTransferRes.amount} did not equal quoteResponseBody.transferAmount.amount ${quoteResponseBody.transferAmount.amount} minus quoteResponseBody.payeeFspCommission?.amount ${quoteResponseBody.payeeFspCommission?.amount} plus quoteResponseBody.payeeFspFee?.amount ${quoteResponseBody.payeeFspFee?.amount}`,
                );
            }

            if (
                !quoteResponseBody.payeeReceiveAmount ||
                !amountsEqual(quoteResponseBody.payeeReceiveAmount.amount, quoteResponseBody.transferAmount.amount)
            ) {
                result = false;
                message.push(
                    `quoteResponseBody.payeeReceiveAmount?.amount ${quoteResponseBody.payeeReceiveAmount?.amount} did not equal quoteResponseBody.transferAmount.amount ${quoteResponseBody.transferAmount.amount}`,
                );
            }
            if (fxQuoteResponseBody) {
                if (
                    !amountsEqual(
                        fxQuoteResponseBody.conversionTerms.targetAmount.amount,
                        quoteResponseBody.transferAmount.amount,
                    )
                ) {
                    result = false;
                    message.push(
                        `fxQuoteResponseBody.conversionTerms.targetAmount.amount ${fxQuoteResponseBody.conversionTerms.targetAmount.amount} did not equal quoteResponseBody.transferAmount.amount ${quoteResponseBody.transferAmount.amount}`,
                    );
                }
            }
        } else {
            // Default to reject, not accept, on an unrecognised discriminant.
            throw SDKClientError.genericQuoteValidationError(
                `Invalid amountType received: "${String(outboundTransferRes.amountType)}"`,
                {
                    httpCode: 500,
                    mlCode: '4000',
                },
            );
        }
        return { result, message };
    }

    private getTCbsSendMoneyResponse(
        transfer: TSDKOutboundTransferResponse,
        homeTransactionId: string | undefined,
    ): TCbsSendMoneyResponse {
        this.logger.info(`Getting response for transfer with Id ${transfer.transferId}`);
        // A missing monetary field is a failure, never a placeholder string the
        // customer is shown in place of an amount.
        const sendAmount = this.requireField(
            transfer.fxQuoteResponse?.body.conversionTerms.sourceAmount.amount ?? transfer.amount,
            'sendAmount',
        );
        const sendCurrency = this.requireField(
            transfer.fxQuoteResponse?.body.conversionTerms.sourceAmount.currency ?? transfer.currency,
            'sendCurrency',
        );
        const receiveAmount = this.requireField(
            transfer.quoteResponse?.body.payeeReceiveAmount?.amount,
            'receiveAmount',
        );
        const receiveCurrency = this.requireField(
            transfer.fxQuoteResponse?.body.conversionTerms.targetAmount.currency ??
                (this.cbsConfig.CURRENCY_MODE === 'single' ? transfer.currency : undefined),
            'receiveCurrency',
        );
        const transactionId = this.requireField(transfer.transferId, 'transactionId');

        return {
            payeeDetails: {
                idType: transfer.to.idType,
                idValue: transfer.to.idValue,
                fspId: transfer.to.fspId !== undefined ? transfer.to.fspId : '',
                name:
                    transfer.getPartiesResponse?.body.party.name !== undefined
                        ? transfer.getPartiesResponse?.body.party.name
                        : '',
                fspLEI: this.cbsConfig.LEI,
            },
            sendAmount: normaliseAmount(sendAmount, 'sendAmount'),
            sendCurrency: sendCurrency,
            receiveAmount: normaliseAmount(receiveAmount, 'receiveAmount'),
            receiveCurrency: receiveCurrency,
            targetFees: this.getQuoteCharges(transfer),
            sourceFees: this.getFxQuoteResponseCharges(transfer),
            transactionId: transactionId,
            homeTransactionId: homeTransactionId ?? '',
        };
    }

    private requireField(value: string | undefined, field: string): string {
        if (value === undefined || value === '') {
            throw SDKClientError.genericQuoteValidationError(
                `Scheme adapter response is missing a value for ${field}`,
                { httpCode: 500, mlCode: '3200' },
            );
        }
        return value;
    }

    private getQuoteCharges(transferRes: TSDKOutboundTransferResponse): string {
        return Money.parseOptional(transferRes.quoteResponse?.body.payeeFspFee?.amount, 'payeeFspFee').toString();
    }

    private getFxQuoteResponseCharges(data: TSDKOutboundTransferResponse): string {
        const charges = data.fxQuoteResponse?.body.conversionTerms.charges;
        if (!charges) return '0';
        return sumAmounts(
            charges.map((charge) => charge.sourceAmount?.amount),
            'conversionTerms.charges.sourceAmount',
        );
    }

    private async getTSDKOutboundTransferRequest(
        transfer: TCbsSendMoneyRequest | TCbsMerchantPaymentRequest,
        amountType: 'SEND' | 'RECEIVE',
    ): Promise<TSDKOutboundTransferRequest> {
        const currency = amountType === 'SEND' ? transfer.sendCurrency : transfer.receiveCurrency;
        if (!currency) {
            throw AggregateError.unsupportedCurrencyError(
                `No ${amountType === 'SEND' ? 'sendCurrency' : 'receiveCurrency'} supplied for an ${amountType} transfer`,
            );
        }
        const rawAmount = 'sendAmount' in transfer ? transfer.sendAmount : transfer.receiveAmount;
        const extensions = this.getOutboundTransferExtensionList(transfer);
        return {
            homeTransactionId: transfer.homeTransactionId !== undefined ? transfer.homeTransactionId : '',
            from: {
                idType: this.cbsConfig.SUPPORTED_ID_TYPE,
                idValue: transfer.payer.payerId,
                fspId: this.cbsConfig.FSP_ID,
                // Structured name parts are forwarded only when the caller supplies
                // them. The display name is never copied into all three, which would
                // corrupt counterparty sanctions screening.
                displayName: transfer.payer.name,
                ...(transfer.payer.firstName !== undefined ? { firstName: transfer.payer.firstName } : {}),
                ...(transfer.payer.middleName !== undefined ? { middleName: transfer.payer.middleName } : {}),
                ...(transfer.payer.lastName !== undefined ? { lastName: transfer.payer.lastName } : {}),
                supportedCurrencies: [this.cbsConfig.CURRENCY],
            },
            to: {
                idType: transfer.payeeIdType,
                idValue: transfer.payeeId,
                idSubValue: transfer.subId
            },
            amountType: amountType,
            currency: currency,
            // Normalised to the canonical Mojaloop money grammar before it leaves
            // the connector; a malformed amount is rejected here, not downstream.
            amount: normaliseAmount(rawAmount, amountType === 'SEND' ? 'sendAmount' : 'receiveAmount'),
            transactionType: transfer.transactionType,
            quoteRequestExtensions: extensions,
            transferRequestExtensions: extensions,
        };
    }

    /**
     * Builds the ISO 20022 extension list. Every entry is emitted independently,
     * so an absent date and place of birth no longer discards the debtor name and
     * the purpose code along with it.
     */
    private getOutboundTransferExtensionList(
        sendMoneyRequestPayload: TCbsSendMoneyRequest | TCbsMerchantPaymentRequest,
    ): TPayerExtensionListEntry[] | undefined {
        const entries: TPayerExtensionListEntry[] = [];
        const birth = sendMoneyRequestPayload.payer.DateAndPlaceOfBirth;
        if (birth) {
            entries.push(
                { key: 'CdtTrfTxInf.Dbtr.Id.PrvtId.DtAndPlcOfBirth.BirthDt', value: birth.BirthDt },
                {
                    key: 'CdtTrfTxInf.Dbtr.Id.PrvtId.DtAndPlcOfBirth.PrvcOfBirth',
                    value: birth.PrvcOfBirth ? birth.PrvcOfBirth : 'Not defined',
                },
                { key: 'CdtTrfTxInf.Dbtr.Id.PrvtId.DtAndPlcOfBirth.CityOfBirth', value: birth.CityOfBirth },
                { key: 'CdtTrfTxInf.Dbtr.Id.PrvtId.DtAndPlcOfBirth.CtryOfBirth', value: birth.CtryOfBirth },
            );
        }
        if (sendMoneyRequestPayload.payer.name) {
            entries.push({ key: 'CdtTrfTxInf.Dbtr.Nm', value: sendMoneyRequestPayload.payer.name });
        }
        if (sendMoneyRequestPayload.purposeCode) {
            entries.push({ key: 'CdtTrfTxInf.Purp.Cd', value: sendMoneyRequestPayload.purposeCode });
        }
        return entries.length > 0 ? entries : undefined;
    }

    async updateSendMoney(
        updateSendMoneyDeps: TCBSUpdateSendMoneyRequest,
        transferId: string,
    ): Promise<TCBSUpdateSendMoneyResponse> {
        this.logger.info(`Updating transfer for transfer id ${transferId}`);

        if (!updateSendMoneyDeps.acceptQuote) {
            await this.sdkClient.updateTransfer({ acceptQuoteOrConversion: false }, transferId);
            throw AggregateError.quoteNotAcceptedError();
        }
        try {
            await this.sdkClient.updateTransfer({ acceptQuoteOrConversion: true }, transferId);
            return {
                transferId: transferId,
            };
        } catch (error: unknown) {
            const outcome = await this.resolveFailedCommit(updateSendMoneyDeps, transferId, error);
            throw AggregateError.updateSendMoneyFailedError(
                `Committing payment with homeTransactionId ${updateSendMoneyDeps.homeTransactionId} failed. ${outcome}`,
                '2000',
                500,
            );
        }
    }

    /**
     * Decides what a failed commit means and acts on it.
     *
     * A failure bearing an upstream response is determinate: the switch rejected
     * the transfer and the reservation is refunded. A failure bearing none — a
     * socket timeout, a connection reset — is indeterminate, so the transfer is
     * interrogated before anything is refunded. The message returned reports what
     * actually happened, rather than asserting a refund unconditionally.
     */
    private async resolveFailedCommit(
        updateSendMoneyDeps: TCBSUpdateSendMoneyRequest,
        transferId: string,
        error: unknown,
    ): Promise<string> {
        if (isAxiosLikeError(error)) {
            await this.cbsClient.handleRefund(updateSendMoneyDeps, transferId, error.response.data);
            return 'The switch rejected the transfer and a refund was triggered.';
        }

        this.logger.warn('Indeterminate commit outcome; reconciling against the switch', { transferId });
        let state: string | undefined;
        try {
            const transfer = await this.sdkClient.getTransfers(transferId);
            state = transfer.currentState;
        } catch (reconciliationError: unknown) {
            this.logger.error('Reconciliation of an indeterminate transfer failed', {
                transferId,
                message: (reconciliationError as Error)?.message,
            });
            return 'The outcome is indeterminate and could not be reconciled with the switch. No refund was triggered; resolve this transfer manually.';
        }

        if (state === 'COMPLETED') {
            this.logger.info('Indeterminate commit reconciled as completed', { transferId });
            return 'The transfer completed in the switch despite the error. No refund was triggered.';
        }

        await this.cbsClient.handleRefund(updateSendMoneyDeps, transferId, {
            transferState: state,
        } as unknown as TtransferErrorResponse);
        return `The transfer is in state ${state ?? 'UNKNOWN'} in the switch and a refund was triggered.`;
    }

    async getTransfers(transferId: string): Promise<TGetTransfersResponse> {
        this.logger.debug(`Getting transfer with Id ${transferId}`);
        const res = await this.sdkClient.getTransfers(transferId);
        return res;
    }

    async postAccounts(accounts: TAccountCreationRequest): Promise<TAccountCreationResponse> {
        this.logger.debug('Adding accounts', { count: accounts.length });
        const res = await this.sdkClient.postAccounts(accounts);
        return res;
    }

    async deleteAccounts(id: string, idType: string): Promise<void> {
        this.logger.debug('Deleting account', { Type: idType });
        if (!idType || !id) {
            throw AggregateError.idAndIdTypeUndefinedError(
                'Id Type and ID not defined at DELETE /accounts',
                '2000',
                500,
            );
        }
        const res = await this.sdkClient.deleteAccounts(id, idType);
        return res;
    }
}
