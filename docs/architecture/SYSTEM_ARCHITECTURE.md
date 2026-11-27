# RetailPro System Architecture

## 1. Runtime & Technology Alignment

Within the AI Studio Web runtime, RetailPro runs as a **Modular Monolith** built on:

- **Frontend**: React 19, TypeScript (Strict Mode), Tailwind CSS v4, React Hook Form
- **Server Runtime**: Express (`server.ts`) mounting Vite middleware in development and serving `/api/*` endpoints on port `3000`
- **Database & Auth Target**: Supabase PostgreSQL, Supabase Auth, Supabase Storage, Row-Level Security (RLS)
- **Validation & Testing**: Zod v4, Vitest

> **Runtime Adaptation Note**: Rather than Next.js App Router, this workspace executes on Vite + React 19 + Express (`server.ts`) to remain fully compatible with the AI Studio host runtime while maintaining identical Modular Monolith boundaries, server-side secret isolation (`SUPABASE_SERVICE_ROLE_KEY`), and Supabase PostgreSQL architecture.

## 2. Layered Architecture

1. **Presentation Layer** (`src/components/`, `src/modules/*/`, `src/i18n/`, `messages/`)
   - Bilingual Khmer/English UI, Light/Dark/System themes, responsive layouts, accessible forms.
2. **Application Layer** (`server.ts`, `src/modules/auth/server-guard.ts`, `src/lib/validation/`)
   - HTTP API routes, Bearer JWT verification, server-side RBAC checks, Zod input validation.
3. **Business Logic Layer** (`src/services/`, `src/lib/permissions/rbac.ts`, `src/lib/utils/currency.ts`)
   - RBAC precedence, last-Admin guard, USD/KHR FX snapshot conversions, audit payload normalization.
4. **Data Access Layer** (`supabase/migrations/`, `src/lib/supabase/`)
   - PostgreSQL DDL, RLS policies, PL/pgSQL functions & triggers, strict browser/server client separation.
5. **Infrastructure Layer** (`src/lib/errors/`, `src/lib/logging/`, `tests/`)
   - Centralized bilingual `AppError`, secret-redacting JSON logger, Vitest unit suite.

## 3. Core Architectural Invariants Preserved

- Single warehouse only (`WH-MAIN`) with internal Rack/Shelf/Bin locations.
- Tax/VAT, staff attendance, multi-branch transfers, and automatic cash drawer integration are excluded.
- SKU sequences (`sku_settings`) and document numbering (`document_sequences`) are strictly separated.
- Historical FX rates and cost snapshots are never rewritten retroactively.
