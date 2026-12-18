import { ExceptionRecord, type IExceptionRecord } from '../models/ExceptionRecord.js';
import type { IInventoryItem } from '../models/InventoryItem.js';
import { ReplenishmentRecord, type IReplenishmentRecord } from '../models/ReplenishmentRecord.js';
import { Shipment, type IShipment } from '../models/Shipment.js';
import { Supplier, type ISupplier, type SupplierProductOffering, type SupplierStatus } from '../models/Supplier.js';

export type SupplierPerformanceStatus =
  | 'Excellent'
  | 'Good'
  | 'Moderate'
  | 'Needs Improvement'
  | 'INSUFFICIENT DATA';

export interface ReliabilityWeights {
  onTimeDelivery: number;
  orderFulfilment: number;
  leadTimeConsistency: number;
  shipmentIssuePerformance: number;
}

export const DEFAULT_RELIABILITY_WEIGHTS: ReliabilityWeights = {
  onTimeDelivery: 40,
  orderFulfilment: 25,
  leadTimeConsistency: 20,
  shipmentIssuePerformance: 15,
};

export const MIN_COMPLETED_DELIVERIES_FOR_SCORE = 2;

export interface SupplierOrderHistoryEntry {
  orderId: string;
  shipmentId: string;
  productName: string;
  productCategory: string;
  orderedQuantity: number;
  receivedQuantity: number | null;
  quantityUnit: string;
  estimatedValueInr: number;
  lifecycleState: 'completed' | 'pending' | 'delayed' | 'missing' | 'cancelled';
  rawStatus: string;
  dispatchDate: string | null;
  promisedDate: string | null;
  actualDate: string | null;
  delayDays: number | null;
  actualLeadTimeDays: number | null;
  onTime: boolean | null;
  hadIssue: boolean;
  issueTelemetryVerified: boolean;
  issueSummary: string | null;
}

export interface SupplierHistoricalTrendPoint {
  date: string;
  orderId: string;
  onTimePct: number;
  fulfilmentPct: number;
  delayDays: number;
}

export interface SupplierScorecardMetrics {
  totalOrders: number;
  completedDeliveries: number;
  pendingDeliveries: number;
  delayedOrders: number;
  lateDeliveriesCount: number;
  missingShipments: number;
  cancelledOrders: number;
  unverifiedFulfilmentCount: number;
  unverifiedIssueCount: number;
  onTimeDeliveryRate: number | null;
  orderFulfilmentRate: number | null;
  averageDelayDays: number | null;
  shipmentIssueRate: number | null;
  leadTimeConsistencyScore: number | null;
  averageActualLeadTimeDays: number | null;
  leadTimeStdDevDays: number | null;
  totalOrderedQuantity: number;
  totalReceivedQuantity: number;
  totalOrderValueInr: number;
}

export interface SupplierScoreBreakdown {
  score: number | null;
  performanceStatus: SupplierPerformanceStatus;
  thresholdMethodology: string;
  weightsApplied: ReliabilityWeights;
  insufficientDataReason: string | null;
  components: {
    onTimeDeliveryScore: number | null;
    orderFulfilmentScore: number | null;
    leadTimeConsistencyScore: number | null;
    shipmentIssueScore: number | null;
  };
  classificationReasons: string[];
}

export interface EnrichedSupplierScorecard {
  _id?: unknown;
  supplierId: string;
  supplierName: string;
  contactPerson?: string;
  contactEmail?: string;
  contactPhone?: string;
  city: string;
  state: string;
  country: string;
  pinCode?: string;
  supplierCategory: string;
  productsSupplied: SupplierProductOffering[];
  availableProductCount: number;
  averagePromisedLeadTimeDays: number;
  status: SupplierStatus;
  isDemoSupplier: boolean;
  isDemo: boolean;
  datasetNamespace: string;
  notes?: string;
  metrics: SupplierScorecardMetrics;
  reliability: SupplierScoreBreakdown;
  metricExplanations: Record<string, string>;
  analysisTags: string[];
  orderHistory: SupplierOrderHistoryEntry[];
  historicalTrend: SupplierHistoricalTrendPoint[];
  updatedAt?: string;
}

export interface SupplierCandidateRecommendation {
  supplierId: string;
  supplierName: string;
  city: string;
  state: string;
  isDemoSupplier: boolean;
  supplierStatus: SupplierStatus;
  productAvailable: boolean;
  unitCostInr: number;
  estimatedOrderCostInr: number;
  promisedLeadTimeDays: number;
  reliabilityScore: number | null;
  performanceStatus: SupplierPerformanceStatus;
  onTimeDeliveryRate: number | null;
  orderFulfilmentRate: number | null;
  averageDelayDays: number | null;
  compositeRankScore: number;
  recommended: boolean;
  selectionReasons: string[];
  tradeoffNote: string;
}

