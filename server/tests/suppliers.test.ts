import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient, type Socket } from 'socket.io-client';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import { connectDatabase } from '../src/config/db.js';
import { InventoryItem } from '../src/models/InventoryItem.js';
import { ReplenishmentRecord } from '../src/models/ReplenishmentRecord.js';
import { Shipment } from '../src/models/Shipment.js';
import { Supplier } from '../src/models/Supplier.js';
import { seedIndianDemoDataset } from '../src/seed/runSeed.js';
import {
  registerTrackingSocket,
  type SupplierSocketPayload,
} from '../src/sockets/trackingSocket.js';

function waitForEvent<T>(socket: Socket, event: string, timeoutMs = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe('CHAIN SIGHT Checkpoint 3 — Supplier Scorecard, Reliability & Integrations', () => {
  const app = createApp();
  let httpServer: http.Server;
  let io: SocketIOServer;
  let mongoServer: MongoMemoryServer;
  let baseUrl = '';
  let socketClient: Socket;

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    process.env.MONGODB_URI = uri;
    await connectDatabase(uri);

    await Promise.all([
      Shipment.deleteMany({}),
      InventoryItem.deleteMany({}),
      ReplenishmentRecord.deleteMany({}),
      Supplier.deleteMany({}),
    ]);
    await seedIndianDemoDataset();

    httpServer = http.createServer(app);
    io = new SocketIOServer(httpServer, { cors: { origin: '*' } });
    app.set('io', io);
    registerTrackingSocket(io);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 5077;
    baseUrl = `http://127.0.0.1:${port}`;

    socketClient = ioClient(baseUrl, { transports: ['websocket'] });
    await new Promise<void>((resolve) => socketClient.on('connect', () => resolve()));
  });

  after(async () => {
    socketClient?.disconnect();
    io?.close();
    httpServer?.close();
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  it('TEST 1 & 15: retrieves 6 seeded Indian suppliers cleanly, registers new supplier, and prevents duplicates', async () => {
    const ov = await request(baseUrl).get('/api/suppliers/overview');
    assert.equal(ov.status, 200);
    assert.equal(ov.body.data.totalSuppliers, 6);

    // Duplicate supplier name differing only in case/spacing MUST return 409
    const dupRes = await request(baseUrl)
      .post('/api/suppliers')
      .send({
        supplierName: '  bharat PAPER   traders ',
        city: 'Bengaluru',
        state: 'Karnataka',
        averagePromisedLeadTimeDays: 4,
      });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.body.error.code, 'DUPLICATE_SUPPLIER');

    // Register a brand new valid supplier & retrieve it
    const createRes = await request(baseUrl)
      .post('/api/suppliers')
      .send({
        supplierId: 'SUP-IN-99',
        supplierName: 'Kaveri Packaging Associates',
        city: 'Coimbatore',
        state: 'Tamil Nadu',
        supplierCategory: 'Regional Mill',
        averagePromisedLeadTimeDays: 4,
        productsSupplied: [
          {
            productCategory: 'Kraft Paper',
            unitCostInr: 52,
            quantityUnit: 'Kilograms',
            available: true,
            leadTimeDays: 4,
          },
        ],
      });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.data.supplierId, 'SUP-IN-99');
    // Newly created supplier with 0 completed deliveries must show INSUFFICIENT DATA
    assert.equal(createRes.body.data.reliability.score, null);
    assert.equal(createRes.body.data.reliability.performanceStatus, 'INSUFFICIENT DATA');

    const getRes = await request(baseUrl).get('/api/suppliers/SUP-IN-99');
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.data.supplierName, 'Kaveri Packaging Associates');
  });

  it('TEST 2, 3, 4, 5, 6, 7: computes on-time, fulfilment, avg delay, issue rate & configurable reliability score accurately', async () => {
    // Excellent tier: Deccan Paper Mills (SUP-IN-02)
    const deccanRes = await request(baseUrl).get('/api/suppliers/SUP-IN-02');
    assert.equal(deccanRes.status, 200);
    const deccan = deccanRes.body.data;
    assert.ok(deccan.metrics.completedDeliveries >= 4);
    assert.equal(deccan.metrics.onTimeDeliveryRate, 100);
    assert.equal(deccan.metrics.orderFulfilmentRate, 100);
    assert.equal(deccan.metrics.averageDelayDays, 0);
    assert.ok(deccan.reliability.score >= 90);
    assert.equal(deccan.reliability.performanceStatus, 'Excellent');

    // Needs Improvement tier: National Stationery Suppliers (SUP-IN-06)
    const natRes = await request(baseUrl).get('/api/suppliers/SUP-IN-06');
    assert.equal(natRes.status, 200);
    const nat = natRes.body.data;
    assert.ok(nat.metrics.averageDelayDays > 1.5);
    assert.ok(nat.metrics.orderFulfilmentRate < 90);
    assert.ok(nat.metrics.shipmentIssueRate > 50);
    assert.equal(nat.metrics.cancelledOrders, 1);
    assert.ok(nat.reliability.score !== null && nat.reliability.score < 60);
    assert.equal(nat.reliability.performanceStatus, 'Needs Improvement');

    // Custom weights override changes calculated reliability score deterministically
    const weightedRes = await request(baseUrl).get(
      '/api/suppliers/SUP-IN-04?wOnTime=80&wFulfilment=10&wConsistency=5&wIssues=5'
    );
    assert.equal(weightedRes.status, 200);
    assert.equal(weightedRes.body.data.reliability.weightsApplied.onTimeDelivery, 80);
  });

  it('TEST 8: assigns INSUFFICIENT DATA when completed deliveries are below minimum threshold without fake trends', async () => {
    const eastRes = await request(baseUrl).get('/api/suppliers/SUP-IN-05');
    assert.equal(eastRes.status, 200);
    const east = eastRes.body.data;
    assert.equal(east.metrics.completedDeliveries, 0);
    assert.ok(east.metrics.pendingDeliveries >= 1);
    assert.equal(east.reliability.score, null);
    assert.equal(east.reliability.performanceStatus, 'INSUFFICIENT DATA');
    assert.equal(east.historicalTrend.length, 0);
  });

  it('TEST 2 & 14: associates new shipment to supplier, confirms partial receipt once, and emits supplier:updated via Socket.IO', async () => {
    const sockEventPromise = waitForEvent<SupplierSocketPayload>(socketClient, 'supplier:updated');

    const orderRes = await request(baseUrl)
      .post('/api/inventory/replenishments')
      .send({
        productId: 'INV-PUN-KR-03',
        supplierId: 'SUP-IN-99',
        supplierName: 'Kaveri Packaging Associates',
        orderedQuantity: 1000,
      });
    assert.equal(orderRes.status, 201);
    const newShipmentId = orderRes.body.data.shipment.shipmentId;
    assert.equal(orderRes.body.data.shipment.supplierId, 'SUP-IN-99');

    const ev = await sockEventPromise;
    assert.equal(ev.eventType, 'supplier:updated');
    assert.equal(ev.supplierId, 'SUP-IN-99');

    // Pending shipment MUST NOT be counted as completed delivery yet
    const beforeDeliver = await request(baseUrl).get('/api/suppliers/SUP-IN-99');
    assert.equal(beforeDeliver.body.data.metrics.pendingDeliveries, 1);
    assert.equal(beforeDeliver.body.data.metrics.completedDeliveries, 0);
    assert.equal(beforeDeliver.body.data.reliability.performanceStatus, 'INSUFFICIENT DATA');

    // Deliver WITHOUT confirming warehouse receipt yet: MUST NOT count towards fulfilment %
    const deliverRes = await request(baseUrl)
      .patch(`/api/shipments/${newShipmentId}/status`)
      .send({ status: 'Delivered', location: 'Pune Chakan Hub' });
    assert.equal(deliverRes.status, 200);

    const beforeConfirm = await request(baseUrl).get('/api/suppliers/SUP-IN-99');
    assert.equal(beforeConfirm.body.data.metrics.completedDeliveries, 1);
    assert.equal(beforeConfirm.body.data.metrics.unverifiedFulfilmentCount, 1);
    assert.equal(beforeConfirm.body.data.metrics.orderFulfilmentRate, null);

    const sockConfirmPromise = waitForEvent<SupplierSocketPayload>(socketClient, 'supplier:updated');
    const confirmRes = await request(baseUrl)
      .post('/api/inventory/replenishments/confirm-receipt')
      .send({
        shipmentId: newShipmentId,
        receivedBy: 'Pune QA',
        receivedQuantity: 900,
      });
    assert.equal(confirmRes.status, 200);

    const ev2 = await sockConfirmPromise;
    assert.equal(ev2.supplierId, 'SUP-IN-99');

    const afterDeliver = await request(baseUrl).get('/api/suppliers/SUP-IN-99');
    assert.equal(afterDeliver.body.data.metrics.completedDeliveries, 1);
    assert.equal(afterDeliver.body.data.metrics.unverifiedFulfilmentCount, 0);
    assert.equal(afterDeliver.body.data.metrics.orderFulfilmentRate, 90);
    // Still 1 completed delivery (< 2 minimum) -> remains INSUFFICIENT DATA cleanly
    assert.equal(afterDeliver.body.data.reliability.performanceStatus, 'INSUFFICIENT DATA');
  });

  it('TEST 9 & 10: compares multiple suppliers and provides explainable supplier recommendations for Checkpoint 2 inventory', async () => {
    const compareRes = await request(baseUrl).get(
      '/api/suppliers/compare?ids=SUP-IN-02,SUP-IN-04,SUP-IN-06'
    );
    assert.equal(compareRes.status, 200);
    assert.equal(compareRes.body.data.suppliers.length, 3);
    assert.ok(compareRes.body.data.suppliers[0].location.includes('India'));

    // Recommendations for Nagpur A3 Printing Paper stockout SKU
    const recRes = await request(baseUrl).get('/api/suppliers/recommendations/INV-NAG-A3-10');
    assert.equal(recRes.status, 200);
    const cands = recRes.body.data.recommendations;
    assert.ok(cands.length >= 2);
    assert.ok(cands[0].selectionReasons.length >= 2);
    assert.ok(cands[0].estimatedOrderCostInr > 0);
    assert.equal(cands.some((c: { recommended: boolean }) => c.recommended), true);

    // Overview inventory integration also surfaces supplierRecommendations
    const invOverview = await request(baseUrl).get('/api/inventory/overview');
    assert.equal(invOverview.status, 200);
    assert.ok(
      Array.isArray(invOverview.body.data.restockRecommendations[0].supplierRecommendations)
    );
  });

  it('Audit Integrity: enforces non-overlapping status buckets, On Hold order guard, rename sync, cancel & delete cleanup', async () => {
    // 1. Strict non-overlapping order count invariant across all suppliers
    const ov = await request(baseUrl).get('/api/suppliers/overview');
    assert.equal(ov.status, 200);
    for (const s of ov.body.data.scorecards) {
      const m = s.metrics;
      assert.equal(
        m.completedDeliveries +
          m.pendingDeliveries +
          m.delayedOrders +
          m.missingShipments +
          m.cancelledOrders,
        m.totalOrders,
        `Status bucket mismatch for ${s.supplierId}`
      );
    }

    // 2. Reject replenishment dispatch to On Hold supplier (SUP-IN-05 Eastern Paper Solutions)
    const holdOrderRes = await request(baseUrl)
      .post('/api/inventory/replenishments')
      .send({
        productId: 'INV-KOL-A4-09',
        supplierId: 'SUP-IN-05',
        orderedQuantity: 500,
      });
    assert.equal(holdOrderRes.status, 400);
    assert.equal(holdOrderRes.body.error.code, 'SUPPLIER_NOT_ACTIVE');

    // 3. Dispatch & cancel replenishment order -> Cancelled state + drops pending incoming
    const orderRes = await request(baseUrl)
      .post('/api/inventory/replenishments')
      .send({
        productId: 'INV-PUN-KR-03',
        supplierId: 'SUP-IN-99',
        orderedQuantity: 400,
      });
    assert.equal(orderRes.status, 201);
    const shipToCancel = orderRes.body.data.shipment.shipmentId;

    const cancelRes = await request(baseUrl)
      .patch(`/api/inventory/replenishments/${shipToCancel}/cancel`)
      .send({ reason: 'Audit test cancellation' });
    assert.equal(cancelRes.status, 200);

    const kaveriAfterCancel = await request(baseUrl).get('/api/suppliers/SUP-IN-99');
    assert.equal(kaveriAfterCancel.body.data.metrics.cancelledOrders, 1);

    // 4. Create a replenishment, edit its supplierName, verify ReplenishmentRecord sync, then DELETE without leaving orphan
    const orderRes2 = await request(baseUrl)
      .post('/api/inventory/replenishments')
      .send({
        productId: 'INV-PUN-KR-03',
        supplierId: 'SUP-IN-99',
        orderedQuantity: 250,
      });
    const shipToEdit = orderRes2.body.data.shipment.shipmentId;

    const patchShip = await request(baseUrl)
      .patch(`/api/shipments/${shipToEdit}`)
      .send({ supplierName: 'Deccan Paper Mills' });
    assert.equal(patchShip.status, 200);
    assert.equal(patchShip.body.data.supplierId, 'SUP-IN-02');

    const syncedRep = await ReplenishmentRecord.findOne({ shipmentId: shipToEdit }).lean();
    assert.equal(syncedRep?.supplierId, 'SUP-IN-02');

    const delShip = await request(baseUrl).delete(`/api/shipments/${shipToEdit}`);
    assert.equal(delShip.status, 200);
    const orphanRep = await ReplenishmentRecord.findOne({ shipmentId: shipToEdit }).lean();
    assert.equal(orphanRep, null);
  });

  it('TEST 13 & 15: persists supplier profiles across DB reconnection and keeps demo seed idempotent', async () => {
    const uri = mongoServer.getUri();
    await mongoose.disconnect();
    const restartedApp = createApp();
    await connectDatabase(uri);

    // Re-running seed must NOT duplicate suppliers and MUST preserve user-created SUP-IN-99
    const seedRun = await seedIndianDemoDataset();
    assert.equal(seedRun.insertedSuppliers, 0);

    const checkUserSupplier = await request(restartedApp).get('/api/suppliers/SUP-IN-99');
    assert.equal(checkUserSupplier.status, 200);
    assert.equal(checkUserSupplier.body.data.supplierName, 'Kaveri Packaging Associates');

    const totalSuppliers = await Supplier.countDocuments();
    assert.equal(totalSuppliers, 7);
  });
});
