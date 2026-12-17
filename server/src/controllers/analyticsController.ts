import type { NextFunction, Request, Response } from 'express';
import {
  DELAY_RISK_LEVELS,
  SHIPMENT_PRIORITIES,
  SHIPMENT_STATUSES,
  Shipment,
  type IShipment,
} from '../models/Shipment.js';
import { STATE_TO_REGION } from '../seed/indiaCities.js';

function extractCityName(label: string, structuredCity?: string): string {
  if (structuredCity && structuredCity.trim()) return structuredCity.trim();
  const part = label.split(',')[0]?.split('—')[0]?.trim();
  return part || label;
}

function extractRegion(label: string, structuredState?: string): string {
  if (structuredState && STATE_TO_REGION[structuredState]) {
    return STATE_TO_REGION[structuredState];
  }
  for (const [stateName, region] of Object.entries(STATE_TO_REGION)) {
    if (label.toLowerCase().includes(stateName.toLowerCase())) {
      return region;
    }
  }
  return 'Other';
}

export async function getOverviewAnalytics(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const [
      totalsAgg,
      statusAgg,
      priorityAgg,
      riskAgg,
      supplierAgg,
      allShipmentsForGeo,
      deliveredDocs,
      activeAlertsCount,
      recentShipments,
    ] = await Promise.all([
      Shipment.aggregate([
        {
          $group: {
            _id: null,
            totalShipments: { $sum: 1 },
            totalQuantity: { $sum: '$quantity' },
            totalValueInr: { $sum: { $ifNull: ['$estimatedValueInr', 0] } },
            totalDistanceKm: { $sum: { $ifNull: ['$distanceKm', 0] } },
          },
        },
      ]),
      Shipment.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Shipment.aggregate([{ $group: { _id: '$priority', count: { $sum: 1 } } }]),
      Shipment.aggregate([{ $group: { _id: '$delayRisk', count: { $sum: 1 } } }]),
      Shipment.aggregate([
        {
          $group: {
            _id: '$supplierName',
            shipments: { $sum: 1 },
            totalQuantity: { $sum: '$quantity' },
            totalValueInr: { $sum: { $ifNull: ['$estimatedValueInr', 0] } },
          },
        },
        { $sort: { shipments: -1 } },
      ]),
      Shipment.find()
        .select(
          'origin destination originLocation destinationLocation distanceKm estimatedValueInr status'
        )
        .lean<IShipment[]>(),
      Shipment.find({ status: 'Delivered' })
        .select('estimatedDelivery actualDelivery')
        .lean(),
      Shipment.countDocuments({
        $or: [{ status: { $in: ['Delayed', 'Missing'] } }, { delayRisk: 'High' }],
      }),
      Shipment.find()
        .sort({ updatedAt: -1 })
        .limit(5)
        .select(
          'shipmentId productName origin destination status priority delayRisk estimatedValueInr distanceKm estimatedDelivery updatedAt'
        )
        .lean(),
    ]);

    const statusBreakdown = Object.fromEntries(
      SHIPMENT_STATUSES.map((s) => [s, 0])
    ) as Record<(typeof SHIPMENT_STATUSES)[number], number>;
    for (const row of statusAgg) {
      if (row._id in statusBreakdown) {
        statusBreakdown[row._id as (typeof SHIPMENT_STATUSES)[number]] = row.count;
      }
    }

    const priorityBreakdown = Object.fromEntries(
      SHIPMENT_PRIORITIES.map((p) => [p, 0])
    ) as Record<(typeof SHIPMENT_PRIORITIES)[number], number>;
    for (const row of priorityAgg) {
      if (row._id in priorityBreakdown) {
        priorityBreakdown[row._id as (typeof SHIPMENT_PRIORITIES)[number]] = row.count;
      }
    }

    const delayRiskBreakdown = Object.fromEntries(
      DELAY_RISK_LEVELS.map((r) => [r, 0])
    ) as Record<(typeof DELAY_RISK_LEVELS)[number], number>;
    for (const row of riskAgg) {
      if (row._id in delayRiskBreakdown) {
        delayRiskBreakdown[row._id as (typeof DELAY_RISK_LEVELS)[number]] = row.count;
      }
    }

    // Aggregate Indian corridors, city activity, and regional distribution from real DB records
    const corridorMap = new Map<
      string,
      {
        corridor: string;
        originCity: string;
        destinationCity: string;
        shipments: number;
        distanceKm: number;
        activeCount: number;
        delayedOrMissingCount: number;
      }
    >();
    const cityMap = new Map<
      string,
      { city: string; outboundCount: number; inboundCount: number; totalCount: number }
    >();
    const regionMap = new Map<string, { region: string; shipments: number; valueInr: number }>();

    for (const s of allShipmentsForGeo) {
      const originCity = extractCityName(s.origin, s.originLocation?.city);
      const destCity = extractCityName(s.destination, s.destinationLocation?.city);
      const corridorKey = `${originCity} → ${destCity}`;

      const existingCorridor = corridorMap.get(corridorKey) || {
        corridor: corridorKey,
        originCity,
        destinationCity: destCity,
        shipments: 0,
        distanceKm: s.distanceKm || 0,
        activeCount: 0,
        delayedOrMissingCount: 0,
      };
      existingCorridor.shipments += 1;
      if (s.distanceKm && existingCorridor.distanceKm === 0) {
        existingCorridor.distanceKm = s.distanceKm;
      }
      if (s.status === 'In Transit' || s.status === 'Dispatched') {
        existingCorridor.activeCount += 1;
      }
      if (s.status === 'Delayed' || s.status === 'Missing') {
        existingCorridor.delayedOrMissingCount += 1;
      }
      corridorMap.set(corridorKey, existingCorridor);

      const oEntry = cityMap.get(originCity) || {
        city: originCity,
        outboundCount: 0,
        inboundCount: 0,
        totalCount: 0,
      };
      oEntry.outboundCount += 1;
      oEntry.totalCount += 1;
      cityMap.set(originCity, oEntry);

      const dEntry = cityMap.get(destCity) || {
        city: destCity,
        outboundCount: 0,
        inboundCount: 0,
        totalCount: 0,
      };
      dEntry.inboundCount += 1;
      dEntry.totalCount += 1;
      cityMap.set(destCity, dEntry);

      const region = extractRegion(s.origin, s.originLocation?.state);
      const rEntry = regionMap.get(region) || { region, shipments: 0, valueInr: 0 };
      rEntry.shipments += 1;
      rEntry.valueInr += s.estimatedValueInr || 0;
      regionMap.set(region, rEntry);
    }

    const topCorridors = Array.from(corridorMap.values())
      .sort((a, b) => b.shipments - a.shipments)
      .slice(0, 8);

    const cityActivity = Array.from(cityMap.values())
      .sort((a, b) => b.totalCount - a.totalCount)
      .slice(0, 10);

    const regionalDistribution = Array.from(regionMap.values()).sort(
      (a, b) => b.shipments - a.shipments
    );

    const onTimeDelivered = deliveredDocs.filter((doc) => {
      if (!doc.actualDelivery) return true;
      return new Date(doc.actualDelivery).getTime() <= new Date(doc.estimatedDelivery).getTime();
    }).length;

    const onTimeDeliveryRate =
      deliveredDocs.length > 0
        ? Math.round((onTimeDelivered / deliveredDocs.length) * 100)
        : 100;

    const totals = totalsAgg[0] || {
      totalShipments: 0,
      totalQuantity: 0,
      totalValueInr: 0,
      totalDistanceKm: 0,
    };

    res.status(200).json({
      success: true,
      data: {
        totalShipments: totals.totalShipments,
        totalQuantity: totals.totalQuantity,
        totalValueInr: totals.totalValueInr,
        totalDistanceKm: totals.totalDistanceKm,
        activeAlertsCount,
        onTimeDeliveryRate,
        statusBreakdown,
        priorityBreakdown,
        delayRiskBreakdown,
        supplierBreakdown: supplierAgg.map((item) => ({
          supplierName: item._id,
          shipments: item.shipments,
          totalQuantity: item.totalQuantity,
          totalValueInr: item.totalValueInr,
        })),
        topCorridors,
        cityActivity,
        regionalDistribution,
        recentShipments,
      },
    });
  } catch (error) {
    next(error);
  }
}
