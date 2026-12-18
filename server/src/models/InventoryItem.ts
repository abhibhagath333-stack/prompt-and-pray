import mongoose, { type Document, Schema } from 'mongoose';
import { QUANTITY_UNITS, type QuantityUnit } from './Shipment.js';

export const INVENTORY_RISK_CATEGORIES = [
  'Healthy',
  'Low Stock',
  'At Risk',
  'Critical',
  'Stockout Predicted',
] as const;

export const DEMAND_SOURCES = ['historical_consumption', 'demo_assumption'] as const;

export type InventoryRiskCategory = (typeof INVENTORY_RISK_CATEGORIES)[number];
export type DemandSource = (typeof DEMAND_SOURCES)[number];

export interface ConsumptionEntry {
  date: Date;
  quantityUsed: number;
  notes?: string;
  source: 'historical' | 'adjustment' | 'demo_seed';
}

export interface IInventoryItem extends Document {
  productId: string;
  productName: string;
  sku: string;
  productCategory: string;
  quantityUnit: QuantityUnit;
  warehouse: string;
  city: string;
  state: string;
  country: string;
  pinCode: string;
  currentStock: number;
  reservedStock: number;
  minimumThreshold: number;
  safetyStock: number;
  averageDailyDemand: number;
  demandSource: DemandSource;
  supplierName: string;
  supplierId?: string | null;
  isDemoSupplier: boolean;
  supplierLeadTimeDays: number;
  reviewPeriodDays: number;
  packSize: number;
  unitCostInr: number;
  lastRestockedDate: Date;
  expectedNextReplenishmentDate: Date | null;
  consumptionHistory: ConsumptionEntry[];
  isDemo: boolean;
  datasetNamespace: string;
  createdAt: Date;
  updatedAt: Date;
}

const consumptionEntrySchema = new Schema<ConsumptionEntry>(
  {
    date: { type: Date, required: true, default: Date.now },
    quantityUsed: { type: Number, required: true, min: [0, 'quantityUsed must be >= 0'] },
    notes: { type: String, trim: true },
    source: {
      type: String,
      enum: ['historical', 'adjustment', 'demo_seed'],
      default: 'historical',
    },
  },
  { _id: false }
);

const inventoryItemSchema = new Schema<IInventoryItem>(
  {
    productId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    productName: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    sku: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    productCategory: {
      type: String,
      required: true,
      trim: true,
    },
    quantityUnit: {
      type: String,
      enum: QUANTITY_UNITS,
      default: 'Reams',
      required: true,
    },
    warehouse: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    city: {
      type: String,
      required: true,
      trim: true,
    },
    state: {
      type: String,
      required: true,
      trim: true,
    },
    country: {
      type: String,
      required: true,
      default: 'India',
      trim: true,
    },
    pinCode: {
      type: String,
      required: true,
      trim: true,
    },
    currentStock: {
      type: Number,
      required: true,
      min: [0, 'Current stock cannot be negative'],
    },
    reservedStock: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Reserved stock cannot be negative'],
    },
    minimumThreshold: {
      type: Number,
      required: true,
      min: [0, 'Minimum threshold must be >= 0'],
    },
    safetyStock: {
      type: Number,
      required: true,
      min: [0, 'Safety stock must be >= 0'],
    },
    averageDailyDemand: {
      type: Number,
      required: true,
      min: [0, 'Average daily demand must be >= 0'],
    },
    demandSource: {
      type: String,
      enum: DEMAND_SOURCES,
      default: 'demo_assumption',
    },
    supplierName: {
      type: String,
      required: true,
      trim: true,
    },
    supplierId: {
      type: String,
      default: null,
      trim: true,
      uppercase: true,
      index: true,
    },
    isDemoSupplier: {
      type: Boolean,
      default: true,
    },
    supplierLeadTimeDays: {
      type: Number,
      required: true,
      min: [1, 'Supplier lead time must be >= 1 day'],
    },
    reviewPeriodDays: {
      type: Number,
      required: true,
      default: 14,
      min: [1, 'Review period must be >= 1 day'],
    },
    packSize: {
      type: Number,
      required: true,
      default: 50,
      min: [1, 'Pack size must be >= 1'],
    },
    unitCostInr: {
      type: Number,
      required: true,
      min: [0, 'Unit cost must be >= 0'],
    },
    lastRestockedDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    expectedNextReplenishmentDate: {
      type: Date,
      default: null,
    },
    consumptionHistory: {
      type: [consumptionEntrySchema],
      default: [],
    },
    isDemo: {
      type: Boolean,
      default: false,
      index: true,
    },
    datasetNamespace: {
      type: String,
      default: 'user',
      index: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

inventoryItemSchema.index({ productName: 'text', sku: 'text', warehouse: 'text', city: 'text' });

export const InventoryItem =
  mongoose.models.InventoryItem ||
  mongoose.model<IInventoryItem>('InventoryItem', inventoryItemSchema);
