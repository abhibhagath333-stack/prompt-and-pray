import type { NextFunction, Request, Response } from 'express';
import type { Server as SocketIOServer } from 'socket.io';
import { InventoryItem } from '../models/InventoryItem.js';
import { Shipment } from '../models/Shipment.js';
import { Supplier } from '../models/Supplier.js';
import { AppError } from '../middleware/validate.js';
import { emitInventoryEvent, emitSupplierEvent } from '../sockets/trackingSocket.js';
import { getEnrichedInventoryByProductId } from '../services/inventorySyncService.js';
import {
  buildSupplierRecommendationsForItem,
  getAllEnrichedSuppliers,
  getEnrichedSupplierByIdentifier,
  normalizeWeights,
  type ReliabilityWeights,
} from '../services/supplierScorecardService.js';
import type {
  CompareSuppliersQuery,
  CreateSupplierInput,
  ListSuppliersQuery,
  UpdateSupplierInput,
} from '../validators/supplierValidators.js';

function getIo(req: Request): SocketIOServer | undefined {
  return req.app.get('io') as SocketIOServer | undefined;
}

function getParamId(req: Request): string {
  const raw = req.params.id ?? req.params.productId;
  return Array.isArray(raw) ? raw[0] : raw;
}

function extractWeightsFromQuery(q: {
  wOnTime?: unknown;
  wFulfilment?: unknown;
  wConsistency?: unknown;
  wIssues?: unknown;
}): Partial<ReliabilityWeights> | undefined {
  const parsed: Partial<ReliabilityWeights> = {};
  if (q.wOnTime !== undefined && !Number.isNaN(Number(q.wOnTime))) {
    parsed.onTimeDelivery = Number(q.wOnTime);
  }
  if (q.wFulfilment !== undefined && !Number.isNaN(Number(q.wFulfilment))) {
    parsed.orderFulfilment = Number(q.wFulfilment);
  }
  if (q.wConsistency !== undefined && !Number.isNaN(Number(q.wConsistency))) {
    parsed.leadTimeConsistency = Number(q.wConsistency);
  }
  if (q.wIssues !== undefined && !Number.isNaN(Number(q.wIssues))) {
    parsed.shipmentIssuePerformance = Number(q.wIssues);
  }
  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

export async function getSuppliersOverview(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const weightsOverride = extractWeightsFromQuery(req.query);
    const weightsApplied = normalizeWeights(weightsOverride);
    const scorecards = await getAllEnrichedSuppliers({ weights: weightsOverride });

    const totalSuppliers = scorecards.length;
    const activeSuppliers = scorecards.filter((s) => s.status === 'Active').length;

    const scoredSuppliers = scorecards.filter((s) => s.reliability.score !== null);
    const onTimeMeasured = scorecards.filter((s) => s.metrics.onTimeDeliveryRate !== null);

    const averageOnTimeDeliveryRate =
      onTimeMeasured.length > 0
        ? Number(
            (
              onTimeMeasured.reduce((sum, s) => sum + (s.metrics.onTimeDeliveryRate ?? 0), 0) /
              onTimeMeasured.length
            ).toFixed(1)
          )
        : null;

    const averageReliabilityScore =
      scoredSuppliers.length > 0
        ? Math.round(
            scoredSuppliers.reduce((sum, s) => sum + (s.reliability.score ?? 0), 0) /
              scoredSuppliers.length
          )
        : null;

    const insufficientDataCount = scorecards.filter(
      (s) => s.reliability.performanceStatus === 'INSUFFICIENT DATA'
    ).length;

    const suppliersRequiringAttention = scorecards.filter(
      (s) =>
        s.reliability.performanceStatus === 'Moderate' ||
        s.reliability.performanceStatus === 'Needs Improvement' ||
        s.metrics.missingShipments > 0 ||
        s.metrics.delayedOrders >= 2
    ).length;

    const performanceBreakdown = {
      Excellent: 0,
      Good: 0,
      Moderate: 0,
      'Needs Improvement': 0,
      'INSUFFICIENT DATA': 0,
    };
    for (const s of scorecards) {
      performanceBreakdown[s.reliability.performanceStatus] += 1;
    }

    const analysis = {
      consistentOnTime: scorecards.filter((s) => s.analysisTags.includes('Consistent On-Time')),
      frequentDelays: scorecards.filter((s) => s.analysisTags.includes('Frequent Delays')),
      lowFulfilment: scorecards.filter((s) => s.analysisTags.includes('Low Fulfilment')),
      recurringIssues: scorecards.filter((s) =>
        s.analysisTags.includes('Recurring Shipment Issues')
      ),
      insufficientData: scorecards.filter((s) =>
        s.analysisTags.includes('Insufficient Performance History')
      ),
    };

    const categories = Array.from(new Set(scorecards.map((s) => s.supplierCategory))).sort();

    res.status(200).json({
      success: true,
      data: {
        totalSuppliers,
        activeSuppliers,
        averageOnTimeDeliveryRate,
        averageReliabilityScore,
        scoredSupplierCount: scoredSuppliers.length,
        insufficientDataCount,
        suppliersRequiringAttention,
        weightsApplied,
        thresholdNote:
          'Demo Thresholds (non-certified): 90–100 Excellent, 75–89 Good, 60–74 Moderate, <60 Needs Improvement, <2 completed deliveries = INSUFFICIENT DATA.',
        performanceBreakdown,
        categories,
        analysis,
        scorecards,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function listSuppliers(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const query = res.locals.validatedQuery as ListSuppliersQuery;
    const weightsOverride = extractWeightsFromQuery(query);
    const all = await getAllEnrichedSuppliers({ weights: weightsOverride });

    let filtered = all.filter((s) => {
      if (query.status && query.status !== 'All' && s.status !== query.status) return false;
      if (
        query.performanceStatus &&
        query.performanceStatus !== 'All' &&
        s.reliability.performanceStatus !== query.performanceStatus
      ) {
        return false;
      }
      if (query.category && query.category !== 'All' && s.supplierCategory !== query.category) {
        return false;
      }
      if (query.search) {
        const q = query.search.toLowerCase();
        const hit =
          s.supplierId.toLowerCase().includes(q) ||
          s.supplierName.toLowerCase().includes(q) ||
          s.city.toLowerCase().includes(q) ||
          s.state.toLowerCase().includes(q) ||
          s.supplierCategory.toLowerCase().includes(q) ||
          s.productsSupplied.some((p) => p.productCategory.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });

    filtered = filtered.sort((a, b) => {
      const dir = query.sortOrder === 'asc' ? 1 : -1;
      switch (query.sortBy) {
        case 'supplierName':
          return a.supplierName.localeCompare(b.supplierName) * dir;
        case 'onTimeDeliveryRate':
          return (
            ((a.metrics.onTimeDeliveryRate ?? -1) - (b.metrics.onTimeDeliveryRate ?? -1)) * dir
          );
        case 'orderFulfilmentRate':
          return (
            ((a.metrics.orderFulfilmentRate ?? -1) - (b.metrics.orderFulfilmentRate ?? -1)) * dir
          );
        case 'averageDelayDays':
          return ((a.metrics.averageDelayDays ?? 999) - (b.metrics.averageDelayDays ?? 999)) * dir;
        case 'totalOrders':
          return (a.metrics.totalOrders - b.metrics.totalOrders) * dir;
        case 'completedDeliveries':
          return (a.metrics.completedDeliveries - b.metrics.completedDeliveries) * dir;
        case 'reliabilityScore':
        default:
          return ((a.reliability.score ?? -1) - (b.reliability.score ?? -1)) * dir;
      }
    });

    res.status(200).json({
      success: true,
      data: filtered,
      meta: {
        total: filtered.length,
        weightsApplied: normalizeWeights(weightsOverride),
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function compareSuppliers(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const query = res.locals.validatedQuery as CompareSuppliersQuery;
    const weightsOverride = extractWeightsFromQuery(query);
    const all = await getAllEnrichedSuppliers({ weights: weightsOverride });

    let selected = all;
    if (query.ids) {
      const idTokens = query.ids
        .split(',')
        .map((id) => id.trim().toUpperCase())
        .filter(Boolean);
      selected = all.filter(
        (s) =>
          idTokens.includes(s.supplierId.toUpperCase()) ||
          idTokens.includes(s.supplierName.toUpperCase())
      );
    } else {
      selected = [...all]
        .sort((a, b) => (b.reliability.score ?? -1) - (a.reliability.score ?? -1))
        .slice(0, 3);
    }

    const comparisons = selected.map((s) => ({
      supplierId: s.supplierId,
      supplierName: s.supplierName,
      location: `${s.city}, ${s.state}, ${s.country}`,
      status: s.status,
      isDemoSupplier: s.isDemoSupplier,
      reliabilityScore: s.reliability.score,
      performanceStatus: s.reliability.performanceStatus,
      onTimeDeliveryRate: s.metrics.onTimeDeliveryRate,
      orderFulfilmentRate: s.metrics.orderFulfilmentRate,
      averageDelayDays: s.metrics.averageDelayDays,
      leadTimeConsistencyScore: s.metrics.leadTimeConsistencyScore,
      shipmentIssueRate: s.metrics.shipmentIssueRate,
      averagePromisedLeadTimeDays: s.averagePromisedLeadTimeDays,
      averageActualLeadTimeDays: s.metrics.averageActualLeadTimeDays,
      totalOrders: s.metrics.totalOrders,
      completedDeliveries: s.metrics.completedDeliveries,
      availableProductCount: s.availableProductCount,
      productsSupplied: s.productsSupplied,
    }));

    res.status(200).json({
      success: true,
      data: {
        weightsApplied: normalizeWeights(weightsOverride),
        suppliers: comparisons,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function getSupplierById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req);
    const weightsOverride = extractWeightsFromQuery(req.query);
    const supplier = await getEnrichedSupplierByIdentifier(idParam, weightsOverride);

    if (!supplier) {
      throw new AppError(404, 'SUPPLIER_NOT_FOUND', `Supplier "${idParam}" not found.`);
    }

    res.status(200).json({
      success: true,
      data: supplier,
    });
  } catch (error) {
    next(error);
  }
}

export async function createSupplier(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = req.body as CreateSupplierInput;
    const normalizedName = input.supplierName.trim().toLowerCase().replace(/\s+/g, ' ');
    const supplierId =
      input.supplierId ||
      `SUP-${input.city.slice(0, 3).toUpperCase()}-${Math.floor(10 + Math.random() * 89)}`;

    const duplicate = await Supplier.findOne({
      $or: [{ supplierId }, { normalizedName }],
    }).lean();

    if (duplicate) {
      throw new AppError(
        409,
        'DUPLICATE_SUPPLIER',
        `A supplier with ID "${supplierId}" or name "${input.supplierName}" already exists.`
      );
    }

    const created = await Supplier.create({
      ...input,
      supplierId,
      normalizedName,
      contactEmail: input.contactEmail || undefined,
      isDemo: false,
      datasetNamespace: 'user',
    });

    const enriched = await getEnrichedSupplierByIdentifier(created.supplierId);
    emitSupplierEvent(getIo(req), {
      supplierId: created.supplierId,
      supplierName: created.supplierName,
      reason: 'Supplier registered',
      source: 'api',
    });

    res.status(201).json({
      success: true,
      message: `Supplier ${created.supplierName} (${created.supplierId}) registered.`,
      data: enriched,
    });
  } catch (error) {
    next(error);
  }
}

export async function updateSupplier(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req);
    const updates = req.body as UpdateSupplierInput;
    const trimmed = idParam.trim();
    const normParam = trimmed.toLowerCase().replace(/\s+/g, ' ');

    const existing = await Supplier.findOne({
      $or: [{ supplierId: trimmed.toUpperCase() }, { normalizedName: normParam }],
    });

    if (!existing) {
      throw new AppError(404, 'SUPPLIER_NOT_FOUND', `Supplier "${idParam}" not found.`);
    }

    if (updates.supplierName) {
      const nextNorm = updates.supplierName.trim().toLowerCase().replace(/\s+/g, ' ');
      const clash = await Supplier.findOne({
        normalizedName: nextNorm,
        _id: { $ne: existing._id },
      }).lean();
      if (clash) {
        throw new AppError(
          409,
          'DUPLICATE_SUPPLIER',
          `Another supplier named "${updates.supplierName}" already exists.`
        );
      }
      existing.normalizedName = nextNorm;
    }

    const prevName = existing.supplierName;
    Object.assign(existing, updates);
    await existing.save();

    if (updates.averagePromisedLeadTimeDays !== undefined || updates.supplierName) {
      const affectedItems = await InventoryItem.find({
        $or: [{ supplierId: existing.supplierId }, { supplierName: prevName }],
      })
        .select('productId')
        .lean();

      if (affectedItems.length > 0) {
        await InventoryItem.updateMany(
          { $or: [{ supplierId: existing.supplierId }, { supplierName: prevName }] },
          {
            $set: {
              supplierId: existing.supplierId,
              supplierName: existing.supplierName,
              ...(updates.averagePromisedLeadTimeDays !== undefined
                ? { supplierLeadTimeDays: existing.averagePromisedLeadTimeDays }
                : {}),
            },
          }
        );
        for (const item of affectedItems) {
          emitInventoryEvent(getIo(req), 'inventory:updated', {
            productId: item.productId,
            source: 'api',
          });
        }
      }
    }

    const enriched = await getEnrichedSupplierByIdentifier(existing.supplierId);
    emitSupplierEvent(getIo(req), {
      supplierId: existing.supplierId,
      supplierName: existing.supplierName,
      reason: 'Supplier profile updated',
      source: 'api',
    });

    res.status(200).json({
      success: true,
      message: `Supplier ${existing.supplierName} updated.`,
      data: enriched,
    });
  } catch (error) {
    next(error);
  }
}

export async function deleteSupplier(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idParam = getParamId(req).trim();
    const normParam = idParam.toLowerCase().replace(/\s+/g, ' ');
    const existing = await Supplier.findOne({
      $or: [{ supplierId: idParam.toUpperCase() }, { normalizedName: normParam }],
    });

    if (!existing) {
      throw new AppError(404, 'SUPPLIER_NOT_FOUND', `Supplier "${idParam}" not found.`);
    }

    const [shipmentRefCount, inventoryRefCount] = await Promise.all([
      Shipment.countDocuments({
        $or: [{ supplierId: existing.supplierId }, { supplierName: existing.supplierName }],
      }),
      InventoryItem.countDocuments({
        $or: [{ supplierId: existing.supplierId }, { supplierName: existing.supplierName }],
      }),
    ]);

    if (shipmentRefCount > 0 || inventoryRefCount > 0) {
      throw new AppError(
        409,
        'SUPPLIER_IN_USE',
        `Cannot delete ${existing.supplierName}: referenced by ${shipmentRefCount} shipment(s) and ${inventoryRefCount} inventory item(s). Set status to Inactive instead.`
      );
    }

    await Supplier.deleteOne({ _id: existing._id });
    emitSupplierEvent(getIo(req), {
      supplierId: existing.supplierId,
      supplierName: existing.supplierName,
      reason: 'Supplier deleted',
      source: 'api',
    });

    res.status(200).json({
      success: true,
      message: `Supplier ${existing.supplierName} deleted.`,
    });
  } catch (error) {
    next(error);
  }
}

export async function getSupplierRecommendationsForProduct(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const productId = getParamId(req);
    const item = await getEnrichedInventoryByProductId(productId);
    if (!item) {
      throw new AppError(404, 'INVENTORY_NOT_FOUND', `Inventory product "${productId}" not found.`);
    }

    const weightsOverride = extractWeightsFromQuery(req.query);
    const scorecards = await getAllEnrichedSuppliers({ weights: weightsOverride });
    const recommendations = buildSupplierRecommendationsForItem(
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

    res.status(200).json({
      success: true,
      data: {
        productId: item.productId,
        productName: item.productName,
        productCategory: item.productCategory,
        warehouse: item.warehouse,
        availableStock: item.availableStock,
        daysRemaining: item.prediction.daysRemaining,
        recommendedReorderQty: item.recommendation.recommendedReorderQty,
        recommendations,
      },
    });
  } catch (error) {
    next(error);
  }
}
