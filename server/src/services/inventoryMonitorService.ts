import crypto from 'node:crypto';
import os from 'node:os';
import type { Server as SocketIOServer } from 'socket.io';
import {
  InventoryAlert,
  type IInventoryAlert,
  type InventoryAlertType,
} from '../models/InventoryAlert.js';
import { MonitorPolicy, type IMonitorPolicy } from '../models/MonitorPolicy.js';
import { Shipment, type IShipment } from '../models/Shipment.js';
import { Supplier, type ISupplier } from '../models/Supplier.js';
import { AppError } from '../middleware/validate.js';
import {
  emitMonitorEvent,
  emitShipmentEvent,
} from '../sockets/trackingSocket.js';
import {
  INDIAN_CITY_HUBS,
  calculateRoadDistanceKm,
  toGeoLocationDetail,
} from '../seed/indiaCities.js';
import type { EnrichedInventoryItem } from './inventoryEngine.js';
import {
  getEnrichedInventoryList,
  syncInventoryForShipment,
} from './inventorySyncService.js';
import {
  buildSupplierRecommendationsForItem,
  getAllEnrichedSuppliers,
  type EnrichedSupplierScorecard,
} from './supplierScorecardService.js';

export const DEFAULT_POLICY_KEY = 'DEFAULT_INVENTORY_MONITOR';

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
  recentRuns: IMonitorPolicy['recentRuns'];
}

export async function ensureMonitorPolicy(): Promise<IMonitorPolicy> {
  const existing = await MonitorPolicy.findOneAndUpdate(
    { policyKey: DEFAULT_POLICY_KEY },
    {
      $setOnInsert: {
        policyKey: DEFAULT_POLICY_KEY,
        enabled: true,
        intervalSeconds: 60,
        // Enforce manual confirmation before order dispatch by default
        autoDispatchReplenishment: false,
        recoveryBufferPct: 15,
        manualResolveCooldownMinutes: 1440,
      },
    },
    { upsert: true, new: true }
  );
  return existing;
}

/**
 * Atomic MongoDB lease acquisition prevents multiple server instances from running
 * overlapping scheduled monitor sweeps simultaneously.
 */
export async function tryAcquireMonitorLease(
  instanceId: string,
  leaseDurationMs = 55000,
  now = new Date()
): Promise<boolean> {
  await ensureMonitorPolicy();
  const expiresAt = new Date(now.getTime() + leaseDurationMs);

  const acquired = await MonitorPolicy.findOneAndUpdate(
    {
      policyKey: DEFAULT_POLICY_KEY,
      $or: [
        { leaseExpiresAt: null },
        { leaseExpiresAt: { $lte: now } },
        { leaseHolderId: instanceId },
      ],
    },
    {
      $set: {
        leaseHolderId: instanceId,
        leaseExpiresAt: expiresAt,
      },
    },
    { new: true }
  ).lean<IMonitorPolicy>();

  return Boolean(acquired && acquired.leaseHolderId === instanceId);
}

export async function releaseMonitorLease(instanceId: string): Promise<void> {
  await MonitorPolicy.updateOne(
    { policyKey: DEFAULT_POLICY_KEY, leaseHolderId: instanceId },
    { $set: { leaseHolderId: null, leaseExpiresAt: null } }
  );
}

function classifyPrimaryStockCondition(item: EnrichedInventoryItem): {
  breached: boolean;
  alertType: InventoryAlertType | null;
  severity: 'Warning' | 'Critical';
  reasons: string[];
} {
  const status = item.prediction.riskStatus;
  if (status === 'Healthy') {
    return { breached: false, alertType: null, severity: 'Warning', reasons: [] };
  }

  if (status === 'Stockout Predicted') {
    return {
      breached: true,
      alertType: 'Stockout Predicted',
      severity: 'Critical',
      reasons: item.prediction.riskReasons,
    };
  }
  if (status === 'Critical') {
    return {
      breached: true,
      alertType: 'Critical Stock',
      severity: 'Critical',
      reasons: item.prediction.riskReasons,
    };
  }
  if (item.availableStock <= item.prediction.reorderPoint) {
    return {
      breached: true,
      alertType: 'Reorder Point Breached',
      severity: 'Warning',
      reasons: item.prediction.riskReasons,
    };
  }

  return {
    breached: true,
    alertType: 'Low Stock',
    severity: 'Warning',
    reasons: item.prediction.riskReasons,
  };
}

