import { Router } from 'express';
import { registerAuthRbacRoutes } from '@/src/modules/auth/routes-rbac';
import { registerAuthSessionRoutes } from '@/src/modules/auth/routes-session';
import {
  invalidateActiveAdminsCache,
  mapSupabasePasswordResetError,
} from '@/src/modules/auth/routes-shared';

export { invalidateActiveAdminsCache, mapSupabasePasswordResetError };

export function createPhase2AuthRouter(): Router {
  const router = Router();
  registerAuthSessionRoutes(router);
  registerAuthRbacRoutes(router);
  return router;
}
