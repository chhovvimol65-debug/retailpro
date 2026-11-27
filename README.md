# RetailPro — POS, Inventory & Financial Management System

**Current Phase:** Phase 8 — Production Readiness, Reconciliation, Khmer/Thermal Print & Deployment

RetailPro is a bilingual (Khmer / English) POS, Inventory, Purchasing, Payments/Accounting, Reporting, and Administration system built for bag retail and wholesale operations in a single warehouse (`WH-MAIN`).

## Technology Stack

- **Frontend:** React 19, TypeScript (strict), Tailwind CSS v4 (`Noto Sans Khmer`, `Plus Jakarta Sans`, `JetBrains Mono`)
- **Backend API:** Express (`server.ts` + `api/index.ts` for Vercel serverless)
- **Database & Auth:** Supabase PostgreSQL + Supabase Auth + RLS + Private Storage (`retailpro-private`)
- **Exports & Printing:** `exceljs` `.xlsx` spreadsheets, A4 Portrait/Landscape Khmer PDF print styles, and `58mm`/`80mm` Thermal POS receipts
- **Testing:** Vitest unit and Express HTTP API integration suites

## Scripts

- `npm run dev` — Start Express + Vite dev server on port `3000`
- `npm run typecheck` (`npm run lint`) — Run strict TypeScript check (`tsc --noEmit`)
- `npm run build` — Build production client bundle into `dist/`
- `npm start` — Run Express production server on port `3000`
- `npm run test` — Run all Vitest unit and integration suites

## Deployment & Operations

- See `docs/deployment/PRODUCTION_DEPLOYMENT.md` for Supabase migrations/seeds, environment variable isolation, Vercel deployment (`vercel.json`), and pre-launch reconciliation verification.
- See `docs/PROJECT_PROGRESS.md` and `docs/CHANGELOG.md` for phase-by-phase implementation history.
