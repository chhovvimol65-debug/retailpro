import type { CurrencyCode, ExchangeRateSnapshot } from '@/src/types/domain';

export function roundUsd(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function roundKhr(amount: number): number {
  return Math.round(amount);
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
