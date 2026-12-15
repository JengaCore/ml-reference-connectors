import { IFXPClient, IFxpCoreConnectorAgg, TConfirmFxTransferRequest, TConfirmFxTransferResponse, TFxpConfig, TFxQuoteResponse, TFxQuoteRequest, TNotifyFxTransferStateRequest, TNotifyFxTransferStateResponse } from "./FXPClient";
import { AggregateError, ILogger } from "./interfaces";

export class FXPCoreConnectorAggregate<F> implements IFxpCoreConnectorAgg<F> {
    constructor(
        public fxpClient: IFXPClient,
        public logger: ILogger,
        public fxpConfig: TFxpConfig<F>
    ){}

    async getFxQuote(deps: TFxQuoteRequest): Promise<TFxQuoteResponse> {
        this.logger.info('Calculating fxQuote', { conversionRequestId: deps.conversionRequestId });
        this.checkQuoteAndAmountType(deps);
        const fxQuote = await this.fxpClient.getFxQuote(deps);
        this.logger.info('fxQuote computed', { conversionRequestId: deps.conversionRequestId });
        return fxQuote;
    }

    private checkQuoteAndAmountType(deps:TFxQuoteRequest ){
        if(deps.conversionTerms.amountType === "SEND"){
            if(!deps.conversionTerms.sourceAmount.amount){
                throw AggregateError.genericQuoteError("Source Amount undefined with amountType SEND","2000",400);
            }
        }else{
            if(!deps.conversionTerms.targetAmount.amount){
                throw AggregateError.genericQuoteError("Target Amount undefined with amountType RECEIVE","2000",400);
            }
        }
    }

    async confirmFxTransfer(deps: TConfirmFxTransferRequest): Promise<TConfirmFxTransferResponse> {
        this.logger.info('Confirming fxTransfer', { commitRequestId: deps.commitRequestId });
        const transferConfirmation = await this.fxpClient.confirmFxTransfer(deps);
        this.logger.info('fxTransfer confirmed', { commitRequestId: deps.commitRequestId });
        return transferConfirmation;
    }

    /**
     * Relays a commit notification to the FXP backend.
     *
     * The backend answers a bodiless 200, so this produces no value and the
     * route answers 200 with no content deliberately.
     */
    async notifyFxTransferState(
        deps: TNotifyFxTransferStateRequest,
        commitRequestId: string,
    ): Promise<TNotifyFxTransferStateResponse> {
        this.logger.info('Received fxTransfer notification', { commitRequestId });
        await this.fxpClient.notifyFxTransferState(deps, commitRequestId);
        this.logger.info('fxTransfer notification passed to the FXP backend', { commitRequestId });
        return;
    }

}