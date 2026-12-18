import mongoose, { type Document, Schema } from 'mongoose';

export interface MonitorRunSummary {
  runId: string;
  instanceId: string;
  trigger: 'scheduler' | 'manual_api' | 'event_sync';
  startedAt: Date;
  finishedAt: Date;
  itemsScanned: number;
  alertsCreated: number;
  alertsUpdated: number;
  alertsAutoResolved: number;
  proposalsDrafted: number;
}

export interface IMonitorPolicy extends Document {
  policyKey: string;
  enabled: boolean;
  intervalSeconds: number;
  autoDispatchReplenishment: boolean;
  recoveryBufferPct: number;
  manualResolveCooldownMinutes: number;
  leaseHolderId: string | null;
  leaseExpiresAt: Date | null;
  lastRunAt: Date | null;
  recentRuns: MonitorRunSummary[];
  createdAt: Date;
  updatedAt: Date;
}

const monitorRunSummarySchema = new Schema<MonitorRunSummary>(
  {
    runId: { type: String, required: true },
    instanceId: { type: String, required: true },
    trigger: {
      type: String,
      enum: ['scheduler', 'manual_api', 'event_sync'],
      required: true,
    },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, required: true },
    itemsScanned: { type: Number, required: true, min: 0 },
    alertsCreated: { type: Number, required: true, min: 0 },
    alertsUpdated: { type: Number, required: true, min: 0 },
    alertsAutoResolved: { type: Number, required: true, min: 0 },
    proposalsDrafted: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const monitorPolicySchema = new Schema<IMonitorPolicy>(
  {
    policyKey: {
      type: String,
      required: true,
      unique: true,
      default: 'DEFAULT_INVENTORY_MONITOR',
    },
    enabled: {
      type: Boolean,
      default: true,
    },
    intervalSeconds: {
      type: Number,
      default: 60,
      min: [15, 'intervalSeconds must be >= 15'],
      max: [3600, 'intervalSeconds must be <= 3600'],
    },
    // Safety rule: autoDispatchReplenishment remains false by default; drafts require manual confirmation
    autoDispatchReplenishment: {
      type: Boolean,
      default: false,
    },
    // Hysteresis recovery buffer above ROP/min threshold (default 15%) to stop threshold flapping
    recoveryBufferPct: {
      type: Number,
      default: 15,
      min: [0, 'recoveryBufferPct must be >= 0'],
      max: [100, 'recoveryBufferPct must be <= 100'],
    },
    manualResolveCooldownMinutes: {
      type: Number,
      default: 1440,
      min: [5, 'manualResolveCooldownMinutes must be >= 5'],
    },
    leaseHolderId: {
      type: String,
      default: null,
    },
    leaseExpiresAt: {
      type: Date,
      default: null,
    },
    lastRunAt: {
      type: Date,
      default: null,
    },
    recentRuns: {
      type: [monitorRunSummarySchema],
      default: [],
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const MonitorPolicy =
  mongoose.models.MonitorPolicy ||
  mongoose.model<IMonitorPolicy>('MonitorPolicy', monitorPolicySchema);
