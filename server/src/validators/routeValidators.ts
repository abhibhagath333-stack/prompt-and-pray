import { z } from 'zod';
import { coordinatesSchema } from './shipmentValidators.js';

export const recommendRouteSchema = z
  .object({
    originCityKey: z.string().trim().min(1).optional(),
    originCoordinates: coordinatesSchema.optional(),
    originLabel: z.string().trim().max(160).optional(),
    destinationCityKey: z.string().trim().min(1).optional(),
    destinationCoordinates: coordinatesSchema.optional(),
    destinationLabel: z.string().trim().max(160).optional(),
    shipmentId: z.string().trim().toUpperCase().min(3).optional(),
    useCurrentPosition: z.boolean().default(false),
    freightRateInrPerKm: z.coerce.number().min(1).max(500).optional(),
  })
  .refine(
    (d) =>
      Boolean(d.shipmentId) ||
      ((Boolean(d.originCityKey) || Boolean(d.originCoordinates)) &&
        (Boolean(d.destinationCityKey) || Boolean(d.destinationCoordinates))),
    {
      message:
        'Provide either shipmentId OR both origin (originCityKey/originCoordinates) and destination (destinationCityKey/destinationCoordinates).',
    }
  );

export type RecommendRouteInput = z.infer<typeof recommendRouteSchema>;

export const multiStopTargetSchema = z
  .object({
    shipmentId: z.string().trim().toUpperCase().min(3).optional(),
    cityKey: z.string().trim().min(1).optional(),
    coordinates: coordinatesSchema.optional(),
    label: z.string().trim().max(160).optional(),
    estimatedWeightKg: z.coerce.number().min(0).max(100000).optional(),
  })
  .refine(
    (d) => Boolean(d.shipmentId) || Boolean(d.cityKey) || Boolean(d.coordinates),
    { message: 'Each stop must specify shipmentId, cityKey, or coordinates.' }
  );

export const optimizeMultiRouteSchema = z
  .object({
    originCityKey: z.string().trim().min(1).optional(),
    originCoordinates: coordinatesSchema.optional(),
    originLabel: z.string().trim().max(160).optional(),
    stops: z
      .array(multiStopTargetSchema)
      .min(2, 'Select at least 2 delivery stops for multi-destination optimization.')
      .max(12, 'A maximum of 12 delivery stops is supported per route plan.'),
    vehicleKey: z.string().trim().min(1).optional(),
    vehicleCapacityKg: z.coerce.number().min(100).max(100000).optional(),
    returnToOrigin: z.boolean().default(false),
    freightRateInrPerKm: z.coerce.number().min(1).max(500).optional(),
  })
  .refine((d) => Boolean(d.originCityKey) || Boolean(d.originCoordinates), {
    message: 'Provide either originCityKey or originCoordinates.',
  });

export const saveRoutePlanSchema = z.object({
  origin: z.object({
    label: z.string().trim().min(1),
    cityKey: z.string().nullable().optional(),
    coordinates: coordinatesSchema,
  }),
  orderedStops: z
    .array(
      z.object({
        sequence: z.number().int().min(1),
        label: z.string().trim().min(1),
        cityKey: z.string().nullable().optional(),
        shipmentId: z.string().nullable().optional(),
        shipmentStatus: z.string().nullable().optional(),
        locationSource: z.enum(['hub', 'custom', 'shipment_destination', 'shipment_current_gps']),
        coordinates: coordinatesSchema,
        estimatedWeightKg: z.number().min(0),
        legDistanceKm: z.number().min(0),
        legDurationMinutes: z.number().nullable(),
      })
    )
    .min(2)
    .max(12),
  returnToOrigin: z.boolean().default(false),
  vehicleKey: z.string().trim().min(1),
  vehicleLabel: z.string().trim().min(1),
  vehicleCapacityKg: z.number().min(100),
  estimatedTotalWeightKg: z.number().min(0),
  capacityUtilizationPct: z.number().min(0),
  exceedsCapacity: z.boolean(),
  excessWeightKg: z.number().min(0),
  weightAssumptionNote: z.string().trim().min(1),
  totalDistanceKm: z.number().min(0),
  baselineDistanceKm: z.number().min(0),
  distanceSavedKm: z.number().min(0),
  totalDurationMinutes: z.number().nullable(),
  estimatedFreightCostInr: z.number().min(0),
  freightRateInrPerKm: z.number().min(1),
  routingSource: z.enum(['OSRM_OSM', 'CORRIDOR_FALLBACK']),
  isActualRoadGeometry: z.boolean(),
  provenance: z.string().trim().min(1),
  geometry: z
    .object({
      type: z.literal('LineString'),
      coordinates: z.array(z.tuple([z.number(), z.number()])),
    })
    .nullable(),
  status: z.enum(['Draft', 'Confirmed']).default('Confirmed'),
  confirmedBy: z.string().trim().max(120).optional(),
});

export type OptimizeMultiRouteInput = z.infer<typeof optimizeMultiRouteSchema>;
export type SaveRoutePlanInput = z.infer<typeof saveRoutePlanSchema>;
