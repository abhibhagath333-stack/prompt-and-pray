import { Router } from 'express';
import {
  acknowledgeInventoryAlert,
  confirmAlertReplenishmentProposal,
  getMonitorStatus,
  listInventoryAlerts,
  reopenInventoryAlert,
  resolveInventoryAlert,
  triggerManualMonitorScan,
  updateMonitorPolicy,
} from '../controllers/automationController.js';
import { requireDatabase } from '../middleware/requireDatabase.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import {
  acknowledgeAlertSchema,
  confirmProposalSchema,
  listInventoryAlertsQuerySchema,
  resolveAlertSchema,
  updateMonitorPolicySchema,
} from '../validators/automationValidators.js';

const router = Router();

router.use(requireDatabase);

router.get('/inventory/status', getMonitorStatus);
router.patch('/inventory/policy', validateBody(updateMonitorPolicySchema), updateMonitorPolicy);
router.post('/inventory/scan', triggerManualMonitorScan);
router.get('/inventory/alerts', validateQuery(listInventoryAlertsQuerySchema), listInventoryAlerts);
router.patch(
  '/inventory/alerts/:alertId/acknowledge',
  validateBody(acknowledgeAlertSchema),
  acknowledgeInventoryAlert
);
router.patch(
  '/inventory/alerts/:alertId/resolve',
  validateBody(resolveAlertSchema),
  resolveInventoryAlert
);
router.patch('/inventory/alerts/:alertId/reopen', reopenInventoryAlert);
router.post(
  '/inventory/alerts/:alertId/confirm-proposal',
  validateBody(confirmProposalSchema),
  confirmAlertReplenishmentProposal
);

export default router;