function buildDraftProposalForItem(
  item: EnrichedInventoryItem,
  scorecards: EnrichedSupplierScorecard[]
): IInventoryAlert['replenishmentProposal'] | null {
  if (!item.recommendation.needsReorder || item.recommendation.recommendedReorderQty <= 0) {
    return null;
  }

  // Never draft a duplicate proposal if an active/unconfirmed shipment already exists for this SKU
  const hasOpenShipmentOrPendingReceipt = item.linkedShipments.some(
    (s) =>
      ['Processing', 'Dispatched', 'In Transit', 'Delayed'].includes(s.status) ||
      (s.status === 'Delivered' && !s.inventoryReceived)
  );
  if (hasOpenShipmentOrPendingReceipt) {
    return null;
  }

  const candidates = buildSupplierRecommendationsForItem(
    {
      productId: item.productId,
      productCategory: item.productCategory,
      unitCostInr: item.unitCostInr,
      supplierName: item.supplierName,
      averageDailyDemand: item.averageDailyDemand,
      supplierLeadTimeDays: item.supplierLeadTimeDays,
      availableStock: item.availableStock,
      daysRemaining: item.prediction.daysRemaining,
      recommendedReorderQty: item.recommendation.recommendedReorderQty,
    },
    scorecards
  );

  const chosen = candidates.find((c) => c.recommended && c.supplierStatus === 'Active' && c.productAvailable);
  const qty = item.recommendation.recommendedReorderQty;
  const estCost = chosen ? chosen.estimatedOrderCostInr : item.recommendation.estimatedReorderCostInr;

  return {
    proposalStatus: 'Draft',
    suggestedSupplierId: chosen?.supplierId ?? null,
    suggestedSupplierName: chosen?.supplierName ?? item.recommendation.preferredSupplier,
    suggestedOrderQty: qty,
    estimatedCostInr: estCost,
    promisedLeadTimeDays: chosen?.promisedLeadTimeDays ?? item.recommendation.supplierLeadTimeDays,
    reason: chosen
      ? `Draft proposal via ${chosen.supplierName} (${chosen.performanceStatus}, ${chosen.promisedLeadTimeDays}d lead, ${chosen.unitCostInr} INR/unit). Manual confirmation required before dispatch.`
      : `Draft proposal for ${qty} ${item.quantityUnit}. Manual supplier review & confirmation required.`,
    confirmedShipmentId: null,
    confirmedAt: null,
    confirmedBy: null,
  };
}

