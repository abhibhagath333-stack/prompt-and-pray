import type { Server as SocketIOServer } from 'socket.io';
import { InventoryItem, type IInventoryItem } from '../models/InventoryItem.js';
import {
  ReplenishmentRecord,
  type ReplenishmentStatus,
} from '../models/ReplenishmentRecord.js';
import { Shipment, type IShipment } from '../models/Shipment.js';
import { AppError } from '../middleware/validate.js';
import { emitInventoryEvent, emitSupplierEvent } from '../sockets/trackingSocket.js';
import { evaluateInventoryItem, type EnrichedInventoryItem } from './inventoryEngine.js';

function mapShipmentStatusToReplenishmentStatus(
  status: IShipment['status'],
  inventoryReceived: boolean
): ReplenishmentStatus {
  if (status === 'Delivered') {
    return inventoryReceived ? 'Received' : 'Delivered Pending Confirmation';
  }
  if (status === 'Delayed') return 'Delayed';
  if (status === 'Missing') return 'Missing';
  if (status === 'Processing') return 'Requested';
  return 'In Transit';
}

export async function getEnrichedInventoryList(options?: {
  reviewPeriodDaysOverride?: number;
}): Promise<EnrichedInventoryItem[]> {
  const [items, linkedShipments] = await Promise.all([
    InventoryItem.find().sort({ productId: 1 }).lean<IInventoryItem[]>(),
    Shipment.find({
      $or: [
        { shipmentType: 'replenishment' },
        { targetInventoryProductId: { $nin: [null, ''] } },
      ],
    })
      .select(
        'shipmentId status quantity estimatedDelivery actualDelivery inventoryReceived origin destination delayRisk targetInventoryProductId'
      )
      .lean<IShipment[]>(),
  ]);

  const byProductId = new Map<string, IShipment[]>();
  for (const s of linkedShipments) {
    if (!s.targetInventoryProductId) continue;
    const key = s.targetInventoryProductId.toUpperCase();
    const arr = byProductId.get(key) || [];
    arr.push(s);
    byProductId.set(key, arr);
  }

  return items.map((item) =>
    evaluateInventoryItem(item, byProductId.get(item.productId.toUpperCase()) || [], options)
  );
}

export async function getEnrichedInventoryByProductId(
  productIdOrSku: string,
  options?: { reviewPeriodDaysOverride?: number }
): Promise<EnrichedInventoryItem | null> {
  const key = productIdOrSku.trim().toUpperCase();
  const item = await InventoryItem.findOne({
    $or: [{ productId: key }, { sku: key }],
  }).lean<IInventoryItem>();

  if (!item) return null;

  const linkedShipments = await Shipment.find({
    targetInventoryProductId: item.productId,
  })
    .select(
      'shipmentId status quantity estimatedDelivery actualDelivery inventoryReceived origin destination delayRisk targetInventoryProductId'
    )
    .lean<IShipment[]>();

  return evaluateInventoryItem(item, linkedShipments, options);
}

/**
 * Called whenever a replenishment shipment is created, updated, delayed, marked missing,
 * delivered, or deleted. Updates ReplenishmentRecord + expectedNextReplenishmentDate,
 * recalculates inventory predictions, and broadcasts Socket.IO inventory events.
 */
