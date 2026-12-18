import { env } from '../config/env.js';
import type { Coordinates } from '../models/Shipment.js';
import { INDIAN_CITY_HUBS, calculateRoadDistanceKm } from '../seed/indiaCities.js';
import { AppError } from '../middleware/validate.js';

export const OSRM_PROVENANCE_TEXT =
  'OpenStreetMap OSRM Base Road Distance & Free-Flow Driving Time — Live Traffic Not Included.';

export const CORRIDOR_FALLBACK_PROVENANCE_TEXT =
  'CORRIDOR_FALLBACK: OSRM Unavailable — Actual Road Geometry & Driving Time Unavailable (Live Traffic Not Included).';

export const ROUTE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const OSRM_TIMEOUT_MS = 4000; // ~4 seconds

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

interface OsrmRawStep {
  distance?: number;
  duration?: number;
  name?: string;
  maneuver?: {
    type?: string;
    modifier?: string;
  };
}

interface OsrmRawLeg {
  steps?: OsrmRawStep[];
}

interface OsrmRawRoute {
  distance?: number;
  duration?: number;
  geometry?: {
    type?: string;
    coordinates?: unknown[];
  };
  legs?: OsrmRawLeg[];
}

interface OsrmRawResponse {
  code?: string;
  routes?: OsrmRawRoute[];
}

interface CacheEntry {
  expiresAt: number;
  payload: Omit<SingleRouteRecommendationResponse, 'origin' | 'destination' | 'shipmentId' | 'cacheHit' | 'generatedAt'>;
}

const routeCache = new Map<string, CacheEntry>();

export function clearRouteCache(): void {
  routeCache.clear();
}

export function getRouteCacheSize(): number {
  return routeCache.size;
}

export function computeHaversineKm(a: Coordinates, b: Coordinates): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Number((2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))).toFixed(1));
}

function buildStepInstruction(step: OsrmRawStep): string {
  const mType = step.maneuver?.type || 'proceed';
  const modifier = step.maneuver?.modifier ? ` ${step.maneuver.modifier}` : '';
  const road = step.name && step.name.trim() ? ` onto ${step.name.trim()}` : '';
  const formattedType = mType.replace(/_/g, ' ');
  return `${formattedType.charAt(0).toUpperCase()}${formattedType.slice(1)}${modifier}${road}`;
}

function validateAndParseOsrmGeometry(rawGeom: OsrmRawRoute['geometry']): RouteGeoJsonGeometry | null {
  if (!rawGeom || rawGeom.type !== 'LineString' || !Array.isArray(rawGeom.coordinates)) {
    return null;
  }
  if (rawGeom.coordinates.length < 2) {
    return null;
  }

  const parsed: Array<[number, number]> = [];
  for (const pt of rawGeom.coordinates) {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (
      !Number.isFinite(lng) ||
      !Number.isFinite(lat) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return null;
    }
    parsed.push([lng, lat]);
  }

  return { type: 'LineString', coordinates: parsed };
}

