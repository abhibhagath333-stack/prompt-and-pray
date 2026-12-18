import mongoose, { type Document, Schema } from 'mongoose';
import type { Coordinates } from './Shipment.js';
import type { RouteGeoJsonGeometry } from '../services/routeOptimizerService.js';

export interface RoutePlanStopRecord {
  sequence: number;
  label: string;
  cityKey?: string | null;
  shipmentId?: string | null;
  shipmentStatus?: string | null;
  locationSource: 'hub' | 'custom' | 'shipment_destination' | 'shipment_current_gps';
  coordinates: Coordinates;
  estimatedWeightKg: number;
  legDistanceKm: number;
  legDurationMinutes: number | null;
}

export interface IRoutePlan extends Document {
  planId: string;
  origin: {
    label: string;
    cityKey?: string | null;
    coordinates: Coordinates;
  };
  stops: RoutePlanStopRecord[];
  returnToOrigin: boolean;
  vehicleKey: string;
  vehicleLabel: string;
  vehicleCapacityKg: number;
  estimatedTotalWeightKg: number;
  capacityUtilizationPct: number;
  exceedsCapacity: boolean;
  excessWeightKg: number;
  weightAssumptionNote: string;
  totalDistanceKm: number;
  baselineDistanceKm: number;
  distanceSavedKm: number;
  totalDurationMinutes: number | null;
  estimatedFreightCostInr: number;
  freightRateInrPerKm: number;
  routingSource: 'OSRM_OSM' | 'CORRIDOR_FALLBACK';
  isActualRoadGeometry: boolean;
  provenance: string;
  geometry: RouteGeoJsonGeometry | null;
  status: 'Draft' | 'Confirmed';
  autoDispatchShipments: false;
  confirmedBy?: string | null;
  confirmedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const routePlanStopSchema = new Schema<RoutePlanStopRecord>(
  {
    sequence: { type: Number, required: true },
    label: { type: String, required: true },
    cityKey: { type: String, default: null },
    shipmentId: { type: String, default: null },
    shipmentStatus: { type: String, default: null },
    locationSource: {
      type: String,
      enum: ['hub', 'custom', 'shipment_destination', 'shipment_current_gps'],
      required: true,
    },
    coordinates: {
      lat: { type: Number, required: true },
      lng: { type: Number, required: true },
    },
    estimatedWeightKg: { type: Number, required: true, min: 0 },
    legDistanceKm: { type: Number, required: true, min: 0 },
    legDurationMinutes: { type: Number, default: null },
  },
  { _id: false }
);

const routePlanSchema = new Schema<IRoutePlan>(
  {
    planId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
      uppercase: true,
    },
    origin: {
      label: { type: String, required: true },
      cityKey: { type: String, default: null },
      coordinates: {
        lat: { type: Number, required: true },
        lng: { type: Number, required: true },
      },
    },
    stops: {
      type: [routePlanStopSchema],
      required: true,
    },
    returnToOrigin: { type: Boolean, default: false },
    vehicleKey: { type: String, required: true },
    vehicleLabel: { type: String, required: true },
    vehicleCapacityKg: { type: Number, required: true, min: 1 },
    estimatedTotalWeightKg: { type: Number, required: true, min: 0 },
    capacityUtilizationPct: { type: Number, required: true, min: 0 },
    exceedsCapacity: { type: Boolean, required: true },
    excessWeightKg: { type: Number, required: true, min: 0 },
    weightAssumptionNote: { type: String, required: true },
    totalDistanceKm: { type: Number, required: true, min: 0 },
    baselineDistanceKm: { type: Number, required: true, min: 0 },
    distanceSavedKm: { type: Number, required: true },
    totalDurationMinutes: { type: Number, default: null },
    estimatedFreightCostInr: { type: Number, required: true, min: 0 },
    freightRateInrPerKm: { type: Number, required: true, min: 1 },
    routingSource: {
      type: String,
      enum: ['OSRM_OSM', 'CORRIDOR_FALLBACK'],
      required: true,
    },
    isActualRoadGeometry: { type: Boolean, required: true },
    provenance: { type: String, required: true },
    geometry: {
      type: {
        type: String,
        enum: ['LineString'],
      },
      coordinates: {
        type: [[Number]],
      },
    },
    status: {
      type: String,
      enum: ['Draft', 'Confirmed'],
      default: 'Confirmed',
    },
    autoDispatchShipments: {
      type: Boolean,
      default: false,
    },
    confirmedBy: { type: String, default: null },
    confirmedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  }
);

routePlanSchema.index({ createdAt: -1 });

export const RoutePlan = mongoose.model<IRoutePlan>('RoutePlan', routePlanSchema);