class InventoryMonitorService {
  public readonly instanceId = `${os.hostname()}-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
  private timer: NodeJS.Timeout | null = null;
  private schedulerActive = false;
  private sweepInFlight = false;
  private ioRef: SocketIOServer | undefined;

  public async start(io?: SocketIOServer): Promise<void> {
    this.ioRef = io;
    if (this.schedulerActive) return;

    const policy = await ensureMonitorPolicy();
    this.schedulerActive = true;
    const intervalMs = Math.max(15, policy.intervalSeconds) * 1000;

    this.timer = setInterval(() => {
      void this.runScheduledTick();
    }, intervalMs);
    this.timer.unref();
  }

  public async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.schedulerActive = false;
    await releaseMonitorLease(this.instanceId).catch(() => undefined);
  }

  public async reschedule(io?: SocketIOServer): Promise<void> {
    if (io) this.ioRef = io;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.schedulerActive = false;
    await this.start(this.ioRef);
  }

  private async runScheduledTick(): Promise<void> {
    const policy = await ensureMonitorPolicy();
    if (!policy.enabled) return;

    // Reschedule timer cleanly if intervalSeconds changed in policy
    const currentMs = Math.max(15, policy.intervalSeconds) * 1000;
    const leaseMs = Math.max(10000, currentMs - 5000);
    const wonLease = await tryAcquireMonitorLease(this.instanceId, leaseMs);
    if (!wonLease) return;

    await this.runSweep('scheduler', this.ioRef);
  }

  public async getStatusSnapshot(): Promise<MonitorStatusSnapshot> {
    const policy = await ensureMonitorPolicy();
    const [active, acknowledged, resolved, criticalOpen, draftProposals] = await Promise.all([
      InventoryAlert.countDocuments({ status: 'Active' }),
      InventoryAlert.countDocuments({ status: 'Acknowledged' }),
      InventoryAlert.countDocuments({ status: 'Resolved' }),
      InventoryAlert.countDocuments({
        status: { $in: ['Active', 'Acknowledged'] },
        severity: 'Critical',
      }),
      InventoryAlert.countDocuments({
        status: { $in: ['Active', 'Acknowledged'] },
        'replenishmentProposal.proposalStatus': 'Draft',
      }),
    ]);

    return {
      instanceId: this.instanceId,
      schedulerActive: this.schedulerActive,
      leaseMode: 'MongoDB distributed atomic lease lock (preventing duplicate multi-instance ticks)',
      policy: {
        enabled: policy.enabled,
        intervalSeconds: policy.intervalSeconds,
        autoDispatchReplenishment: policy.autoDispatchReplenishment,
        recoveryBufferPct: policy.recoveryBufferPct,
        manualResolveCooldownMinutes: policy.manualResolveCooldownMinutes,
        leaseHolderId: policy.leaseHolderId,
        leaseExpiresAt: policy.leaseExpiresAt ? policy.leaseExpiresAt.toISOString() : null,
        lastRunAt: policy.lastRunAt ? policy.lastRunAt.toISOString() : null,
      },
      counts: {
        active,
        acknowledged,
        resolved,
        criticalOpen,
        draftProposals,
      },
      recentRuns: policy.recentRuns || [],
    };
  }

  public async runSweep(
    trigger: 'scheduler' | 'manual_api' | 'event_sync',
    io?: SocketIOServer
  ) {
    if (this.sweepInFlight) {
      return null;
    }

    this.sweepInFlight = true;
    const startedAt = new Date();
    const activeIo = io ?? this.ioRef;

    try {
      const policy = await ensureMonitorPolicy();
      const [items, scorecards, openAlerts] = await Promise.all([
        getEnrichedInventoryList(),
        getAllEnrichedSuppliers(),
        InventoryAlert.find({ status: { $in: ['Active', 'Acknowledged'] } }),
      ]);

      const openByFingerprint = new Map<string, IInventoryAlert>();
      for (const a of openAlerts) {
        openByFingerprint.set(a.fingerprint, a);
      }

      let alertsCreated = 0;
      let alertsUpdated = 0;
      let alertsAutoResolved = 0;
      let proposalsDrafted = 0;

      for (const item of items) {
        const recoveryTarget = Math.ceil(
          Math.max(item.prediction.reorderPoint, item.minimumThreshold) *
            (1 + policy.recoveryBufferPct / 100)
        );

        // -----------------------------------------------------------
        // 1. Primary Stock Health Condition (Low/ROP/Critical/Stockout)
        // -----------------------------------------------------------
        const stockFingerprint = `${item.productId}:STOCK_HEALTH`;
        const stockCond = classifyPrimaryStockCondition(item);
        const existingStockAlert = openByFingerprint.get(stockFingerprint);

        if (stockCond.breached && stockCond.alertType) {
          const draftProposal = buildDraftProposalForItem(item, scorecards);

          if (existingStockAlert) {
            const escalatedFromWarning =
              existingStockAlert.severity === 'Warning' && stockCond.severity === 'Critical';
            const nextStatus =
              escalatedFromWarning && existingStockAlert.status === 'Acknowledged'
                ? 'Active'
                : existingStockAlert.status;

            // Preserve Confirmed/Dismissed proposal state; only draft if None and eligible
            const currentPropStatus = existingStockAlert.replenishmentProposal?.proposalStatus || 'None';
            let nextProposal = existingStockAlert.replenishmentProposal;
            if (currentPropStatus === 'None' && draftProposal) {
              nextProposal = draftProposal;
              proposalsDrafted += 1;
            } else if (
              currentPropStatus === 'Draft' &&
              !draftProposal &&
              item.linkedShipments.some((s) =>
                ['Processing', 'Dispatched', 'In Transit', 'Delayed'].includes(s.status)
              )
            ) {
              // Cancel stale draft if an active shipment already exists in transit
              nextProposal = {
                ...existingStockAlert.replenishmentProposal,
                proposalStatus: 'None',
                reason: 'Active replenishment shipment already in transit.',
              };
            }

            existingStockAlert.alertType = stockCond.alertType;
            existingStockAlert.severity = stockCond.severity;
            existingStockAlert.status = nextStatus;
            existingStockAlert.riskStatus = item.prediction.riskStatus;
            existingStockAlert.availableStock = item.availableStock;
            existingStockAlert.incomingStock = item.incomingStock;
            existingStockAlert.reorderPoint = item.prediction.reorderPoint;
            existingStockAlert.recoveryTargetStock = recoveryTarget;
            existingStockAlert.daysRemaining = item.prediction.daysRemaining;
            existingStockAlert.recommendedAction = item.recommendation.recommendedAction;
            existingStockAlert.reasons = stockCond.reasons;
            existingStockAlert.replenishmentProposal = nextProposal;
            existingStockAlert.lastEvaluatedAt = startedAt;
            if (escalatedFromWarning) {
              existingStockAlert.escalationCount += 1;
            }

            await existingStockAlert.save();
            alertsUpdated += 1;
          } else {
            // Respect manual resolution cooldown unless strict escalation or >10% stock drop
            const recentManualResolved = await InventoryAlert.findOne({
              fingerprint: stockFingerprint,
              status: 'Resolved',
              resolutionType: 'manual',
            })
              .sort({ resolvedAt: -1 })
              .lean<IInventoryAlert>();

            const cooldownMs = policy.manualResolveCooldownMinutes * 60000;
            const withinCooldown = Boolean(
              recentManualResolved?.resolvedAt &&
                startedAt.getTime() - new Date(recentManualResolved.resolvedAt).getTime() <
                  cooldownMs
            );
            const strictEscalation = Boolean(
              recentManualResolved &&
                ((recentManualResolved.severity === 'Warning' &&
                  stockCond.severity === 'Critical') ||
                  item.availableStock < Math.floor(recentManualResolved.availableStock * 0.9))
            );

            if (!withinCooldown || strictEscalation) {
              await InventoryAlert.create({
                alertId: `IALT-${item.productId}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
                fingerprint: stockFingerprint,
                productId: item.productId,
                sku: item.sku,
                productName: item.productName,
                warehouse: item.warehouse,
                quantityUnit: item.quantityUnit,
                alertType: stockCond.alertType,
                severity: stockCond.severity,
                status: 'Active',
                riskStatus: item.prediction.riskStatus,
                availableStock: item.availableStock,
                incomingStock: item.incomingStock,
                reorderPoint: item.prediction.reorderPoint,
                recoveryTargetStock: recoveryTarget,
                daysRemaining: item.prediction.daysRemaining,
                recommendedAction: item.recommendation.recommendedAction,
                reasons: stockCond.reasons,
                replenishmentProposal: draftProposal || { proposalStatus: 'None' },
                detectedAt: startedAt,
                lastEvaluatedAt: startedAt,
              });
              alertsCreated += 1;
              if (draftProposal) proposalsDrafted += 1;
            }
          }
        } else if (existingStockAlert) {
          // Auto-resolve ONLY after passing hysteresis recovery target to prevent threshold flapping
          const recoveredAboveBuffer =
            item.prediction.riskStatus === 'Healthy' && item.availableStock >= recoveryTarget;
          if (recoveredAboveBuffer) {
            existingStockAlert.status = 'Resolved';
            existingStockAlert.resolutionType = 'auto_recovered';
            existingStockAlert.resolvedAt = startedAt;
            existingStockAlert.resolvedBy = 'Automated Inventory Monitor';
            existingStockAlert.resolutionNote = `Available stock (${item.availableStock} ${item.quantityUnit}) recovered at/above ${recoveryTarget} (${policy.recoveryBufferPct}% hysteresis buffer above threshold).`;
            existingStockAlert.availableStock = item.availableStock;
            existingStockAlert.incomingStock = item.incomingStock;
            existingStockAlert.lastEvaluatedAt = startedAt;
            await existingStockAlert.save();
            alertsAutoResolved += 1;
          } else {
            // In hysteresis buffer band: update metrics silently without flapping
            existingStockAlert.availableStock = item.availableStock;
            existingStockAlert.incomingStock = item.incomingStock;
            existingStockAlert.lastEvaluatedAt = startedAt;
            await existingStockAlert.save();
            alertsUpdated += 1;
          }
        }

        // -----------------------------------------------------------
        // 2. Replenishment Disruption Impact (Delayed / Missing shipment)
        // -----------------------------------------------------------
        const impactFingerprint = `${item.productId}:REPLENISHMENT_IMPACT`;
        const hasDisruption =
          item.prediction.hasMissingReplenishment || item.prediction.hasDelayedReplenishment;
        const existingImpact = openByFingerprint.get(impactFingerprint);

        if (hasDisruption) {
          const isMissing = item.prediction.hasMissingReplenishment;
          const impactType: InventoryAlertType = isMissing
            ? 'Missing Replenishment Exposure'
            : 'Delayed Replenishment Impact';
          const impactSeverity = isMissing ? 'Critical' : 'Warning';
          const impactReasons = item.prediction.riskReasons.filter(
            (r) => r.toLowerCase().includes('missing') || r.toLowerCase().includes('delayed')
          );

          if (existingImpact) {
            const escalated =
              existingImpact.severity === 'Warning' && impactSeverity === 'Critical';
            existingImpact.alertType = impactType;
            existingImpact.severity = impactSeverity;
            if (escalated && existingImpact.status === 'Acknowledged') {
              existingImpact.status = 'Active';
            }
            existingImpact.riskStatus = item.prediction.riskStatus;
            existingImpact.availableStock = item.availableStock;
            existingImpact.incomingStock = item.incomingStock;
            existingImpact.daysRemaining = item.prediction.daysRemaining;
            existingImpact.recommendedAction = item.recommendation.recommendedAction;
            existingImpact.reasons = impactReasons.length > 0 ? impactReasons : item.prediction.riskReasons;
            existingImpact.lastEvaluatedAt = startedAt;
            await existingImpact.save();
            alertsUpdated += 1;
          } else {
            await InventoryAlert.create({
              alertId: `IALT-${item.productId}-IMP-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
              fingerprint: impactFingerprint,
              productId: item.productId,
              sku: item.sku,
              productName: item.productName,
              warehouse: item.warehouse,
              quantityUnit: item.quantityUnit,
              alertType: impactType,
              severity: impactSeverity,
              status: 'Active',
              riskStatus: item.prediction.riskStatus,
              availableStock: item.availableStock,
              incomingStock: item.incomingStock,
              reorderPoint: item.prediction.reorderPoint,
              recoveryTargetStock: recoveryTarget,
              daysRemaining: item.prediction.daysRemaining,
              recommendedAction: item.recommendation.recommendedAction,
              reasons: impactReasons.length > 0 ? impactReasons : item.prediction.riskReasons,
              replenishmentProposal: { proposalStatus: 'None' },
              detectedAt: startedAt,
              lastEvaluatedAt: startedAt,
            });
            alertsCreated += 1;
          }
        } else if (existingImpact) {
          existingImpact.status = 'Resolved';
          existingImpact.resolutionType = 'auto_recovered';
          existingImpact.resolvedAt = startedAt;
          existingImpact.resolvedBy = 'Automated Inventory Monitor';
          existingImpact.resolutionNote =
            'All linked incoming replenishment disruptions resolved or delivered.';
          existingImpact.lastEvaluatedAt = startedAt;
          await existingImpact.save();
          alertsAutoResolved += 1;
        }
      }

      const finishedAt = new Date();
      const runEntry = {
        runId: `RUN-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        instanceId: this.instanceId,
        trigger,
        startedAt,
        finishedAt,
        itemsScanned: items.length,
        alertsCreated,
        alertsUpdated,
        alertsAutoResolved,
        proposalsDrafted,
      };

      await MonitorPolicy.updateOne(
        { policyKey: DEFAULT_POLICY_KEY },
        {
          $set: { lastRunAt: finishedAt },
          $push: {
            recentRuns: {
              $each: [runEntry],
              $slice: -15,
            },
          },
        }
      );

      const snapshot = await this.getStatusSnapshot();
      emitMonitorEvent(activeIo, {
        trigger,
        summary: {
          activeAlerts: snapshot.counts.active,
          acknowledgedAlerts: snapshot.counts.acknowledged,
          criticalAlerts: snapshot.counts.criticalOpen,
          alertsCreated,
          alertsAutoResolved,
          proposalsDrafted,
        },
      });

      return { run: runEntry, status: snapshot };
    } finally {
      this.sweepInFlight = false;
    }
  }

  public async acknowledgeAlert(
    alertId: string,
    acknowledgedBy: string,
    note?: string,
    io?: SocketIOServer
  ): Promise<IInventoryAlert> {
    const alert = await InventoryAlert.findOne({ alertId: alertId.trim().toUpperCase() });
    if (!alert) {
      throw new AppError(404, 'INVENTORY_ALERT_NOT_FOUND', `Inventory alert "${alertId}" not found.`);
    }
    if (alert.status === 'Resolved') {
      throw new AppError(
        400,
        'CANNOT_ACKNOWLEDGE_RESOLVED',
        `Alert ${alert.alertId} is already Resolved. Reopen it before acknowledging.`
      );
    }

    alert.status = 'Acknowledged';
    alert.acknowledgedAt = new Date();
    alert.acknowledgedBy = acknowledgedBy.trim() || 'Operations Operator';
    alert.acknowledgementNote = note?.trim() || 'Alert reviewed and under monitoring.';
    await alert.save();

    emitMonitorEvent(io ?? this.ioRef, { trigger: 'alert_action' });
    return alert;
  }

  public async resolveAlert(
    alertId: string,
    resolvedBy: string,
    resolutionNote?: string,
    io?: SocketIOServer
  ): Promise<IInventoryAlert> {
    const alert = await InventoryAlert.findOne({ alertId: alertId.trim().toUpperCase() });
    if (!alert) {
      throw new AppError(404, 'INVENTORY_ALERT_NOT_FOUND', `Inventory alert "${alertId}" not found.`);
    }

    alert.status = 'Resolved';
    alert.resolutionType = 'manual';
    alert.resolvedAt = new Date();
    alert.resolvedBy = resolvedBy.trim() || 'Operations Operator';
    alert.resolutionNote = resolutionNote?.trim() || 'Manually resolved by operator.';
    await alert.save();

    emitMonitorEvent(io ?? this.ioRef, { trigger: 'alert_action' });
    return alert;
  }

  public async reopenAlert(alertId: string, io?: SocketIOServer): Promise<IInventoryAlert> {
    const alert = await InventoryAlert.findOne({ alertId: alertId.trim().toUpperCase() });
    if (!alert) {
      throw new AppError(404, 'INVENTORY_ALERT_NOT_FOUND', `Inventory alert "${alertId}" not found.`);
    }
    if (alert.status !== 'Resolved') {
      return alert;
    }

    const openConflict = await InventoryAlert.findOne({
      fingerprint: alert.fingerprint,
      status: { $in: ['Active', 'Acknowledged'] },
      _id: { $ne: alert._id },
    }).lean<IInventoryAlert | null>();

    if (openConflict) {
      throw new AppError(
        409,
        'OPEN_ALERT_ALREADY_EXISTS',
        `Cannot reopen ${alert.alertId}: an open alert (${openConflict.alertId}) already tracks ${alert.fingerprint}.`
      );
    }

    alert.status = 'Active';
    alert.reopenedAt = new Date();
    alert.resolvedAt = null;
    alert.resolvedBy = null;
    alert.resolutionType = null;
    alert.resolutionNote = null;
    await alert.save();

    emitMonitorEvent(io ?? this.ioRef, { trigger: 'alert_action' });
    return alert;
  }

  /**
   * Manually confirms a Draft replenishment proposal on an InventoryAlert, creating exactly
   * one Replenishment Shipment and marking proposalStatus = 'Confirmed' atomically.
   */
  public async confirmAlertProposal(
    alertId: string,
    confirmedBy: string,
    io?: SocketIOServer
  ) {
    const activeIo = io ?? this.ioRef;
    const normalizedId = alertId.trim().toUpperCase();
    const existingCheck = await InventoryAlert.findOne({ alertId: normalizedId }).lean<IInventoryAlert>();
    if (!existingCheck) {
      throw new AppError(404, 'INVENTORY_ALERT_NOT_FOUND', `Inventory alert "${alertId}" not found.`);
    }

    if (existingCheck.replenishmentProposal?.proposalStatus === 'Confirmed') {
      throw new AppError(
        409,
        'PROPOSAL_ALREADY_CONFIRMED',
        `Proposal for alert ${existingCheck.alertId} was already dispatched (${existingCheck.replenishmentProposal.confirmedShipmentId}).`
      );
    }

    if (
      !existingCheck.replenishmentProposal ||
      existingCheck.replenishmentProposal.proposalStatus !== 'Draft' ||
      existingCheck.replenishmentProposal.suggestedOrderQty <= 0
    ) {
      throw new AppError(
        400,
        'NO_DRAFT_PROPOSAL',
        `Alert ${existingCheck.alertId} does not have an actionable Draft replenishment proposal.`
      );
    }

    // Atomically claim the Draft proposal so concurrent clicks cannot dispatch two orders
    const alert = await InventoryAlert.findOneAndUpdate(
      {
        alertId: normalizedId,
        'replenishmentProposal.proposalStatus': 'Draft',
      },
      {
        $set: {
          'replenishmentProposal.proposalStatus': 'Confirmed',
          'replenishmentProposal.confirmedAt': new Date(),
          'replenishmentProposal.confirmedBy': confirmedBy.trim() || 'Operations Operator',
        },
      },
      { new: true }
    );

    if (!alert) {
      throw new AppError(
        409,
        'PROPOSAL_ALREADY_CONFIRMED',
        `Proposal for alert ${normalizedId} is already confirmed or modified concurrently.`
      );
    }

    // Prevent duplicate dispatch if an active shipment was created in the meantime
    const openShipment = await Shipment.findOne({
      targetInventoryProductId: alert.productId,
      status: { $in: ['Processing', 'Dispatched', 'In Transit', 'Delayed'] },
    }).lean<IShipment | null>();

    if (openShipment) {
      await InventoryAlert.updateOne(
        { _id: alert._id },
        {
          $set: {
            'replenishmentProposal.proposalStatus': 'Draft',
            'replenishmentProposal.confirmedAt': null,
            'replenishmentProposal.confirmedBy': null,
          },
        }
      );
      throw new AppError(
        409,
        'ACTIVE_REPLENISHMENT_EXISTS',
        `An active replenishment (${openShipment.shipmentId}) is already in flight for ${alert.productId}.`
      );
    }

    const [enrichedItem] = (await getEnrichedInventoryList()).filter(
      (i) => i.productId === alert.productId
    );
    if (!enrichedItem) {
      throw new AppError(404, 'INVENTORY_NOT_FOUND', `Inventory SKU ${alert.productId} not found.`);
    }

    let supplierDoc: ISupplier | null = null;
    if (alert.replenishmentProposal.suggestedSupplierId) {
      supplierDoc = await Supplier.findOne({
        supplierId: alert.replenishmentProposal.suggestedSupplierId,
      }).lean<ISupplier>();
    }
    if (!supplierDoc && alert.replenishmentProposal.suggestedSupplierName) {
      supplierDoc = await Supplier.findOne({
        normalizedName: alert.replenishmentProposal.suggestedSupplierName
          .trim()
          .toLowerCase()
          .replace(/\s+/g, ' '),
      }).lean<ISupplier>();
    }

    if (supplierDoc && supplierDoc.status !== 'Active') {
      throw new AppError(
        400,
        'SUPPLIER_NOT_ACTIVE',
        `Suggested supplier ${supplierDoc.supplierName} is ${supplierDoc.status}.`
      );
    }

    const destHub =
      Object.values(INDIAN_CITY_HUBS).find(
        (h) => h.city.toLowerCase() === enrichedItem.city.toLowerCase()
      ) || INDIAN_CITY_HUBS.bengaluru;
    const originHub =
      (supplierDoc &&
        Object.values(INDIAN_CITY_HUBS).find(
          (h) => h.city.toLowerCase() === supplierDoc!.city.toLowerCase() && h.key !== destHub.key
        )) ||
      Object.values(INDIAN_CITY_HUBS).find((h) => h.key !== destHub.key) ||
      INDIAN_CITY_HUBS.mumbai;

    let shipmentId = `DM-IN-${Math.floor(2100 + Math.random() * 7800)}`;
    while (await Shipment.exists({ shipmentId })) {
      shipmentId = `DM-IN-${Math.floor(2100 + Math.random() * 7800)}`;
    }

    const leadDays =
      alert.replenishmentProposal.promisedLeadTimeDays ?? enrichedItem.supplierLeadTimeDays;
    const now = new Date();
    const eta = new Date(now.getTime() + leadDays * 86400000);
    const qty = alert.replenishmentProposal.suggestedOrderQty;

    const shipment = await Shipment.create({
      shipmentId,
      productName: enrichedItem.productName,
      productCategory: enrichedItem.productCategory,
      quantity: qty,
      quantityUnit: enrichedItem.quantityUnit,
      estimatedValueInr: alert.replenishmentProposal.estimatedCostInr,
      distanceKm: calculateRoadDistanceKm(originHub, destHub),
      origin: originHub.label,
      destination: `${enrichedItem.city}, ${enrichedItem.state} (${enrichedItem.pinCode})`,
      originCoordinates: { lat: originHub.lat, lng: originHub.lng },
      destinationCoordinates: { lat: destHub.lat, lng: destHub.lng },
      currentCoordinates: { lat: originHub.lat, lng: originHub.lng },
      originLocation: toGeoLocationDetail(originHub),
      destinationLocation: toGeoLocationDetail(destHub),
      currentLocation: toGeoLocationDetail(originHub),
      supplierId: supplierDoc?.supplierId ?? alert.replenishmentProposal.suggestedSupplierId,
      supplierName: supplierDoc?.supplierName ?? enrichedItem.supplierName,
      isDemoSupplier: supplierDoc ? supplierDoc.isDemoSupplier : enrichedItem.isDemoSupplier,
      isDemo: false,
      datasetNamespace: 'user',
      isSimulatedGps: true,
      dispatchDate: now,
      estimatedDelivery: eta,
      actualDelivery: null,
      status: 'Dispatched',
      priority: alert.severity === 'Critical' ? 'Critical' : 'High',
      delayRisk: 'Low',
      shipmentType: 'replenishment',
      targetInventoryProductId: enrichedItem.productId,
      targetWarehouse: enrichedItem.warehouse,
      inventoryReceived: false,
      trackingHistory: [
        {
          status: 'Processing',
          location: originHub.label,
          coordinates: { lat: originHub.lat, lng: originHub.lng },
          timestamp: now,
          notes: `Replenishment proposal confirmed from ${alert.alertId} by ${confirmedBy}.`,
        },
        {
          status: 'Dispatched',
          location: originHub.label,
          coordinates: { lat: originHub.lat, lng: originHub.lng },
          timestamp: now,
          notes: `Dispatched ${qty} ${enrichedItem.quantityUnit} to ${enrichedItem.warehouse}.`,
        },
      ],
    });

    alert.replenishmentProposal.proposalStatus = 'Confirmed';
    alert.replenishmentProposal.confirmedShipmentId = shipment.shipmentId;
    alert.replenishmentProposal.confirmedAt = now;
    alert.replenishmentProposal.confirmedBy = confirmedBy.trim() || 'Operations Operator';
    if (alert.status === 'Active') {
      alert.status = 'Acknowledged';
      alert.acknowledgedAt = now;
      alert.acknowledgedBy = alert.replenishmentProposal.confirmedBy;
      alert.acknowledgementNote = `Draft replenishment confirmed (${shipment.shipmentId}).`;
    }
    await alert.save();

    emitShipmentEvent(activeIo, 'shipment:created', shipment.toObject());
    const syncedInventory = await syncInventoryForShipment(shipment, activeIo, 'shipment_sync');
    emitMonitorEvent(activeIo, { trigger: 'alert_action' });

    return { alert, shipment, inventory: syncedInventory };
  }
}

export const inventoryMonitorService = new InventoryMonitorService();