export function normalizeWeights(input?: Partial<ReliabilityWeights>): ReliabilityWeights {
  const raw = {
    onTimeDelivery: Math.max(0, input?.onTimeDelivery ?? DEFAULT_RELIABILITY_WEIGHTS.onTimeDelivery),
    orderFulfilment: Math.max(0, input?.orderFulfilment ?? DEFAULT_RELIABILITY_WEIGHTS.orderFulfilment),
    leadTimeConsistency: Math.max(
      0,
      input?.leadTimeConsistency ?? DEFAULT_RELIABILITY_WEIGHTS.leadTimeConsistency
    ),
    shipmentIssuePerformance: Math.max(
      0,
      input?.shipmentIssuePerformance ?? DEFAULT_RELIABILITY_WEIGHTS.shipmentIssuePerformance
    ),
  };

  const total =
    raw.onTimeDelivery +
    raw.orderFulfilment +
    raw.leadTimeConsistency +
    raw.shipmentIssuePerformance;

  if (total <= 0) {
    return { ...DEFAULT_RELIABILITY_WEIGHTS };
  }

  return {
    onTimeDelivery: Number(((raw.onTimeDelivery / total) * 100).toFixed(1)),
    orderFulfilment: Number(((raw.orderFulfilment / total) * 100).toFixed(1)),
    leadTimeConsistency: Number(((raw.leadTimeConsistency / total) * 100).toFixed(1)),
    shipmentIssuePerformance: Number(((raw.shipmentIssuePerformance / total) * 100).toFixed(1)),
  };
}

export function classifyPerformanceScore(score: number | null): SupplierPerformanceStatus {
  if (score === null) return 'INSUFFICIENT DATA';
  if (score >= 90) return 'Excellent';
  if (score >= 75) return 'Good';
  if (score >= 60) return 'Moderate';
  return 'Needs Improvement';
}

function normalizeSupplierKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildOrderEntriesForSupplier(
  supplier: Pick<ISupplier, 'supplierId' | 'supplierName' | 'averagePromisedLeadTimeDays'>,
  shipments: IShipment[],
  replenishments: IReplenishmentRecord[],
  exceptionShipmentIds: Set<string>
): SupplierOrderHistoryEntry[] {
  const normKey = normalizeSupplierKey(supplier.supplierName);
  const belongsToSupplier = (recSupplierId?: string | null, recSupplierName?: string) => {
    if (recSupplierId && recSupplierId.toUpperCase() === supplier.supplierId.toUpperCase()) {
      return true;
    }
    return Boolean(recSupplierName && normalizeSupplierKey(recSupplierName) === normKey);
  };

  const repByShipmentId = new Map<string, IReplenishmentRecord>();
  for (const rep of replenishments) {
    if (belongsToSupplier(rep.supplierId, rep.supplierName)) {
      repByShipmentId.set(rep.shipmentId.toUpperCase(), rep);
    }
  }

  const entries: SupplierOrderHistoryEntry[] = [];
  const seenShipmentIds = new Set<string>();

  for (const s of shipments) {
    if (!belongsToSupplier(s.supplierId, s.supplierName)) continue;
    const shipKey = s.shipmentId.toUpperCase();
    seenShipmentIds.add(shipKey);
    const linkedRep = repByShipmentId.get(shipKey);

    const dispatchMs = s.dispatchDate ? new Date(s.dispatchDate).getTime() : null;
    const promisedMs = s.estimatedDelivery ? new Date(s.estimatedDelivery).getTime() : null;
    const actualDateObj = s.actualDelivery
      ? new Date(s.actualDelivery)
      : linkedRep?.receivedAt
        ? new Date(linkedRep.receivedAt)
        : null;
    const actualMs = actualDateObj ? actualDateObj.getTime() : null;

    const hadDelayInHistory = (s.trackingHistory || []).some((h) => h.status === 'Delayed');
    const hasException = exceptionShipmentIds.has(shipKey);

    let lifecycleState: SupplierOrderHistoryEntry['lifecycleState'] = 'pending';
    if (s.status === 'Delivered') lifecycleState = 'completed';
    else if (s.status === 'Delayed') lifecycleState = 'delayed';
    else if (s.status === 'Missing') lifecycleState = 'missing';

    const orderedQty = linkedRep?.orderedQuantity ?? s.quantity;
    let receivedQty: number | null = null;
    if (s.status === 'Delivered') {
      if (linkedRep?.receivedQuantity !== undefined && linkedRep.receivedQuantity !== null) {
        receivedQty = linkedRep.receivedQuantity;
      } else if (s.deliveredQuantity !== undefined && s.deliveredQuantity !== null) {
        receivedQty = s.deliveredQuantity;
      } else if (s.targetInventoryProductId && !s.inventoryReceived) {
        // Replenishment deliveries remain unverified until warehouse receiving confirmation
        receivedQty = null;
      } else {
        receivedQty = orderedQty;
      }
    }

    const delayDays =
      s.status === 'Delivered' && actualMs !== null && promisedMs !== null
        ? Number((Math.max(0, actualMs - promisedMs) / 86400000).toFixed(2))
        : null;

    const onTime =
      s.status === 'Delivered' && actualMs !== null && promisedMs !== null
        ? actualMs <= promisedMs
        : null;

    const actualLeadTimeDays =
      s.status === 'Delivered' && actualMs !== null && dispatchMs !== null
        ? Number((Math.max(0, actualMs - dispatchMs) / 86400000).toFixed(2))
        : null;

    const shortFulfilled = receivedQty !== null && receivedQty < orderedQty;
    const lateCompletion = delayDays !== null && delayDays > 0;
    const issueTelemetryVerified = Boolean(
      (s.trackingHistory && s.trackingHistory.length > 0) ||
        hasException ||
        linkedRep ||
        s.status === 'Delayed' ||
        s.status === 'Missing' ||
        lateCompletion
    );
    const hadIssue =
      s.status === 'Delayed' ||
      s.status === 'Missing' ||
      hadDelayInHistory ||
      hasException ||
      Boolean(linkedRep?.deliveryIssueRecorded) ||
      shortFulfilled ||
      lateCompletion;

    let issueSummary: string | null = null;
    if (s.status === 'Missing') issueSummary = 'Shipment reported Missing in transit';
    else if (s.status === 'Delayed') issueSummary = 'Delayed along corridor / overdue checkpoint';
    else if (linkedRep?.issueNote) issueSummary = linkedRep.issueNote;
    else if (hadDelayInHistory) issueSummary = 'Recorded in-transit delay event before delivery';
    else if (shortFulfilled) issueSummary = `Short delivery (${receivedQty}/${orderedQty})`;
    else if (lateCompletion) issueSummary = `Delivered ${delayDays} day(s) past promised ETA`;
    else if (hasException) issueSummary = 'Logistics exception logged';

    entries.push({
      orderId: s.shipmentId,
      shipmentId: s.shipmentId,
      productName: s.productName,
      productCategory: s.productCategory,
      orderedQuantity: orderedQty,
      receivedQuantity: receivedQty,
      quantityUnit: s.quantityUnit,
      estimatedValueInr: s.estimatedValueInr || 0,
      lifecycleState,
      rawStatus: s.status,
      dispatchDate: s.dispatchDate ? new Date(s.dispatchDate).toISOString() : null,
      promisedDate: s.estimatedDelivery ? new Date(s.estimatedDelivery).toISOString() : null,
      actualDate: actualDateObj ? actualDateObj.toISOString() : null,
      delayDays,
      actualLeadTimeDays,
      onTime,
      hadIssue,
      issueTelemetryVerified,
      issueSummary,
    });
  }

  // Merge standalone historical / cancelled replenishment records that aren't backed by active Shipment docs
  for (const rep of replenishments) {
    if (!belongsToSupplier(rep.supplierId, rep.supplierName)) continue;
    const shipKey = rep.shipmentId.toUpperCase();
    if (seenShipmentIds.has(shipKey)) continue;

    const isCompleted = rep.status === 'Received' || rep.status === 'Delivered Pending Confirmation';
    const isCancelled = rep.status === 'Cancelled';

    let lifecycleState: SupplierOrderHistoryEntry['lifecycleState'] = 'pending';
    if (isCompleted) lifecycleState = 'completed';
    else if (isCancelled) lifecycleState = 'cancelled';
    else if (rep.status === 'Delayed') lifecycleState = 'delayed';
    else if (rep.status === 'Missing') lifecycleState = 'missing';

    const dispatchMs = rep.dispatchDate
      ? new Date(rep.dispatchDate).getTime()
      : new Date(rep.expectedArrivalDate).getTime() - supplier.averagePromisedLeadTimeDays * 86400000;
    const promisedMs = rep.expectedArrivalDate ? new Date(rep.expectedArrivalDate).getTime() : null;
    const actualDateObj = rep.receivedAt ? new Date(rep.receivedAt) : null;
    const actualMs = actualDateObj ? actualDateObj.getTime() : null;

    const receivedQty = isCompleted
      ? rep.receivedQuantity ?? rep.orderedQuantity
      : isCancelled
        ? 0
        : null;

    const delayDays =
      isCompleted && actualMs !== null && promisedMs !== null
        ? Number((Math.max(0, actualMs - promisedMs) / 86400000).toFixed(2))
        : null;

    const onTime =
      isCompleted && actualMs !== null && promisedMs !== null ? actualMs <= promisedMs : null;

    const actualLeadTimeDays =
      isCompleted && actualMs !== null
        ? Number((Math.max(0, actualMs - dispatchMs) / 86400000).toFixed(2))
        : null;

    const shortFulfilled = receivedQty !== null && receivedQty < rep.orderedQuantity;
    const hadIssue =
      Boolean(rep.deliveryIssueRecorded) ||
      isCancelled ||
      rep.status === 'Missing' ||
      rep.status === 'Delayed' ||
      shortFulfilled ||
      (delayDays !== null && delayDays > 0);

    entries.push({
      orderId: rep.replenishmentId,
      shipmentId: rep.shipmentId,
      productName: `${rep.sku} (${rep.warehouse})`,
      productCategory: rep.sku,
      orderedQuantity: rep.orderedQuantity,
      receivedQuantity: receivedQty,
      quantityUnit: rep.quantityUnit,
      estimatedValueInr: rep.estimatedCostInr || 0,
      lifecycleState,
      rawStatus: rep.status,
      dispatchDate: new Date(dispatchMs).toISOString(),
      promisedDate: promisedMs ? new Date(promisedMs).toISOString() : null,
      actualDate: actualDateObj ? actualDateObj.toISOString() : null,
      delayDays,
      actualLeadTimeDays,
      onTime,
      hadIssue,
      issueTelemetryVerified: true,
      issueSummary: rep.issueNote || (shortFulfilled ? `Short fulfilment (${receivedQty}/${rep.orderedQuantity})` : null),
    });
  }

  return entries.sort((a, b) => {
    const da = new Date(a.actualDate || a.promisedDate || a.dispatchDate || 0).getTime();
    const db = new Date(b.actualDate || b.promisedDate || b.dispatchDate || 0).getTime();
    return db - da;
  });
}

