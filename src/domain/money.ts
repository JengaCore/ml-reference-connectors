/*****
 License
 --------------
 Copyright © 2020-2024 Mojaloop Foundation
 The Mojaloop files are made available by the Mojaloop Foundation under the Apache License, Version 2.0 (the "License") and you may not use these files except in compliance with the License. You may obtain a copy of the License at
 http://www.apache.org/licenses/LICENSE-2.0
 Unless required by applicable law or agreed to in writing, the Mojaloop files are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
 ******/

'use strict';

/**
 * Exact decimal arithmetic for monetary values.
 *
 * Money never transits `number`. Every amount is held as a `bigint` count of
 * units at a known scale, so addition, subtraction and equality are exact for
 * the whole range the Mojaloop `money` grammar admits (eighteen integer digits,
 * four fractional digits) — a range that exceeds `Number.MAX_SAFE_INTEGER`.
 */

/** The canonical Mojaloop `money` grammar: no trailing fractional zeroes. */
export const MOJALOOP_MONEY_PATTERN = /^([0]|([1-9][0-9]{0,17}))([.][0-9]{0,3}[1-9])?$/;

/**
 * The grammar accepted at the DFSP-facing boundary. It admits trailing zeroes
 * ("150.00"), which operations applications emit routinely, and is normalised
 * to the canonical form before anything is forwarded to the scheme adapter.
 */
export const DECIMAL_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,17})(\.[0-9]{1,4})?$/;

export const MAX_FRACTION_DIGITS = 4;

export class MoneyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'MoneyError';
    }
}

const TEN = 10n;

const pow10 = (exponent: number): bigint => {
    if (exponent < 0) throw new MoneyError(`Negative exponent ${exponent}`);
    return TEN ** BigInt(exponent);
};

export class Money {
    private constructor(
        readonly units: bigint,
        readonly scale: number,
    ) {}

    /**
     * Parses a decimal string into exact units.
     *
     * @throws MoneyError on anything the decimal grammar rejects — negatives,
     * exponent notation, `NaN`, hexadecimal, whitespace, trailing rubbish.
     */
    static parse(raw: unknown, field: string = 'amount'): Money {
        if (typeof raw !== 'string') {
            throw new MoneyError(`${field} must be a decimal string, received ${typeof raw}`);
        }
        if (!DECIMAL_AMOUNT_PATTERN.test(raw)) {
            throw new MoneyError(`${field} "${raw}" is not a valid decimal amount`);
        }
        const [integer, fraction = ''] = raw.split('.');
        return new Money(BigInt(`${integer}${fraction}`), fraction.length);
    }

    /** Parses, treating `undefined`, `null` and the empty string as zero. */
    static parseOptional(raw: unknown, field: string = 'amount'): Money {
        if (raw === undefined || raw === null || raw === '') return Money.zero();
        return Money.parse(raw, field);
    }

    static zero(): Money {
        return new Money(0n, 0);
    }

    static isValid(raw: unknown): boolean {
        return typeof raw === 'string' && DECIMAL_AMOUNT_PATTERN.test(raw);
    }

    private at(scale: number): bigint {
        return this.units * pow10(scale - this.scale);
    }

    private static align(a: Money, b: Money): { scale: number; left: bigint; right: bigint } {
        const scale = Math.max(a.scale, b.scale);
        return { scale, left: a.at(scale), right: b.at(scale) };
    }

    add(other: Money): Money {
        const { scale, left, right } = Money.align(this, other);
        return new Money(left + right, scale);
    }

    subtract(other: Money): Money {
        const { scale, left, right } = Money.align(this, other);
        return new Money(left - right, scale);
    }

    equals(other: Money): boolean {
        const { left, right } = Money.align(this, other);
        return left === right;
    }

    isNegative(): boolean {
        return this.units < 0n;
    }

    isZero(): boolean {
        return this.units === 0n;
    }

    /** Renders the canonical Mojaloop `money` form: trailing fractional zeroes stripped. */
    toString(): string {
        const negative = this.units < 0n;
        const digits = (negative ? -this.units : this.units).toString().padStart(this.scale + 1, '0');
        const integer = digits.slice(0, digits.length - this.scale) || '0';
        const fraction = this.scale > 0 ? digits.slice(digits.length - this.scale).replace(/0+$/, '') : '';
        const body = fraction.length > 0 ? `${integer}.${fraction}` : integer;
        return negative ? `-${body}` : body;
    }
}

/**
 * Normalises a DFSP-supplied amount to the canonical Mojaloop `money` form.
 *
 * @throws MoneyError when the value is not a well-formed, non-negative decimal.
 */
export const normaliseAmount = (raw: unknown, field: string = 'amount'): string => {
    const money = Money.parse(raw, field);
    const canonical = money.toString();
    if (!MOJALOOP_MONEY_PATTERN.test(canonical)) {
        throw new MoneyError(`${field} "${String(raw)}" does not normalise to a Mojaloop money value`);
    }
    return canonical;
};

/** Exact equality between two decimal strings. Either side may be absent, meaning zero. */
export const amountsEqual = (left: unknown, right: unknown, field: string = 'amount'): boolean =>
    Money.parseOptional(left, field).equals(Money.parseOptional(right, field));

/** Sums decimal strings exactly, returning the canonical form. */
export const sumAmounts = (values: readonly unknown[], field: string = 'amount'): string =>
    values.reduce<Money>((total, value) => total.add(Money.parseOptional(value, field)), Money.zero()).toString();
