import type { NextFunction, Request, Response } from 'express';
import type { Server as SocketIOServer } from 'socket.io';
import { InventoryAlert, type IInventoryAlert } from '../models/InventoryAlert.js';
import { MonitorPolicy } from '../models/MonitorPolicy.js';
import { emitMonitorEvent } from '../sockets/trackingSocket.js';
import {
  DEFAULT_POLICY_KEY,
  ensureMonitorPolicy,
  inventoryMonitorService,
} from '../services/inventoryMonitorService.js';
import type {
  AcknowledgeAlertInput,
  ConfirmProposalInput,
  ListInventoryAlertsQuery,
  ResolveAlertInput,
  UpdateMonitorPolicyInput,
} from '../validators/automationValidators.js';

function getIo(req: Request): SocketIOServer | undefined {
  return req.app.get('io') as SocketIOServer | undefined;
}

function getParamAlertId(req: Request): string {
  const raw = req.params.alertId;
  return Array.isArray(raw) ? raw[0] : raw;
}

export async function getMonitorStatus(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const status = await inventoryMonitorService.getStatusSnapshot();
    res.status(200).json({ success: true, data: status });
  } catch (error) {
    next(error);
  }
}

export async function updateMonitorPolicy(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    await ensureMonitorPolicy();
    const updates = req.body as UpdateMonitorPolicyInput;

    await MonitorPolicy.updateOne(
      { policyKey: DEFAULT_POLICY_KEY },
      { $set: { ...updates, autoDispatchReplenishment: false } }
    );

    if (updates.intervalSeconds !== undefined || updates.enabled !== undefined) {
      await inventoryMonitorService.reschedule(getIo(req));
    }

    const status = await inventoryMonitorService.getStatusSnapshot();
    emitMonitorEvent(getIo(req), { trigger: 'alert_action' });

    res.status(200).json({
      success: true,
      message: 'Automated inventory monitor policy updated (manual confirmation required for order dispatch).',
      data: status,
    });
  } catch (error) {
    next(error);
  }
}

export async function triggerManualMonitorScan(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const result = await inventoryMonitorService.runSweep('manual_api', getIo(req));
    if (!result) {
      const status = await inventoryMonitorService.getStatusSnapshot();
      res.status(200).json({
        success: true,
        message: 'A monitor scan is already in progress; returning current status.',
        data: { run: null, status },
      });
      return;
    }

    res.status(200).json({
      success: true,
      message: `Scan complete: ${result.run.itemsScanned} SKUs checked (${result.run.alertsCreated} new, ${result.run.alertsUpdated} updated, ${result.run.alertsAutoResolved} auto-resolved).`,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function listInventoryAlerts(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const query = res.locals.validatedQuery as ListInventoryAlertsQuery;
    const filter: Record<string, unknown> = {};
    if (query.status !== 'All') filter.status = query.status;
    if (query.severity !== 'All') filter.severity = query.severity;
    if (query.alertType !== 'All') filter.alertType = query.alertType;
    if (query.productId) filter.productId = query.productId;

    const [alerts, snapshot] = await Promise.all([
      InventoryAlert.find(filter)
        .sort({ status: 1, severity: 1, lastEvaluatedAt: -1 })
        .lean<IInventoryAlert[]>(),
      inventoryMonitorService.getStatusSnapshot(),
    ]);

    res.status(200).json({
      success: true,
      data: alerts,
      meta: {
        total: alerts.length,
        counts: snapshot.counts,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function acknowledgeInventoryAlert(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const alertId = getParamAlertId(req);
    const { acknowledgedBy, note } = req.body as AcknowledgeAlertInput;
    const alert = await inventoryMonitorService.acknowledgeAlert(
      alertId,
      acknowledgedBy,
      note,
      getIo(req)
    );

    res.status(200).json({
      success: true,
      message: `Alert ${alert.alertId} acknowledged by ${alert.acknowledgedBy}.`,
      data: alert,
    });
  } catch (error) {
    next(error);
  }
}

export async function resolveInventoryAlert(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const alertId = getParamAlertId(req);
    const { resolvedBy, resolutionNote } = req.body as ResolveAlertInput;
    const alert = await inventoryMonitorService.resolveAlert(
      alertId,
      resolvedBy,
      resolutionNote,
      getIo(req)
    );

    res.status(200).json({
      success: true,
      message: `Alert ${alert.alertId} marked Resolved.`,
      data: alert,
    });
  } catch (error) {
    next(error);
  }
}

export async function reopenInventoryAlert(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const alertId = getParamAlertId(req);
    const alert = await inventoryMonitorService.reopenAlert(alertId, getIo(req));

    res.status(200).json({
      success: true,
      message: `Alert ${alert.alertId} reopened.`,
      data: alert,
    });
  } catch (error) {
    next(error);
  }
}

export async function confirmAlertReplenishmentProposal(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const alertId = getParamAlertId(req);
    const { confirmedBy } = req.body as ConfirmProposalInput;
    const result = await inventoryMonitorService.confirmAlertProposal(
      alertId,
      confirmedBy,
      getIo(req)
    );

    res.status(201).json({
      success: true,
      message: `Confirmed draft replenishment proposal: dispatched ${result.shipment.shipmentId}.`,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}
