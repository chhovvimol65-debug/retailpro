export interface LegacyUserRow {
  id: string;
  email?: string | null;
  created_at?: string | null;
}

/**
 * Mirrors supabase/migrations/0008_username_login.sql normalization so that
 * existing accounts resolve to the exact same initial username both before and
 * after 0008_username_login.sql is executed.
 */
export function deriveBaseUsernameFromEmail(
  email: string | null | undefined,
  id: string,
): string {
  const local = String(email ?? '').split('@')[0]?.toLowerCase() ?? '';
  const cleaned = local
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');

  if (cleaned.length >= 3) {
    return cleaned.slice(0, 24);
  }

  const base = cleaned || 'user';
  const suffix = id.replace(/-/g, '').slice(0, 4) || '0001';
  return `${base}_${suffix}`.slice(0, 24);
}

export function resolveLegacyUsernameMap(rows: readonly LegacyUserRow[]): Map<string, string> {
  const sorted = [...rows].sort((a, b) => {
    const timeA = a.created_at ? Date.parse(a.created_at) : 0;
    const timeB = b.created_at ? Date.parse(b.created_at) : 0;
    if (timeA !== timeB) return timeA - timeB;
    return a.id.localeCompare(b.id);
  });

  const baseCounts = new Map<string, number>();
  const used = new Set<string>();
  const result = new Map<string, string>();

  for (const row of sorted) {
    const base = deriveBaseUsernameFromEmail(row.email, row.id);
    const rank = (baseCounts.get(base) ?? 0) + 1;
    baseCounts.set(base, rank);

    let candidate = rank === 1 ? base : `${base}_${rank}`;
    if (used.has(candidate)) {
      const suffix = row.id.replace(/-/g, '').slice(0, 7) || String(rank);
      candidate = `${candidate.slice(0, 24)}_${suffix}`;
    }
    used.add(candidate);
    result.set(row.id, candidate);
  }

  return result;
}
