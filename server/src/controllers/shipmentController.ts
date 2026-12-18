import type { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import type { Server as SocketIOServer } from 'socket.io';
import { Shipment, type IShipment, type ShipmentStatus } from '../models/Shipment.js';
import { AppError } from '../middleware/validate.js';
import { assertValidStatusTransition } from '../services/shipmentLifecycle.js';
import { calculateRoadDistanceKm } from '../seed/indiaCities.js';
import {
  buildSupplierReliabilityMap,
  calculateShipmentRiskScore,
} from '../services/riskScoringService.js';
import { syncInventoryForShipment } from '../services/inventorySyncService.js';
import { inventoryMonitorService } from '../services/inventoryMonitorService.js';
import { InventoryItem } from '../models/InventoryItem.js';
import { ReplenishmentRecord } from '../models/ReplenishmentRecord.js';
import { Supplier, type ISupplier } from '../models/Supplier.js';
import {
  emitInventoryEvent,
  emitShipmentEvent,
  emitStatusLifecycleEvents,
  emitSupplierEvent,
} from '../sockets/trackingSocket.js';
import type {
  CreateShipmentInput,
  ListShipmentsQuery,
  UpdateLocationInput,
  UpdateShipmentInput,
  UpdateStatusInput,
} from '../validators/shipmentValidators.js';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getParamId(req: Request): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? raw[0] : raw;
}

function buildIdentifierFilter(rawId: string): Record<string, unknown> {
  const trimmed = rawId.trim();
  if (mongoose.isValidObjectId(trimmed)) {
    return { _id: trimmed };
  }
  if (/^[A-Za-z]{2,8}-[A-Za-z0-9-]+$/.test(trimmed)) {
    return { shipmentId: trimmed.toUpperCase() };
  }
  throw new AppError(
    400,
    'INVALID_ID',
    `Invalid shipment identifier "${rawId}". Provide a valid MongoDB ObjectId or tracking ID (e.g., DM-SHP-1001).`
  );
}

function generateShipmentId(): string {
  const randomDigits = Math.floor(1100 + Math.random() * 8899);
  return `DM-IN-${randomDigits}`;
}

function getIo(req: Request): SocketIOServer | undefined {
  return req.app.get('io') as SocketIOServer | undefined;
}

