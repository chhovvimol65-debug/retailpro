import type { CurrencyCode, ExchangeRateSnapshot } from '@/src/types/domain';

export function toUnits4(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(Number(amount.toFixed(8)) * 10_000);
}

export function fromUnits4(units: number): number {
  if (!Number.isFinite(units) || units === 0) return 0;
  return units / 10_000;
}

export function round4(amount: number): number {
  return fromUnits4(toUnits4(amount));
}

export function roundUsd(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  const cents = Math.round(Number(amount.toFixed(8)) * 100);
  return cents === 0 ? 0 : cents / 100;
}

export function roundKhr(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  const riels = Math.round(amount);
  return riels === 0 ? 0 : riels;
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
