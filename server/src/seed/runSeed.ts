import mongoose from 'mongoose';
import { connectDatabase, getDatabaseStatus } from '../config/db.js';
import { Shipment, type IShipment } from '../models/Shipment.js';
import { InventoryItem, type IInventoryItem } from '../models/InventoryItem.js';
import { ReplenishmentRecord, type IReplenishmentRecord } from '../models/ReplenishmentRecord.js';
import { Supplier, type ISupplier } from '../models/Supplier.js';
import { ExceptionRecord } from '../models/ExceptionRecord.js';
import {
  INDIA_DEMO_NAMESPACE,
  LEGACY_US_SEED_IDS,
  generateIndianSeedShipments,
} from './seedShipments.js';
import { generateIndianSeedInventory } from './seedInventory.js';
import { generateIndianSeedSuppliers } from './seedSuppliers.js';

export interface SeedExecutionSummary {
  removedLegacyUsRecords: number;
  insertedDemoRecords: number;
  existingDemoRecordsUntouched: number;
  preservedUserRecords: number;
  insertedInventoryRecords: number;
  existingInventoryUntouched: number;
  insertedReplenishments: number;
  insertedSuppliers: number;
}

export async function seedIndianDemoDataset(options?: {
  refreshDemo?: boolean;
}): Promise<SeedExecutionSummary> {
  const freshShipments = generateIndianSeedShipments();
  const {
    inventoryItems,
    replenishmentShipments,
    replenishmentRecords,
  } = generateIndianSeedInventory();
  const { suppliers, historicalReplenishments } = generateIndianSeedSuppliers();

  const supplierIdByName = new Map(
    suppliers.map((sup) => [sup.normalizedName, sup.supplierId])
  );
  const attachSupplierId = <T extends { supplierName: string; supplierId?: string | null }>(
    doc: T
  ): T => ({
    ...doc,
    supplierId: doc.supplierId ?? supplierIdByName.get(doc.supplierName.trim().toLowerCase()) ?? null,
  });

  const allDemoShipments = [...freshShipments, ...replenishmentShipments].map(attachSupplierId);
  const enrichedInventoryItems = inventoryItems.map(attachSupplierId);
  const allDemoReplenishments = [
    ...replenishmentRecords.map(attachSupplierId),
    ...historicalReplenishments,
  ];
  const refreshDemo = options?.refreshDemo ?? false;

  // 1. Safely migrate / remove ONLY old US demo seed records (DM-SHP-1001..1018) and their alerts.
  const legacyAlertIds = LEGACY_US_SEED_IDS.map((id) => `ALT-${id}`);
  const [legacyShipmentDeleteRes] = await Promise.all([
    Shipment.deleteMany({
      $or: [
        { shipmentId: { $in: LEGACY_US_SEED_IDS }, isDemo: { $ne: false } },
        { datasetNamespace: 'us-demo' },
      ],
    }),
    ExceptionRecord.deleteMany({ alertId: { $in: legacyAlertIds } }),
  ]);

  // 2. Idempotently upsert the 30 Indian shipments + 5 linked replenishment shipments
  let insertedDemoRecords = 0;
  let existingDemoRecordsUntouched = 0;

  if (refreshDemo) {
    for (const rec of allDemoShipments) {
      const exists = await Shipment.findOne({ shipmentId: rec.shipmentId }).lean<IShipment>();
      if (!exists) {
        await Shipment.create(rec);
        insertedDemoRecords += 1;
      } else if (exists.datasetNamespace === INDIA_DEMO_NAMESPACE || exists.isDemo) {
        await Shipment.updateOne({ _id: exists._id }, { $set: rec });
        existingDemoRecordsUntouched += 1;
      }
    }
  } else {
    const bulkResult = await Shipment.bulkWrite(
      allDemoShipments.map((rec) => ({
        updateOne: {
          filter: { shipmentId: rec.shipmentId },
          update: { $setOnInsert: rec },
          upsert: true,
        },
      }))
    );
    insertedDemoRecords = bulkResult.upsertedCount;
    existingDemoRecordsUntouched = allDemoShipments.length - insertedDemoRecords;
  }

  // 3. Idempotently seed InventoryItem records without overwriting user-created inventory
  let insertedInventoryRecords = 0;
  let existingInventoryUntouched = 0;

  if (refreshDemo) {
    for (const item of enrichedInventoryItems) {
      const exists = await InventoryItem.findOne({ productId: item.productId }).lean<IInventoryItem>();
      if (!exists) {
        await InventoryItem.create(item);
        insertedInventoryRecords += 1;
      } else if (exists.datasetNamespace === INDIA_DEMO_NAMESPACE || exists.isDemo) {
        await InventoryItem.updateOne({ _id: exists._id }, { $set: item });
        existingInventoryUntouched += 1;
      }
    }
  } else {
    const invBulk = await InventoryItem.bulkWrite(
      enrichedInventoryItems.map((item) => ({
        updateOne: {
          filter: { productId: item.productId },
          update: { $setOnInsert: item },
          upsert: true,
        },
      }))
    );
    insertedInventoryRecords = invBulk.upsertedCount;
    existingInventoryUntouched = enrichedInventoryItems.length - insertedInventoryRecords;
  }

  // 4. Idempotently seed Supplier master records without duplicating existing suppliers
  let insertedSuppliers = 0;
  if (refreshDemo) {
    for (const sup of suppliers) {
      const exists = await Supplier.findOne({
        $or: [{ supplierId: sup.supplierId }, { normalizedName: sup.normalizedName }],
      }).lean<ISupplier>();
      if (!exists) {
        await Supplier.create(sup);
        insertedSuppliers += 1;
      } else if (exists.datasetNamespace === INDIA_DEMO_NAMESPACE || exists.isDemo) {
        await Supplier.updateOne({ _id: exists._id }, { $set: sup });
      }
    }
  } else {
    const supBulk = await Supplier.bulkWrite(
      suppliers.map((sup) => ({
        updateOne: {
          filter: { supplierId: sup.supplierId },
          update: { $setOnInsert: sup },
          upsert: true,
        },
      }))
    );
    insertedSuppliers = supBulk.upsertedCount;
  }

  // 5. Idempotently seed ReplenishmentRecord links & historical completed orders
  let insertedReplenishments = 0;
  if (refreshDemo) {
    for (const rep of allDemoReplenishments) {
      const exists = await ReplenishmentRecord.findOne({ shipmentId: rep.shipmentId }).lean<IReplenishmentRecord>();
      if (!exists) {
        await ReplenishmentRecord.create(rep);
        insertedReplenishments += 1;
      } else if (exists.datasetNamespace === INDIA_DEMO_NAMESPACE || exists.isDemo) {
        await ReplenishmentRecord.updateOne({ _id: exists._id }, { $set: rep });
      }
    }
  } else {
    const repBulk = await ReplenishmentRecord.bulkWrite(
      allDemoReplenishments.map((rep) => ({
        updateOne: {
          filter: { shipmentId: rep.shipmentId },
          update: { $setOnInsert: rep },
          upsert: true,
        },
      }))
    );
    insertedReplenishments = repBulk.upsertedCount;
  }

  const preservedUserRecords = await Shipment.countDocuments({
    datasetNamespace: { $ne: INDIA_DEMO_NAMESPACE },
  });

  return {
    removedLegacyUsRecords: legacyShipmentDeleteRes.deletedCount || 0,
    insertedDemoRecords,
    existingDemoRecordsUntouched,
    preservedUserRecords,
    insertedInventoryRecords,
    existingInventoryUntouched,
    insertedReplenishments,
    insertedSuppliers,
  };
}

async function runSeed(): Promise<void> {
  const connected = await connectDatabase();
  if (!connected) {
    const status = getDatabaseStatus();
    console.error(`[CHAIN SIGHT Seed] Aborted: ${status.error}`);
    process.exit(1);
  }

  try {
    const refreshDemo = process.argv.includes('--refresh-demo');
    const summary = await seedIndianDemoDataset({ refreshDemo });
    console.log(
      `[CHAIN SIGHT Seed] Idempotent India seed complete: ` +
        `shipmentsInserted=${summary.insertedDemoRecords}, ` +
        `suppliersInserted=${summary.insertedSuppliers}, ` +
        `inventoryInserted=${summary.insertedInventoryRecords}, ` +
        `replenishmentsInserted=${summary.insertedReplenishments}, ` +
        `removedLegacyUS=${summary.removedLegacyUsRecords}, ` +
        `preservedUserRecords=${summary.preservedUserRecords}.`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`[CHAIN SIGHT Seed] Failed: ${message}`);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

const isDirectExecution =
  process.argv[1] && process.argv[1].toLowerCase().includes('runseed');

if (isDirectExecution) {
  void runSeed();
}