export async function syncInventoryForShipment(
  shipment: Pick<
    IShipment,
    | 'shipmentId'
    | 'shipmentType'
    | 'targetInventoryProductId'
    | 'targetWarehouse'
    | 'status'
    | 'quantity'
    | 'quantityUnit'
    | 'supplierId'
    | 'supplierName'
    | 'estimatedValueInr'
    | 'estimatedDelivery'
    | 'inventoryReceived'
    | 'isDemo'
    | 'datasetNamespace'
  >,
  io?: SocketIOServer,
  source: 'api' | 'shipment_sync' | 'simulator' = 'shipment_sync'
): Promise<EnrichedInventoryItem | null> {
  if (!shipment.targetInventoryProductId) {
    return null;
  }

  const productId = shipment.targetInventoryProductId.toUpperCase();
  const item = await InventoryItem.findOne({ productId });
  if (!item) {
    return null;
  }

  const repStatus = mapShipmentStatusToReplenishmentStatus(
    shipment.status,
    Boolean(shipment.inventoryReceived)
  );

  // Upsert ReplenishmentRecord safely without duplicating stock
  await ReplenishmentRecord.findOneAndUpdate(
    { shipmentId: shipment.shipmentId },
    {
      $set: {
        inventoryProductId: item.productId,
        sku: item.sku,
        warehouse: shipment.targetWarehouse || item.warehouse,
        supplierId: shipment.supplierId || item.supplierId || null,
        supplierName: shipment.supplierName,
        orderedQuantity: shipment.quantity,
        quantityUnit: shipment.quantityUnit || item.quantityUnit,
        estimatedCostInr:
          shipment.estimatedValueInr ?? Math.round(shipment.quantity * item.unitCostInr),
        status: repStatus,
        expectedArrivalDate: shipment.estimatedDelivery,
      },
      $setOnInsert: {
        replenishmentId: `REP-${shipment.shipmentId}`,
        shipmentId: shipment.shipmentId,
        confirmedOnce: Boolean(shipment.inventoryReceived),
        isDemo: Boolean(shipment.isDemo),
        datasetNamespace: shipment.datasetNamespace || 'user',
      },
    },
    { upsert: true, new: true }
  );

  // Recompute earliest active incoming replenishment ETA for InventoryItem
  const activeShipments = await Shipment.find({
    targetInventoryProductId: item.productId,
    status: { $in: ['Processing', 'Dispatched', 'In Transit', 'Delayed'] },
  })
    .sort({ estimatedDelivery: 1 })
    .lean<IShipment[]>();

  item.expectedNextReplenishmentDate =
    activeShipments.length > 0 ? activeShipments[0].estimatedDelivery : null;
  await item.save();

  const enriched = await getEnrichedInventoryByProductId(item.productId);
  if (enriched) {
    emitInventoryEvent(io, 'inventory:updated', {
      productId: enriched.productId,
      shipmentId: shipment.shipmentId,
      summary: {
        riskStatus: enriched.prediction.riskStatus,
        availableStock: enriched.availableStock,
        incomingStock: enriched.incomingStock,
      },
      source,
    });

    emitSupplierEvent(io, {
      supplierId: shipment.supplierId || item.supplierId || null,
      supplierName: shipment.supplierName,
      reason: `Replenishment ${shipment.shipmentId} synced (${shipment.status})`,
      source: source === 'simulator' ? 'simulator' : 'shipment_sync',
    });

    if (
      shipment.status === 'Missing' ||
      shipment.status === 'Delayed' ||
      enriched.prediction.riskStatus === 'Critical' ||
      enriched.prediction.riskStatus === 'Stockout Predicted'
    ) {
      emitInventoryEvent(io, 'inventory:alert', {
        productId: enriched.productId,
        shipmentId: shipment.shipmentId,
        summary: {
          riskStatus: enriched.prediction.riskStatus,
          reason: enriched.prediction.riskReasons[0] || `Shipment ${shipment.shipmentId} is ${shipment.status}`,
        },
        source,
      });
    }
  }

  return enriched;
}

/**
 * Atomically confirms receipt of a Delivered replenishment shipment and increments physical stock
 * exactly once. Duplicate confirmation requests are rejected with 409 DUPLICATE_RECEIPT.
 */
