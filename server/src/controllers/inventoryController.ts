import type { NextFunction, Request, Response } from 'express';
import type { Server as SocketIOServer } from 'socket.io';
import { InventoryItem } from '../models/InventoryItem.js';
import { ReplenishmentRecord, type IReplenishmentRecord } from '../models/ReplenishmentRecord.js';
import { Shipment, type IShipment } from '../models/Shipment.js';
import { Supplier, type ISupplier } from '../models/Supplier.js';
import { AppError } from '../middleware/validate.js';
import {
  emitInventoryEvent,
  emitShipmentEvent,
  emitSupplierEvent,
} from '../sockets/trackingSocket.js';
import {
  buildSupplierRecommendationsForItem,
  getAllEnrichedSuppliers,
} from '../services/supplierScorecardService.js';
import {
  confirmReplenishmentReceipt,
  getEnrichedInventoryByProductId,
  getEnrichedInventoryList,
  syncInventoryForShipment,
} from '../services/inventorySyncService.js';
import { inventoryMonitorService } from '../services/inventoryMonitorService.js';
import {
  INDIAN_CITY_HUBS,
  calculateRoadDistanceKm,
  toGeoLocationDetail,
} from '../seed/indiaCities.js';
import type {
  AdjustStockInput,
  CancelReplenishmentInput,
  ConfirmReceiptInput,
  CreateInventoryInput,
  CreateReplenishmentOrderInput,
  ListInventoryQuery,
  UpdateInventoryInput,
} from '../validators/inventoryValidators.js';

function getIo(req: Request): SocketIOServer | undefined {
  return req.app.get('io') as SocketIOServer | undefined;
}

function getParamId(req: Request): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? raw[0] : raw;
}