export function computeSupplierScorecard(
  supplier: ISupplier | Omit<ISupplier, keyof Document>,
  shipments: IShipment[],
  replenishments: IReplenishmentRecord[],
  exceptionShipmentIds: Set<string>,
  weightsInput?: Partial<ReliabilityWeights>
): EnrichedSupplierScorecard {
  const weights = normalizeWeights(weightsInput);
  const orderHistory = buildOrderEntriesForSupplier(
    supplier,
    shipments,
    replenishments,
    exceptionShipmentIds
  );

  const completed = orderHistory.filter((o) => o.lifecycleState === 'completed');
  const pending = orderHistory.filter((o) => o.lifecycleState === 'pending');
  const activeDelayed = orderHistory.filter((o) => o.lifecycleState === 'delayed');
  const missing = orderHistory.filter((o) => o.lifecycleState === 'missing');
  const cancelled = orderHistory.filter((o) => o.lifecycleState === 'cancelled');

  // Completed-with-dates strictly excludes pending shipments & deliveries lacking timestamps
  const completedWithDates = completed.filter((o) => o.onTime !== null && o.delayDays !== null);
  const onTimeCount = completedWithDates.filter((o) => o.onTime === true).length;
  const onTimeDeliveryRate =
    completedWithDates.length > 0
      ? Number(((onTimeCount / completedWithDates.length) * 100).toFixed(1))
      : null;

  // Fulfilment: received / ordered across completed & cancelled orders (never pending shipments)
  const fulfilmentEligible = [...completed, ...cancelled].filter(
    (o) => o.orderedQuantity > 0 && o.receivedQuantity !== null
  );
  const totalOrderedForFulfilment = fulfilmentEligible.reduce((sum, o) => sum + o.orderedQuantity, 0);
  const totalReceivedForFulfilment = fulfilmentEligible.reduce(
    (sum, o) => sum + (o.receivedQuantity ?? 0),
    0
  );
  const orderFulfilmentRate =
    totalOrderedForFulfilment > 0
      ? Number(
          Math.min(100, (totalReceivedForFulfilment / totalOrderedForFulfilment) * 100).toFixed(1)
        )
      : null;

  // Average delay in days across completed deliveries with dates
  const averageDelayDays =
    completedWithDates.length > 0
      ? Number(
          (
            completedWithDates.reduce((sum, o) => sum + (o.delayDays ?? 0), 0) /
            completedWithDates.length
          ).toFixed(2)
        )
      : null;

  // Shipment issue rate across non-pending outcomes (completed, delayed, missing, cancelled)
  const finishedOrIncidentScope = orderHistory.filter((o) => o.lifecycleState !== 'pending');
  const issueCount = finishedOrIncidentScope.filter((o) => o.hadIssue).length;
  const shipmentIssueRate =
    finishedOrIncidentScope.length > 0
      ? Number(((issueCount / finishedOrIncidentScope.length) * 100).toFixed(1))
      : null;

  // Lead-time consistency across completed deliveries with valid dispatch & actual timestamps
  const leadTimeSamples = completed.filter(
    (o) => o.actualLeadTimeDays !== null && o.promisedDate && o.dispatchDate
  );
  let averageActualLeadTimeDays: number | null = null;
  let leadTimeStdDevDays: number | null = null;
  let leadTimeConsistencyScore: number | null = null;

  if (leadTimeSamples.length > 0) {
    const actualLeads = leadTimeSamples.map((o) => o.actualLeadTimeDays as number);
    const promisedLeads = leadTimeSamples.map((o) =>
      Math.max(
        0.5,
        (new Date(o.promisedDate as string).getTime() -
          new Date(o.dispatchDate as string).getTime()) /
          86400000
      )
    );
    const meanLead = actualLeads.reduce((a, b) => a + b, 0) / actualLeads.length;
    averageActualLeadTimeDays = Number(meanLead.toFixed(2));

    const variance =
      actualLeads.reduce((sum, val) => sum + Math.pow(val - meanLead, 2), 0) /
      actualLeads.length;
    leadTimeStdDevDays = Number(Math.sqrt(variance).toFixed(2));

    const meanExcessLateness =
      actualLeads.reduce((sum, val, idx) => sum + Math.max(0, val - promisedLeads[idx]), 0) /
      actualLeads.length;

    // Penalize downside lateness strongly; mild spread penalty preserves early-delivery fairness
    leadTimeConsistencyScore = Math.round(
      Math.max(0, Math.min(100, 100 - meanExcessLateness * 24 - leadTimeStdDevDays * 4))
    );
  }

  // Strictly non-overlapping status count matching totalOrders invariant
  const delayedOrdersCount = activeDelayed.length;
  const lateDeliveriesCount = completedWithDates.filter((o) => (o.delayDays ?? 0) > 0).length;
  const unverifiedFulfilmentCount = completed.filter((o) => o.receivedQuantity === null).length;
  const unverifiedIssueCount = finishedOrIncidentScope.filter(
    (o) => !o.issueTelemetryVerified
  ).length;

  const hasEnoughEvidence =
    completed.length >= MIN_COMPLETED_DELIVERIES_FOR_SCORE &&
    onTimeDeliveryRate !== null &&
    orderFulfilmentRate !== null &&
    leadTimeConsistencyScore !== null &&
    shipmentIssueRate !== null;

  const issuePerformanceScore =
    shipmentIssueRate !== null ? Number((100 - shipmentIssueRate).toFixed(1)) : null;

  let reliabilityScore: number | null = null;
  let insufficientDataReason: string | null = null;

  if (hasEnoughEvidence) {
    reliabilityScore = Math.round(
      (weights.onTimeDelivery / 100) * (onTimeDeliveryRate as number) +
        (weights.orderFulfilment / 100) * (orderFulfilmentRate as number) +
        (weights.leadTimeConsistency / 100) * (leadTimeConsistencyScore as number) +
        (weights.shipmentIssuePerformance / 100) * (issuePerformanceScore as number)
    );
  } else {
    insufficientDataReason = `INSUFFICIENT DATA: ${completed.length} completed deliveries on record (minimum ${MIN_COMPLETED_DELIVERIES_FOR_SCORE} completed deliveries with timestamps required). Pending shipments (${pending.length}) are excluded from completed-delivery scoring.`;
  }

  const performanceStatus = classifyPerformanceScore(reliabilityScore);

  const classificationReasons: string[] = [];
  if (insufficientDataReason) {
    classificationReasons.push(insufficientDataReason);
    if (missing.length > 0 || activeDelayed.length > 0) {
      classificationReasons.push(
        `Warning signals observed in active transit: ${missing.length} missing, ${activeDelayed.length} delayed.`
      );
    }
  } else {
    classificationReasons.push(
      `On-time rate ${onTimeDeliveryRate}% (${onTimeCount}/${completedWithDates.length} completed deliveries), fulfilment ${orderFulfilmentRate}%, average delay ${averageDelayDays}d.`
    );
    classificationReasons.push(
      `Lead-time consistency ${leadTimeConsistencyScore}/100 (actual ${averageActualLeadTimeDays}d vs promised ${supplier.averagePromisedLeadTimeDays}d); issue rate ${shipmentIssueRate}%.`
    );
    if (missing.length > 0 || cancelled.length > 0) {
      classificationReasons.push(
        `Incidents factored: ${missing.length} missing shipment(s), ${cancelled.length} cancelled order(s).`
      );
    }
    if (unverifiedFulfilmentCount > 0) {
      classificationReasons.push(
        `${unverifiedFulfilmentCount} delivered replenishment shipment(s) awaiting warehouse confirmation are excluded from Fulfilment %.`
      );
    }
    if (unverifiedIssueCount > 0) {
      classificationReasons.push(
        `Telemetry note: ${unverifiedIssueCount} completed order(s) lack tracking/issue logs.`
      );
    }
  }

  const analysisTags: string[] = [];
  if (performanceStatus === 'INSUFFICIENT DATA') {
    analysisTags.push('Insufficient Performance History');
  } else {
    if ((onTimeDeliveryRate ?? 0) >= 85 && (averageDelayDays ?? 99) <= 0.3) {
      analysisTags.push('Consistent On-Time');
    }
    if ((averageDelayDays ?? 0) >= 1 || delayedOrdersCount + lateDeliveriesCount >= 2) {
      analysisTags.push('Frequent Delays');
    }
    if ((orderFulfilmentRate ?? 100) < 95) {
      analysisTags.push('Low Fulfilment');
    }
    if ((shipmentIssueRate ?? 0) >= 35 || missing.length > 0) {
      analysisTags.push('Recurring Shipment Issues');
    }
  }

  // Real historical trend strictly from actual completed deliveries in chronological order
  const historicalTrend: SupplierHistoricalTrendPoint[] =
    completed.length >= MIN_COMPLETED_DELIVERIES_FOR_SCORE
      ? [...completed]
          .filter((o) => o.actualDate !== null)
          .sort(
            (a, b) =>
              new Date(a.actualDate as string).getTime() -
              new Date(b.actualDate as string).getTime()
          )
          .slice(-8)
          .map((o) => ({
            date: new Date(o.actualDate as string).toISOString().slice(0, 10),
            orderId: o.orderId,
            onTimePct: o.onTime ? 100 : 0,
            fulfilmentPct:
              o.orderedQuantity > 0 && o.receivedQuantity !== null
                ? Number(Math.min(100, (o.receivedQuantity / o.orderedQuantity) * 100).toFixed(1))
                : 0,
            delayDays: o.delayDays ?? 0,
          }))
      : [];

  return {
    _id: (supplier as ISupplier)._id,
    supplierId: supplier.supplierId,
    supplierName: supplier.supplierName,
    contactPerson: supplier.contactPerson,
    contactEmail: supplier.contactEmail,
    contactPhone: supplier.contactPhone,
    city: supplier.city,
    state: supplier.state,
    country: supplier.country,
    pinCode: supplier.pinCode,
    supplierCategory: supplier.supplierCategory,
    productsSupplied: supplier.productsSupplied || [],
    availableProductCount: (supplier.productsSupplied || []).filter((p) => p.available).length,
    averagePromisedLeadTimeDays: supplier.averagePromisedLeadTimeDays,
    status: supplier.status,
    isDemoSupplier: supplier.isDemoSupplier,
    isDemo: supplier.isDemo,
    datasetNamespace: supplier.datasetNamespace,
    notes: supplier.notes,
    metrics: {
      totalOrders: orderHistory.length,
      completedDeliveries: completed.length,
      pendingDeliveries: pending.length,
      delayedOrders: delayedOrdersCount,
      lateDeliveriesCount,
      missingShipments: missing.length,
      cancelledOrders: cancelled.length,
      unverifiedFulfilmentCount,
      unverifiedIssueCount,
      onTimeDeliveryRate,
      orderFulfilmentRate,
      averageDelayDays,
      shipmentIssueRate,
      leadTimeConsistencyScore,
      averageActualLeadTimeDays,
      leadTimeStdDevDays,
      totalOrderedQuantity: totalOrderedForFulfilment,
      totalReceivedQuantity: totalReceivedForFulfilment,
      totalOrderValueInr: orderHistory.reduce((sum, o) => sum + o.estimatedValueInr, 0),
    },
    reliability: {
      score: reliabilityScore,
      performanceStatus,
      thresholdMethodology:
        'Application-defined demo thresholds: 90–100 Excellent, 75–89 Good, 60–74 Moderate, <60 Needs Improvement, <2 completed deliveries = INSUFFICIENT DATA.',
      weightsApplied: weights,
      insufficientDataReason,
      components: {
        onTimeDeliveryScore: onTimeDeliveryRate,
        orderFulfilmentScore: orderFulfilmentRate,
        leadTimeConsistencyScore,
        shipmentIssueScore: issuePerformanceScore,
      },
      classificationReasons,
    },
    metricExplanations: {
      onTimeDeliveryRate:
        'Completed deliveries received on or before promised ETA ÷ completed deliveries with valid timestamps × 100 (pending orders excluded).',
      orderFulfilmentRate:
        'Total quantity received ÷ total quantity ordered across completed & cancelled orders × 100.',
      averageDelayDays:
        'Mean of max(0, actualDelivery − promisedDelivery) in days across completed deliveries.',
      shipmentIssueRate:
        'Percentage of non-pending supplier orders/shipments with Delayed, Missing, Cancelled, ExceptionRecord, or short-fulfilment issues.',
      leadTimeConsistencyScore:
        '0–100 score penalized by downside late deviation against promised lead time and spread across completed deliveries (early arrivals are not penalized like late arrivals).',
    },
    analysisTags,
    orderHistory,
    historicalTrend,
    updatedAt: (supplier as ISupplier).updatedAt
      ? new Date((supplier as ISupplier).updatedAt).toISOString()
      : undefined,
  };
}

