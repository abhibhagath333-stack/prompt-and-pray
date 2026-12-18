import mongoose, { type Document, Schema } from 'mongoose';
import { QUANTITY_UNITS, type QuantityUnit } from './Shipment.js';

export const REPLENISHMENT_STATUSES = [
  'Requested',
  'In Transit',
  'Delayed',
  'Missing',
  'Delivered Pending Confirmation',
  'Received',
  'Cancelled',
] as const;

export type ReplenishmentStatus = (typeof REPLENISHMENT_STATUSES)[number];

export interface IReplenishmentRecord extends Document {
  replenishmentId: string;
  inventoryProductId: string;
  sku: string;
  warehouse: string;
  shipmentId: string;
  supplierId?: string | null;
  supplierName: string;
  orderedQuantity: number;
  receivedQuantity?: number | null;
  quantityUnit: QuantityUnit;
  estimatedCostInr: number;
  status: ReplenishmentStatus;
  dispatchDate?: Date | null;
  expectedArrivalDate: Date;
  receivedAt: Date | null;
  receivedBy: string | null;
  confirmedOnce: boolean;
  deliveryIssueRecorded?: boolean;
  issueNote?: string | null;
  notes?: string;
  isDemo: boolean;
  datasetNamespace: string;
  createdAt: Date;
  updatedAt: Date;
}

const replenishmentRecordSchema = new Schema<IReplenishmentRecord>(
  {
    replenishmentId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    inventoryProductId: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    sku: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    warehouse: {
      type: String,
      required: true,
      trim: true,
    },
    shipmentId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    supplierId: {
      type: String,
      default: null,
      trim: true,
      uppercase: true,
      index: true,
    },
    supplierName: {
      type: String,
      required: true,
      trim: true,
    },
    orderedQuantity: {
      type: Number,
      required: true,
      min: [1, 'Ordered quantity must be >= 1'],
    },
    receivedQuantity: {
      type: Number,
      default: null,
      min: [0, 'Received quantity must be >= 0'],
    },
    quantityUnit: {
      type: String,
      enum: QUANTITY_UNITS,
      default: 'Reams',
    },
    estimatedCostInr: {
      type: Number,
      required: true,
      min: [0, 'Estimated cost must be >= 0'],
    },
    status: {
      type: String,
      enum: REPLENISHMENT_STATUSES,
      default: 'Requested',
      index: true,
    },
    dispatchDate: {
      type: Date,
      default: null,
    },
    expectedArrivalDate: {
      type: Date,
      required: true,
    },
    receivedAt: {
      type: Date,
      default: null,
    },
    receivedBy: {
      type: String,
      default: null,
    },
    confirmedOnce: {
      type: Boolean,
      default: false,
    },
    deliveryIssueRecorded: {
      type: Boolean,
      default: false,
    },
    issueNote: {
      type: String,
      default: null,
      trim: true,
    },
    notes: {
      type: String,
      trim: true,
    },
    isDemo: {
      type: Boolean,
      default: false,
    },
    datasetNamespace: {
      type: String,
      default: 'user',
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const ReplenishmentRecord =
  mongoose.models.ReplenishmentRecord ||
  mongoose.model<IReplenishmentRecord>('ReplenishmentRecord', replenishmentRecordSchema);
