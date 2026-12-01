import { describe, expect, it } from 'vitest';
import { AppError } from '@/src/lib/errors/app-error';
import {
  fetchAllPaginated,
  fetchInChunks,
  normalizeDateRangeFilter,
} from '@/src/lib/supabase/query-helpers';

describe('RetailPro Query Helpers — PostgREST Pagination, Chunking & Date Normalization', () => {
  it('normalizes YYYY-MM-DD and ISO date filters into inclusive UTC bounds', () => {
    expect(normalizeDateRangeFilter('2026-01-01', '2026-01-31')).toEqual({
      fromDate: '2026-01-01',
      toDate: '2026-01-31',
      fromIsoStart: '2026-01-01T00:00:00.000Z',
      toIsoEnd: '2026-01-31T23:59:59.999Z',
    });

    expect(normalizeDateRangeFilter('2026-03-15T10:20:30Z', '  ')).toEqual({
      fromDate: '2026-03-15',
      toDate: null,
      fromIsoStart: '2026-03-15T00:00:00.000Z',
      toIsoEnd: null,
    });

    expect(normalizeDateRangeFilter(null, undefined)).toEqual({
      fromDate: null,
      toDate: null,
      fromIsoStart: null,
      toIsoEnd: null,
    });
  });

  it('paginates past 1,000 rows without silent truncation', async () => {
    const dataset = Array.from({ length: 2450 }, (_, idx) => ({ id: `row-${idx + 1}` }));
    const ranges: Array<[number, number]> = [];

    const rows = await fetchAllPaginated(async (from, to) => {
      ranges.push([from, to]);
      return { data: dataset.slice(from, to + 1), error: null };
    });

    expect(rows).toHaveLength(2450);
    expect(rows[0]?.id).toBe('row-1');
    expect(rows[2449]?.id).toBe('row-2450');
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
  });

  it('handles exact page-size multiples and propagates database errors', async () => {
    const exactDataset = Array.from({ length: 2000 }, (_, idx) => ({ id: idx }));
    const ranges: Array<[number, number]> = [];

    const exactRows = await fetchAllPaginated(async (from, to) => {
      ranges.push([from, to]);
      return { data: exactDataset.slice(from, to + 1), error: null };
    });

    expect(exactRows).toHaveLength(2000);
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);

    await expect(
      fetchAllPaginated(async () => ({ data: null, error: new Error('db failure') })),
    ).rejects.toThrow(AppError);
  });

  it('deduplicates and chunks large .in() ID lists cleanly', async () => {
    const ids = [
      ...Array.from({ length: 450 }, (_, idx) => `sale-${idx + 1}`),
      'sale-1',
      'sale-2',
    ];
    const chunkSizes: number[] = [];

    const items = await fetchInChunks(
      ids,
      async (chunk) => {
        chunkSizes.push(chunk.length);
        return {
          data: chunk.map((id) => ({ sale_id: id })),
          error: null,
        };
      },
      200,
    );

    expect(chunkSizes).toEqual([200, 200, 50]);
    expect(items).toHaveLength(450);

    let called = false;
    const empty = await fetchInChunks([], async () => {
      called = true;
      return { data: [], error: null };
    });
    expect(empty).toEqual([]);
    expect(called).toBe(false);
  });
});
