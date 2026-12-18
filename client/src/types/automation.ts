export type InventoryAlertStatus = 'Active' | 'Acknowledged' | 'Resolved';
export type ProposalStatus = 'None' | 'Draft' | 'Confirmed' | 'Dismissed';

export interface ReplenishmentProposal {
  proposalStatus: ProposalStatus;
  suggestedSupplierId: string | null;
  suggestedSupplierName: string | null;
  suggestedOrderQty: number;
  estimatedCostInr: number;
  promisedLeadTimeDays: number | null;
  reason: string | null;
  confirmedShipmentId: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
}

export interface InventoryAlertRecord {
  _id?: string;
  alertId: string;
  fingerprint: string;
  productId: string;
  sku: string;
  productName: string;
  warehouse: string;
  quantityUnit: string;
  alertType: string;
  severity: 'Warning' | 'Critical';
  status: InventoryAlertStatus;
  riskStatus: string;
  availableStock: number;
  incomingStock: number;
  reorderPoint: number;
  recoveryTargetStock: number;
  daysRemaining: number | null;
  recommendedAction: string;
  reasons: string[];
  replenishmentProposal: ReplenishmentProposal;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  acknowledgementNote: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionType: 'auto_recovered' | 'manual' | null;
  resolutionNote: string | null;
  reopenedAt: string | null;
  escalationCount: number;
  detectedAt: string;
  lastEvaluatedAt: string;
}

export interface MonitorRunSummary {
  runId: string;
  instanceId: string;
  trigger: 'scheduler' | 'manual_api' | 'event_sync';
  startedAt: string;
  finishedAt: string;
  itemsScanned: number;
  alertsCreated: number;
  alertsUpdated: number;
  alertsAutoResolved: number;
  proposalsDrafted: number;
}

export interface MonitorStatusSnapshot {
  instanceId: string;
  schedulerActive: boolean;
  leaseMode: string;
  policy: {
    enabled: boolean;
    intervalSeconds: number;
    autoDispatchReplenishment: boolean;
    recoveryBufferPct: number;
    manualResolveCooldownMinutes: number;
    leaseHolderId: string | null;
    leaseExpiresAt: string | null;
    lastRunAt: string | null;
  };
  counts: {
    active: number;
    acknowledged: number;
    resolved: number;
    criticalOpen: number;
    draftProposals: number;
  };
  recentRuns: MonitorRunSummary[];
}
