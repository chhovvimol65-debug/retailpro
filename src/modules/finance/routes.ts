import { Router } from 'express';
import { registerFinanceExpensesRoutes } from './routes-expenses';
import { registerFinanceLedgerRoutes } from './routes-ledger';
import { registerFinancePayablesRoutes } from './routes-payables';
import { registerFinancePaymentsRoutes } from './routes-payments';

export function createPhase6FinanceRouter(): Router {
  const router = Router();
  registerFinancePayablesRoutes(router);
  registerFinancePaymentsRoutes(router);
  registerFinanceExpensesRoutes(router);
  registerFinanceLedgerRoutes(router);
  return router;
}