export async function confirmReplenishmentReceipt(
  shipmentIdInput: string,
  receivedBy: string,
  io?: SocketIOServer,
  receivedQuantityOverride?: number
): Promise<{
  shipment: IShipment;
  inventory: EnrichedInventoryItem;
}> {
  const shipmentId = shipmentIdInput.trim().toUpperCase();
  const existingShipment = await Shipment.findOne({ shipmentId });

  if (!existingShipment) {
    throw new AppError(404, 'SHIPMENT_NOT_FOUND', `Shipment "${shipmentId}" not found.`);
  }

  if (!existingShipment.targetInventoryProductId) {
    throw new AppError(
      400,
      'NOT_REPLENISHMENT_SHIPMENT',
      `Shipment ${shipmentId} is not linked to an inventory item.`
    );
  }

  if (existingShipment.status !== 'Delivered') {
    throw new AppError(
      400,
      'SHIPMENT_NOT_DELIVERED',
      `Cannot confirm inventory receipt: shipment ${shipmentId} status is "${existingShipment.status}" (must be "Delivered").`
    );
  }

  const receivedQty =
    receivedQuantityOverride !== undefined ? receivedQuantityOverride : existingShipment.quantity;

  // Atomic conditional guard prevents duplicate stock additions even under concurrent calls
  const claimedShipment = await Shipment.findOneAndUpdate(
    {
      shipmentId,
      status: 'Delivered',
      inventoryReceived: { $ne: true },
    },
    {
      $set: {
        inventoryReceived: true,
        deliveredQuantity: receivedQty,
      },
    },
    { new: true }
  );

  if (!claimedShipment) {
    throw new AppError(
      409,
      'DUPLICATE_RECEIPT',
      `Replenishment shipment ${shipmentId} has already been confirmed and added to physical stock.`
    );
  }

  const updatedInventory = await InventoryItem.findOneAndUpdate(
    { productId: claimedShipment.targetInventoryProductId },
    {
      $inc: { currentStock: receivedQty },
      $set: { lastRestockedDate: new Date() },
    },
    { new: true }
  );

  if (!updatedInventory) {
    // Roll back claim if inventory item is missing
    await Shipment.updateOne({ shipmentId }, { $set: { inventoryReceived: false } });
    throw new AppError(
      404,
      'INVENTORY_NOT_FOUND',
      `Target inventory product "${claimedShipment.targetInventoryProductId}" not found.`
    );
  }

  const now = new Date();
  const isShortFulfilled = receivedQty < claimedShipment.quantity;
  await ReplenishmentRecord.findOneAndUpdate(
    { shipmentId },
    {
      $set: {
        status: 'Received',
        receivedAt: now,
        receivedBy: receivedBy.trim() || 'Warehouse Receiving Desk',
        receivedQuantity: receivedQty,
        confirmedOnce: true,
        supplierId: claimedShipment.supplierId || updatedInventory.supplierId || null,
        deliveryIssueRecorded: isShortFulfilled,
        issueNote: isShortFulfilled
          ? `Short delivery received (${receivedQty}/${claimedShipment.quantity} ${updatedInventory.quantityUnit}).`
          : null,
      },
    },
    { upsert: true }
  );

  // Refresh expectedNextReplenishmentDate from any remaining active shipments
  const nextActive = await Shipment.findOne({
    targetInventoryProductId: updatedInventory.productId,
    status: { $in: ['Processing', 'Dispatched', 'In Transit', 'Delayed'] },
  })
    .sort({ estimatedDelivery: 1 })
    .lean<IShipment>();

  updatedInventory.expectedNextReplenishmentDate = nextActive
    ? nextActive.estimatedDelivery
    : null;
  await updatedInventory.save();

  const enriched = await getEnrichedInventoryByProductId(updatedInventory.productId);
  if (!enriched) {
    throw new AppError(500, 'INVENTORY_SYNC_ERROR', 'Failed to reload updated inventory item.');
  }

  emitInventoryEvent(io, 'inventory:received', {
    productId: enriched.productId,
    shipmentId,
    summary: {
      addedQuantity: receivedQty,
      newCurrentStock: enriched.currentStock,
      newAvailableStock: enriched.availableStock,
      riskStatus: enriched.prediction.riskStatus,
    },
    source: 'api',
  });

  emitInventoryEvent(io, 'inventory:updated', {
    productId: enriched.productId,
    shipmentId,
    source: 'api',
  });

  emitSupplierEvent(io, {
    supplierId: claimedShipment.supplierId || updatedInventory.supplierId || null,
    supplierName: claimedShipment.supplierName,
    reason: `Delivery receipt confirmed for ${shipmentId} (${receivedQty}/${claimedShipment.quantity})`,
    source: 'inventory_sync',
  });

  return {
    shipment: claimedShipment,
    inventory: enriched,
  };
}