function parseOsrmRoute(
  raw: OsrmRawRoute,
  index: number,
  primaryDistanceKm: number | null,
  primaryDurationMin: number | null,
  ratePerKm: number
): SingleRouteOption | null {
  const distMeters = Number(raw.distance);
  const durSeconds = Number(raw.duration);
  if (!Number.isFinite(distMeters) || distMeters <= 0 || !Number.isFinite(durSeconds) || durSeconds < 0) {
    return null;
  }

  const geometry = validateAndParseOsrmGeometry(raw.geometry);
  if (!geometry) {
    return null;
  }

  const distanceKm = Number((distMeters / 1000).toFixed(1));
  const durationMinutes = Math.max(1, Math.round(durSeconds / 60));

  const steps: RouteStepSummary[] = [];
  for (const leg of raw.legs || []) {
    for (const s of leg.steps || []) {
      const sDistM = Number(s.distance ?? 0);
      const sDurS = Number(s.duration ?? 0);
      if (sDistM < 50 && s.maneuver?.type !== 'arrive' && s.maneuver?.type !== 'depart') {
        continue;
      }
      steps.push({
        instruction: buildStepInstruction(s),
        roadName: s.name?.trim() || 'Unnamed highway / connector',
        distanceKm: Number((sDistM / 1000).toFixed(2)),
        durationMinutes: Math.max(0, Math.round(sDurS / 60)),
      });
    }
  }

  const deltaDistanceKm =
    primaryDistanceKm !== null ? Number((distanceKm - primaryDistanceKm).toFixed(1)) : 0;
  const deltaDurationMinutes =
    primaryDurationMin !== null ? durationMinutes - primaryDurationMin : 0;

  return {
    routeIndex: index,
    label: index === 0 ? 'Recommended OSRM Road Route' : `Alternative Road Route ${index}`,
    isPrimary: index === 0,
    routingSource: 'OSRM_OSM',
    isActualRoadGeometry: true,
    distanceKm,
    durationMinutes,
    deltaDistanceKm,
    deltaDurationMinutes,
    estimatedFreightCostInr: Math.round(distanceKm * ratePerKm),
    freightRateInrPerKm: ratePerKm,
    freightCostDisclaimer: `Configurable Demo Estimate (${ratePerKm} INR/km — not a carrier quotation)`,
    geometry,
    steps,
  };
}

