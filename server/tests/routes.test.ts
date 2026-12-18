import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import { connectDatabase } from '../src/config/db.js';
import { Shipment } from '../src/models/Shipment.js';
import { RoutePlan } from '../src/models/RoutePlan.js';
import {
  CORRIDOR_FALLBACK_PROVENANCE_TEXT,
  OSRM_PROVENANCE_TEXT,
  clearRouteCache,
  getRouteCacheSize,
  optimizeMultiStopRoute,
  recommendSingleRoute,
  solveNearestNeighbor2Opt,
  type FetchLike,
} from '../src/services/routeOptimizerService.js';

function buildMockOsrmResponse() {
  return {
    code: 'Ok',
    routes: [
      {
        distance: 346500, // 346.5 km
        duration: 21420, // 357 min (5h 57m)
        geometry: {
          type: 'LineString',
          coordinates: [
            [77.5946, 12.9716],
            [78.6569, 12.9165],
            [80.2707, 13.0827],
          ],
        },
        legs: [
          {
            steps: [
              {
                distance: 14200,
                duration: 1080,
                name: 'Outer Ring Road',
                maneuver: { type: 'depart', modifier: 'right' },
              },
              {
                distance: 332300,
                duration: 20340,
                name: 'NH48 Chennai Highway',
                maneuver: { type: 'continue', modifier: 'straight' },
              },
            ],
          },
        ],
      },
      {
        distance: 368200, // 368.2 km (+21.7 km)
        duration: 23580, // 393 min (+36 min)
        geometry: {
          type: 'LineString',
          coordinates: [
            [77.5946, 12.9716],
            [79.1325, 12.9165],
            [80.2707, 13.0827],
          ],
        },
        legs: [
          {
            steps: [
              {
                distance: 368200,
                duration: 23580,
                name: 'NH44 / Hosur Bypass',
                maneuver: { type: 'depart', modifier: 'straight' },
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('CHAIN SIGHT Stage 4.2A — Single-Route Optimization (OSRM + Fallback)', () => {
  const app = createApp();
  let mongoServer: MongoMemoryServer;
  const originalFetch = globalThis.fetch;

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    process.env.MONGODB_URI = uri;
    await connectDatabase(uri);

    await Shipment.deleteMany({});
    await Shipment.create({
      shipmentId: 'DM-IN-ROUTE-1',
      productName: 'A4 Copier Paper',
      productCategory: 'Office Copier',
      quantity: 200,
      quantityUnit: 'Boxes',
      estimatedValueInr: 185000,
      distanceKm: 350,
      origin: 'Bengaluru, Karnataka',
      destination: 'Chennai, Tamil Nadu',
      originLocation: {
        city: 'Bengaluru',
        state: 'Karnataka',
        country: 'India',
        pinCode: '560001',
        lat: 12.9716,
        lng: 77.5946,
      },
      destinationLocation: {
        city: 'Chennai',
        state: 'Tamil Nadu',
        country: 'India',
        pinCode: '600001',
        lat: 13.0827,
        lng: 80.2707,
      },
      currentLocation: {
        city: 'Vellore',
        state: 'Tamil Nadu',
        country: 'India',
        lat: 12.9165,
        lng: 79.1325,
      },
      originCoordinates: { lat: 12.9716, lng: 77.5946 },
      destinationCoordinates: { lat: 13.0827, lng: 80.2707 },
      currentCoordinates: { lat: 12.9165, lng: 79.1325 },
      supplierName: 'Deccan Paper Mills',
      isDemoSupplier: true,
      isDemo: true,
      dispatchDate: new Date('2026-12-10T06:00:00Z'),
      estimatedDelivery: new Date('2026-12-12T12:00:00Z'),
      status: 'In Transit',
      priority: 'High',
      delayRisk: 'Low',
      trackingHistory: [],
    });
  });

  beforeEach(() => {
    clearRouteCache();
    globalThis.fetch = originalFetch;
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    clearRouteCache();
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  it('parses valid OSRM response: distance (m->km), duration (s->min), GeoJSON, alternatives, and INR freight', async () => {
    let callCount = 0;
    const mockFetch: FetchLike = async (url) => {
      callCount += 1;
      assert.ok(url.includes('/route/v1/driving/77.5946,12.9716;80.2707,13.0827'));
      assert.ok(url.includes('overview=full'));
      assert.ok(url.includes('geometries=geojson'));
      assert.ok(url.includes('alternatives=true'));
      assert.ok(url.includes('steps=true'));

      return new Response(JSON.stringify(buildMockOsrmResponse()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const result = await recommendSingleRoute({
      origin: {
        label: 'Bengaluru, Karnataka',
        cityKey: 'bengaluru',
        coordinates: { lat: 12.9716, lng: 77.5946 },
      },
      destination: {
        label: 'Chennai, Tamil Nadu',
        cityKey: 'chennai',
        coordinates: { lat: 13.0827, lng: 80.2707 },
      },
      freightRateInrPerKm: 50,
      fetchImpl: mockFetch,
    });

    assert.equal(callCount, 1);
    assert.equal(result.routingSource, 'OSRM_OSM');
    assert.equal(result.isActualRoadGeometry, true);
    assert.equal(result.provenance, OSRM_PROVENANCE_TEXT);
    assert.equal(result.liveTrafficIncluded, false);
    assert.equal(result.cacheHit, false);

    assert.equal(result.primaryRoute.distanceKm, 346.5);
    assert.equal(result.primaryRoute.durationMinutes, 357);
    assert.equal(result.primaryRoute.estimatedFreightCostInr, Math.round(346.5 * 50));
    assert.equal(result.primaryRoute.freightRateInrPerKm, 50);
    assert.equal(result.primaryRoute.geometry?.type, 'LineString');
    assert.equal(result.primaryRoute.geometry?.coordinates.length, 3);
    assert.equal(result.primaryRoute.steps.length, 2);
    assert.equal(result.primaryRoute.steps[0].roadName, 'Outer Ring Road');

    assert.equal(result.alternativeRoutes.length, 1);
    assert.equal(result.alternativeRoutes[0].distanceKm, 368.2);
    assert.equal(result.alternativeRoutes[0].durationMinutes, 393);
    assert.equal(result.alternativeRoutes[0].deltaDistanceKm, 21.7);
    assert.equal(result.alternativeRoutes[0].deltaDurationMinutes, 36);
  });

  it('uses the 10-minute in-memory TTL cache for repeated identical origin-destination pairs', async () => {
    let fetchCalls = 0;
    const mockFetch: FetchLike = async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify(buildMockOsrmResponse()), { status: 200 });
    };

    const first = await recommendSingleRoute({
      origin: { label: 'Bengaluru', cityKey: 'bengaluru', coordinates: { lat: 12.9716, lng: 77.5946 } },
      destination: { label: 'Chennai', cityKey: 'chennai', coordinates: { lat: 13.0827, lng: 80.2707 } },
      fetchImpl: mockFetch,
    });
    assert.equal(first.cacheHit, false);
    assert.equal(fetchCalls, 1);
    assert.equal(getRouteCacheSize(), 1);

    const second = await recommendSingleRoute({
      origin: { label: 'Bengaluru', cityKey: 'bengaluru', coordinates: { lat: 12.9716, lng: 77.5946 } },
      destination: { label: 'Chennai', cityKey: 'chennai', coordinates: { lat: 13.0827, lng: 80.2707 } },
      freightRateInrPerKm: 60,
      fetchImpl: mockFetch,
    });
    assert.equal(second.cacheHit, true);
    assert.equal(fetchCalls, 1, 'Cached call must not hit OSRM again');
    assert.equal(second.primaryRoute.estimatedFreightCostInr, Math.round(346.5 * 60));
  });

  it('falls back honestly to CORRIDOR_FALLBACK on OSRM timeout without inventing geometry or drive time', async () => {
    const abortFetch: FetchLike = async () => {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'AbortError';
      throw err;
    };

    const result = await recommendSingleRoute({
      origin: { label: 'Mumbai', cityKey: 'mumbai', coordinates: { lat: 19.076, lng: 72.8777 } },
      destination: { label: 'Pune', cityKey: 'pune', coordinates: { lat: 18.5204, lng: 73.8567 } },
      fetchImpl: abortFetch,
    });

    assert.equal(result.routingSource, 'CORRIDOR_FALLBACK');
    assert.equal(result.isActualRoadGeometry, false);
    assert.equal(result.provenance, CORRIDOR_FALLBACK_PROVENANCE_TEXT);
    assert.match(result.fallbackReason || '', /timed out/i);
    assert.equal(result.primaryRoute.geometry, null);
    assert.equal(result.primaryRoute.durationMinutes, null);
    assert.equal(result.alternativeRoutes.length, 0);
    assert.ok(result.primaryRoute.distanceKm > 0);
    assert.equal(getRouteCacheSize(), 0, 'Fallback responses should not pollute the OSRM cache');
  });

  it('falls back honestly to CORRIDOR_FALLBACK on OSRM HTTP 503 or malformed payload', async () => {
    const errorFetch: FetchLike = async () => new Response('Service Unavailable', { status: 503 });
    const httpErrRes = await recommendSingleRoute({
      origin: { label: 'Delhi', cityKey: 'delhi', coordinates: { lat: 28.6139, lng: 77.209 } },
      destination: { label: 'Jaipur', cityKey: 'jaipur', coordinates: { lat: 26.9124, lng: 75.7873 } },
      fetchImpl: errorFetch,
    });
    assert.equal(httpErrRes.routingSource, 'CORRIDOR_FALLBACK');
    assert.equal(httpErrRes.primaryRoute.geometry, null);
    assert.equal(httpErrRes.primaryRoute.durationMinutes, null);

    const malformedFetch: FetchLike = async () =>
      new Response(JSON.stringify({ code: 'NoRoute', routes: [] }), { status: 200 });
    const malformedRes = await recommendSingleRoute({
      origin: { label: 'Kochi', cityKey: 'kochi', coordinates: { lat: 9.9312, lng: 76.2673 } },
      destination: { label: 'Coimbatore', cityKey: 'coimbatore', coordinates: { lat: 11.0168, lng: 76.9558 } },
      fetchImpl: malformedFetch,
    });
    assert.equal(malformedRes.routingSource, 'CORRIDOR_FALLBACK');
    assert.equal(malformedRes.isActualRoadGeometry, false);
  });

  it('validates invalid coordinates, unknown city keys, identical endpoints, and missing shipments via HTTP API', async () => {
    const invalidCoords = await request(app).post('/api/routes/recommend').send({
      originCoordinates: { lat: 95, lng: 77.5 },
      destinationCityKey: 'chennai',
    });
    assert.equal(invalidCoords.status, 400);

    const unknownCity = await request(app).post('/api/routes/recommend').send({
      originCityKey: 'atlantis',
      destinationCityKey: 'chennai',
    });
    assert.equal(unknownCity.status, 400);
    assert.equal(unknownCity.body.error?.code, 'INVALID_CITY_KEY');

    const identical = await request(app).post('/api/routes/recommend').send({
      originCityKey: 'new delhi',
      destinationCityKey: 'delhi',
    });
    assert.equal(identical.status, 400);
    assert.equal(identical.body.error?.code, 'IDENTICAL_ORIGIN_DESTINATION');

    const missingShipment = await request(app).post('/api/routes/recommend').send({
      shipmentId: 'DM-IN-NONEXISTENT-9999',
    });
    assert.equal(missingShipment.status, 404);
    assert.equal(missingShipment.body.error?.code, 'SHIPMENT_NOT_FOUND');
  });

  it('handles POST /api/routes/recommend with city pair and shipmentId (including useCurrentPosition)', async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      assert.ok(url.includes('/route/v1/driving/'));
      return new Response(JSON.stringify(buildMockOsrmResponse()), { status: 200 });
    }) as typeof fetch;

    const cityRes = await request(app).post('/api/routes/recommend').send({
      originCityKey: 'bengaluru',
      destinationCityKey: 'chennai',
    });
    assert.equal(cityRes.status, 200);
    assert.equal(cityRes.body.success, true);
    assert.equal(cityRes.body.data.routingSource, 'OSRM_OSM');
    assert.equal(cityRes.body.data.primaryRoute.distanceKm, 346.5);

    const shipmentRes = await request(app).post('/api/routes/recommend').send({
      shipmentId: 'DM-IN-ROUTE-1',
      useCurrentPosition: true,
    });
    assert.equal(shipmentRes.status, 200);
    assert.equal(shipmentRes.body.data.shipmentId, 'DM-IN-ROUTE-1');
    assert.match(shipmentRes.body.data.origin.label, /Vellore/);
    assert.equal(shipmentRes.body.data.destination.label, 'Chennai, Tamil Nadu');
  });

  // =====================================================
  // Stage 4.2B: Multi-Destination Optimization & Capacity
  // =====================================================

  it('solves nearest-neighbor + 2-opt stop ordering keeping origin pinned at index 0', () => {
    // 0: Origin, 1: Far North (800), 2: Near East (200), 3: Mid North-East (350)
    const matrix = [
      [0, 800, 200, 500],
      [800, 0, 900, 400],
      [200, 900, 0, 350],
      [500, 400, 350, 0],
    ];
    const order = solveNearestNeighbor2Opt(matrix, false);
    assert.equal(order[0], 0);
    // Optimal open chain: 0 -> 2 (200) -> 3 (350) -> 1 (400) = 950 vs input 0->1->2->3 = 2050
    assert.deepEqual(order, [0, 2, 3, 1]);
  });

  it('optimizes multi-stop route via OSRM /table + /route, tracks capacity overload & non-auto-dispatch', async () => {
    const mockMultiFetch: FetchLike = async (url) => {
      if (url.includes('/table/v1/driving/')) {
        // Node 0: Origin, Node 1: Pune, Node 2: Chennai, Node 3: Hyderabad
        return new Response(
          JSON.stringify({
            code: 'Ok',
            distances: [
              [0, 840000, 340000, 570000],
              [840000, 0, 1180000, 560000],
              [340000, 1180000, 0, 625000],
              [570000, 560000, 625000, 0],
            ],
            durations: [
              [0, 51000, 21000, 34000],
              [51000, 0, 70000, 33000],
              [21000, 70000, 0, 37000],
              [34000, 33000, 37000, 0],
            ],
          }),
          { status: 200 }
        );
      }

      // OSRM /route along optimized sequence 0 (Origin) -> 2 (Chennai, 340km) -> 3 (Hyderabad, 625km) -> 1 (Pune, 560km)
      return new Response(
        JSON.stringify({
          code: 'Ok',
          routes: [
            {
              distance: 1525000,
              duration: 91000,
              geometry: {
                type: 'LineString',
                coordinates: [
                  [77.5946, 12.9716],
                  [80.2707, 13.0827],
                  [78.4867, 17.385],
                  [73.8567, 18.5204],
                ],
              },
              legs: [
                { distance: 340000, duration: 21000 },
                { distance: 625000, duration: 37000 },
                { distance: 560000, duration: 33000 },
              ],
            },
          ],
        }),
        { status: 200 }
      );
    };

    const result = await optimizeMultiStopRoute({
      origin: {
        label: 'Bengaluru, Karnataka',
        cityKey: 'bengaluru',
        coordinates: { lat: 12.9716, lng: 77.5946 },
      },
      stops: [
        {
          label: 'Pune, Maharashtra',
          cityKey: 'pune',
          locationSource: 'hub',
          coordinates: { lat: 18.5204, lng: 73.8567 },
          estimatedWeightKg: 600,
        },
        {
          label: 'Chennai, Tamil Nadu',
          cityKey: 'chennai',
          locationSource: 'hub',
          coordinates: { lat: 13.0827, lng: 80.2707 },
          estimatedWeightKg: 500,
        },
        {
          label: 'Hyderabad, Telangana',
          cityKey: 'hyderabad',
          locationSource: 'hub',
          coordinates: { lat: 17.385, lng: 78.4867 },
          estimatedWeightKg: 400,
        },
      ],
      vehicleKey: 'tata_ace', // 1200 kg cap; total = 1500 kg -> EXCEEDS CAPACITY by 300 kg
      fetchImpl: mockMultiFetch,
    });

    assert.equal(result.routingSource, 'OSRM_OSM');
    assert.equal(result.isActualRoadGeometry, true);
    assert.equal(result.autoDispatchShipments, false);
    assert.equal(result.orderedStops[0].cityKey, 'chennai');
    assert.equal(result.orderedStops[1].cityKey, 'hyderabad');
    assert.equal(result.orderedStops[2].cityKey, 'pune');
    assert.equal(result.totalDistanceKm, 1525);
    assert.ok(result.distanceSavedKm > 1000);
    assert.equal(result.exceedsCapacity, true);
    assert.equal(result.excessWeightKg, 300);
    assert.equal(result.estimatedTotalWeightKg, 1500);
    assert.match(result.weightAssumptionNote, /Estimated Cargo Weight Only/i);
  });

  it('excludes Delivered and Missing shipments, routes In Transit from current GPS, and persists confirmed plans', async () => {
    await Shipment.create([
      {
        shipmentId: 'DM-IN-DELIV-99',
        productName: 'Kraft Paper',
        productCategory: 'Packaging',
        quantity: 100,
        quantityUnit: 'Boxes',
        estimatedValueInr: 80000,
        distanceKm: 200,
        origin: 'Mumbai, Maharashtra',
        destination: 'Pune, Maharashtra',
        originLocation: { city: 'Mumbai', state: 'Maharashtra', country: 'India', lat: 19.076, lng: 72.8777 },
        destinationLocation: { city: 'Pune', state: 'Maharashtra', country: 'India', lat: 18.5204, lng: 73.8567 },
        currentLocation: { city: 'Pune', state: 'Maharashtra', country: 'India', lat: 18.5204, lng: 73.8567 },
        originCoordinates: { lat: 19.076, lng: 72.8777 },
        destinationCoordinates: { lat: 18.5204, lng: 73.8567 },
        currentCoordinates: { lat: 18.5204, lng: 73.8567 },
        supplierName: 'Western Paper Distributors',
        isDemoSupplier: true,
        isDemo: true,
        dispatchDate: new Date('2026-12-08T06:00:00Z'),
        estimatedDelivery: new Date('2026-12-09T12:00:00Z'),
        actualDelivery: new Date('2026-12-09T11:00:00Z'),
        status: 'Delivered',
        priority: 'Low',
        delayRisk: 'Low',
        trackingHistory: [],
      },
      {
        shipmentId: 'DM-IN-MISS-99',
        productName: 'Bond Paper',
        productCategory: 'Office Copier',
        quantity: 50,
        quantityUnit: 'Boxes',
        estimatedValueInr: 60000,
        distanceKm: 350,
        origin: 'Delhi, Delhi',
        destination: 'Jaipur, Rajasthan',
        originLocation: { city: 'New Delhi', state: 'Delhi', country: 'India', lat: 28.6139, lng: 77.209 },
        destinationLocation: { city: 'Jaipur', state: 'Rajasthan', country: 'India', lat: 26.9124, lng: 75.7873 },
        currentLocation: { city: 'Gurugram', state: 'Haryana', country: 'India', lat: 28.4595, lng: 77.0266 },
        originCoordinates: { lat: 28.6139, lng: 77.209 },
        destinationCoordinates: { lat: 26.9124, lng: 75.7873 },
        currentCoordinates: { lat: 28.4595, lng: 77.0266 },
        supplierName: 'National Stationery Suppliers',
        isDemoSupplier: true,
        isDemo: true,
        dispatchDate: new Date('2026-12-08T06:00:00Z'),
        estimatedDelivery: new Date('2026-12-10T12:00:00Z'),
        status: 'Missing',
        priority: 'Critical',
        delayRisk: 'High',
        trackingHistory: [],
      },
    ]);

    const rejectedDelivered = await request(app).post('/api/routes/optimize-multi').send({
      originCityKey: 'bengaluru',
      stops: [{ shipmentId: 'DM-IN-DELIV-99' }, { cityKey: 'chennai' }],
    });
    assert.equal(rejectedDelivered.status, 400);
    assert.equal(rejectedDelivered.body.error?.code, 'INELIGIBLE_SHIPMENT_STATUS');

    const rejectedMissing = await request(app).post('/api/routes/optimize-multi').send({
      originCityKey: 'bengaluru',
      stops: [{ shipmentId: 'DM-IN-MISS-99' }, { cityKey: 'chennai' }],
    });
    assert.equal(rejectedMissing.status, 400);
    assert.equal(rejectedMissing.body.error?.code, 'INELIGIBLE_SHIPMENT_STATUS');

    // Mock OSRM failure -> verifies honest CORRIDOR_FALLBACK + current GPS checkpoint on In-Transit shipment
    globalThis.fetch = (async () => new Response('OSRM Down', { status: 503 })) as typeof fetch;

    const multiRes = await request(app).post('/api/routes/optimize-multi').send({
      originCityKey: 'bengaluru',
      stops: [{ shipmentId: 'DM-IN-ROUTE-1' }, { cityKey: 'hyderabad', estimatedWeightKg: 400 }],
      vehicleKey: 'eicher_14ft',
    });
    assert.equal(multiRes.status, 200);
    const preview = multiRes.body.data;
    assert.equal(preview.routingSource, 'CORRIDOR_FALLBACK');
    assert.equal(preview.isActualRoadGeometry, false);
    assert.equal(preview.geometry, null);
    assert.equal(preview.totalDurationMinutes, null);
    assert.equal(preview.exceedsCapacity, false); // 200 Boxes * 12.5kg + 400kg = 2900kg <= 3500kg
    assert.equal(preview.estimatedTotalWeightKg, 2900);

    const gpsStop = preview.orderedStops.find(
      (s: { shipmentId?: string }) => s.shipmentId === 'DM-IN-ROUTE-1'
    );
    assert.ok(gpsStop);
    assert.equal(gpsStop.locationSource, 'shipment_current_gps');
    assert.match(gpsStop.label, /Vellore/);

    // Persist plan review & confirm without dispatching shipments
    const saveRes = await request(app).post('/api/routes/plans').send({
      ...preview,
      status: 'Confirmed',
      confirmedBy: 'Stage 4.2B QA',
    });
    assert.equal(saveRes.status, 201);
    assert.equal(saveRes.body.data.autoDispatchShipments, false);

    const plansInDb = await RoutePlan.countDocuments({ planId: saveRes.body.data.planId });
    assert.equal(plansInDb, 1);

    const shipmentAfter = await Shipment.findOne({ shipmentId: 'DM-IN-ROUTE-1' }).lean();
    assert.equal(shipmentAfter?.status, 'In Transit');

    const listRes = await request(app).get('/api/routes/plans');
    assert.equal(listRes.status, 200);
    assert.ok(listRes.body.data.length >= 1);
  });
});
