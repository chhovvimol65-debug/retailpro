import { Router } from 'express';
import { registerPurchasingOrdersRoutes } from './routes-orders';
import { registerPurchasingReceivingRoutes } from './routes-receiving';
import { registerPurchasingShippingRoutes } from './routes-shipping';
import { registerPurchasingSuppliersAndBudgetsRoutes } from './routes-suppliers-budgets';

export function createPhase4PurchasingRouter(): Router {
  const router = Router();
  registerPurchasingSuppliersAndBudgetsRoutes(router);
  registerPurchasingOrdersRoutes(router);
  registerPurchasingShippingRoutes(router);
  registerPurchasingReceivingRoutes(router);
  return router;
}