export function resolveIndianHubByKey(cityKey: string) {
  const rawNormalized = cityKey.trim().toLowerCase();
  const normalized = rawNormalized === 'new delhi' ? 'delhi' : rawNormalized;
  const hub = INDIAN_CITY_HUBS[normalized];
  if (!hub) {
    const valid = Object.keys(INDIAN_CITY_HUBS).join(', ');
    throw new AppError(
      400,
      'INVALID_CITY_KEY',
      `Unknown Indian city hub key "${cityKey}". Valid city keys: ${valid}.`
    );
  }
  return hub;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

function applyFreightRate(option: SingleRouteOption, ratePerKm: number): SingleRouteOption {
  return {
    ...option,
    estimatedFreightCostInr: Math.round(option.distanceKm * ratePerKm),
    freightRateInrPerKm: ratePerKm,
    freightCostDisclaimer: `Configurable Demo Estimate (${ratePerKm} INR/km — not a carrier quotation)`,
  };
}

export async function recommendSingleRoute(input: {
  origin: { label: string; cityKey?: string; coordinates: Coordinates };
  destination: { label: string; cityKey?: string; coordinates: Coordinates };
  shipmentId?: string | null;
  freightRateInrPerKm?: number;
  osrmBaseUrlOverride?: string;
  timeoutMsOverride?: number;
  fetchImpl?: FetchLike;
  bypassCache?: boolean;
}): Promise<SingleRouteRecommendationResponse> {
  const o = input.origin.coordinates;
  const d = input.destination.coordinates;

  if (Math.abs(o.lat - d.lat) < 0.0005 && Math.abs(o.lng - d.lng) < 0.0005) {
    throw new AppError(
      400,
      'IDENTICAL_ORIGIN_DESTINATION',
      'Origin and destination coordinates are identical; select two distinct locations.'
    );
  }

  const ratePerKm = input.freightRateInrPerKm ?? env.demoFreightRateInrPerKm;
  const osrmBase = (input.osrmBaseUrlOverride ?? env.osrmBaseUrl).replace(/\/+$/, '');
  const timeoutMs = input.timeoutMsOverride ?? OSRM_TIMEOUT_MS;
  const fetchFn: FetchLike = input.fetchImpl ?? fetch;

  const cacheKey = `${o.lat.toFixed(4)},${o.lng.toFixed(4)}->${d.lat.toFixed(4)},${d.lng.toFixed(4)}`;
  const now = Date.now();

  if (!input.bypassCache) {
    const cached = routeCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return {
        origin: input.origin,
        destination: input.destination,
        ...(input.shipmentId ? { shipmentId: input.shipmentId } : {}),
        ...cached.payload,
        primaryRoute: applyFreightRate(cached.payload.primaryRoute, ratePerKm),
        alternativeRoutes: cached.payload.alternativeRoutes.map((opt) =>
          applyFreightRate(opt, ratePerKm)
        ),
        cacheHit: true,
        generatedAt: new Date(now).toISOString(),
      };
    }
  }

  const coordsPath = `${o.lng},${o.lat};${d.lng},${d.lat}`;
  const url = `${osrmBase}/route/v1/driving/${coordsPath}?overview=full&geometries=geojson&alternatives=true&steps=true`;

  let fallbackReason: string | null = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(url, { signal: controller.signal });
    if (!response.ok) {
      fallbackReason = `OSRM service returned HTTP ${response.status}.`;
    } else {
      const json = (await response.json()) as OsrmRawResponse;
      if (json?.code !== 'Ok' || !Array.isArray(json.routes) || json.routes.length === 0) {
        fallbackReason = `OSRM response invalid or no drivable route returned (code=${json?.code ?? 'unknown'}).`;
      } else {
        const primary = parseOsrmRoute(json.routes[0], 0, null, null, ratePerKm);
        if (!primary) {
          fallbackReason = 'OSRM primary route failed geometry/distance validation.';
        } else {
          const alternatives: SingleRouteOption[] = [];
          for (let i = 1; i < json.routes.length; i += 1) {
            const alt = parseOsrmRoute(
              json.routes[i],
              i,
              primary.distanceKm,
              primary.durationMinutes,
              ratePerKm
            );
            if (alt) alternatives.push(alt);
          }

          const corePayload: CacheEntry['payload'] = {
            routingSource: 'OSRM_OSM',
            isActualRoadGeometry: true,
            provenance: OSRM_PROVENANCE_TEXT,
            fallbackReason: null,
            cacheTtlSeconds: Math.round(ROUTE_CACHE_TTL_MS / 1000),
            liveTrafficIncluded: false,
            primaryRoute: primary,
            alternativeRoutes: alternatives,
          };

          // Cache genuine OSRM road routes for 10 minutes
          if (routeCache.size >= 150) {
            const oldest = routeCache.keys().next().value;
            if (oldest) routeCache.delete(oldest);
          }
          routeCache.set(cacheKey, {
            expiresAt: now + ROUTE_CACHE_TTL_MS,
            payload: corePayload,
          });

          return {
            origin: input.origin,
            destination: input.destination,
            ...(input.shipmentId ? { shipmentId: input.shipmentId } : {}),
            ...corePayload,
            cacheHit: false,
            generatedAt: new Date(now).toISOString(),
          };
        }
      }
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      fallbackReason = `OSRM request timed out after ${timeoutMs}ms.`;
    } else {
      fallbackReason = `OSRM request failed: ${err instanceof Error ? err.message : 'Network error'}.`;
    }
  } finally {
    clearTimeout(timer);
  }

  // Honest CORRIDOR_FALLBACK when OSRM is unavailable — never fabricate road geometry or driving durations
  const straightLineKm = computeHaversineKm(o, d);
  const corridorEstimateKm = calculateRoadDistanceKm(o, d);

  const fallbackOption: SingleRouteOption = {
    routeIndex: 0,
    label: 'Corridor Approximation (Fallback Only)',
    isPrimary: true,
    routingSource: 'CORRIDOR_FALLBACK',
    isActualRoadGeometry: false,
    distanceKm: corridorEstimateKm,
    straightLineKm,
    durationMinutes: null,
    deltaDistanceKm: 0,
    deltaDurationMinutes: null,
    estimatedFreightCostInr: Math.round(corridorEstimateKm * ratePerKm),
    freightRateInrPerKm: ratePerKm,
    freightCostDisclaimer: `Configurable Demo Estimate from Haversine corridor factor 1.18x (${ratePerKm} INR/km — not a carrier quote or actual OSRM road distance)`,
    geometry: null,
    steps: [],
  };

  return {
    origin: input.origin,
    destination: input.destination,
    ...(input.shipmentId ? { shipmentId: input.shipmentId } : {}),
    routingSource: 'CORRIDOR_FALLBACK',
    isActualRoadGeometry: false,
    provenance: CORRIDOR_FALLBACK_PROVENANCE_TEXT,
    fallbackReason,
    cacheHit: false,
    cacheTtlSeconds: 0,
    liveTrafficIncluded: false,
    primaryRoute: fallbackOption,
    alternativeRoutes: [],
    generatedAt: new Date(now).toISOString(),
  };
}

