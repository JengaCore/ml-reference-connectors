/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
 ******/

'use strict';

import { AggregateError } from '../interfaces/errors';
import { Money } from '../money';
import { TCbsMerchantPaymentRequest, TCbsSendMoneyRequest, TCBSUpdateSendMoneyRequest } from './types';

/**
 * Runtime parsing of DFSP-facing payloads.
 *
 * The route handlers previously asserted `request.payload as T`, an unchecked
 * cast that told the compiler fields were present which the validator permitted
 * absent. These functions parse instead of assert: what they return has been
 * examined, so a handler cannot read a field that is not there.
 *
 * They complement, rather than replace, the OpenAPI request validation; they
 * hold for a caller that bypasses the specification, and for the optionality the
 * specification itself admits.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const reject = (reason: string): never => {
    throw AggregateError.invalidRequestError(reason);
};

const requireString = (value: unknown, field: string): string => {
    if (typeof value !== 'string' || value.length === 0) reject(`${field} is absent or not a string`);
    return value as string;
};

const optionalString = (value: unknown, field: string): string | undefined => {
    if (value === undefined) return undefined;
    return requireString(value, field);
};

const requireAmount = (value: unknown, field: string): string => {
    const raw = requireString(value, field);
    if (!Money.isValid(raw)) reject(`${field} "${raw}" is not a valid decimal amount`);
    return raw;
};

const parsePayer = (value: unknown): TCbsSendMoneyRequest['payer'] => {
    if (!isRecord(value)) reject('payer is absent or not an object');
    const payer = value as Record<string, unknown>;
    const birth = payer.DateAndPlaceOfBirth;
    if (birth !== undefined && !isRecord(birth)) reject('payer.DateAndPlaceOfBirth is not an object');
    const birthRecord = birth as Record<string, unknown> | undefined;
    return {
        name: requireString(payer.name, 'payer.name'),
        payerId: requireString(payer.payerId, 'payer.payerId'),
        firstName: optionalString(payer.firstName, 'payer.firstName'),
        middleName: optionalString(payer.middleName, 'payer.middleName'),
        lastName: optionalString(payer.lastName, 'payer.lastName'),
        DateAndPlaceOfBirth: birthRecord && {
            BirthDt: requireString(birthRecord.BirthDt, 'payer.DateAndPlaceOfBirth.BirthDt'),
            PrvcOfBirth: optionalString(birthRecord.PrvcOfBirth, 'payer.DateAndPlaceOfBirth.PrvcOfBirth'),
            CityOfBirth: requireString(birthRecord.CityOfBirth, 'payer.DateAndPlaceOfBirth.CityOfBirth'),
            CtryOfBirth: requireString(birthRecord.CtryOfBirth, 'payer.DateAndPlaceOfBirth.CtryOfBirth'),
        },
    };
};

const parseCommon = (payload: unknown) => {
    if (!isRecord(payload)) reject('request body is not a JSON object');
    const body = payload as Record<string, unknown>;
    return {
        body,
        homeTransactionId: optionalString(body.homeTransactionId, 'homeTransactionId'),
        subId: optionalString(body.subId, 'subId'),
        payeeId: requireString(body.payeeId, 'payeeId'),
        payeeIdType: requireString(body.payeeIdType, 'payeeIdType'),
        purposeCode: optionalString(body.purposeCode, 'purposeCode'),
        transactionType: requireString(body.transactionType, 'transactionType'),
        payer: parsePayer(body.payer),
    };
};

/** @throws AggregateError when the payload does not satisfy the type. */
export const parseSendMoneyRequest = (payload: unknown): TCbsSendMoneyRequest => {
    const common = parseCommon(payload);
    return {
        ...common,
        sendAmount: requireAmount(common.body.sendAmount, 'sendAmount'),
        sendCurrency: requireString(common.body.sendCurrency, 'sendCurrency'),
        receiveCurrency: optionalString(common.body.receiveCurrency, 'receiveCurrency'),
    } as TCbsSendMoneyRequest;
};

/** @throws AggregateError when the payload does not satisfy the type. */
export const parseMerchantPaymentRequest = (payload: unknown): TCbsMerchantPaymentRequest => {
    const common = parseCommon(payload);
    return {
        ...common,
        receiveAmount: requireAmount(common.body.receiveAmount, 'receiveAmount'),
        sendCurrency: requireString(common.body.sendCurrency, 'sendCurrency'),
        receiveCurrency: requireString(common.body.receiveCurrency, 'receiveCurrency'),
    } as TCbsMerchantPaymentRequest;
};

/** @throws AggregateError when the payload does not satisfy the type. */
export const parseUpdateSendMoneyRequest = (payload: unknown): TCBSUpdateSendMoneyRequest => {
    if (!isRecord(payload)) reject('request body is not a JSON object');
    const body = payload as Record<string, unknown>;
    if (typeof body.acceptQuote !== 'boolean') reject('acceptQuote is absent or not a boolean');
    return {
        acceptQuote: body.acceptQuote as boolean,
        homeTransactionId: requireString(body.homeTransactionId, 'homeTransactionId'),
    };
};
