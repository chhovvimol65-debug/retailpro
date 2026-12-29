import { AppError } from '@/src/lib/errors/app-error';

export interface SupabaseListResult<T> {
  data: T[] | null;
  error: unknown;
}

export interface NormalizedDateRange {
  fromDate: string | null;
  toDate: string | null;
  fromIsoStart: string | null;
  toIsoEnd: string | null;
}

const ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;

function extractIsoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = trimmed.match(ISO_DATE_PREFIX_RE);
  return match?.[1] ?? null;
}

/**
 * Normalizes YYYY-MM-DD date filters into both DATE bounds and inclusive UTC
 * TIMESTAMPTZ bounds matching dt.slice(0, 10) comparisons.
 */
export function normalizeDateRangeFilter(
  from: string | null | undefined,
  to: string | null | undefined,
): NormalizedDateRange {
  const fromDate = extractIsoDate(from);
  const toDate = extractIsoDate(to);
  return {
    fromDate,
    toDate,
    fromIsoStart: fromDate ? `${fromDate}T00:00:00.000Z` : null,
    toIsoEnd: toDate ? `${toDate}T23:59:59.999Z` : null,
  };
}

/**
 * Normalizes YYYY-MM-DD date filters into inclusive Asia/Phnom_Penh (UTC+7)
 * ISO-8601 UTC bounds so business-day queries align with Cambodia local midnight.
 */
export function normalizePhnomPenhDateRangeFilter(
  from: string | null | undefined,
  to: string | null | undefined,
): NormalizedDateRange {
  const fromDate = extractIsoDate(from);
  const toDate = extractIsoDate(to);
  return {
    fromDate,
    toDate,
    fromIsoStart: fromDate ? new Date(`${fromDate}T00:00:00.000+07:00`).toISOString() : null,
    toIsoEnd: toDate ? new Date(`${toDate}T23:59:59.999+07:00`).toISOString() : null,
  };
}

/**
 * Fetches all rows across PostgREST 1000-row pages using .range(from, to)
 * so reports and P&L aggregations never silently truncate at 1,000 records.
 */
export async function fetchAllPaginated<T>(
  fetchPage: (from: number, to: number) => PromiseLike<SupabaseListResult<T>>,
  options?: { pageSize?: number; maxRows?: number },
): Promise<T[]> {
  const pageSize = Math.max(1, Math.min(1000, options?.pageSize ?? 1000));
  const maxRows = Math.max(pageSize, options?.maxRows ?? 100_000);
  const rows: T[] = [];

  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const to = offset + pageSize - 1;
    const { data, error } = await fetchPage(offset, to);
    if (error) {
      throw new AppError('INTERNAL_ERROR', { cause: error });
    }
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
  }

  return rows;
}

/**
 * Splits large ID lists into safe PostgREST .in() batches while preserving order
 * and avoiding unnecessary queries when the ID list is empty.
 */
export async function fetchInChunks<T, V>(
  values: readonly V[],
  fetchChunk: (chunk: V[]) => PromiseLike<SupabaseListResult<T>>,
  chunkSize = 200,
): Promise<T[]> {
  const uniqueValues = Array.from(new Set(values));
  if (uniqueValues.length === 0) {
    return [];
  }

  const safeChunkSize = Math.max(1, Math.min(500, chunkSize));
  const results: T[] = [];

  for (let i = 0; i < uniqueValues.length; i += safeChunkSize) {
    const chunk = uniqueValues.slice(i, i + safeChunkSize);
    const { data, error } = await fetchChunk(chunk);
    if (error) {
      throw new AppError('INTERNAL_ERROR', { cause: error });
    }
    if (data && data.length > 0) {
      results.push(...data);
    }
  }

  return results;
}
