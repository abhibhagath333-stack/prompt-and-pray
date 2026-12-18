import { z } from 'zod';
import {
  INVENTORY_ALERT_STATUSES,
  INVENTORY_ALERT_TYPES,
} from '../models/InventoryAlert.js';

export const updateMonitorPolicySchema = z
  .object({
    enabled: z.boolean().optional(),
    intervalSeconds: z.number().int().min(15).max(3600).optional(),
    autoDispatchReplenishment: z.literal(false).optional(),
    recoveryBufferPct: z.number().min(0).max(100).optional(),
    manualResolveCooldownMinutes: z.number().int().min(5).max(10080).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one policy field to update.',
  });

export const listInventoryAlertsQuerySchema = z.object({
  status: z.enum(['All', ...INVENTORY_ALERT_STATUSES]).default('All'),
  severity: z.enum(['All', 'Warning', 'Critical']).default('All'),
  alertType: z.enum(['All', ...INVENTORY_ALERT_TYPES]).default('All'),
  productId: z.string().trim().toUpperCase().optional(),
});

export const acknowledgeAlertSchema = z.object({
  acknowledgedBy: z.string().trim().min(2).max(120).default('Operations Operator'),
  note: z.string().trim().max(400).optional(),
});

export const resolveAlertSchema = z.object({
  resolvedBy: z.string().trim().min(2).max(120).default('Operations Operator'),
  resolutionNote: z.string().trim().max(400).optional(),
});

export const confirmProposalSchema = z.object({
  confirmedBy: z.string().trim().min(2).max(120).default('Inventory Manager'),
});

export type UpdateMonitorPolicyInput = z.infer<typeof updateMonitorPolicySchema>;
export type ListInventoryAlertsQuery = z.infer<typeof listInventoryAlertsQuerySchema>;
export type AcknowledgeAlertInput = z.infer<typeof acknowledgeAlertSchema>;
export type ResolveAlertInput = z.infer<typeof resolveAlertSchema>;
export type ConfirmProposalInput = z.infer<typeof confirmProposalSchema>;
