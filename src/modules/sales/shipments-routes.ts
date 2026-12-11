import { Router } from 'express';
import { registerShipmentsAiRoutes } from './shipments-ai-routes';
import { registerShipmentsCrudRoutes } from './shipments-crud-routes';
import { registerShipmentsExceptionsRoutes } from './shipments-exceptions-routes';
import { registerShipmentsPayoutRoutes } from './shipments-payout-routes';

export { mapCourierShipmentRow } from './shipments-shared';

export function createCourierShipmentsRouter(): Router {
  const router = Router();
  registerShipmentsExceptionsRoutes(router);
  registerShipmentsAiRoutes(router);
  registerShipmentsPayoutRoutes(router);
  registerShipmentsCrudRoutes(router);
  return router;
}