export async function listShipments(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const query = res.locals.validatedQuery as ListShipmentsQuery;
    const filter: Record<string, unknown> = {};

    if (query.status && query.status !== 'All') {
      filter.status = query.status;
    }
    if (query.priority && query.priority !== 'All') {
      filter.priority = query.priority;
    }
    if (query.delayRisk && query.delayRisk !== 'All') {
      filter.delayRisk = query.delayRisk;
    }
    if (query.search) {
      const pattern = new RegExp(escapeRegex(query.search), 'i');
      filter.$or = [
        { shipmentId: pattern },
        { productName: pattern },
        { productCategory: pattern },
        { supplierName: pattern },
      ];
    }

    const skip = (query.page - 1) * query.limit;
    const sortDirection = query.sortOrder === 'asc' ? 1 : -1;

    const [shipments, total, allForSupplierStats] = await Promise.all([
      Shipment.find(filter)
        .sort({ [query.sortBy]: sortDirection })
        .skip(skip)
        .limit(query.limit)
        .lean<IShipment[]>(),
      Shipment.countDocuments(filter),
      Shipment.find()
        .select('shipmentId supplierName status priority delayRisk estimatedDelivery actualDelivery trackingHistory updatedAt')
        .lean<IShipment[]>(),
    ]);

    const supplierMap = buildSupplierReliabilityMap(allForSupplierStats);
    const enriched = shipments.map((s) => ({
      ...s,
      riskAssessment: calculateShipmentRiskScore(s, supplierMap),
    }));

    const totalPages = Math.max(1, Math.ceil(total / query.limit));

    res.status(200).json({
      success: true,
      data: enriched,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages,
        hasNextPage: query.page < totalPages,
        hasPrevPage: query.page > 1,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function getShipmentById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req);
    const filter = buildIdentifierFilter(idParam);
    const shipment = await Shipment.findOne(filter).lean<IShipment>();

    if (!shipment) {
      throw new AppError(
        404,
        'SHIPMENT_NOT_FOUND',
        `No shipment found for identifier "${idParam}".`
      );
    }

    const supplierShipments = await Shipment.find({
      supplierName: shipment.supplierName,
    })
      .select('shipmentId supplierName status priority delayRisk estimatedDelivery actualDelivery trackingHistory updatedAt')
      .lean<IShipment[]>();
    const supplierMap = buildSupplierReliabilityMap(supplierShipments);

    res.status(200).json({
      success: true,
      data: {
        ...shipment,
        riskAssessment: calculateShipmentRiskScore(shipment, supplierMap),
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function createShipment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = req.body as CreateShipmentInput;
    const shipmentId = input.shipmentId || generateShipmentId();
    const currentCoordinates = input.currentCoordinates || input.originCoordinates;

    const trackingHistory =
      input.trackingHistory && input.trackingHistory.length > 0
        ? input.trackingHistory.map((item) => ({
            ...item,
            timestamp: item.timestamp || new Date(),
          }))
        : [
            {
              status: 'Processing' as ShipmentStatus,
              location: input.origin,
              coordinates: input.originCoordinates,
              timestamp: new Date(),
              notes: `Shipment ${shipmentId} registered in CHAIN SIGHT.`,
            },
            ...(input.status !== 'Processing'
              ? [
                  {
                    status: input.status,
                    location: input.origin,
                    coordinates: currentCoordinates,
                    timestamp: new Date(),
                    notes: `Initial dispatch status set to ${input.status}.`,
                  },
                ]
              : []),
          ];

    // Persist to MongoDB before emitting Socket.IO events
    const distanceKm =
      input.distanceKm ??
      calculateRoadDistanceKm(input.originCoordinates, input.destinationCoordinates);

    const matchedSupplier = await Supplier.findOne({
      normalizedName: input.supplierName.trim().toLowerCase().replace(/\s+/g, ' '),
    })
      .select('supplierId')
      .lean<ISupplier>();

    const created: IShipment = await Shipment.create({
      ...input,
      shipmentId,
      supplierId: matchedSupplier?.supplierId ?? null,
      distanceKm,
      currentCoordinates,
      isDemo: input.isDemo ?? false,
      datasetNamespace: input.datasetNamespace || 'user',
      isSimulatedGps: input.isSimulatedGps ?? false,
      actualDelivery:
        input.actualDelivery ?? (input.status === 'Delivered' ? new Date() : null),
      trackingHistory,
    });

    const io = getIo(req);
    emitShipmentEvent(io, 'shipment:created', created.toObject());
    if (created.status === 'Delayed') {
      emitShipmentEvent(io, 'shipment:delayed', created.toObject());
    } else if (created.status === 'Missing') {
      emitShipmentEvent(io, 'shipment:missing', created.toObject());
    }

    if (created.targetInventoryProductId) {
      await syncInventoryForShipment(created, io, 'shipment_sync');
      await inventoryMonitorService.runSweep('event_sync', io).catch(() => undefined);
    } else {
      emitSupplierEvent(io, {
        supplierId: created.supplierId ?? null,
        supplierName: created.supplierName,
        reason: `Shipment ${created.shipmentId} registered`,
        source: 'shipment_sync',
      });
    }

    res.status(201).json({
      success: true,
      message: `Shipment ${created.shipmentId} created.`,
      data: created,
    });
  } catch (error) {
    next(error);
  }
}

export async function updateShipment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req);
    const filter = buildIdentifierFilter(idParam);
    const updates = req.body as UpdateShipmentInput;

    const existing = await Shipment.findOne(filter);
    if (!existing) {
      throw new AppError(
        404,
        'SHIPMENT_NOT_FOUND',
        `Cannot update: no shipment found for identifier "${idParam}".`
      );
    }

    const previousStatus: ShipmentStatus = existing.status;
    const statusChanged = Boolean(updates.status && updates.status !== previousStatus);
    const locationChanged = Boolean(
      updates.currentCoordinates &&
        (updates.currentCoordinates.lat !== existing.currentCoordinates.lat ||
          updates.currentCoordinates.lng !== existing.currentCoordinates.lng)
    );

    if (updates.status && updates.status !== previousStatus) {
      assertValidStatusTransition(previousStatus, updates.status);
    }

    Object.assign(existing, updates);

    if (updates.supplierName) {
      const matched = await Supplier.findOne({
        normalizedName: updates.supplierName.trim().toLowerCase().replace(/\s+/g, ' '),
      })
        .select('supplierId')
        .lean<ISupplier>();
      existing.supplierId = matched?.supplierId ?? null;
    }

    if (statusChanged && updates.status) {
      if (updates.status === 'Delivered' && updates.actualDelivery === undefined) {
        existing.actualDelivery = new Date();
        existing.currentCoordinates = existing.destinationCoordinates;
      }
      existing.trackingHistory.push({
        status: updates.status,
        location:
          updates.status === 'Delivered' ? existing.destination : existing.origin,
        coordinates: existing.currentCoordinates,
        timestamp: new Date(),
        notes: `Status changed from ${previousStatus} to ${updates.status}.`,
      });
    } else if (locationChanged) {
      existing.trackingHistory.push({
        status: existing.status,
        location: `Coordinates (${existing.currentCoordinates.lat.toFixed(4)}, ${existing.currentCoordinates.lng.toFixed(4)})`,
        coordinates: existing.currentCoordinates,
        timestamp: new Date(),
        notes: 'Location updated via shipment edit.',
      });
    }

    // Persist to MongoDB before emitting Socket.IO events
    await existing.save();
    const savedObj = existing.toObject();
    const io = getIo(req);

    if (locationChanged) {
      emitShipmentEvent(io, 'shipment:locationUpdated', savedObj);
    }

    if (statusChanged) {
      emitStatusLifecycleEvents(io, savedObj, previousStatus, existing.status);
    } else {
      emitShipmentEvent(io, 'shipment:updated', savedObj);
    }

    if (updates.supplierName) {
      await ReplenishmentRecord.updateMany(
        { shipmentId: existing.shipmentId },
        {
          $set: {
            supplierId: existing.supplierId ?? null,
            supplierName: existing.supplierName,
          },
        }
      );
    }

    if (existing.targetInventoryProductId) {
      await syncInventoryForShipment(existing, io, 'shipment_sync');
      await inventoryMonitorService.runSweep('event_sync', io).catch(() => undefined);
    } else {
      emitSupplierEvent(io, {
        supplierId: existing.supplierId ?? null,
        supplierName: existing.supplierName,
        reason: `Shipment ${existing.shipmentId} updated`,
        source: 'shipment_sync',
      });
    }

    res.status(200).json({
      success: true,
      message: `Shipment ${existing.shipmentId} updated.`,
      data: savedObj,
    });
  } catch (error) {
    next(error);
  }
}

