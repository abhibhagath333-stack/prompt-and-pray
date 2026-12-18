import mongoose, { type Document, Schema } from 'mongoose';

export const SHIPMENT_STATUSES = [
  'Processing',
  'Dispatched',
  'In Transit',
  'Delayed',
  'Delivered',
  'Missing',
] as const;

export const SHIPMENT_PRIORITIES = ['Low', 'Medium', 'High', 'Critical'] as const;
export const DELAY_RISK_LEVELS = ['Low', 'Medium', 'High'] as const;
export const QUANTITY_UNITS = ['Boxes', 'Reams', 'Kilograms', 'Tonnes'] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];
export type ShipmentPriority = (typeof SHIPMENT_PRIORITIES)[number];
export type DelayRiskLevel = (typeof DELAY_RISK_LEVELS)[number];
export type QuantityUnit = (typeof QUANTITY_UNITS)[number];

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface GeoLocationDetail {
  city: string;
  state: string;
  country: string;
  pinCode?: string;
  lat: number;
  lng: number;
}

export interface TrackingHistoryEntry {
  status: ShipmentStatus;
  location: string;
  coordinates?: Coordinates;
  timestamp: Date;
  notes?: string;
}

export interface IShipment extends Document {
  shipmentId: string;
  productName: string;
  productCategory: string;
  quantity: number;
  quantityUnit: QuantityUnit;
  estimatedValueInr: number;
  distanceKm: number;
  origin: string;
  destination: string;
  originCoordinates: Coordinates;
  destinationCoordinates: Coordinates;
  currentCoordinates: Coordinates;
  originLocation?: GeoLocationDetail;
  destinationLocation?: GeoLocationDetail;
  currentLocation?: GeoLocationDetail;
  supplierName: string;
  supplierId?: string | null;
  isDemoSupplier: boolean;
  isDemo: boolean;
  datasetNamespace: string;
  isSimulatedGps: boolean;
  dispatchDate: Date;
  estimatedDelivery: Date;
  actualDelivery: Date | null;
  status: ShipmentStatus;
  priority: ShipmentPriority;
  delayRisk: DelayRiskLevel;
  shipmentType?: 'customer_delivery' | 'replenishment';
  targetInventoryProductId?: string | null;
  targetWarehouse?: string | null;
  inventoryReceived?: boolean;
  deliveredQuantity?: number | null;
  trackingHistory: TrackingHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const coordinatesSchema = new Schema<Coordinates>(
  {
    lat: {
      type: Number,
      required: true,
      min: [-90, 'Latitude must be >= -90'],
      max: [90, 'Latitude must be <= 90'],
    },
    lng: {
      type: Number,
      required: true,
      min: [-180, 'Longitude must be >= -180'],
      max: [180, 'Longitude must be <= 180'],
    },
  },
  { _id: false }
);

const geoLocationDetailSchema = new Schema<GeoLocationDetail>(
  {
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    country: { type: String, required: true, default: 'India', trim: true },
    pinCode: { type: String, trim: true },
    lat: { type: Number, required: true, min: -90, max: 90 },
    lng: { type: Number, required: true, min: -180, max: 180 },
  },
  { _id: false }
);

const trackingHistorySchema = new Schema<TrackingHistoryEntry>(
  {
    status: {
      type: String,
      enum: SHIPMENT_STATUSES,
      required: true,
    },
    location: {
      type: String,
      required: true,
      trim: true,
    },
    coordinates: {
      type: coordinatesSchema,
      required: false,
    },
    timestamp: {
      type: Date,
      required: true,
      default: Date.now,
    },
    notes: {
      type: String,
      trim: true,
    },
  },
  { _id: false }
);

const shipmentSchema = new Schema<IShipment>(
  {
    shipmentId: {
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
    productCategory: {
      type: String,
      required: true,
      trim: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: [1, 'Quantity must be at least 1'],
    },
    quantityUnit: {
      type: String,
      enum: QUANTITY_UNITS,
      default: 'Reams',
    },
    estimatedValueInr: {
      type: Number,
      default: 75000,
      min: [0, 'Value must be >= 0'],
    },
    distanceKm: {
      type: Number,
      default: 0,
      min: [0, 'Distance must be >= 0'],
    },
    origin: {
      type: String,
      required: true,
      trim: true,
    },
    destination: {
      type: String,
      required: true,
      trim: true,
    },
    originCoordinates: {
      type: coordinatesSchema,
      required: true,
    },
    destinationCoordinates: {
      type: coordinatesSchema,
      required: true,
    },
    currentCoordinates: {
      type: coordinatesSchema,
      required: true,
    },
    originLocation: {
      type: geoLocationDetailSchema,
      required: false,
    },
    destinationLocation: {
      type: geoLocationDetailSchema,
      required: false,
    },
    currentLocation: {
      type: geoLocationDetailSchema,
      required: false,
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
    isSimulatedGps: {
      type: Boolean,
      default: false,
    },
    dispatchDate: {
      type: Date,
      required: true,
    },
    estimatedDelivery: {
      type: Date,
      required: true,
    },
    actualDelivery: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: SHIPMENT_STATUSES,
      default: 'Processing',
      required: true,
      index: true,
    },
    priority: {
      type: String,
      enum: SHIPMENT_PRIORITIES,
      default: 'Medium',
      required: true,
    },
    delayRisk: {
      type: String,
      enum: DELAY_RISK_LEVELS,
      default: 'Low',
      required: true,
    },
    shipmentType: {
      type: String,
      enum: ['customer_delivery', 'replenishment'],
      default: 'customer_delivery',
      index: true,
    },
    targetInventoryProductId: {
      type: String,
      default: null,
      trim: true,
      uppercase: true,
      index: true,
    },
    targetWarehouse: {
      type: String,
      default: null,
      trim: true,
    },
    inventoryReceived: {
      type: Boolean,
      default: false,
    },
    deliveredQuantity: {
      type: Number,
      default: null,
      min: [0, 'Delivered quantity must be >= 0'],
    },
    trackingHistory: {
      type: [trackingHistorySchema],
      default: [],
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

shipmentSchema.index({ shipmentId: 'text', productName: 'text', productCategory: 'text' });

export const Shipment =
  mongoose.models.Shipment || mongoose.model<IShipment>('Shipment', shipmentSchema);
