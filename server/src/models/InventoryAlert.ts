import mongoose, { type Document, Schema } from 'mongoose';
import type { InventoryRiskCategory } from './InventoryItem.js';
import type { QuantityUnit } from './Shipment.js';

export const INVENTORY_ALERT_TYPES = [
  'Low Stock',
  'Reorder Point Breached',
  'Critical Stock',
  'Stockout Predicted',
  'Delayed Replenishment Impact',
  'Missing Replenishment Exposure',
] as const;

export const INVENTORY_ALERT_STATUSES = ['Active', 'Acknowledged', 'Resolved'] as const;
export const PROPOSAL_STATUSES = ['None', 'Draft', 'Confirmed', 'Dismissed'] as const;

export type InventoryAlertType = (typeof INVENTORY_ALERT_TYPES)[number];
export type InventoryAlertStatus = (typeof INVENTORY_ALERT_STATUSES)[number];
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export interface ReplenishmentProposal {
  proposalStatus: ProposalStatus;
  suggestedSupplierId: string | null;
  suggestedSupplierName: string | null;
  suggestedOrderQty: number;
  estimatedCostInr: number;
  promisedLeadTimeDays: number | null;
  reason: string | null;
  confirmedShipmentId: string | null;
  confirmedAt: Date | null;
  confirmedBy: string | null;
}

export interface IInventoryAlert extends Document {
  alertId: string;
  fingerprint: string;
  productId: string;
  sku: string;
  productName: string;
  warehouse: string;
  quantityUnit: QuantityUnit;
  alertType: InventoryAlertType;
  severity: 'Warning' | 'Critical';
  status: InventoryAlertStatus;
  riskStatus: InventoryRiskCategory;
  availableStock: number;
  incomingStock: number;
  reorderPoint: number;
  recoveryTargetStock: number;
  daysRemaining: number | null;
  recommendedAction: string;
  reasons: string[];
  replenishmentProposal: ReplenishmentProposal;
  acknowledgedAt: Date | null;
  acknowledgedBy: string | null;
  acknowledgementNote: string | null;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  resolutionType: 'auto_recovered' | 'manual' | null;
  resolutionNote: string | null;
  reopenedAt: Date | null;
  escalationCount: number;
  detectedAt: Date;
  lastEvaluatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const replenishmentProposalSchema = new Schema<ReplenishmentProposal>(
  {
    proposalStatus: { type: String, enum: PROPOSAL_STATUSES, default: 'None' },
    suggestedSupplierId: { type: String, default: null },
    suggestedSupplierName: { type: String, default: null },
    suggestedOrderQty: { type: Number, default: 0, min: 0 },
    estimatedCostInr: { type: Number, default: 0, min: 0 },
    promisedLeadTimeDays: { type: Number, default: null },
    reason: { type: String, default: null },
    confirmedShipmentId: { type: String, default: null },
    confirmedAt: { type: Date, default: null },
    confirmedBy: { type: String, default: null },
  },
  { _id: false }
);

const inventoryAlertSchema = new Schema<IInventoryAlert>(
  {
    alertId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    fingerprint: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    productId: {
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
    productName: { type: String, required: true, trim: true },
    warehouse: { type: String, required: true, trim: true },
    quantityUnit: { type: String, required: true, default: 'Reams' },
    alertType: {
      type: String,
      enum: INVENTORY_ALERT_TYPES,
      required: true,
    },
    severity: {
      type: String,
      enum: ['Warning', 'Critical'],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: INVENTORY_ALERT_STATUSES,
      default: 'Active',
      index: true,
    },
    riskStatus: { type: String, required: true },
    availableStock: { type: Number, required: true, min: 0 },
    incomingStock: { type: Number, required: true, min: 0 },
    reorderPoint: { type: Number, required: true, min: 0 },
    recoveryTargetStock: { type: Number, required: true, min: 0 },
    daysRemaining: { type: Number, default: null },
    recommendedAction: { type: String, required: true },
    reasons: { type: [String], default: [] },
    replenishmentProposal: {
      type: replenishmentProposalSchema,
      default: () => ({ proposalStatus: 'None' }),
    },
    acknowledgedAt: { type: Date, default: null },
    acknowledgedBy: { type: String, default: null },
    acknowledgementNote: { type: String, default: null },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: String, default: null },
    resolutionType: {
      type: String,
      enum: ['auto_recovered', 'manual', null],
      default: null,
    },
    resolutionNote: { type: String, default: null },
    reopenedAt: { type: Date, default: null },
    escalationCount: { type: Number, default: 0, min: 0 },
    detectedAt: { type: Date, required: true, default: Date.now },
    lastEvaluatedAt: { type: Date, required: true, default: Date.now },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Prevent duplicate open (Active or Acknowledged) alerts for the same fingerprint even under races
inventoryAlertSchema.index(
  { fingerprint: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['Active', 'Acknowledged'] } },
  }
);

export const InventoryAlert =
  mongoose.models.InventoryAlert ||
  mongoose.model<IInventoryAlert>('InventoryAlert', inventoryAlertSchema);