export async function updateShipmentStatus(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req);
    const filter = buildIdentifierFilter(idParam);
    const { status, location, currentCoordinates, notes, delayRisk } =
      req.body as UpdateStatusInput;

    const existing = await Shipment.findOne(filter);
    if (!existing) {
      throw new AppError(
        404,
        'SHIPMENT_NOT_FOUND',
        `Cannot update status: no shipment found for identifier "${idParam}".`
      );
    }

    const previousStatus: ShipmentStatus = existing.status;
    assertValidStatusTransition(previousStatus, status);

    existing.status = status;

    const locationChanged = Boolean(
      currentCoordinates &&
        (currentCoordinates.lat !== existing.currentCoordinates.lat ||
          currentCoordinates.lng !== existing.currentCoordinates.lng)
    );

    if (currentCoordinates) {
      existing.currentCoordinates = currentCoordinates;
    } else if (status === 'Delivered') {
      existing.currentCoordinates = existing.destinationCoordinates;
    }

    if (delayRisk) {
      existing.delayRisk = delayRisk;
    } else if (status === 'Missing' || status === 'Delayed') {
      existing.delayRisk = 'High';
    } else if (status === 'Delivered') {
      existing.delayRisk = 'Low';
    }

    if (status === 'Delivered') {
      existing.actualDelivery = new Date();
    }

    existing.trackingHistory.push({
      status,
      location:
        location || (status === 'Delivered' ? existing.destination : existing.origin),
      coordinates: existing.currentCoordinates,
      timestamp: new Date(),
      notes: notes || `Status transitioned from ${previousStatus} to ${status}.`,
    });

    // Persist to MongoDB before broadcasting
    await existing.save();
    const savedObj = existing.toObject();
    const io = getIo(req);

    if (locationChanged) {
      emitShipmentEvent(io, 'shipment:locationUpdated', savedObj);
    }
    emitStatusLifecycleEvents(io, savedObj, previousStatus, status);

    if (existing.targetInventoryProductId) {
      await syncInventoryForShipment(existing, io, 'shipment_sync');
      await inventoryMonitorService.runSweep('event_sync', io).catch(() => undefined);
    } else {
      emitSupplierEvent(io, {
        supplierId: existing.supplierId ?? null,
        supplierName: existing.supplierName,
        reason: `Shipment ${existing.shipmentId} transitioned to ${status}`,
        source: 'shipment_sync',
      });
    }

    res.status(200).json({
      success: true,
      message: `Shipment ${existing.shipmentId} status updated to ${status}.`,
      data: savedObj,
    });
  } catch (error) {
    next(error);
  }
}