// ======================================================
// Checkpoint 4 (Stage 4.2B): Multi-Destination Optimizer
// ======================================================

export interface DemoVehicleProfile {
  key: string;
  label: string;
  maxCapacityKg: number;
  description: string;
}

export const DEMO_VEHICLE_PROFILES: DemoVehicleProfile[] = [
  {
    key: 'tata_ace',
    label: 'Tata Ace Mini Truck',
    maxCapacityKg: 1200,
    description: 'Short-haul urban paper distribution (1,200 kg demo payload)',
  },
  {
    key: 'eicher_14ft',
    label: 'Eicher 14ft Light Commercial',
    maxCapacityKg: 3500,
    description: 'Regional multi-stop corridor van (3,500 kg demo payload)',
  },
  {
    key: 'ashok_19ft',
    label: 'Ashok Leyland 19ft Medium Duty',
    maxCapacityKg: 7000,
    description: 'Inter-state paper logistics carrier (7,000 kg demo payload)',
  },
  {
    key: 'bharatbenz_heavy',
    label: 'BharatBenz 10-Wheeler Heavy',
    maxCapacityKg: 15000,
    description: 'Bulk mill-to-hub trunk haulage (15,000 kg demo payload)',
  },
];

export const DEMO_UNIT_WEIGHT_KG: Record<string, number> = {
  Boxes: 12.5,
  Reams: 2.5,
  Kilograms: 1.0,
  Tonnes: 1000.0,
};

export const DEFAULT_MANUAL_HUB_STOP_WEIGHT_KG = 500;

export const WEIGHT_ASSUMPTION_DISCLAIMER =
  'Demo Unit-Weight Assumptions (1 Box = 12.5 kg, 1 Ream = 2.5 kg, 1 Kg = 1 kg, 1 Tonne = 1,000 kg; manual hub stop default = 500 kg) — Estimated Cargo Weight Only, Not Verified Physical Scale Weight.';

export interface MultiStopInputNode {
  label: string;
  cityKey?: string | null;
  shipmentId?: string | null;
  shipmentStatus?: string | null;
  locationSource: 'hub' | 'custom' | 'shipment_destination' | 'shipment_current_gps';
  coordinates: Coordinates;
  estimatedWeightKg: number;
}

export interface MultiStopOptimizedStop extends MultiStopInputNode {
  sequence: number;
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

export function estimateDemoShipmentWeightKg(quantity: number, unit?: string): number {
  const safeQty = Math.max(0, Number(quantity) || 0);
  const multiplier = unit && DEMO_UNIT_WEIGHT_KG[unit] ? DEMO_UNIT_WEIGHT_KG[unit] : 12.5;
  return Number((safeQty * multiplier).toFixed(1));
}

export function resolveDemoVehicle(
  vehicleKey?: string,
  capacityOverrideKg?: number
): { key: string; label: string; maxCapacityKg: number } {
  const preset =
    DEMO_VEHICLE_PROFILES.find((v) => v.key === vehicleKey) || DEMO_VEHICLE_PROFILES[1]; // default Eicher 14ft (3500 kg)
  const cap =
    typeof capacityOverrideKg === 'number' && Number.isFinite(capacityOverrideKg) && capacityOverrideKg >= 100
      ? Math.round(capacityOverrideKg)
      : preset.maxCapacityKg;
  return {
    key: preset.key,
    label: capacityOverrideKg && capacityOverrideKg !== preset.maxCapacityKg ? `${preset.label} (Custom ${cap} kg)` : preset.label,
    maxCapacityKg: cap,
  };
}

function computeMatrixSequenceCost(
  order: number[],
  matrix: number[][],
  returnToOrigin: boolean
): number {
  let sum = 0;
  for (let i = 0; i < order.length - 1; i += 1) {
    sum += matrix[order[i]][order[i + 1]];
  }
  if (returnToOrigin && order.length > 1) {
    sum += matrix[order[order.length - 1]][0];
  }
  return Number(sum.toFixed(3));
}

/**
 * Nearest Neighbor + 2-Opt sequence solver keeping node 0 (origin) fixed.
 */
export function solveNearestNeighbor2Opt(
  distanceMatrix: number[][],
  returnToOrigin: boolean
): number[] {
  const n = distanceMatrix.length;
  if (n <= 2) {
    return Array.from({ length: n }, (_, idx) => idx);
  }

  // Nearest Neighbor tour starting at index 0
  const visited = new Set<number>([0]);
  const order: number[] = [0];
  while (order.length < n) {
    const current = order[order.length - 1];
    let bestNext = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let cand = 1; cand < n; cand += 1) {
      if (visited.has(cand)) continue;
      const d = distanceMatrix[current][cand];
      if (d < bestDist) {
        bestDist = d;
        bestNext = cand;
      }
    }
    if (bestNext === -1) break;
    visited.add(bestNext);
    order.push(bestNext);
  }

