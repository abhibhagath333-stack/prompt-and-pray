import mongoose from 'mongoose';
import { connectDatabase, getDatabaseStatus } from '../config/db.js';
import { Shipment, type IShipment } from '../models/Shipment.js';
import { InventoryItem, type IInventoryItem } from '../models/InventoryItem.js';
import { ReplenishmentRecord, type IReplenishmentRecord } from '../models/ReplenishmentRecord.js';
import { ExceptionRecord } from '../models/ExceptionRecord.js';
import {
  INDIA_DEMO_NAMESPACE,
  LEGACY_US_SEED_IDS,
  generateIndianSeedShipments,
} from './seedShipments.js';
import { generateIndianSeedInventory } from './seedInventory.js';

export interface SeedExecutionSummary {
  removedLegacyUsRecords: number;
  insertedDemoRecords: number;
  existingDemoRecordsUntouched: number;
  preservedUserRecords: number;
  insertedInventoryRecords: number;
  existingInventoryUntouched: number;
  insertedReplenishments: number;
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
  const allDemoShipments = [...freshShipments, ...replenishmentShipments];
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
    for (const item of inventoryItems) {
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
      inventoryItems.map((item) => ({
        updateOne: {
          filter: { productId: item.productId },
          update: { $setOnInsert: item },
          upsert: true,
        },
      }))
    );
    insertedInventoryRecords = invBulk.upsertedCount;
    existingInventoryUntouched = inventoryItems.length - insertedInventoryRecords;
  }

  // 4. Idempotently seed ReplenishmentRecord links
  let insertedReplenishments = 0;
  if (refreshDemo) {
    for (const rep of replenishmentRecords) {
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
      replenishmentRecords.map((rep) => ({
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
