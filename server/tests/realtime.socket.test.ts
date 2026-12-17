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
import { Shipment } from '../src/models/Shipment.js';
import { seedShipmentsData } from '../src/seed/seedShipments.js';
import {
  registerTrackingSocket,
  type ShipmentSocketPayload,
} from '../src/sockets/trackingSocket.js';
import { simulationService } from '../src/services/simulationService.js';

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

describe('CHAIN SIGHT Real-Time Socket.IO & Simulator', () => {
  const app = createApp();
  let httpServer: http.Server;
  let io: SocketIOServer;
  let mongoServer: MongoMemoryServer;
  let baseUrl = '';
  let clientA: Socket;
  let clientB: Socket;

  before(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    process.env.MONGODB_URI = uri;
    await connectDatabase(uri);

    await Shipment.deleteMany({});
    await Shipment.insertMany(seedShipmentsData);

    httpServer = http.createServer(app);
    io = new SocketIOServer(httpServer, { cors: { origin: '*' } });
    app.set('io', io);
    registerTrackingSocket(io);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 5055;
    baseUrl = `http://127.0.0.1:${port}`;

    clientA = ioClient(baseUrl, { transports: ['websocket'] });
    clientB = ioClient(baseUrl, { transports: ['websocket'] });

    await Promise.all([
      new Promise<void>((resolve) => clientA.on('connect', () => resolve())),
      new Promise<void>((resolve) => clientB.on('connect', () => resolve())),
    ]);
  });

  after(async () => {
    simulationService.stop(io);
    clientA?.disconnect();
    clientB?.disconnect();
    io?.close();
    httpServer?.close();
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  it('broadcasts shipment:created, shipment:delayed, shipment:missing, and shipment:locationUpdated to two clients', async () => {
    // 1. Create event across both clients
    const createdPromiseA = waitForEvent<ShipmentSocketPayload>(clientA, 'shipment:created');
    const createdPromiseB = waitForEvent<ShipmentSocketPayload>(clientB, 'shipment:created');

    const createRes = await request(baseUrl)
      .post('/api/shipments')
      .send({
        shipmentId: 'DM-SHP-8801',
        productName: '20 lb Socket Test Bond',
        productCategory: 'Copy Paper',
        quantity: 900,
        origin: 'Scranton, PA — Central Distribution Hub',
        destination: 'New York, NY — Midtown Corporate',
        originCoordinates: { lat: 41.4089, lng: -75.6624 },
        destinationCoordinates: { lat: 40.7549, lng: -73.984 },
        supplierName: 'Hammermill Paper Co.',
        dispatchDate: new Date().toISOString(),
        estimatedDelivery: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
        status: 'In Transit',
        priority: 'High',
        delayRisk: 'Low',
      });
    assert.equal(createRes.status, 201);

    const [evCreateA, evCreateB] = await Promise.all([createdPromiseA, createdPromiseB]);
    assert.equal(evCreateA.eventId, evCreateB.eventId);
    assert.equal((evCreateA.shipment as { shipmentId: string }).shipmentId, 'DM-SHP-8801');

    // 2. Location update event
    const locPromiseA = waitForEvent<ShipmentSocketPayload>(clientA, 'shipment:locationUpdated');
    const locPromiseB = waitForEvent<ShipmentSocketPayload>(clientB, 'shipment:locationUpdated');

    const locRes = await request(baseUrl)
      .patch('/api/shipments/DM-SHP-8801/location')
      .send({
        location: 'Stroudsburg, PA — I-80 East',
        currentCoordinates: { lat: 41.0534, lng: -75.1946 },
        notes: 'Passed I-80 milepost.',
      });
    assert.equal(locRes.status, 200);

    const [evLocA, evLocB] = await Promise.all([locPromiseA, locPromiseB]);
    assert.equal(evLocA.eventId, evLocB.eventId);

    // 3. Delayed status emits shipment:statusChanged and shipment:delayed
    const delayPromiseA = waitForEvent<ShipmentSocketPayload>(clientA, 'shipment:delayed');
    const statusPromiseB = waitForEvent<ShipmentSocketPayload>(clientB, 'shipment:statusChanged');

    const delayRes = await request(baseUrl)
      .patch('/api/shipments/DM-SHP-8801/status')
      .send({ status: 'Delayed', location: 'Delaware Water Gap', notes: 'Bridge work' });
    assert.equal(delayRes.status, 200);

    const [evDelayA, evStatusB] = await Promise.all([delayPromiseA, statusPromiseB]);
    assert.equal(evDelayA.newStatus, 'Delayed');
    assert.equal(evStatusB.newStatus, 'Delayed');

    // 4. Missing status emits shipment:missing
    const missingPromiseA = waitForEvent<ShipmentSocketPayload>(clientA, 'shipment:missing');
    const missingPromiseB = waitForEvent<ShipmentSocketPayload>(clientB, 'shipment:missing');

    const missingRes = await request(baseUrl)
      .patch('/api/shipments/DM-SHP-8801/status')
      .send({ status: 'Missing', location: 'Unknown', notes: 'Transponder lost' });
    assert.equal(missingRes.status, 200);

    const [evMissingA, evMissingB] = await Promise.all([missingPromiseA, missingPromiseB]);
    assert.equal(evMissingA.eventId, evMissingB.eventId);
  });

  it('POST /api/simulation/start persists steps to MongoDB and broadcasts via Socket.IO', async () => {
    const simLocPromiseA = waitForEvent<ShipmentSocketPayload>(
      clientA,
      'shipment:locationUpdated',
      5000
    );
    const simLocPromiseB = waitForEvent<ShipmentSocketPayload>(
      clientB,
      'shipment:locationUpdated',
      5000
    );

    const startRes = await request(baseUrl)
      .post('/api/simulation/start')
      .send({ shipmentId: 'DM-IN-1011' });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.body.data.running, true);
    assert.equal(startRes.body.data.shipmentId, 'DM-IN-1011');

    const [evA, evB] = await Promise.all([simLocPromiseA, simLocPromiseB]);
    assert.equal(evA.source, 'simulator');
    assert.equal(evA.eventId, evB.eventId);

    const persisted = await Shipment.findOne({ shipmentId: 'DM-IN-1011' }).lean();
    assert.ok(persisted);
    assert.ok(persisted.trackingHistory.length >= 4);

    const stopRes = await request(baseUrl).post('/api/simulation/stop');
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.body.data.running, false);
  });
});
