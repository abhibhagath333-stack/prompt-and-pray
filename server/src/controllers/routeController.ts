import type { NextFunction, Request, Response } from 'express';
import { getDatabaseStatus } from '../config/db.js';
import { Shipment, type IShipment } from '../models/Shipment.js';
import { AppError } from '../middleware/validate.js';
import { RoutePlan } from '../models/RoutePlan.js';
import {
  DEFAULT_MANUAL_HUB_STOP_WEIGHT_KG,
  DEMO_UNIT_WEIGHT_KG,
  DEMO_VEHICLE_PROFILES,
  WEIGHT_ASSUMPTION_DISCLAIMER,
  estimateDemoShipmentWeightKg,
  optimizeMultiStopRoute,
  recommendSingleRoute,
  resolveIndianHubByKey,
  type MultiStopInputNode,
} from '../services/routeOptimizerService.js';
import type {
  OptimizeMultiRouteInput,
  RecommendRouteInput,
  SaveRoutePlanInput,
} from '../validators/routeValidators.js';

export async function recommendRoute(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = req.body as RecommendRouteInput;

    let origin: { label: string; cityKey?: string; coordinates: { lat: number; lng: number } } | null =
      null;
    let destination: {
      label: string;
      cityKey?: string;
      coordinates: { lat: number; lng: number };
    } | null = null;
    let resolvedShipmentId: string | null = null;

    if (input.shipmentId) {
      const dbStatus = getDatabaseStatus();
      if (!dbStatus.connected) {
        throw new AppError(
          503,
          'DATABASE_NOT_CONFIGURED',
          'Database connection required to look up shipment coordinates.'
        );
      }
      const shipment = await Shipment.findOne({ shipmentId: input.shipmentId }).lean<IShipment>();
      if (!shipment) {
        throw new AppError(
          404,
          'SHIPMENT_NOT_FOUND',
          `Shipment "${input.shipmentId}" was not found.`
        );
      }
      resolvedShipmentId = shipment.shipmentId;
      origin = input.useCurrentPosition
        ? {
            label: `${shipment.shipmentId} Current Location (${shipment.currentLocation?.city || shipment.origin})`,
            coordinates: shipment.currentCoordinates,
          }
        : {
            label: shipment.origin,
            coordinates: shipment.originCoordinates,
          };
      destination = {
        label: shipment.destination,
        coordinates: shipment.destinationCoordinates,
      };
    }

    if (input.originCityKey) {
      const hub = resolveIndianHubByKey(input.originCityKey);
      origin = { label: hub.label, cityKey: hub.key, coordinates: { lat: hub.lat, lng: hub.lng } };
    } else if (input.originCoordinates) {
      origin = {
        label:
          input.originLabel?.trim() ||
          `Custom (${input.originCoordinates.lat.toFixed(4)}, ${input.originCoordinates.lng.toFixed(4)})`,
        coordinates: input.originCoordinates,
      };
    }

    if (input.destinationCityKey) {
      const hub = resolveIndianHubByKey(input.destinationCityKey);
      destination = {
        label: hub.label,
        cityKey: hub.key,
        coordinates: { lat: hub.lat, lng: hub.lng },
      };
    } else if (input.destinationCoordinates) {
      destination = {
        label:
          input.destinationLabel?.trim() ||
          `Custom (${input.destinationCoordinates.lat.toFixed(4)}, ${input.destinationCoordinates.lng.toFixed(4)})`,
        coordinates: input.destinationCoordinates,
      };
    }

    if (!origin || !destination) {
      throw new AppError(
        400,
        'MISSING_ROUTE_ENDPOINTS',
        'Both origin and destination locations are required.'
      );
    }

    const recommendation = await recommendSingleRoute({
      origin,
      destination,
      shipmentId: resolvedShipmentId,
      freightRateInrPerKm: input.freightRateInrPerKm,
    });

    res.status(200).json({
      success: true,
      data: recommendation,
    });
  } catch (error) {
    next(error);
  }
}

