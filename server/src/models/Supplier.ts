import mongoose, { type Document, Schema } from 'mongoose';
import { QUANTITY_UNITS, type QuantityUnit } from './Shipment.js';

export const SUPPLIER_STATUSES = ['Active', 'On Hold', 'Inactive'] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];

export interface SupplierProductOffering {
  productCategory: string;
  unitCostInr: number;
  quantityUnit: QuantityUnit;
  available: boolean;
  leadTimeDays: number;
}

export interface ISupplier extends Document {
  supplierId: string;
  supplierName: string;
  normalizedName: string;
  contactPerson?: string;
  contactEmail?: string;
  contactPhone?: string;
  city: string;
  state: string;
  country: string;
  pinCode?: string;
  supplierCategory: string;
  productsSupplied: SupplierProductOffering[];
  averagePromisedLeadTimeDays: number;
  status: SupplierStatus;
  isDemoSupplier: boolean;
  isDemo: boolean;
  datasetNamespace: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const supplierProductOfferingSchema = new Schema<SupplierProductOffering>(
  {
    productCategory: { type: String, required: true, trim: true },
    unitCostInr: { type: Number, required: true, min: [0, 'unitCostInr must be >= 0'] },
    quantityUnit: { type: String, enum: QUANTITY_UNITS, default: 'Reams' },
    available: { type: Boolean, default: true },
    leadTimeDays: { type: Number, required: true, min: [1, 'leadTimeDays must be >= 1'] },
  },
  { _id: false }
);

const supplierSchema = new Schema<ISupplier>(
  {
    supplierId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    supplierName: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    normalizedName: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    contactPerson: { type: String, trim: true },
    contactEmail: { type: String, trim: true, lowercase: true },
    contactPhone: { type: String, trim: true },
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    country: { type: String, required: true, default: 'India', trim: true },
    pinCode: { type: String, trim: true },
    supplierCategory: {
      type: String,
      required: true,
      default: 'Paper Distributor',
      trim: true,
    },
    productsSupplied: {
      type: [supplierProductOfferingSchema],
      default: [],
    },
    averagePromisedLeadTimeDays: {
      type: Number,
      required: true,
      default: 4,
      min: [1, 'averagePromisedLeadTimeDays must be >= 1'],
    },
    status: {
      type: String,
      enum: SUPPLIER_STATUSES,
      default: 'Active',
      index: true,
    },
    isDemoSupplier: {
      type: Boolean,
      default: false,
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
    notes: {
      type: String,
      trim: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

supplierSchema.pre('validate', function syncNormalizedName(next) {
  if (this.supplierName) {
    this.normalizedName = this.supplierName.trim().toLowerCase().replace(/\s+/g, ' ');
  }
  next();
});

supplierSchema.index({ supplierName: 'text', city: 'text', supplierCategory: 'text' });

export const Supplier =
  mongoose.models.Supplier || mongoose.model<ISupplier>('Supplier', supplierSchema);
