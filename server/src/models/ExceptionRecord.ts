import mongoose, { type Document, Schema } from 'mongoose';

export const EXCEPTION_TYPES = [
  'Missing Shipment',
  'Overdue Shipment',
  'Extended Inactivity',
  'High-Risk Delivery',
] as const;

export type ExceptionType = (typeof EXCEPTION_TYPES)[number];

export interface IExceptionRecord extends Document {
  alertId: string;
  shipmentId: string;
  exceptionType: ExceptionType;
  severity: 'Critical' | 'Warning';
  status: 'Active' | 'Resolved';
  riskScore: number;
  detectionTime: Date;
  recommendedAction: string;
  lastKnownLocation: string;
  resolvedAt: Date | null;
  resolutionNote: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const exceptionRecordSchema = new Schema<IExceptionRecord>(
  {
    alertId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    shipmentId: {
      type: String,
      required: true,
      index: true,
    },
    exceptionType: {
      type: String,
      enum: EXCEPTION_TYPES,
      required: true,
    },
    severity: {
      type: String,
      enum: ['Critical', 'Warning'],
      required: true,
    },
    status: {
      type: String,
      enum: ['Active', 'Resolved'],
      default: 'Active',
      index: true,
    },
    riskScore: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
    },
    detectionTime: {
      type: Date,
      required: true,
      default: Date.now,
    },
    recommendedAction: {
      type: String,
      required: true,
    },
    lastKnownLocation: {
      type: String,
      required: true,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
    resolutionNote: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const ExceptionRecord =
  mongoose.models.ExceptionRecord ||
  mongoose.model<IExceptionRecord>('ExceptionRecord', exceptionRecordSchema);
