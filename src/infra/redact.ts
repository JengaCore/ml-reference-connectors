/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
 ******/

'use strict';

export const REDACTED = '[REDACTED]';

/**
 * Keys whose values never reach the log stream. Matching ignores case.
 *
 * Covers the personal data the ISO 20022 extension list and the Mojaloop party
 * structures carry — names, identifiers, dates and places of birth — alongside
 * the credentials an upstream may echo back.
 */
export const SENSITIVE_KEYS: ReadonlySet<string> = new Set(
    [
        'authorization',
        'proxy-authorization',
        'cookie',
        'set-cookie',
        'password',
        'secret',
        'clientsecret',
        'client_secret',
        'apikey',
        'api_key',
        'token',
        'accesstoken',
        'access_token',
        'name',
        'displayname',
        'firstname',
        'middlename',
        'lastname',
        'dateofbirth',
        'dateandplaceofbirth',
        'birthdt',
        'cityofbirth',
        'provinceofbirth',
        'prvcofbirth',
        'ctryofbirth',
        'countryofbirth',
        'payer',
        'payee',
        'payerid',
        'payeeid',
        'idvalue',
        'idsubvalue',
        'partyidentifier',
        'accountid',
        'accountnumber',
        'iban',
        'msisdn',
        'email',
        'kycinformation',
        'extensionlist',
        'quoterequestextensions',
        'transferrequestextensions',
    ].map((key) => key.toLowerCase()),
);

const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 20;
const MAX_STRING_LENGTH = 512;

const truncate = (value: string): string =>
    value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…[truncated]` : value;

/**
 * Returns a copy of `value` with sensitive fields masked and the structure
 * bounded in depth, breadth and string length.
 *
 * Cyclic references are replaced with `[Circular]` rather than thrown on.
 */
export const redact = (value: unknown, depth: number = 0, seen: WeakSet<object> = new WeakSet()): unknown => {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return truncate(value);
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return value;
    if (value instanceof Error) {
        return { name: value.name, message: truncate(value.message) };
    }
    if (typeof value !== 'object') return String(value);
    if (depth >= MAX_DEPTH) return '[Truncated]';
    if (seen.has(value as object)) return '[Circular]';
    seen.add(value as object);

    if (Array.isArray(value)) {
        const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => redact(item, depth + 1, seen));
        return value.length > MAX_ARRAY_ITEMS ? [...items, `…${value.length - MAX_ARRAY_ITEMS} more`] : items;
    }

    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        out[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? REDACTED : redact(entry, depth + 1, seen);
    }
    return out;
};
