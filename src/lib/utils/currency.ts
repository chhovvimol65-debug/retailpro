import type { CurrencyCode, ExchangeRateSnapshot } from '@/src/types/domain';

function scaleDecimalToInt(amount: number, decimals: number): number {
  if (!Number.isFinite(amount) || amount === 0) return 0;
  const negative = amount < 0;
  const abs = Math.abs(amount);
  const fixed = abs.toFixed(decimals + 6);
  const [intPart = '0', fracPart = ''] = fixed.split('.');
  const paddedFrac = fracPart.padEnd(decimals + 1, '0');
  const scaledDigits = intPart + paddedFrac.slice(0, decimals);
  const nextDigit = Number(paddedFrac[decimals] ?? '0');
  let integer = Number(scaledDigits);
  if (nextDigit >= 5) {
    integer += 1;
  }
  if (integer === 0) return 0;
  return negative ? -integer : integer;
}

export function toUnits4(amount: number): number {
  return scaleDecimalToInt(amount, 4);
}

export function fromUnits4(units: number): number {
  if (!Number.isFinite(units) || units === 0) return 0;
  return units / 10_000;
}

export function toCents(amount: number): number {
  return scaleDecimalToInt(amount, 2);
}

export function fromCents(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  return cents / 100;
}

export function round4(amount: number): number {
  return fromUnits4(toUnits4(amount));
}

export function roundUsd(amount: number): number {
  return fromCents(toCents(amount));
}

export function roundKhr(amount: number): number {
  return scaleDecimalToInt(amount, 0);
}

export function sumUnits4(values: readonly number[]): number {
  let totalUnits = 0;
  for (const val of values) {
    totalUnits += toUnits4(val);
  }
  return fromUnits4(totalUnits);
}

export function addUnits4(a: number, b: number): number {
  return fromUnits4(toUnits4(a) + toUnits4(b));
}

export function subUnits4(a: number, b: number): number {
  return fromUnits4(toUnits4(a) - toUnits4(b));
}

export function mulQtyByUnits4(qty: number, unitAmountUsd: number): number {
  if (!Number.isFinite(qty) || qty === 0) return 0;
  return fromUnits4(Math.round(qty * toUnits4(unitAmountUsd)));
}

export function sumCents(values: readonly number[]): number {
  let totalCents = 0;
  for (const val of values) {
    totalCents += toCents(val);
  }
  return fromCents(totalCents);
}

export function convertCurrencyWithSnapshot(
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode,
  snapshot: ExchangeRateSnapshot,
): number {
  if (!Number.isFinite(amount)) {
    throw new RangeError('Amount must be a finite number.');
  }
  if (snapshot.rateUsdToKhr <= 0 || !Number.isFinite(snapshot.rateUsdToKhr)) {
    throw new RangeError('Exchange rate must be greater than zero.');
  }
  if (from === to) {
    return to === 'USD' ? roundUsd(amount) : roundKhr(amount);
  }
  if (from === 'USD' && to === 'KHR') {
    return roundKhr(amount * snapshot.rateUsdToKhr);
  }
  return roundUsd(amount / snapshot.rateUsdToKhr);
}

export function formatMoney(amount: number, currency: CurrencyCode): string {
  if (currency === 'USD') {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(roundUsd(amount));
  }
  return `${new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 0,
  }).format(roundKhr(amount))} ៛`;
}
