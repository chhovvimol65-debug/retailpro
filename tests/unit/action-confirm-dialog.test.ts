import { describe, expect, it } from 'vitest';
import { isConfirmReasonValid } from '@/src/components/common/ActionConfirmDialog';

describe('ActionConfirmDialog validation helper', () => {
  it('allows empty reason when requireReason is false or undefined', () => {
    expect(isConfirmReasonValid(false, '')).toBe(true);
    expect(isConfirmReasonValid(undefined, '   ')).toBe(true);
    expect(isConfirmReasonValid(false, 'ok')).toBe(true);
  });

  it('requires at least minLength non-whitespace characters when requireReason is true', () => {
    expect(isConfirmReasonValid(true, '')).toBe(false);
    expect(isConfirmReasonValid(true, '   ')).toBe(false);
    expect(isConfirmReasonValid(true, 'ab')).toBe(false);
    expect(isConfirmReasonValid(true, '  ab  ')).toBe(false);
    expect(isConfirmReasonValid(true, 'abc')).toBe(true);
    expect(isConfirmReasonValid(true, '  Customer canceled order  ')).toBe(true);
  });

  it('respects custom minimum reason lengths and clamps < 1 to 1', () => {
    expect(isConfirmReasonValid(true, 'a', 2)).toBe(false);
    expect(isConfirmReasonValid(true, 'ok', 2)).toBe(true);
    expect(isConfirmReasonValid(true, 'x', 0)).toBe(true);
    expect(isConfirmReasonValid(true, '', 0)).toBe(false);
  });
});
