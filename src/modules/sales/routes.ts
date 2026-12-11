import { Router } from 'express';
import { registerSalesCashSessionRoutes } from './routes-cash-sessions';
import { registerSalesCustomersAndPosRoutes } from './routes-customers-pos';
import { registerSalesOrdersAndCodRoutes } from './routes-orders-cod';
import { registerSalesReturnsAndVoidRoutes } from './routes-returns-voids';
import { createCourierShipmentsRouter } from './shipments-routes';

export {
  canViewSaleCostSnapshot,
  sanitizePostgrestSearchTerm,
  stripCostSnapshotFromSale,
} from './routes-shared';

export function createPhase5SalesRouter(): Router {
  const router = Router();
  registerSalesCustomersAndPosRoutes(router);
  registerSalesCashSessionRoutes(router);
  registerSalesOrdersAndCodRoutes(router);
  registerSalesReturnsAndVoidRoutes(router);
  router.use(createCourierShipmentsRouter());
  return router;
}