export async function updateShipmentLocation(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req);
    const filter = buildIdentifierFilter(idParam);
    const { location, currentCoordinates, notes } = req.body as UpdateLocationInput;

    const existing = await Shipment.findOne(filter);
    if (!existing) {
      throw new AppError(
        404,
        'SHIPMENT_NOT_FOUND',
        `Cannot update location: no shipment found for identifier "${idParam}".`
      );
    }

    if (existing.status === 'Delivered') {
      throw new AppError(
        400,
        'INVALID_STATUS_TRANSITION',
        `Cannot update transit location for already Delivered shipment ${existing.shipmentId}.`
      );
    }

    existing.currentCoordinates = currentCoordinates;
    existing.trackingHistory.push({
      status: existing.status,
      location,
      coordinates: currentCoordinates,
      timestamp: new Date(),
      notes: notes || `Location updated at ${location}.`,
    });

    await existing.save();
    const savedObj = existing.toObject();
    const io = getIo(req);

    emitShipmentEvent(io, 'shipment:locationUpdated', savedObj);
    emitShipmentEvent(io, 'shipment:updated', savedObj);

    res.status(200).json({
      success: true,
      message: `Shipment ${existing.shipmentId} location updated.`,
      data: savedObj,
    });
  } catch (error) {
    next(error);
  }
}

export async function deleteShipment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req);
    const filter = buildIdentifierFilter(idParam);
    const deleted = await Shipment.findOneAndDelete(filter).lean<IShipment>();

    if (!deleted) {
      throw new AppError(
        404,
        'SHIPMENT_NOT_FOUND',
        `Cannot delete: no shipment found for identifier "${idParam}".`
      );
    }

    const io = getIo(req);
    emitShipmentEvent(io, 'shipment:deleted', {
      id: deleted._id,
      shipmentId: deleted.shipmentId,
    });

    if (deleted.targetInventoryProductId) {
      const nextActive = await Shipment.findOne({
        targetInventoryProductId: deleted.targetInventoryProductId,
        status: { $in: ['Processing', 'Dispatched', 'In Transit', 'Delayed'] },
      })
        .sort({ estimatedDelivery: 1 })
        .lean<IShipment>();

      await InventoryItem.updateOne(
        { productId: deleted.targetInventoryProductId },
        {
          $set: {
            expectedNextReplenishmentDate: nextActive
              ? nextActive.estimatedDelivery
              : null,
          },
        }
      );

      emitInventoryEvent(io, 'inventory:updated', {
        productId: deleted.targetInventoryProductId,
        shipmentId: deleted.shipmentId,
        source: 'shipment_sync',
      });
    }

    // Prevent orphaned unconfirmed ReplenishmentRecord from skewing supplier metrics
    await ReplenishmentRecord.deleteOne({
      shipmentId: deleted.shipmentId,
      confirmedOnce: { $ne: true },
    });

    if (deleted.targetInventoryProductId) {
      await inventoryMonitorService.runSweep('event_sync', io).catch(() => undefined);
    }

    emitSupplierEvent(io, {
      supplierId: deleted.supplierId ?? null,
      supplierName: deleted.supplierName,
      reason: `Shipment ${deleted.shipmentId} deleted`,
      source: 'shipment_sync',
    });

    res.status(200).json({
      success: true,
      message: `Shipment ${deleted.shipmentId} deleted.`,
      data: {
        id: deleted._id,
        shipmentId: deleted.shipmentId,
      },
    });
  } catch (error) {
    next(error);
  }
}