export async function getRouteVehiclesAndAssumptions(
  _req: Request,
  res: Response
): Promise<void> {
  res.status(200).json({
    success: true,
    data: {
      vehicles: DEMO_VEHICLE_PROFILES,
      unitWeightAssumptionsKg: DEMO_UNIT_WEIGHT_KG,
      defaultManualHubStopWeightKg: DEFAULT_MANUAL_HUB_STOP_WEIGHT_KG,
      disclaimer: WEIGHT_ASSUMPTION_DISCLAIMER,
    },
  });
}

export async function optimizeMultiRoute(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = req.body as OptimizeMultiRouteInput;

    const origin = input.originCityKey
      ? (() => {
          const hub = resolveIndianHubByKey(input.originCityKey);
          return {
            label: hub.label,
            cityKey: hub.key,
            coordinates: { lat: hub.lat, lng: hub.lng },
          };
        })()
      : {
          label:
            input.originLabel?.trim() ||
            `Origin (${input.originCoordinates!.lat.toFixed(4)}, ${input.originCoordinates!.lng.toFixed(4)})`,
          cityKey: null,
          coordinates: input.originCoordinates!,
        };

    const shipmentIds = Array.from(
      new Set(input.stops.map((s) => s.shipmentId).filter((id): id is string => Boolean(id)))
    );

    const shipmentMap = new Map<string, IShipment>();
    if (shipmentIds.length > 0) {
      const dbStatus = getDatabaseStatus();
      if (!dbStatus.connected) {
        throw new AppError(
          503,
          'DATABASE_NOT_CONFIGURED',
          'Database connection required to include shipment stops in multi-stop routing.'
        );
      }
      const docs = await Shipment.find({ shipmentId: { $in: shipmentIds } }).lean<IShipment[]>();
      docs.forEach((doc) => shipmentMap.set(doc.shipmentId, doc));
    }

    const resolvedStops: MultiStopInputNode[] = input.stops.map((stop) => {
      if (stop.shipmentId) {
        const shipment = shipmentMap.get(stop.shipmentId);
        if (!shipment) {
          throw new AppError(
            404,
            'SHIPMENT_NOT_FOUND',
            `Shipment "${stop.shipmentId}" was not found.`
          );
        }
        if (shipment.status === 'Delivered' || shipment.status === 'Missing') {
          throw new AppError(
            400,
            'INELIGIBLE_SHIPMENT_STATUS',
            `Shipment "${shipment.shipmentId}" has status "${shipment.status}". Delivered and Missing shipments are excluded from new dispatch route plans.`
          );
        }

        const isInTransit = shipment.status === 'In Transit';
        const coords = isInTransit ? shipment.currentCoordinates : shipment.destinationCoordinates;
        const locCity = isInTransit
          ? shipment.currentLocation?.city || 'En-Route GPS Checkpoint'
          : shipment.destination;
        const estimatedWeight =
          stop.estimatedWeightKg !== undefined
            ? stop.estimatedWeightKg
            : estimateDemoShipmentWeightKg(shipment.quantity, shipment.quantityUnit);

        return {
          label: isInTransit
            ? `${shipment.shipmentId} (In-Transit GPS: ${locCity})`
            : `${shipment.shipmentId} (${shipment.destination})`,
          cityKey: null,
          shipmentId: shipment.shipmentId,
          shipmentStatus: shipment.status,
          locationSource: isInTransit ? 'shipment_current_gps' : 'shipment_destination',
          coordinates: coords,
          estimatedWeightKg: estimatedWeight,
        };
      }

      if (stop.cityKey) {
        const hub = resolveIndianHubByKey(stop.cityKey);
        return {
          label: stop.label?.trim() || hub.label,
          cityKey: hub.key,
          shipmentId: null,
          shipmentStatus: null,
          locationSource: 'hub',
          coordinates: { lat: hub.lat, lng: hub.lng },
          estimatedWeightKg:
            stop.estimatedWeightKg !== undefined
              ? stop.estimatedWeightKg
              : DEFAULT_MANUAL_HUB_STOP_WEIGHT_KG,
        };
      }

      return {
        label:
          stop.label?.trim() ||
          `Stop (${stop.coordinates!.lat.toFixed(4)}, ${stop.coordinates!.lng.toFixed(4)})`,
        cityKey: null,
        shipmentId: null,
        shipmentStatus: null,
        locationSource: 'custom',
        coordinates: stop.coordinates!,
        estimatedWeightKg:
          stop.estimatedWeightKg !== undefined
            ? stop.estimatedWeightKg
            : DEFAULT_MANUAL_HUB_STOP_WEIGHT_KG,
      };
    });

    const result = await optimizeMultiStopRoute({
      origin,
      stops: resolvedStops,
      vehicleKey: input.vehicleKey,
      vehicleCapacityKg: input.vehicleCapacityKg,
      returnToOrigin: input.returnToOrigin,
      freightRateInrPerKm: input.freightRateInrPerKm,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

export async function listRoutePlans(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const dbStatus = getDatabaseStatus();
    if (!dbStatus.connected) {
      throw new AppError(
        503,
        'DATABASE_NOT_CONFIGURED',
        'Database connection required to view saved route plans.'
      );
    }

    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
    const plans = await RoutePlan.find({}).sort({ createdAt: -1 }).limit(limit).lean();

    res.status(200).json({
      success: true,
      data: plans,
    });
  } catch (error) {
    next(error);
  }
}

export async function saveRoutePlan(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const dbStatus = getDatabaseStatus();
    if (!dbStatus.connected) {
      throw new AppError(
        503,
        'DATABASE_NOT_CONFIGURED',
        'Database connection required to confirm and save a route plan.'
      );
    }

    const input = req.body as SaveRoutePlanInput;
    const planId = `RP-IN-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

    const doc = await RoutePlan.create({
      planId,
      origin: {
        label: input.origin.label,
        cityKey: input.origin.cityKey ?? null,
        coordinates: input.origin.coordinates,
      },
      stops: input.orderedStops.map((s) => ({
        sequence: s.sequence,
        label: s.label,
        cityKey: s.cityKey ?? null,
        shipmentId: s.shipmentId ?? null,
        shipmentStatus: s.shipmentStatus ?? null,
        locationSource: s.locationSource,
        coordinates: s.coordinates,
        estimatedWeightKg: s.estimatedWeightKg,
        legDistanceKm: s.legDistanceKm,
        legDurationMinutes: s.legDurationMinutes,
      })),
      returnToOrigin: input.returnToOrigin,
      vehicleKey: input.vehicleKey,
      vehicleLabel: input.vehicleLabel,
      vehicleCapacityKg: input.vehicleCapacityKg,
      estimatedTotalWeightKg: input.estimatedTotalWeightKg,
      capacityUtilizationPct: input.capacityUtilizationPct,
      exceedsCapacity: input.exceedsCapacity,
      excessWeightKg: input.excessWeightKg,
      weightAssumptionNote: input.weightAssumptionNote,
      totalDistanceKm: input.totalDistanceKm,
      baselineDistanceKm: input.baselineDistanceKm,
      distanceSavedKm: input.distanceSavedKm,
      totalDurationMinutes: input.totalDurationMinutes,
      estimatedFreightCostInr: input.estimatedFreightCostInr,
      freightRateInrPerKm: input.freightRateInrPerKm,
      routingSource: input.routingSource,
      isActualRoadGeometry: input.isActualRoadGeometry,
      provenance: input.provenance,
      geometry: input.geometry ?? undefined,
      status: input.status,
      autoDispatchShipments: false,
      confirmedBy: input.status === 'Confirmed' ? input.confirmedBy || 'Logistics Coordinator' : null,
      confirmedAt: input.status === 'Confirmed' ? new Date() : null,
    });

    res.status(201).json({
      success: true,
      data: doc.toObject(),
      message:
        'Route plan recorded without automatically dispatching shipments.',
    });
  } catch (error) {
    next(error);
  }
}