  // 2-Opt local refinement (origin index 0 remains pinned at position 0)
  let improved = true;
  let bestCost = computeMatrixSequenceCost(order, distanceMatrix, returnToOrigin);
  let guard = 0;

  while (improved && guard < 200) {
    improved = false;
    guard += 1;
    for (let i = 1; i < order.length - 1; i += 1) {
      for (let j = i + 1; j < order.length; j += 1) {
        const candidate = [
          ...order.slice(0, i),
          ...order.slice(i, j + 1).reverse(),
          ...order.slice(j + 1),
        ];
        const candidateCost = computeMatrixSequenceCost(candidate, distanceMatrix, returnToOrigin);
        if (candidateCost < bestCost - 1e-4) {
          order.splice(0, order.length, ...candidate);
          bestCost = candidateCost;
          improved = true;
        }
      }
    }
  }

  return order;
}

interface OsrmTableRawResponse {
  code?: string;
  distances?: Array<Array<number | null>>;
  durations?: Array<Array<number | null>>;
}

function validateOsrmMatrix(
  matrix: Array<Array<number | null>> | undefined,
  expectedSize: number
): number[][] | null {
  if (!Array.isArray(matrix) || matrix.length !== expectedSize) return null;
  const parsed: number[][] = [];
  for (let r = 0; r < expectedSize; r += 1) {
    const row = matrix[r];
    if (!Array.isArray(row) || row.length !== expectedSize) return null;
    const numRow: number[] = [];
    for (let c = 0; c < expectedSize; c += 1) {
      const val = row[c];
      if (val === null || val === undefined || !Number.isFinite(Number(val)) || Number(val) < 0) {
        return null;
      }
      numRow.push(Number(val));
    }
    parsed.push(numRow);
  }
  return parsed;
}