export async function getAllEnrichedSuppliers(options?: {
  weights?: Partial<ReliabilityWeights>;
}): Promise<EnrichedSupplierScorecard[]> {
  const [suppliers, shipments, replenishments, exceptions] = await Promise.all([
    Supplier.find().sort({ supplierId: 1 }).lean<ISupplier[]>(),
    Shipment.find().lean<IShipment[]>(),
    ReplenishmentRecord.find().lean<IReplenishmentRecord[]>(),
    ExceptionRecord.find().select('shipmentId').lean<IExceptionRecord[]>(),
  ]);

  const exceptionShipmentIds = new Set(exceptions.map((e) => e.shipmentId.toUpperCase()));

  return suppliers.map((s) =>
    computeSupplierScorecard(
      s,
      shipments,
      replenishments,
      exceptionShipmentIds,
      options?.weights
    )
  );
}

export async function getEnrichedSupplierByIdentifier(
  idParam: string,
  weights?: Partial<ReliabilityWeights>
): Promise<EnrichedSupplierScorecard | null> {
  const trimmed = idParam.trim();
  const norm = normalizeSupplierKey(trimmed);
  const supplier = await Supplier.findOne({
    $or: [{ supplierId: trimmed.toUpperCase() }, { normalizedName: norm }],
  }).lean<ISupplier>();

  if (!supplier) return null;

  const [shipments, replenishments, exceptions] = await Promise.all([
    Shipment.find().lean<IShipment[]>(),
    ReplenishmentRecord.find().lean<IReplenishmentRecord[]>(),
    ExceptionRecord.find().select('shipmentId').lean<IExceptionRecord[]>(),
  ]);

  const exceptionShipmentIds = new Set(exceptions.map((e) => e.shipmentId.toUpperCase()));
  return computeSupplierScorecard(
    supplier,
    shipments,
    replenishments,
    exceptionShipmentIds,
    weights
  );
}

