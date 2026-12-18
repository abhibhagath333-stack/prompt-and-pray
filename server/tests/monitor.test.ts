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
import { InventoryAlert } from '../src/models/InventoryAlert.js';
import { InventoryItem } from '../src/models/InventoryItem.js';
import { MonitorPolicy } from '../src/models/MonitorPolicy.js';
import { ReplenishmentRecord } from '../src/models/ReplenishmentRecord.js';
import { Shipment } from '../src/models/Shipment.js';
import { Supplier } from '../src/models/Supplier.js';
import { seedIndianDemoDataset } from '../src/seed/runSeed.js';
import {
  inventoryMonitorService,
  releaseMonitorLease,
  tryAcquireMonitorLease,
} from '../src/services/inventoryMonitorService.js';
import {
  registerTrackingSocket,
  type MonitorSocketPayload,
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

describe('CHAIN SIGHT Stage 4.1 — Automated Inventory Monitoring & Alert Lifecycle', () => {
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
      InventoryAlert.deleteMany({}),
      MonitorPolicy.deleteMany({}),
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
    const port = typeof addr === 'object' && addr ? addr.port : 5088;
    baseUrl = `http://127.0.0.1:${port}`;

    socketClient = ioClient(baseUrl, { transports: ['websocket'] });
    await new Promise<void>((resolve) => socketClient.on('connect', () => resolve()));
  });

  after(async () => {
    await inventoryMonitorService.stop();
    socketClient?.disconnect();
    io?.close();
    httpServer?.close();
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  it('enforces autoDispatchReplenishment=false by default and rejects policy attempts to bypass manual confirmation', async () => {
    const statusRes = await request(baseUrl).get('/api/automation/inventory/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.body.data.policy.autoDispatchReplenishment, false);
    assert.equal(statusRes.body.data.policy.recoveryBufferPct, 15);

    const badPolicy = await request(baseUrl)
      .patch('/api/automation/inventory/policy')
      .send({ autoDispatchReplenishment: true });
    assert.equal(badPolicy.status, 400);
  });

  it('runs idempotent monitor scan creating unique alerts + Draft proposals without duplicate alerts or auto-shipments', async () => {
    const shipmentsBefore = await Shipment.countDocuments();
    const monEvPromise = waitForEvent<MonitorSocketPayload>(
      socketClient,
      'inventory:monitorUpdated'
    );

    const scan1 = await request(baseUrl).post('/api/automation/inventory/scan');
    assert.equal(scan1.status, 200);
    assert.ok(scan1.body.data.run.itemsScanned >= 12);
    assert.ok(scan1.body.data.run.alertsCreated >= 6);
    assert.ok(scan1.body.data.run.proposalsDrafted >= 1);

    const ev = await monEvPromise;
    assert.equal(ev.eventType, 'inventory:monitorUpdated');

    // Auto-dispatch MUST be disabled: no new Shipment created automatically by scan
    const shipmentsAfterScan1 = await Shipment.countDocuments();
    assert.equal(shipmentsAfterScan1, shipmentsBefore);

    const alertCountAfter1 = await InventoryAlert.countDocuments();

    // Repeat scan MUST NOT create duplicate alerts or duplicate proposals
    const scan2 = await request(baseUrl).post('/api/automation/inventory/scan');
    assert.equal(scan2.status, 200);
    assert.equal(scan2.body.data.run.alertsCreated, 0);
    assert.equal(scan2.body.data.run.proposalsDrafted, 0);
    assert.equal(await InventoryAlert.countDocuments(), alertCountAfter1);
  });

  it('prevents concurrent duplicate ticks via MongoDB distributed lease lock', async () => {
    const wonA = await tryAcquireMonitorLease('instance-A', 30000);
    assert.equal(wonA, true);

    // Competing second backend instance MUST NOT acquire lease while A holds valid lease
    const wonBWhileHeld = await tryAcquireMonitorLease('instance-B', 30000);
    assert.equal(wonBWhileHeld, false);

    // After A releases lease, B acquires cleanly
    await releaseMonitorLease('instance-A');
    const wonBAfterRelease = await tryAcquireMonitorLease('instance-B', 30000);
    assert.equal(wonBAfterRelease, true);
    await releaseMonitorLease('instance-B');
  });

  it('confirms Draft replenishment proposal manually once and blocks duplicate dispatch (409)', async () => {
    // Pick an active alert with a Draft proposal (e.g. INV-NAG-A3-10 Stockout Predicted)
    const alertRes = await request(baseUrl).get('/api/automation/inventory/alerts?status=Active');
    assert.equal(alertRes.status, 200);
    const withDraft = alertRes.body.data.find(
      (a: { replenishmentProposal?: { proposalStatus?: string } }) =>
        a.replenishmentProposal?.proposalStatus === 'Draft'
    );
    assert.ok(withDraft, 'Expected at least one alert with a Draft replenishment proposal');

    const confirmRes = await request(baseUrl)
      .post(`/api/automation/inventory/alerts/${withDraft.alertId}/confirm-proposal`)
      .send({ confirmedBy: 'Audit Reviewer' });
    assert.equal(confirmRes.status, 201);
    assert.equal(confirmRes.body.data.alert.replenishmentProposal.proposalStatus, 'Confirmed');
    assert.ok(confirmRes.body.data.shipment.shipmentId);
    assert.equal(confirmRes.body.data.alert.status, 'Acknowledged');

    // Duplicate confirmation MUST fail with 409 PROPOSAL_ALREADY_CONFIRMED
    const dupConfirm = await request(baseUrl)
      .post(`/api/automation/inventory/alerts/${withDraft.alertId}/confirm-proposal`)
      .send({ confirmedBy: 'Retry Bot' });
    assert.equal(dupConfirm.status, 409);
    assert.equal(dupConfirm.body.error.code, 'PROPOSAL_ALREADY_CONFIRMED');
  });

  it('enforces distinct Acknowledge vs Resolve vs Reopen lifecycle and hysteresis recovery buffer', async () => {
    // Create a clean SKU just below ROP to test hysteresis recovery
    await request(baseUrl)
      .post('/api/inventory')
      .send({
        productId: 'INV-HYST-01',
        productName: 'Hysteresis Test Paper',
        sku: 'DM-HYST-01',
        productCategory: 'A4 Copier Paper',
        quantityUnit: 'Reams',
        warehouse: 'Pune Chakan Industrial Hub',
        city: 'Pune',
        state: 'Maharashtra',
        pinCode: '411001',
        currentStock: 95,
        reservedStock: 0,
        minimumThreshold: 120,
        safetyStock: 50,
        averageDailyDemand: 10,
        supplierName: 'Deccan Paper Mills',
        supplierLeadTimeDays: 5, // leadTimeDemand = 50, ROP = 100 -> recovery target = 120 * 1.15 = 138
        packSize: 10,
        unitCostInr: 238,
      });

    await request(baseUrl).post('/api/automation/inventory/scan');
    const list1 = await request(baseUrl).get('/api/automation/inventory/alerts?status=Active');
    const hystAlert = list1.body.data.find(
      (a: { productId: string }) => a.productId === 'INV-HYST-01'
    );
    assert.ok(hystAlert);
    assert.equal(hystAlert.status, 'Active');

    // Acknowledge does NOT resolve the alert
    const ackRes = await request(baseUrl)
      .patch(`/api/automation/inventory/alerts/${hystAlert.alertId}/acknowledge`)
      .send({ acknowledgedBy: 'Lead Ops', note: 'Monitoring restock window' });
    assert.equal(ackRes.status, 200);
    assert.equal(ackRes.body.data.status, 'Acknowledged');

    // Restock slightly past minThreshold (from 95 to 125 < recovery target 138): must remain Acknowledged (no flapping!)
    await request(baseUrl)
      .post('/api/inventory/INV-HYST-01/adjust')
      .send({ adjustmentType: 'restock_manual', quantity: 30 });
    await request(baseUrl).post('/api/automation/inventory/scan');
    const midRes = await request(baseUrl).get('/api/automation/inventory/alerts?status=Acknowledged');
    const stillAck = midRes.body.data.find(
      (a: { alertId: string }) => a.alertId === hystAlert.alertId
    );
    assert.ok(stillAck);
    assert.equal(stillAck.status, 'Acknowledged');

    // Manual resolve respects cooldown on immediate re-scan unless worsened >10% or escalated
    const manRes = await request(baseUrl)
      .patch(`/api/automation/inventory/alerts/${hystAlert.alertId}/resolve`)
      .send({ resolvedBy: 'Lead Ops', resolutionNote: 'Override approved' });
    assert.equal(manRes.status, 200);
    assert.equal(manRes.body.data.status, 'Resolved');
    assert.equal(manRes.body.data.resolutionType, 'manual');

    await request(baseUrl).post('/api/automation/inventory/scan');
    const afterCooldownCheck = await InventoryAlert.findOne({ alertId: hystAlert.alertId }).lean();
    assert.equal(afterCooldownCheck?.status, 'Resolved');

    // Reopen brings Resolved -> Active
    const reopenRes = await request(baseUrl)
      .patch(`/api/automation/inventory/alerts/${hystAlert.alertId}/reopen`);
    assert.equal(reopenRes.status, 200);
    assert.equal(reopenRes.body.data.status, 'Active');

    // Now restock past hysteresis recovery buffer (125 -> 165 >= 138 * 1.4 = Healthy above buffer) -> Auto-resolves!
    await request(baseUrl)
      .post('/api/inventory/INV-HYST-01/adjust')
      .send({ adjustmentType: 'restock_manual', quantity: 60 });
    const autoCheck = await InventoryAlert.findOne({ alertId: hystAlert.alertId }).lean();
    assert.equal(autoCheck?.status, 'Resolved');
    assert.equal(autoCheck?.resolutionType, 'auto_recovered');
  });
});
