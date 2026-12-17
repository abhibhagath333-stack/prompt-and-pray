import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import { connectDatabase } from '../src/config/db.js';
import { Shipment } from '../src/models/Shipment.js';
import { seedShipmentsData } from '../src/seed/seedShipments.js';
import { seedIndianDemoDataset } from '../src/seed/runSeed.js';

describe('CHAIN SIGHT Backend REST APIs', () => {
  const app = createApp();
  let mongoServer: MongoMemoryServer | null = null;
  let createdId = '';

  it('returns 503 DATABASE_NOT_CONFIGURED when MongoDB is not connected', async () => {
    const prevUri = process.env.MONGODB_URI;
    process.env.MONGODB_URI = '';

    const res = await request(app).get('/api/shipments');
    assert.equal(res.status, 503);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'DATABASE_NOT_CONFIGURED');

    process.env.MONGODB_URI = prevUri;
  });

  describe('with active MongoDB connection', () => {
    before(async () => {
      mongoServer = await MongoMemoryServer.create();
      const uri = mongoServer.getUri();
      process.env.MONGODB_URI = uri;
      const connected = await connectDatabase(uri);
      assert.equal(connected, true);

      await Shipment.deleteMany({});
      await Shipment.insertMany(seedShipmentsData);
    });

    after(async () => {
      await mongoose.disconnect();
      if (mongoServer) {
        await mongoServer.stop();
      }
    });

    it('GET /api/health returns 200 and connected database, API, and Socket.IO status', async () => {
      const res = await request(app).get('/api/health');
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.api.status, 'online');
      assert.equal(res.body.database.connected, true);
      assert.ok(res.body.socketIO);
    });

    it('GET /api/shipments supports pagination, status filtering, and search', async () => {
      const pageRes = await request(app).get('/api/shipments?page=1&limit=5');
      assert.equal(pageRes.status, 200);
      assert.equal(pageRes.body.success, true);
      assert.equal(pageRes.body.data.length, 5);
      assert.equal(pageRes.body.meta.total, 30);
      assert.equal(pageRes.body.meta.totalPages, 6);

      const statusRes = await request(app).get('/api/shipments?status=Missing');
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.body.data.length, 2);
      assert.ok(statusRes.body.data.every((s: { status: string }) => s.status === 'Missing'));

      const searchById = await request(app).get('/api/shipments?search=DM-IN-1029');
      assert.equal(searchById.status, 200);
      assert.equal(searchById.body.data.length, 1);
      assert.equal(searchById.body.data[0].shipmentId, 'DM-IN-1029');

      const searchByProduct = await request(app).get('/api/shipments?search=Kraft');
      assert.equal(searchByProduct.status, 200);
      assert.ok(searchByProduct.body.data.length >= 3);
    });

    it('GET /api/shipments/:id handles valid shipmentId, invalid ID (400), and missing ID (404)', async () => {
      const okRes = await request(app).get('/api/shipments/DM-IN-1001');
      assert.equal(okRes.status, 200);
      assert.equal(okRes.body.data.shipmentId, 'DM-IN-1001');

      const invalidRes = await request(app).get('/api/shipments/not_valid!!');
      assert.equal(invalidRes.status, 400);
      assert.equal(invalidRes.body.error.code, 'INVALID_ID');

      const missingRes = await request(app).get('/api/shipments/DM-IN-9999');
      assert.equal(missingRes.status, 404);
      assert.equal(missingRes.body.error.code, 'SHIPMENT_NOT_FOUND');
    });

    it('POST /api/shipments validates payload and creates a shipment', async () => {
      const badRes = await request(app).post('/api/shipments').send({ productName: 'X' });
      assert.equal(badRes.status, 400);
      assert.equal(badRes.body.error.code, 'VALIDATION_ERROR');

      const payload = {
        shipmentId: 'DM-SHP-2099',
        productName: '20 lb Ultra White Copy Paper',
        productCategory: 'Copy Paper',
        quantity: 1500,
        origin: 'Scranton, PA — Central Distribution Hub',
        destination: 'Albany, NY — State Plaza',
        originCoordinates: { lat: 41.4089, lng: -75.6624 },
        destinationCoordinates: { lat: 42.6526, lng: -73.7562 },
        supplierName: 'Hammermill Paper Co.',
        dispatchDate: new Date().toISOString(),
        estimatedDelivery: new Date(Date.now() + 4 * 3600 * 1000).toISOString(),
        status: 'Dispatched',
        priority: 'High',
        delayRisk: 'Low',
      };

      const createRes = await request(app).post('/api/shipments').send(payload);
      assert.equal(createRes.status, 201);
      assert.equal(createRes.body.success, true);
      assert.equal(createRes.body.data.shipmentId, 'DM-SHP-2099');
      createdId = createRes.body.data._id;

      const dupRes = await request(app).post('/api/shipments').send(payload);
      assert.equal(dupRes.status, 409);
      assert.equal(dupRes.body.error.code, 'DUPLICATE_RECORD');
    });

    it('PATCH /api/shipments/:id updates shipment details and rejects empty updates', async () => {
      const emptyRes = await request(app).patch(`/api/shipments/${createdId}`).send({});
      assert.equal(emptyRes.status, 400);

      const patchRes = await request(app)
        .patch(`/api/shipments/${createdId}`)
        .send({ quantity: 1800, priority: 'Critical' });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.body.data.quantity, 1800);
      assert.equal(patchRes.body.data.priority, 'Critical');
    });

    it('PATCH /api/shipments/:id/status transitions status and appends trackingHistory', async () => {
      const badStatus = await request(app)
        .patch('/api/shipments/DM-SHP-2099/status')
        .send({ status: 'UnknownStatus' });
      assert.equal(badStatus.status, 400);

      const deliveredRes = await request(app)
        .patch('/api/shipments/DM-SHP-2099/status')
        .send({
          status: 'Delivered',
          location: 'Albany, NY — State Plaza Dock 2',
          notes: 'Signed off by receiving desk.',
        });
      assert.equal(deliveredRes.status, 200);
      assert.equal(deliveredRes.body.data.status, 'Delivered');
      assert.ok(deliveredRes.body.data.actualDelivery);
      assert.equal(deliveredRes.body.data.trackingHistory.length, 3);

      // Duplicate status transition is rejected
      const dupTransition = await request(app)
        .patch('/api/shipments/DM-SHP-2099/status')
        .send({ status: 'Delivered' });
      assert.equal(dupTransition.status, 400);
      assert.equal(dupTransition.body.error.code, 'DUPLICATE_STATUS_TRANSITION');

      // Transitioning out of terminal Delivered status is rejected
      const invalidTransition = await request(app)
        .patch('/api/shipments/DM-SHP-2099/status')
        .send({ status: 'In Transit' });
      assert.equal(invalidTransition.status, 400);
      assert.equal(invalidTransition.body.error.code, 'INVALID_STATUS_TRANSITION');
    });

    it('GET /api/analytics/overview returns aggregated Indian shipment KPIs and distribution', async () => {
      const res = await request(app).get('/api/analytics/overview');
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.totalShipments, 31);
      assert.equal(res.body.data.statusBreakdown.Processing, 5);
      assert.equal(res.body.data.statusBreakdown.Dispatched, 5);
      assert.equal(res.body.data.statusBreakdown['In Transit'], 10);
      assert.equal(res.body.data.statusBreakdown.Delayed, 5);
      assert.equal(res.body.data.statusBreakdown.Missing, 2);
      assert.ok(res.body.data.statusBreakdown.Delivered >= 4);
      assert.ok(res.body.data.topCorridors.length >= 5);
      assert.ok(res.body.data.cityActivity.length >= 8);
      assert.ok(res.body.data.regionalDistribution.length >= 4);
      assert.ok(res.body.data.totalValueInr > 0);
      assert.ok(res.body.data.totalDistanceKm > 0);
    });

    it('GET /api/alerts returns delayed, missing, and high-risk alerts', async () => {
      const res = await request(app).get('/api/alerts');
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(res.body.data.length >= 4);
      assert.ok(res.body.meta.criticalCount >= 2);
    });

    it('DELETE /api/shipments/:id removes shipment and returns 404 on subsequent lookup', async () => {
      const delRes = await request(app).delete('/api/shipments/DM-SHP-2099');
      assert.equal(delRes.status, 200);
      assert.equal(delRes.body.success, true);

      const checkRes = await request(app).get('/api/shipments/DM-SHP-2099');
      assert.equal(checkRes.status, 404);
    });

    it('persists newly created shipments and tracking history across server/DB reconnection restart', async () => {
      const createRes = await request(app)
        .post('/api/shipments')
        .send({
          shipmentId: 'DM-SHP-3050',
          productName: '24 lb Persistence Audit Paper',
          productCategory: 'Specialty Bond',
          quantity: 750,
          origin: 'Scranton, PA — Central Distribution Hub',
          destination: 'Boston, MA — Harbor Fulfillment',
          originCoordinates: { lat: 41.4089, lng: -75.6624 },
          destinationCoordinates: { lat: 42.3601, lng: -71.0589 },
          supplierName: 'Mohawk Fine Papers',
          dispatchDate: new Date().toISOString(),
          estimatedDelivery: new Date(Date.now() + 5 * 3600 * 1000).toISOString(),
          status: 'In Transit',
          priority: 'High',
          delayRisk: 'Low',
        });
      assert.equal(createRes.status, 201);

      // Simulate server restart: disconnect Mongoose, re-instantiate Express app, reconnect to same MongoDB
      const activeUri = mongoServer!.getUri();
      await mongoose.disconnect();
      const restartedApp = createApp();
      const reconnected = await connectDatabase(activeUri);
      assert.equal(reconnected, true);

      const fetchAfterRestart = await request(restartedApp).get('/api/shipments/DM-SHP-3050');
      assert.equal(fetchAfterRestart.status, 200);
      assert.equal(fetchAfterRestart.body.data.shipmentId, 'DM-SHP-3050');
      assert.equal(fetchAfterRestart.body.data.productName, '24 lb Persistence Audit Paper');
      assert.ok(fetchAfterRestart.body.data.trackingHistory.length >= 2);
    });

    it('idempotent Indian seeder does not duplicate demo records and preserves user-created records', async () => {
      const beforeUser = await Shipment.findOne({ shipmentId: 'DM-SHP-3050' }).lean();
      assert.ok(beforeUser);

      // Run idempotent seed twice
      const run1 = await seedIndianDemoDataset();
      const run2 = await seedIndianDemoDataset();

      assert.equal(run1.insertedDemoRecords, 5); // 5 linked replenishment shipments DM-IN-2001..2005
      assert.equal(run2.insertedDemoRecords, 0);

      const demoCount = await Shipment.countDocuments({ datasetNamespace: 'india-demo-v1' });
      assert.equal(demoCount, 35);

      const afterUser = await Shipment.findOne({ shipmentId: 'DM-SHP-3050' }).lean();
      assert.ok(afterUser);
    });
  });
});
