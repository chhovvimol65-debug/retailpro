# RetailPro Database Migration Guide

## Safety Rules

1. Never execute unreviewed or destructive SQL against production.
2. Always back up the database before applying migrations.
3. Apply migrations in order (`0001_phase1_foundation.sql`, then `seed.sql`).

## Rollback Plan for `0001_phase1_foundation.sql`

Because `0001_phase1_foundation.sql` introduces only new tables, enums, functions, and triggers in an empty schema, rollback (if ever needed on a fresh staging environment) drops these objects in reverse dependency order inside a transaction after confirming no production business data exists.
