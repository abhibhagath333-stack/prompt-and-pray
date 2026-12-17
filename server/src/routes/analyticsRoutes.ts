import { Router } from 'express';
import { getOverviewAnalytics } from '../controllers/analyticsController.js';
import { requireDatabase } from '../middleware/requireDatabase.js';

const router = Router();

router.use(requireDatabase);
router.get('/overview', getOverviewAnalytics);

export default router;
