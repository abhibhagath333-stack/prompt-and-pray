import {
  Shipment,
  type Coordinates,
  type IShipment,
  type ShipmentPriority,
  type ShipmentStatus,
} from '../models/Shipment.js';
import { ExceptionRecord, type ExceptionType, type IExceptionRecord } from '../models/ExceptionRecord.js';
import {
  buildSupplierReliabilityMap,
  calculateShipmentRiskScore,
  getLatestActivityTimestamp,
  type RiskAssessment,
} from './riskScoringService.js';

export interface DetectedExceptionAlert {
  alertId: string;
  shipmentId: string;
  productName: string;
  supplierName: string;
  origin: string;
  destination: string;
  status: ShipmentStatus;
  priority: ShipmentPriority;
  delayRisk: string;
  exceptionType: ExceptionType;
  severity: 'Critical' | 'Warning';
  detectionTime: string;
  recommendedAction: string;
  location: string;
  currentCoordinates: Coordinates;
  estimatedDelivery: string;
  reason: string;
  lastUpdated: string;
  riskScore: number;
  riskClassification: RiskAssessment['classification'];
  riskFactors: RiskAssessment['factors'];
  resolved: boolean;
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export interface ExceptionDashboardResult {
  activeAlerts: DetectedExceptionAlert[];
  resolvedAlerts: DetectedExceptionAlert[];
  highRiskShipments: Array<{
    shipmentId: string;
    productName: string;
    supplierName: string;
    status: ShipmentStatus;
    origin: string;
    destination: string;
    estimatedDelivery: string;
    riskAssessment: RiskAssessment;
  }>;
  summary: {
    criticalExceptions: number;
    warningExceptions: number;
    highRiskShipments: number;
    delayedShipments: number;
    missingShipments: number;
    resolvedExceptions: number;
  };
}

const INACTIVITY_THRESHOLD_HOURS = 2;

export async function runExceptionDetection(options?: {
  severity?: string;
  status?: string;
  now?: Date;
}): Promise<ExceptionDashboardResult> {
  const now = options?.now ?? new Date();
  const shipments = await Shipment.find().sort({ updatedAt: -1 }).lean<IShipment[]>();
  const supplierMap = buildSupplierReliabilityMap(shipments);

  const existingRecords = await ExceptionRecord.find().lean<IExceptionRecord[]>();
  const recordByAlertId = new Map(existingRecords.map((r) => [r.alertId, r]));

  const detectedCandidates: DetectedExceptionAlert[] = [];
  const highRiskShipments: ExceptionDashboardResult['highRiskShipments'] = [];
  const activeCandidateAlertIds = new Set<string>();

  for (const s of shipments) {
    const riskAssessment = calculateShipmentRiskScore(s, supplierMap, now);

    if (s.status !== 'Delivered' && riskAssessment.score >= 61) {
      highRiskShipments.push({
        shipmentId: s.shipmentId,
        productName: s.productName,
        supplierName: s.supplierName,
        status: s.status,
        origin: s.origin,
        destination: s.destination,
        estimatedDelivery: new Date(s.estimatedDelivery).toISOString(),
        riskAssessment,
      });
    }

    if (s.status === 'Delivered') {
      continue;
    }

    const latestHistory =
      s.trackingHistory && s.trackingHistory.length > 0
        ? s.trackingHistory[s.trackingHistory.length - 1]
        : null;
    const lastLocation = latestHistory?.location || s.origin;
    const lastUpdated = getLatestActivityTimestamp(s);
    const inactiveHours = Math.max(0, (now.getTime() - lastUpdated.getTime()) / 3600000);
    const isOverdue = new Date(s.estimatedDelivery).getTime() < now.getTime();

    let exceptionType: ExceptionType | null = null;
    let severity: 'Critical' | 'Warning' = 'Warning';
    let reason = latestHistory?.notes || 'Shipment flagged by automatic detection rules.';
    let recommendedAction = 'Verify carrier ETA and update checkpoint status.';

    if (s.status === 'Missing') {
      exceptionType = 'Missing Shipment';
      severity = 'Critical';
      reason =
        latestHistory?.notes ||
        'GPS transponder offline or unscheduled geofence departure detected.';
      recommendedAction =
        'Escalate immediately to Fleet Security, contact carrier dispatch, and stage backup paper inventory.';
    } else if (isOverdue) {
      exceptionType = 'Overdue Shipment';
      severity = riskAssessment.score >= 81 || s.priority === 'Critical' ? 'Critical' : 'Warning';
      const overdueMin = Math.round(
        (now.getTime() - new Date(s.estimatedDelivery).getTime()) / 60000
      );
      reason = `Shipment is ${overdueMin}m past estimated delivery (${latestHistory?.notes || s.status}).`;
      recommendedAction =
        'Notify receiving branch of delayed arrival and obtain revised ETA from carrier.';
    } else if (s.status !== 'Processing' && inactiveHours >= INACTIVITY_THRESHOLD_HOURS) {
      exceptionType = 'Extended Inactivity';
      severity = inactiveHours >= 4 ? 'Critical' : 'Warning';
      reason = `No GPS or checkpoint update received for ${inactiveHours.toFixed(1)} hours (threshold: ${INACTIVITY_THRESHOLD_HOURS}h).`;
      recommendedAction =
        'Ping vehicle transponder and confirm driver check-in along active corridor.';
    } else if (s.status === 'Delayed' || riskAssessment.score >= 61) {
      exceptionType = 'High-Risk Delivery';
      severity = riskAssessment.score >= 81 ? 'Critical' : 'Warning';
      reason =
        latestHistory?.notes ||
        `Rule-based risk score reached ${riskAssessment.score}/100 (${riskAssessment.classification}).`;
      recommendedAction =
        'Evaluate alternate highway routing and alert destination dock coordinator.';
    }

    if (!exceptionType) continue;

    const alertId = `ALT-${s.shipmentId}`;
    activeCandidateAlertIds.add(alertId);

    const existing = recordByAlertId.get(alertId);
    const isResolved = existing?.status === 'Resolved';

    detectedCandidates.push({
      alertId,
      shipmentId: s.shipmentId,
      productName: s.productName,
      supplierName: s.supplierName,
      origin: s.origin,
      destination: s.destination,
      status: s.status,
      priority: s.priority,
      delayRisk: s.delayRisk,
      exceptionType,
      severity,
      detectionTime: existing?.detectionTime
        ? new Date(existing.detectionTime).toISOString()
        : now.toISOString(),
      recommendedAction,
      location: lastLocation,
      currentCoordinates: s.currentCoordinates,
      estimatedDelivery: new Date(s.estimatedDelivery).toISOString(),
      reason,
      lastUpdated: lastUpdated.toISOString(),
      riskScore: riskAssessment.score,
      riskClassification: riskAssessment.classification,
      riskFactors: riskAssessment.factors,
      resolved: isResolved,
      resolvedAt: existing?.resolvedAt ? new Date(existing.resolvedAt).toISOString() : null,
      resolutionNote: existing?.resolutionNote || null,
    });
  }

  // Persist newly detected active exceptions & auto-resolve cleared ones in MongoDB
  const bulkOps: Parameters<typeof ExceptionRecord.bulkWrite>[0] = [];
  for (const candidate of detectedCandidates) {
    if (!recordByAlertId.has(candidate.alertId)) {
      bulkOps.push({
        updateOne: {
          filter: { alertId: candidate.alertId },
          update: {
            $setOnInsert: {
              alertId: candidate.alertId,
              shipmentId: candidate.shipmentId,
              exceptionType: candidate.exceptionType,
              severity: candidate.severity,
              status: 'Active',
              riskScore: candidate.riskScore,
              detectionTime: new Date(candidate.detectionTime),
              recommendedAction: candidate.recommendedAction,
              lastKnownLocation: candidate.location,
            },
          },
          upsert: true,
        },
      });
    } else if (!candidate.resolved) {
      bulkOps.push({
        updateOne: {
          filter: { alertId: candidate.alertId, status: 'Active' },
          update: {
            $set: {
              exceptionType: candidate.exceptionType,
              severity: candidate.severity,
              riskScore: candidate.riskScore,
              recommendedAction: candidate.recommendedAction,
              lastKnownLocation: candidate.location,
            },
          },
        },
      });
    }
  }

  for (const rec of existingRecords) {
    if (rec.status === 'Active' && !activeCandidateAlertIds.has(rec.alertId)) {
      bulkOps.push({
        updateOne: {
          filter: { alertId: rec.alertId },
          update: {
            $set: {
              status: 'Resolved',
              resolvedAt: now,
              resolutionNote: 'Automatically resolved: shipment condition cleared or delivered.',
            },
          },
        },
      });
    }
  }

  if (bulkOps.length > 0) {
    await ExceptionRecord.bulkWrite(bulkOps);
  }

  // Also include historical auto-resolved/manual-resolved records whose shipment is now delivered
  const refreshedRecords = await ExceptionRecord.find()
    .sort({ resolvedAt: -1 })
    .lean<IExceptionRecord[]>();
  const shipmentById = new Map(shipments.map((s) => [s.shipmentId, s]));
  const resolvedFromCandidates = detectedCandidates.filter((a) => a.resolved);
  const candidateIds = new Set(detectedCandidates.map((a) => a.alertId));

  const resolvedHistorical: DetectedExceptionAlert[] = [];
  for (const rec of refreshedRecords) {
    if (rec.status !== 'Resolved' || candidateIds.has(rec.alertId)) continue;
    const ship = shipmentById.get(rec.shipmentId);
    if (!ship) continue;
    const risk = calculateShipmentRiskScore(ship, supplierMap, now);
    resolvedHistorical.push({
      alertId: rec.alertId,
      shipmentId: ship.shipmentId,
      productName: ship.productName,
      supplierName: ship.supplierName,
      origin: ship.origin,
      destination: ship.destination,
      status: ship.status,
      priority: ship.priority,
      delayRisk: ship.delayRisk,
      exceptionType: rec.exceptionType,
      severity: rec.severity,
      detectionTime: new Date(rec.detectionTime).toISOString(),
      recommendedAction: rec.recommendedAction,
      location: rec.lastKnownLocation,
      currentCoordinates: ship.currentCoordinates,
      estimatedDelivery: new Date(ship.estimatedDelivery).toISOString(),
      reason: rec.resolutionNote || 'Resolved exception record.',
      lastUpdated: new Date(ship.updatedAt).toISOString(),
      riskScore: risk.score,
      riskClassification: risk.classification,
      riskFactors: risk.factors,
      resolved: true,
      resolvedAt: rec.resolvedAt ? new Date(rec.resolvedAt).toISOString() : null,
      resolutionNote: rec.resolutionNote || null,
    });
  }

  const allActive = detectedCandidates
    .filter((a) => !a.resolved)
    .sort((a, b) => {
      if (a.severity !== b.severity) return a.severity === 'Critical' ? -1 : 1;
      return b.riskScore - a.riskScore;
    });

  const allResolved = [...resolvedFromCandidates, ...resolvedHistorical];

  const filteredActive = allActive.filter((alert) => {
    if (options?.severity && options.severity !== 'All' && alert.severity !== options.severity) {
      return false;
    }
    if (options?.status && options.status !== 'All' && alert.status !== options.status) {
      return false;
    }
    return true;
  });

  highRiskShipments.sort((a, b) => b.riskAssessment.score - a.riskAssessment.score);

  return {
    activeAlerts: filteredActive,
    resolvedAlerts: allResolved,
    highRiskShipments,
    summary: {
      criticalExceptions: allActive.filter((a) => a.severity === 'Critical').length,
      warningExceptions: allActive.filter((a) => a.severity === 'Warning').length,
      highRiskShipments: highRiskShipments.length,
      delayedShipments: shipments.filter((s) => s.status === 'Delayed').length,
      missingShipments: shipments.filter((s) => s.status === 'Missing').length,
      resolvedExceptions: allResolved.length,
    },
  };
}