export async function optimizeMultiStopRoute(input: {
  origin: { label: string; cityKey?: string | null; coordinates: Coordinates };
  stops: MultiStopInputNode[];
  vehicleKey?: string;
  vehicleCapacityKg?: number;
  returnToOrigin?: boolean;
  freightRateInrPerKm?: number;
  osrmBaseUrlOverride?: string;
  timeoutMsOverride?: number;
  fetchImpl?: FetchLike;
}): Promise<MultiStopOptimizationResponse> {
  if (input.stops.length < 2 || input.stops.length > 12) {
    throw new AppError(
      400,
      'INVALID_STOP_COUNT',
      'Multi-destination optimization requires between 2 and 12 stops.'
    );
  }

  const returnToOrigin = Boolean(input.returnToOrigin);
  const ratePerKm = input.freightRateInrPerKm ?? env.demoFreightRateInrPerKm;
  const vehicle = resolveDemoVehicle(input.vehicleKey, input.vehicleCapacityKg);
  const osrmBase = (input.osrmBaseUrlOverride ?? env.osrmBaseUrl).replace(/\/+$/, '');
  const timeoutMs = input.timeoutMsOverride ?? OSRM_TIMEOUT_MS;
  const fetchFn: FetchLike = input.fetchImpl ?? fetch;
  const now = Date.now();

  const allNodes = [
    {
      label: input.origin.label,
      cityKey: input.origin.cityKey ?? null,
      coordinates: input.origin.coordinates,
    },
    ...input.stops.map((s) => ({
      label: s.label,
      cityKey: s.cityKey ?? null,
      coordinates: s.coordinates,
    })),
  ];
  const nodeCount = allNodes.length;
  const inputOrder = Array.from({ length: nodeCount }, (_, idx) => idx);

  // Capacity evaluation (uses clearly disclosed demo unit-weight assumptions)
  const estimatedTotalWeightKg = Number(
    input.stops.reduce((sum, s) => sum + Math.max(0, s.estimatedWeightKg), 0).toFixed(1)
  );
  const capacityUtilizationPct = Number(
    ((estimatedTotalWeightKg / vehicle.maxCapacityKg) * 100).toFixed(1)
  );
  const exceedsCapacity = estimatedTotalWeightKg > vehicle.maxCapacityKg;
  const excessWeightKg = exceedsCapacity
    ? Number((estimatedTotalWeightKg - vehicle.maxCapacityKg).toFixed(1))
    : 0;

  let fallbackReason: string | null = null;

  try {
    // Step 1: Fetch OSRM distance + duration matrix across [origin, ...stops]
    const tableCoords = allNodes.map((n) => `${n.coordinates.lng},${n.coordinates.lat}`).join(';');
    const tableController = new AbortController();
    const tableTimer = setTimeout(() => tableController.abort(), timeoutMs);
    let distMatrixKm: number[][] | null = null;
    let durMatrixMin: number[][] | null = null;

    try {
      const tableUrl = `${osrmBase}/table/v1/driving/${tableCoords}?annotations=distance,duration`;
      const tableRes = await fetchFn(tableUrl, { signal: tableController.signal });
      if (!tableRes.ok) {
        fallbackReason = `OSRM Table service returned HTTP ${tableRes.status}.`;
      } else {
        const tableJson = (await tableRes.json()) as OsrmTableRawResponse;
        if (tableJson?.code !== 'Ok') {
          fallbackReason = `OSRM Table failed (code=${tableJson?.code ?? 'unknown'}).`;
        } else {
          const rawDist = validateOsrmMatrix(tableJson.distances, nodeCount);
          const rawDur = validateOsrmMatrix(tableJson.durations, nodeCount);
          if (!rawDist || !rawDur) {
            fallbackReason = 'OSRM Table returned incomplete matrix cells.';
          } else {
            distMatrixKm = rawDist.map((row) => row.map((m) => Number((m / 1000).toFixed(2))));
            durMatrixMin = rawDur.map((row) => row.map((s) => Number((s / 60).toFixed(1))));
          }
        }
      }
    } finally {
      clearTimeout(tableTimer);
    }

    if (distMatrixKm && durMatrixMin) {
      // Step 2: Solve optimal stop sequence using Nearest Neighbor + 2-opt on OSRM road distances
      const optimizedOrder = solveNearestNeighbor2Opt(distMatrixKm, returnToOrigin);
      const baselineDistanceKm = Number(
        computeMatrixSequenceCost(inputOrder, distMatrixKm, returnToOrigin).toFixed(1)
      );
      const baselineDurationMinutes = Math.round(
        computeMatrixSequenceCost(inputOrder, durMatrixMin, returnToOrigin)
      );

      // Step 3: Fetch actual OSRM GeoJSON route geometry & leg metrics along optimized order
      const routeSequenceIndices = returnToOrigin ? [...optimizedOrder, 0] : optimizedOrder;
      const orderedCoords = routeSequenceIndices
        .map((idx) => `${allNodes[idx].coordinates.lng},${allNodes[idx].coordinates.lat}`)
        .join(';');

      const routeController = new AbortController();
      const routeTimer = setTimeout(() => routeController.abort(), timeoutMs);

      try {
        const routeUrl = `${osrmBase}/route/v1/driving/${orderedCoords}?overview=full&geometries=geojson&steps=false`;
        const routeRes = await fetchFn(routeUrl, { signal: routeController.signal });
        if (!routeRes.ok) {
          fallbackReason = `OSRM Route geometry returned HTTP ${routeRes.status}.`;
        } else {
          const routeJson = (await routeRes.json()) as OsrmRawResponse;
          const rawRoute = routeJson?.routes?.[0];
          const geometry = rawRoute ? validateAndParseOsrmGeometry(rawRoute.geometry) : null;
          const totalDistKm =
            rawRoute && Number.isFinite(Number(rawRoute.distance)) && Number(rawRoute.distance) > 0
              ? Number((Number(rawRoute.distance) / 1000).toFixed(1))
              : null;
          const totalDurMin =
            rawRoute && Number.isFinite(Number(rawRoute.duration)) && Number(rawRoute.duration) >= 0
              ? Math.max(1, Math.round(Number(rawRoute.duration) / 60))
              : null;

          if (routeJson?.code !== 'Ok' || !geometry || totalDistKm === null || totalDurMin === null) {
            fallbackReason = 'OSRM Route geometry returned invalid multi-stop geometry.';
          } else {
            const rawLegs = (rawRoute?.legs || []) as Array<{ distance?: number; duration?: number }>;

            const orderedStops: MultiStopOptimizedStop[] = optimizedOrder
              .slice(1)
              .map((nodeIdx, stopPos) => {
                const prevIdx = optimizedOrder[stopPos];
                const rawLeg = rawLegs[stopPos];
                const legDistanceKm =
                  rawLeg && Number.isFinite(Number(rawLeg.distance))
                    ? Number((Number(rawLeg.distance) / 1000).toFixed(1))
                    : Number(distMatrixKm![prevIdx][nodeIdx].toFixed(1));
                const legDurationMinutes =
                  rawLeg && Number.isFinite(Number(rawLeg.duration))
                    ? Math.max(0, Math.round(Number(rawLeg.duration) / 60))
                    : Math.round(durMatrixMin![prevIdx][nodeIdx]);

                const originalStop = input.stops[nodeIdx - 1];
                return {
                  ...originalStop,
                  sequence: stopPos + 1,
                  legDistanceKm,
                  legDurationMinutes,
                };
              });

            let returnLegDistanceKm = 0;
            let returnLegDurationMinutes: number | null = null;
            if (returnToOrigin) {
              const lastNodeIdx = optimizedOrder[optimizedOrder.length - 1];
              const retLeg = rawLegs[orderedStops.length];
              returnLegDistanceKm =
                retLeg && Number.isFinite(Number(retLeg.distance))
                  ? Number((Number(retLeg.distance) / 1000).toFixed(1))
                  : Number(distMatrixKm[lastNodeIdx][0].toFixed(1));
              returnLegDurationMinutes =
                retLeg && Number.isFinite(Number(retLeg.duration))
                  ? Math.max(0, Math.round(Number(retLeg.duration) / 60))
                  : Math.round(durMatrixMin[lastNodeIdx][0]);
            }

            const distanceSavedKm = Number(Math.max(0, baselineDistanceKm - totalDistKm).toFixed(1));

            return {
              origin: input.origin,
              orderedStops,
              inputOrderLabels: input.stops.map((s) => s.label),
              returnToOrigin,
              returnLegDistanceKm,
              returnLegDurationMinutes,
              totalDistanceKm: totalDistKm,
              baselineDistanceKm,
              distanceSavedKm,
              totalDurationMinutes: totalDurMin,
              baselineDurationMinutes,
              estimatedFreightCostInr: Math.round(totalDistKm * ratePerKm),
              freightRateInrPerKm: ratePerKm,
              freightCostDisclaimer: `Configurable Demo Estimate (${ratePerKm} INR/km — not a carrier quotation)`,
              vehicleKey: vehicle.key,
              vehicleLabel: vehicle.label,
              vehicleCapacityKg: vehicle.maxCapacityKg,
              estimatedTotalWeightKg,
              capacityUtilizationPct,
              exceedsCapacity,
              excessWeightKg,
              weightAssumptionNote: WEIGHT_ASSUMPTION_DISCLAIMER,
              routingSource: 'OSRM_OSM',
              isActualRoadGeometry: true,
              provenance: OSRM_PROVENANCE_TEXT,
              fallbackReason: null,
              liveTrafficIncluded: false,
              autoDispatchShipments: false,
              geometry,
              generatedAt: new Date(now).toISOString(),
            };
          }
        }
      } finally {
        clearTimeout(routeTimer);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      fallbackReason = `OSRM multi-stop request timed out after ${timeoutMs}ms.`;
    } else {
      fallbackReason = `OSRM multi-stop request failed: ${err instanceof Error ? err.message : 'Network error'}.`;
    }
  }

  // Honest CORRIDOR_FALLBACK when OSRM Table/Route is unavailable:
  // Optimize stop sequence on corridor Haversine approximation without inventing geometry or drive durations
  const corridorMatrix: number[][] = Array.from({ length: nodeCount }, (_, r) =>
    Array.from({ length: nodeCount }, (__, c) =>
      r === c
        ? 0
        : calculateRoadDistanceKm(allNodes[r].coordinates, allNodes[c].coordinates)
    )
  );

  const optimizedOrder = solveNearestNeighbor2Opt(corridorMatrix, returnToOrigin);
  const baselineDistanceKm = Number(
    computeMatrixSequenceCost(inputOrder, corridorMatrix, returnToOrigin).toFixed(1)
  );
  const totalDistKm = Number(
    computeMatrixSequenceCost(optimizedOrder, corridorMatrix, returnToOrigin).toFixed(1)
  );
  const distanceSavedKm = Number(Math.max(0, baselineDistanceKm - totalDistKm).toFixed(1));

  const orderedStops: MultiStopOptimizedStop[] = optimizedOrder.slice(1).map((nodeIdx, stopPos) => {
    const prevIdx = optimizedOrder[stopPos];
    return {
      ...input.stops[nodeIdx - 1],
      sequence: stopPos + 1,
      legDistanceKm: corridorMatrix[prevIdx][nodeIdx],
      legDurationMinutes: null,
    };
  });

  const returnLegDistanceKm = returnToOrigin
    ? corridorMatrix[optimizedOrder[optimizedOrder.length - 1]][0]
    : 0;

  return {
    origin: input.origin,
    orderedStops,
    inputOrderLabels: input.stops.map((s) => s.label),
    returnToOrigin,
    returnLegDistanceKm,
    returnLegDurationMinutes: null,
    totalDistanceKm: totalDistKm,
    baselineDistanceKm,
    distanceSavedKm,
    totalDurationMinutes: null,
    baselineDurationMinutes: null,
    estimatedFreightCostInr: Math.round(totalDistKm * ratePerKm),
    freightRateInrPerKm: ratePerKm,
    freightCostDisclaimer: `Configurable Demo Estimate from Haversine corridor factor 1.18x (${ratePerKm} INR/km — not a carrier quote or actual OSRM road distance)`,
    vehicleKey: vehicle.key,
    vehicleLabel: vehicle.label,
    vehicleCapacityKg: vehicle.maxCapacityKg,
    estimatedTotalWeightKg,
    capacityUtilizationPct,
    exceedsCapacity,
    excessWeightKg,
    weightAssumptionNote: WEIGHT_ASSUMPTION_DISCLAIMER,
    routingSource: 'CORRIDOR_FALLBACK',
    isActualRoadGeometry: false,
    provenance: CORRIDOR_FALLBACK_PROVENANCE_TEXT,
    fallbackReason,
    liveTrafficIncluded: false,
    autoDispatchShipments: false,
    geometry: null,
    generatedAt: new Date(now).toISOString(),
  };
}