export async function listInventory(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const query = res.locals.validatedQuery as ListInventoryQuery;
    const allItems = await getEnrichedInventoryList({
      reviewPeriodDaysOverride: query.reviewPeriodDays,
    });

    const warehouses = Array.from(new Set(allItems.map((i) => i.warehouse))).sort();

    let filtered = allItems.filter((item) => {
      if (query.riskStatus && query.riskStatus !== 'All') {
        if (item.prediction.riskStatus !== query.riskStatus) return false;
      }
      if (query.warehouse && query.warehouse !== 'All') {
        if (item.warehouse !== query.warehouse) return false;
      }
      if (query.search) {
        const q = query.search.toLowerCase();
        const hit =
          item.productId.toLowerCase().includes(q) ||
          item.productName.toLowerCase().includes(q) ||
          item.sku.toLowerCase().includes(q) ||
          item.warehouse.toLowerCase().includes(q) ||
          item.city.toLowerCase().includes(q) ||
          item.supplierName.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

    const riskRank: Record<string, number> = {
      'Stockout Predicted': 5,
      Critical: 4,
      'At Risk': 3,
      'Low Stock': 2,
      Healthy: 1,
    };

    filtered = filtered.sort((a, b) => {
      const dir = query.sortOrder === 'asc' ? 1 : -1;
      switch (query.sortBy) {
        case 'productId':
          return a.productId.localeCompare(b.productId) * dir;
        case 'productName':
          return a.productName.localeCompare(b.productName) * dir;
        case 'availableStock':
          return (a.availableStock - b.availableStock) * dir;
        case 'averageDailyDemand':
          return (a.averageDailyDemand - b.averageDailyDemand) * dir;
        case 'reorderPoint':
          return (a.prediction.reorderPoint - b.prediction.reorderPoint) * dir;
        case 'riskStatus':
          return (riskRank[a.prediction.riskStatus] - riskRank[b.prediction.riskStatus]) * dir;
        case 'daysRemaining':
        default: {
          const da = a.prediction.daysRemaining ?? 99999;
          const db = b.prediction.daysRemaining ?? 99999;
          return (da - db) * dir;
        }
      }
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / query.limit));
    const start = (query.page - 1) * query.limit;
    const paged = filtered.slice(start, start + query.limit);

    res.status(200).json({
      success: true,
      data: paged,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages,
        hasNextPage: query.page < totalPages,
        hasPrevPage: query.page > 1,
        warehouses,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function getInventoryOverview(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawReview = req.query.reviewPeriodDays;
    const reviewPeriodDaysOverride =
      typeof rawReview === 'string' && !Number.isNaN(Number(rawReview))
        ? Math.max(1, Math.min(90, Number(rawReview)))
        : undefined;

    const [items, pendingShipments, supplierScorecards] = await Promise.all([
      getEnrichedInventoryList({ reviewPeriodDaysOverride }),
      Shipment.find({
        targetInventoryProductId: { $nin: [null, ''] },
        status: { $in: ['Processing', 'Dispatched', 'In Transit', 'Delayed'] },
      })
        .select('shipmentId quantity estimatedValueInr status targetInventoryProductId')
        .lean<IShipment[]>(),
      getAllEnrichedSuppliers(),
    ]);

    const totalProducts = items.length;
    const totalAvailableInventory = items.reduce((sum, i) => sum + i.availableStock, 0);
    const totalAvailableValueInr = items.reduce(
      (sum, i) => sum + i.availableStock * i.unitCostInr,
      0
    );

    const productsAtRisk = items.filter((i) =>
      ['Low Stock', 'At Risk', 'Critical', 'Stockout Predicted'].includes(
        i.prediction.riskStatus
      )
    ).length;

    const predictedStockouts = items.filter(
      (i) => i.prediction.riskStatus === 'Stockout Predicted'
    ).length;

    const pendingIncomingValue = pendingShipments.reduce(
      (sum, s) => sum + (s.estimatedValueInr || 0),
      0
    );
    const recommendedOrderValue = items
      .filter((i) => i.recommendation.needsReorder)
      .reduce((sum, i) => sum + i.recommendation.estimatedReorderCostInr, 0);
    const pendingReplenishmentValueInr =
      pendingIncomingValue > 0 ? pendingIncomingValue : recommendedOrderValue;

    const riskBreakdown = {
      Healthy: 0,
      'Low Stock': 0,
      'At Risk': 0,
      Critical: 0,
      'Stockout Predicted': 0,
    };
    for (const i of items) {
      riskBreakdown[i.prediction.riskStatus] += 1;
    }

    const stockComparisonChart = items.slice(0, 10).map((i) => ({
      sku: i.sku,
      product: i.productCategory,
      city: i.city,
      availableStock: i.availableStock,
      reorderPoint: i.prediction.reorderPoint,
      safetyStock: i.safetyStock,
      incomingStock: i.incomingStock,
    }));

    // 7-day projected consumption curve across top at-risk items
    const projectedConsumptionChart = Array.from({ length: 8 }, (_, day) => {
      let totalRemaining = 0;
      for (const item of items) {
        const consumed = item.averageDailyDemand * day;
        totalRemaining += Math.max(0, Math.round(item.availableStock - consumed));
      }
      return {
        day: day === 0 ? 'Today' : `Day +${day}`,
        projectedAvailable: totalRemaining,
      };
    });

    const shortagePredictions = items
      .filter((i) => i.prediction.riskStatus !== 'Healthy')
      .sort((a, b) => (a.prediction.daysRemaining ?? 999) - (b.prediction.daysRemaining ?? 999));

    const restockRecommendations = items
      .filter((i) => i.recommendation.needsReorder)
      .sort((a, b) => b.recommendation.estimatedReorderCostInr - a.recommendation.estimatedReorderCostInr)
      .map((i) => {
        const supplierRecommendations = buildSupplierRecommendationsForItem(
          {
            productId: i.productId,
            productCategory: i.productCategory,
            unitCostInr: i.unitCostInr,
            supplierName: i.supplierName,
            averageDailyDemand: i.averageDailyDemand,
            supplierLeadTimeDays: i.supplierLeadTimeDays,
            availableStock: i.availableStock,
            daysRemaining: i.prediction.daysRemaining,
            recommendedReorderQty: i.recommendation.recommendedReorderQty,
          },
          supplierScorecards
        );
        const topRecommended = supplierRecommendations.find((c) => c.recommended);
        const defaultSupplierRec = supplierRecommendations.find(
          (c) => c.supplierName.toLowerCase() === i.supplierName.toLowerCase()
        );
        const shouldSwitchFromBlockedDefault =
          Boolean(topRecommended) &&
          Boolean(
            defaultSupplierRec &&
              (defaultSupplierRec.supplierStatus !== 'Active' ||
                !defaultSupplierRec.productAvailable)
          );

        return {
          ...i,
          recommendation:
            shouldSwitchFromBlockedDefault && topRecommended
              ? {
                  ...i.recommendation,
                  preferredSupplier: topRecommended.supplierName,
                  supplierLeadTimeDays: topRecommended.promisedLeadTimeDays,
                  explanation: `${i.recommendation.explanation} Default supplier (${i.supplierName}) is ${defaultSupplierRec?.supplierStatus}; switched recommendation to ${topRecommended.supplierName}.`,
                }
              : i.recommendation,
          supplierRecommendations,
        };
      });

    const pendingReceipts = items.flatMap((i) =>
      i.linkedShipments
        .filter((s) => s.status === 'Delivered' && !s.inventoryReceived)
        .map((s) => ({
          ...s,
          productId: i.productId,
          productName: i.productName,
          sku: i.sku,
          warehouse: i.warehouse,
          quantityUnit: i.quantityUnit,
        }))
    );

    res.status(200).json({
      success: true,
      data: {
        totalProducts,
        totalAvailableInventory,
        totalAvailableValueInr,
        productsAtRisk,
        predictedStockouts,
        pendingReplenishmentValueInr,
        pendingIncomingValueInr: pendingIncomingValue,
        recommendedOrderValueInr: recommendedOrderValue,
        riskBreakdown,
        stockComparisonChart,
        projectedConsumptionChart,
        shortagePredictions,
        restockRecommendations,
        pendingReceipts,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function getInventoryById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req);
    const rawReview = req.query.reviewPeriodDays;
    const reviewPeriodDaysOverride =
      typeof rawReview === 'string' && !Number.isNaN(Number(rawReview))
        ? Math.max(1, Math.min(90, Number(rawReview)))
        : undefined;

    const item = await getEnrichedInventoryByProductId(idParam, {
      reviewPeriodDaysOverride,
    });
    if (!item) {
      throw new AppError(
        404,
        'INVENTORY_NOT_FOUND',
        `Inventory product "${idParam}" not found.`
      );
    }

    res.status(200).json({
      success: true,
      data: item,
    });
  } catch (error) {
    next(error);
  }
}

export async function createInventory(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = req.body as CreateInventoryInput;
    const productId =
      input.productId ||
      `INV-${input.city.slice(0, 3).toUpperCase()}-${Math.floor(100 + Math.random() * 899)}`;

    const matchedSupplier = await Supplier.findOne({
      normalizedName: input.supplierName.trim().toLowerCase().replace(/\s+/g, ' '),
    })
      .select('supplierId')
      .lean<ISupplier>();

    const created = await InventoryItem.create({
      ...input,
      productId,
      supplierId: matchedSupplier?.supplierId ?? null,
      isDemo: false,
      datasetNamespace: 'user',
      lastRestockedDate: new Date(),
      consumptionHistory:
        input.averageDailyDemand > 0
          ? [
              {
                date: new Date(),
                quantityUsed: input.averageDailyDemand,
                notes: 'Initial baseline demand registered.',
                source: 'historical',
              },
            ]
          : [],
    });

    const enriched = await getEnrichedInventoryByProductId(created.productId);
    emitInventoryEvent(getIo(req), 'inventory:updated', {
      productId: created.productId,
      source: 'api',
    });

    res.status(201).json({
      success: true,
      message: `Inventory item ${created.productId} registered.`,
      data: enriched,
    });
  } catch (error) {
    next(error);
  }
}

export async function updateInventory(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req).trim().toUpperCase();
    const updates = req.body as UpdateInventoryInput;

    const existing = await InventoryItem.findOne({
      $or: [{ productId: idParam }, { sku: idParam }],
    });
    if (!existing) {
      throw new AppError(404, 'INVENTORY_NOT_FOUND', `Inventory product "${idParam}" not found.`);
    }

    if (
      updates.reservedStock !== undefined &&
      updates.reservedStock > existing.currentStock
    ) {
      throw new AppError(
        400,
        'INVALID_RESERVED_STOCK',
        `Reserved stock (${updates.reservedStock}) cannot exceed current stock (${existing.currentStock}).`
      );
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
    await existing.save();

    const enriched = await getEnrichedInventoryByProductId(existing.productId);
    emitInventoryEvent(getIo(req), 'inventory:updated', {
      productId: existing.productId,
      source: 'api',
    });

    res.status(200).json({
      success: true,
      message: `Inventory ${existing.productId} updated.`,
      data: enriched,
    });
  } catch (error) {
    next(error);
  }
}

export async function adjustInventoryStock(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req).trim().toUpperCase();
    const { adjustmentType, quantity, notes } = req.body as AdjustStockInput;

    const item = await InventoryItem.findOne({
      $or: [{ productId: idParam }, { sku: idParam }],
    });
    if (!item) {
      throw new AppError(404, 'INVENTORY_NOT_FOUND', `Inventory product "${idParam}" not found.`);
    }

    if (adjustmentType === 'consume') {
      const available = item.currentStock - item.reservedStock;
      if (quantity > available) {
        throw new AppError(
          400,
          'INSUFFICIENT_AVAILABLE_STOCK',
          `Cannot consume ${quantity} ${item.quantityUnit}: only ${available} ${item.quantityUnit} available.`
        );
      }
      item.currentStock -= quantity;
      item.consumptionHistory.push({
        date: new Date(),
        quantityUsed: quantity,
        notes: notes || 'Recorded consumption.',
        source: 'adjustment',
      });
      item.demandSource = 'historical_consumption';

      // Recompute rolling daily demand if >= 3 entries exist
      const recent = item.consumptionHistory.slice(-14);
      if (recent.length >= 3) {
        const avg =
          recent.reduce((sum: number, e: { quantityUsed: number }) => sum + e.quantityUsed, 0) /
          recent.length;
        item.averageDailyDemand = Number(avg.toFixed(1));
      }
    } else if (adjustmentType === 'restock_manual') {
      item.currentStock += quantity;
      item.lastRestockedDate = new Date();
    } else if (adjustmentType === 'reserve') {
      if (item.reservedStock + quantity > item.currentStock) {
        throw new AppError(
          400,
          'INVALID_RESERVED_STOCK',
          `Cannot reserve ${quantity}: total reserved (${item.reservedStock + quantity}) would exceed current stock (${item.currentStock}).`
        );
      }
      item.reservedStock += quantity;
    } else if (adjustmentType === 'release_reserve') {
      if (quantity > item.reservedStock) {
        throw new AppError(
          400,
          'INVALID_RESERVED_STOCK',
          `Cannot release ${quantity}: only ${item.reservedStock} reserved.`
        );
      }
      item.reservedStock -= quantity;
    } else if (adjustmentType === 'audit_set') {
      if (quantity < item.reservedStock) {
        throw new AppError(
          400,
          'NEGATIVE_AVAILABLE_STOCK',
          `Audit stock (${quantity}) cannot be less than reserved stock (${item.reservedStock}).`
        );
      }
      item.currentStock = quantity;
    }

    await item.save();
    const enriched = await getEnrichedInventoryByProductId(item.productId);
    const io = getIo(req);

    emitInventoryEvent(io, 'inventory:updated', {
      productId: item.productId,
      summary: enriched
        ? {
            riskStatus: enriched.prediction.riskStatus,
            availableStock: enriched.availableStock,
          }
        : undefined,
      source: 'api',
    });

    if (
      enriched &&
      ['At Risk', 'Critical', 'Stockout Predicted'].includes(enriched.prediction.riskStatus)
    ) {
      emitInventoryEvent(io, 'inventory:alert', {
        productId: item.productId,
        summary: {
          riskStatus: enriched.prediction.riskStatus,
          reason: enriched.prediction.riskReasons[0],
        },
        source: 'api',
      });
    }

    await inventoryMonitorService.runSweep('event_sync', io).catch(() => undefined);

    res.status(200).json({
      success: true,
      message: `Stock adjustment (${adjustmentType}) applied to ${item.productId}.`,
      data: enriched,
    });
  } catch (error) {
    next(error);
  }
}

export async function createReplenishmentOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { productId, orderedQuantity, originCityKey, supplierId, supplierName, notes } =
      req.body as CreateReplenishmentOrderInput;

    const enriched = await getEnrichedInventoryByProductId(productId);
    if (!enriched) {
      throw new AppError(404, 'INVENTORY_NOT_FOUND', `Inventory product "${productId}" not found.`);
    }

    // Resolve chosen or preferred supplier profile for lead time & INR unit cost
    let chosenSupplier: ISupplier | null = null;
    if (supplierId || supplierName) {
      const ors: Array<Record<string, unknown>> = [];
      if (supplierId) ors.push({ supplierId: supplierId.trim().toUpperCase() });
      if (supplierName) {
        ors.push({ normalizedName: supplierName.trim().toLowerCase().replace(/\s+/g, ' ') });
      }
      chosenSupplier = await Supplier.findOne({ $or: ors }).lean<ISupplier>();
    } else {
      chosenSupplier = await Supplier.findOne({
        normalizedName: enriched.supplierName.trim().toLowerCase().replace(/\s+/g, ' '),
      }).lean<ISupplier>();
    }

    const effectiveSupplierName = chosenSupplier?.supplierName ?? supplierName ?? enriched.supplierName;
    const effectiveSupplierId = chosenSupplier?.supplierId ?? supplierId ?? null;
    const offering = chosenSupplier?.productsSupplied?.find(
      (p) => p.productCategory.toLowerCase() === enriched.productCategory.toLowerCase()
    );

    if (chosenSupplier && chosenSupplier.status !== 'Active') {
      throw new AppError(
        400,
        'SUPPLIER_NOT_ACTIVE',
        `Cannot dispatch replenishment: supplier "${chosenSupplier.supplierName}" status is "${chosenSupplier.status}".`
      );
    }
    if (offering && !offering.available) {
      throw new AppError(
        400,
        'PRODUCT_UNAVAILABLE_FROM_SUPPLIER',
        `Product "${enriched.productCategory}" is currently marked unavailable by ${chosenSupplier?.supplierName}.`
      );
    }

    const effectiveLeadTimeDays = offering?.leadTimeDays ?? chosenSupplier?.averagePromisedLeadTimeDays ?? enriched.supplierLeadTimeDays;
    const effectiveUnitCostInr = offering?.unitCostInr ?? enriched.unitCostInr;

    const qty = orderedQuantity ?? (enriched.recommendation.recommendedReorderQty || enriched.packSize * 4);
    const destHub =
      Object.values(INDIAN_CITY_HUBS).find(
        (h) => h.city.toLowerCase() === enriched.city.toLowerCase()
      ) || INDIAN_CITY_HUBS.bengaluru;

    const originHub =
      (originCityKey && INDIAN_CITY_HUBS[originCityKey.toLowerCase()]) ||
      (chosenSupplier &&
        Object.values(INDIAN_CITY_HUBS).find(
          (h) => h.city.toLowerCase() === chosenSupplier!.city.toLowerCase() && h.key !== destHub.key
        )) ||
      Object.values(INDIAN_CITY_HUBS).find((h) => h.key !== destHub.key) ||
      INDIAN_CITY_HUBS.mumbai;

    let shipmentId = `DM-IN-${Math.floor(2100 + Math.random() * 7800)}`;
    while (await Shipment.exists({ shipmentId })) {
      shipmentId = `DM-IN-${Math.floor(2100 + Math.random() * 7800)}`;
    }
    const now = new Date();
    const eta = new Date(now.getTime() + effectiveLeadTimeDays * 86400000);
    const distanceKm = calculateRoadDistanceKm(originHub, destHub);
    const estimatedCostInr = Math.round(qty * effectiveUnitCostInr);

    const shipment = await Shipment.create({
      shipmentId,
      productName: enriched.productName,
      productCategory: enriched.productCategory,
      quantity: qty,
      quantityUnit: enriched.quantityUnit,
      estimatedValueInr: estimatedCostInr,
      distanceKm,
      origin: originHub.label,
      destination: `${enriched.city}, ${enriched.state} (${enriched.pinCode})`,
      originCoordinates: { lat: originHub.lat, lng: originHub.lng },
      destinationCoordinates: { lat: destHub.lat, lng: destHub.lng },
      currentCoordinates: { lat: originHub.lat, lng: originHub.lng },
      originLocation: toGeoLocationDetail(originHub),
      destinationLocation: toGeoLocationDetail(destHub),
      currentLocation: toGeoLocationDetail(originHub),
      supplierId: effectiveSupplierId,
      supplierName: effectiveSupplierName,
      isDemoSupplier: chosenSupplier ? chosenSupplier.isDemoSupplier : enriched.isDemoSupplier,
      isDemo: false,
      datasetNamespace: 'user',
      isSimulatedGps: true,
      dispatchDate: now,
      estimatedDelivery: eta,
      actualDelivery: null,
      status: 'Dispatched',
      priority:
        enriched.prediction.riskStatus === 'Stockout Predicted' ||
        enriched.prediction.riskStatus === 'Critical'
          ? 'Critical'
          : 'High',
      delayRisk: 'Low',
      shipmentType: 'replenishment',
      targetInventoryProductId: enriched.productId,
      targetWarehouse: enriched.warehouse,
      inventoryReceived: false,
      trackingHistory: [
        {
          status: 'Processing',
          location: originHub.label,
          coordinates: { lat: originHub.lat, lng: originHub.lng },
          timestamp: now,
          notes: notes || `Replenishment order created for ${enriched.productId}.`,
        },
        {
          status: 'Dispatched',
          location: originHub.label,
          coordinates: { lat: originHub.lat, lng: originHub.lng },
          timestamp: now,
          notes: `Dispatched ${qty} ${enriched.quantityUnit} to ${enriched.warehouse}.`,
        },
      ],
    });

    const io = getIo(req);
    emitShipmentEvent(io, 'shipment:created', shipment.toObject());
    const syncedInventory = await syncInventoryForShipment(shipment, io, 'shipment_sync');
    await inventoryMonitorService.runSweep('event_sync', io).catch(() => undefined);

    res.status(201).json({
      success: true,
      message: `Replenishment shipment ${shipmentId} created for ${enriched.productId}.`,
      data: {
        shipment,
        inventory: syncedInventory,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function confirmInventoryReceipt(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { shipmentId, receivedBy, receivedQuantity } = req.body as ConfirmReceiptInput;
    const io = getIo(req);
    const result = await confirmReplenishmentReceipt(
      shipmentId,
      receivedBy,
      io,
      receivedQuantity
    );
    await inventoryMonitorService.runSweep('event_sync', io).catch(() => undefined);

    res.status(200).json({
      success: true,
      message: `Confirmed receipt of ${result.shipment.shipmentId} (+${receivedQuantity ?? result.shipment.quantity} ${result.inventory.quantityUnit}) into ${result.inventory.warehouse}.`,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function listReplenishments(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const records = await ReplenishmentRecord.find()
      .sort({ updatedAt: -1 })
      .lean<IReplenishmentRecord[]>();

    res.status(200).json({
      success: true,
      data: records,
    });
  } catch (error) {
    next(error);
  }
}

export async function cancelReplenishmentOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawId = req.params.shipmentId;
    const shipmentId = (Array.isArray(rawId) ? rawId[0] : rawId).trim().toUpperCase();
    const { reason } = req.body as CancelReplenishmentInput;

    const existingShipment = await Shipment.findOne({ shipmentId });
    const existingRep = await ReplenishmentRecord.findOne({
      $or: [{ shipmentId }, { replenishmentId: shipmentId }],
    });

    if (!existingShipment && !existingRep) {
      throw new AppError(404, 'REPLENISHMENT_NOT_FOUND', `Replenishment "${shipmentId}" not found.`);
    }

    if (
      existingShipment?.status === 'Delivered' ||
      existingShipment?.inventoryReceived ||
      existingRep?.confirmedOnce ||
      existingRep?.status === 'Received'
    ) {
      throw new AppError(
        400,
        'CANNOT_CANCEL_DELIVERED',
        `Replenishment ${shipmentId} is already delivered/received and cannot be cancelled.`
      );
    }

    const repTargetId = existingShipment?.targetInventoryProductId ?? existingRep?.inventoryProductId;
    const supplierId = existingShipment?.supplierId ?? existingRep?.supplierId ?? null;
    const supplierName = existingShipment?.supplierName ?? existingRep?.supplierName ?? '';

    await ReplenishmentRecord.findOneAndUpdate(
      { shipmentId: existingShipment?.shipmentId ?? existingRep!.shipmentId },
      {
        $set: {
          status: 'Cancelled',
          receivedQuantity: 0,
          deliveryIssueRecorded: true,
          issueNote: reason?.trim() || 'Replenishment order cancelled prior to delivery.',
        },
      },
      { upsert: Boolean(existingRep) }
    );

    if (existingShipment) {
      await Shipment.deleteOne({ _id: existingShipment._id });
    }

    const io = getIo(req);
    if (existingShipment) {
      emitShipmentEvent(io, 'shipment:deleted', {
        id: existingShipment._id,
        shipmentId: existingShipment.shipmentId,
      });
    }

    if (repTargetId) {
      const nextActive = await Shipment.findOne({
        targetInventoryProductId: repTargetId,
        status: { $in: ['Processing', 'Dispatched', 'In Transit', 'Delayed'] },
      })
        .sort({ estimatedDelivery: 1 })
        .lean<IShipment>();

      await InventoryItem.updateOne(
        { productId: repTargetId },
        {
          $set: {
            expectedNextReplenishmentDate: nextActive ? nextActive.estimatedDelivery : null,
          },
        }
      );

      emitInventoryEvent(io, 'inventory:updated', {
        productId: repTargetId,
        shipmentId,
        source: 'shipment_sync',
      });
    }

    emitSupplierEvent(io, {
      supplierId,
      supplierName,
      reason: `Replenishment ${shipmentId} cancelled`,
      source: 'inventory_sync',
    });

    await inventoryMonitorService.runSweep('event_sync', io).catch(() => undefined);

    res.status(200).json({
      success: true,
      message: `Replenishment ${shipmentId} marked Cancelled and removed from active incoming stock.`,
    });
  } catch (error) {
    next(error);
  }
}
