import { Router } from 'express';
import {
  getRouteVehiclesAndAssumptions,
  listRoutePlans,
  optimizeMultiRoute,
  recommendRoute,
  saveRoutePlan,
} from '../controllers/routeController.js';
import { validateBody } from '../middleware/validate.js';
import {
  optimizeMultiRouteSchema,
  recommendRouteSchema,
  saveRoutePlanSchema,
} from '../validators/routeValidators.js';

const router = Router();

router.get('/vehicles', getRouteVehiclesAndAssumptions);
router.post('/recommend', validateBody(recommendRouteSchema), recommendRoute);
router.post('/optimize-multi', validateBody(optimizeMultiRouteSchema), optimizeMultiRoute);
router.get('/plans', listRoutePlans);
router.post('/plans', validateBody(saveRoutePlanSchema), saveRoutePlan);

export default router;