/**
 * Evaluates multiple suppliers carrying an inventory SKU's product category for Checkpoint 2
 * replenishment decisions. Considers reliability, promised lead time, delivery history,
 * product availability, and INR unit cost (never selecting blindly on score alone).
 */
export function buildSupplierRecommendationsForItem(
  item: Pick<
    IInventoryItem,
    | 'productId'
    | 'productCategory'
    | 'unitCostInr'
    | 'supplierName'
    | 'averageDailyDemand'
    | 'supplierLeadTimeDays'
  > & {
    availableStock: number;
    daysRemaining: number | null;
    recommendedReorderQty: number;
  },
  scorecards: EnrichedSupplierScorecard[]
): SupplierCandidateRecommendation[] {
  const matching = scorecards.filter((sup) =>
    sup.productsSupplied.some(
      (p) => p.productCategory.toLowerCase() === item.productCategory.toLowerCase()
    )
  );

  if (matching.length === 0) return [];

  const orderQty = Math.max(1, item.recommendedReorderQty || 100);
  const maxCost = Math.max(
    ...matching.map(
      (s) =>
        s.productsSupplied.find(
          (p) => p.productCategory.toLowerCase() === item.productCategory.toLowerCase()
        )?.unitCostInr ?? item.unitCostInr
    ),
    1
  );

  const urgentNeed =
    item.daysRemaining !== null && item.daysRemaining <= item.supplierLeadTimeDays + 2;

  const evaluated = matching.map((sup) => {
    const offering = sup.productsSupplied.find(
      (p) => p.productCategory.toLowerCase() === item.productCategory.toLowerCase()
    )!;

    const unitCost = offering.unitCostInr;
    const estimatedOrderCostInr = Math.round(orderQty * unitCost);
    const promisedLead = offering.leadTimeDays || sup.averagePromisedLeadTimeDays;
    const isActive = sup.status === 'Active';

    // Reliability component (insufficient data treated neutrally as 50 with penalty tag)
    const reliabilityFactor = sup.reliability.score ?? 50;

    // Lead-time responsiveness (faster lead time scores higher, weighted stronger when urgent)
    const leadTimeFactor = Math.max(15, 100 - promisedLead * 10);

    // Cost competitiveness relative to highest candidate cost
    const costFactor = Math.max(10, Math.round((1 - (unitCost / maxCost) * 0.65) * 100));

    // Availability & active status gating
    const availabilityBonus = isActive && offering.available ? 10 : -35;

    const compositeRankScore = Number(
      Math.max(
        0,
        Math.min(
          100,
          (urgentNeed ? 0.35 : 0.42) * reliabilityFactor +
            (urgentNeed ? 0.32 : 0.23) * leadTimeFactor +
            0.25 * costFactor +
            0.1 * (sup.metrics.onTimeDeliveryRate ?? 50) +
            availabilityBonus
        )
      ).toFixed(1)
    );

    const reasons: string[] = [];
    if (sup.reliability.score !== null) {
      reasons.push(
        `Reliability ${sup.reliability.score}/100 (${sup.reliability.performanceStatus}; ${sup.metrics.onTimeDeliveryRate}% on-time, ${sup.metrics.orderFulfilmentRate}% fulfilment).`
      );
    } else {
      reasons.push(
        `Reliability INSUFFICIENT DATA (${sup.metrics.completedDeliveries} completed deliveries) — treated cautiously in ranking.`
      );
    }

    reasons.push(
      `Lead time ${promisedLead}d (${urgentNeed ? 'prioritized due to tight stock cover' : 'standard replenishment cycle'}); unit cost ${unitCost} INR/unit (est. ${estimatedOrderCostInr.toLocaleString('en-IN')} INR).`
    );

    if (!isActive || !offering.available) {
      reasons.push(
        `Restricted: supplier status is "${sup.status}", product availability = ${offering.available ? 'In Stock' : 'Unavailable'}.`
      );
    } else if (sup.metrics.delayedOrders > 0 || sup.metrics.missingShipments > 0) {
      reasons.push(
        `Delivery history notes ${sup.metrics.delayedOrders} delayed and ${sup.metrics.missingShipments} missing shipment(s).`
      );
    }

    const tradeoffNote =
      !isActive || !offering.available
        ? 'Not eligible for immediate dispatch until supplier/product availability is active.'
        : sup.reliability.score === null
          ? 'Verify trial order capacity before committing bulk volume (insufficient history).'
          : promisedLead <= 3 && unitCost <= item.unitCostInr
            ? 'Strong balance of fast lead time, proven delivery reliability, and competitive INR unit pricing.'
            : 'Balanced trade-off across reliability score, delivery lead time, and INR procurement cost.';

    return {
      supplierId: sup.supplierId,
      supplierName: sup.supplierName,
      city: sup.city,
      state: sup.state,
      isDemoSupplier: sup.isDemoSupplier,
      supplierStatus: sup.status,
      productAvailable: offering.available,
      unitCostInr: unitCost,
      estimatedOrderCostInr,
      promisedLeadTimeDays: promisedLead,
      reliabilityScore: sup.reliability.score,
      performanceStatus: sup.reliability.performanceStatus,
      onTimeDeliveryRate: sup.metrics.onTimeDeliveryRate,
      orderFulfilmentRate: sup.metrics.orderFulfilmentRate,
      averageDelayDays: sup.metrics.averageDelayDays,
      compositeRankScore,
      recommended: false,
      selectionReasons: reasons,
      tradeoffNote,
    };
  });

  evaluated.sort((a, b) => b.compositeRankScore - a.compositeRankScore);
  const firstEligible = evaluated.find((e) => e.supplierStatus === 'Active' && e.productAvailable);
  if (firstEligible) {
    firstEligible.recommended = true;
  }

  return evaluated;
}
