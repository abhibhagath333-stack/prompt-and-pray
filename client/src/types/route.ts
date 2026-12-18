import type { Coordinates } from '@/types/shipment';

export interface RouteStepSummary {
  instruction: string;
  roadName: string;
  distanceKm: number;
  durationMinutes: number;
}

export interface RouteGeoJsonGeometry {
  type: 'LineString';
  coordinates: Array<[number, number]>; // [lng, lat]
}

export interface SingleRouteOption {
  routeIndex: number;
  label: string;
  isPrimary: boolean;
  routingSource: 'OSRM_OSM' | 'CORRIDOR_FALLBACK';
  isActualRoadGeometry: boolean;
  distanceKm: number;
  straightLineKm?: number;
  durationMinutes: number | null;
  deltaDistanceKm: number;
  deltaDurationMinutes: number | null;
  estimatedFreightCostInr: number;
  freightRateInrPerKm: number;
  freightCostDisclaimer: string;
  geometry: RouteGeoJsonGeometry | null;
  steps: RouteStepSummary[];
}

export interface SingleRouteRecommendationResponse {
  origin: {
    label: string;
    cityKey?: string;
    coordinates: Coordinates;
  };
  destination: {
    label: string;
    cityKey?: string;
    coordinates: Coordinates;
  };
  shipmentId?: string | null;
  routingSource: 'OSRM_OSM' | 'CORRIDOR_FALLBACK';
  isActualRoadGeometry: boolean;
  provenance: string;
  fallbackReason?: string | null;
  cacheHit: boolean;
  cacheTtlSeconds: number;
  liveTrafficIncluded: false;
  primaryRoute: SingleRouteOption;
  alternativeRoutes: SingleRouteOption[];
  generatedAt: string;
}

export interface RecommendRoutePayload {
  originCityKey?: string;
  originCoordinates?: Coordinates;
  originLabel?: string;
  destinationCityKey?: string;
  destinationCoordinates?: Coordinates;
  destinationLabel?: string;
  shipmentId?: string;
  useCurrentPosition?: boolean;
  freightRateInrPerKm?: number;
}

// ======================================================
// Checkpoint 4 (Stage 4.2B): Multi-Destination Types
// ======================================================

export interface DemoVehicleProfile {
  key: string;
  label: string;
  maxCapacityKg: number;
  description: string;
}

export interface RouteVehiclesCatalogResponse {
  vehicles: DemoVehicleProfile[];
  unitWeightAssumptionsKg: Record<string, number>;
  defaultManualHubStopWeightKg: number;
  disclaimer: string;
}

export interface MultiStopTargetPayload {
  shipmentId?: string;
  cityKey?: string;
  coordinates?: Coordinates;
  label?: string;
  estimatedWeightKg?: number;
}

export interface OptimizeMultiRoutePayload {
  originCityKey?: string;
  originCoordinates?: Coordinates;
  originLabel?: string;
  stops: MultiStopTargetPayload[];
  vehicleKey?: string;
  vehicleCapacityKg?: number;
  returnToOrigin?: boolean;
  freightRateInrPerKm?: number;
}

export interface MultiStopOptimizedStop {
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

export interface MultiStopOptimizationResponse {
  origin: {
    label: string;
    cityKey?: string | null;
    coordinates: Coordinates;
  };
  orderedStops: MultiStopOptimizedStop[];
  inputOrderLabels: string[];
  returnToOrigin: boolean;
  returnLegDistanceKm: number;
  returnLegDurationMinutes: number | null;
  totalDistanceKm: number;
  baselineDistanceKm: number;
  distanceSavedKm: number;
  totalDurationMinutes: number | null;
  baselineDurationMinutes: number | null;
  estimatedFreightCostInr: number;
  freightRateInrPerKm: number;
  freightCostDisclaimer: string;
  vehicleKey: string;
  vehicleLabel: string;
  vehicleCapacityKg: number;
  estimatedTotalWeightKg: number;
  capacityUtilizationPct: number;
  exceedsCapacity: boolean;
  excessWeightKg: number;
  weightAssumptionNote: string;
  routingSource: 'OSRM_OSM' | 'CORRIDOR_FALLBACK';
  isActualRoadGeometry: boolean;
  provenance: string;
  fallbackReason?: string | null;
  liveTrafficIncluded: false;
  autoDispatchShipments: false;
  geometry: RouteGeoJsonGeometry | null;
  generatedAt: string;
}

export interface SavedRoutePlanRecord {
  planId: string;
  origin: {
    label: string;
    cityKey?: string | null;
    coordinates: Coordinates;
  };
  stops: MultiStopOptimizedStop[];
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
  confirmedAt?: string | null;
  createdAt: string;
}
