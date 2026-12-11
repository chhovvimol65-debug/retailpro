import { Router } from 'express';
import { registerAdminBackupsAndReconciliationRoutes } from './routes-backups-reconciliation';
import { registerAdminFilesAndSettingsRoutes } from './routes-files-settings';
import { registerAdminNotificationsAndSearchRoutes } from './routes-notifications-search';

export function createPhase7AdminRouter(): Router {
  const router = Router();
  registerAdminNotificationsAndSearchRoutes(router);
  registerAdminFilesAndSettingsRoutes(router);
  registerAdminBackupsAndReconciliationRoutes(router);
  return router;
}
