import type { Server as SocketIOServer } from 'socket.io';
import { Shipment, type IShipment, type ShipmentStatus } from '../models/Shipment.js';
import { AppError } from '../middleware/validate.js';
import {
  emitShipmentEvent,
  emitSimulationState,
  emitStatusLifecycleEvents,
  emitSupplierEvent,
  setSimulationStateProvider,
  type SimulationStateSnapshot,
} from '../sockets/trackingSocket.js';
import { syncInventoryForShipment } from './inventorySyncService.js';
import { inventoryMonitorService } from './inventoryMonitorService.js';

interface SimStep {
  kind: 'location' | 'delay' | 'resume' | 'deliver';
  progressFraction: number;
  label: string;
  notes: string;
  etaShiftMinutes?: number;
}

const SIMULATION_STEPS: SimStep[] = [
  {
    kind: 'location',
    progressFraction: 0.45,
    label: 'National Highway Toll Plaza — Telemetry Checkpoint',
    notes: 'Location updated along Indian corridor (DEMO GPS DATA).',
  },
  {
    kind: 'delay',
    progressFraction: 0.62,
    label: 'State Border Checkpost — Highway Hold',
    notes: 'Shipment delayed at checkpost (+25 min IST ETA shift).',
    etaShiftMinutes: 25,
  },
  {
    kind: 'resume',
    progressFraction: 0.84,
    label: 'Expressway Bypass Cleared — Resuming Corridor',
    notes: 'Shipment back in transit; revised IST ETA confirmed.',
    etaShiftMinutes: -10,
  },
  {
    kind: 'deliver',
    progressFraction: 1,
    label: 'Destination City Receiving Bay',
    notes: 'Shipment delivered and e-POD signed.',
  },
];

class SimulationService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private activeShipmentId: string | null = null;
  private stepIndex = 0;
  private lastEventAt: string | null = null;
  private lastAction: string | null = null;
  private stepInFlight = false;

  constructor() {
    setSimulationStateProvider(() => this.getStatus());
  }

  public getStatus(): SimulationStateSnapshot {
    return {
      running: this.running,
      shipmentId: this.activeShipmentId,
      stepIndex: this.stepIndex,
      totalSteps: SIMULATION_STEPS.length,
      lastEventAt: this.lastEventAt,
      lastAction: this.lastAction,
    };
  }

  public async start(
    io: SocketIOServer | undefined,
    preferredShipmentId?: string
  ): Promise<SimulationStateSnapshot> {
    if (this.running) {
      return this.getStatus();
    }

    const shipment = await this.selectTargetShipment(preferredShipmentId);
    if (!shipment) {
      throw new AppError(
        404,
        'NO_ELIGIBLE_SHIPMENT',
        'No eligible Processing, Dispatched, or In Transit shipment found in MongoDB to simulate.'
      );
    }

    // Ensure shipment starts in "In Transit" if it was Processing or Dispatched, persisting to DB first
    if (shipment.status === 'Processing' || shipment.status === 'Dispatched') {
      const prevStatus = shipment.status;
      if (shipment.status === 'Processing') {
        shipment.status = 'Dispatched';
        shipment.trackingHistory.push({
          status: 'Dispatched',
          location: shipment.origin,
          coordinates: shipment.currentCoordinates,
          timestamp: new Date(),
          notes: 'Shipment dispatched by live simulator.',
        });
        await shipment.save();
        emitStatusLifecycleEvents(io, shipment.toObject(), prevStatus, 'Dispatched', 'simulator');
      }

      const midStatus = shipment.status;
      shipment.status = 'In Transit';
      shipment.trackingHistory.push({
        status: 'In Transit',
        location: `${shipment.origin} — Outbound Corridor`,
        coordinates: shipment.currentCoordinates,
        timestamp: new Date(),
        notes: 'Shipment in transit — telemetry stream active.',
      });
      await shipment.save();
      emitStatusLifecycleEvents(io, shipment.toObject(), midStatus, 'In Transit', 'simulator');
    }

    this.running = true;
    this.activeShipmentId = shipment.shipmentId;
    this.stepIndex = 0;
    this.lastEventAt = new Date().toISOString();
    this.lastAction = `Started live simulation on ${shipment.shipmentId}`;

    emitSimulationState(io, this.getStatus());

    // Execute first step quickly (600ms) and subsequent steps every 2.5s
    setTimeout(() => {
      if (this.running) {
        void this.executeNextStep(io);
      }
    }, 600);

    this.timer = setInterval(() => {
      void this.executeNextStep(io);
    }, 2500);

    return this.getStatus();
  }

  public stop(io: SocketIOServer | undefined, reason = 'Simulation stopped by user'): SimulationStateSnapshot {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
    this.lastAction = reason;
    this.lastEventAt = new Date().toISOString();

    const snapshot = this.getStatus();
    emitSimulationState(io, snapshot);
    return snapshot;
  }

  private async selectTargetShipment(preferredId?: string): Promise<IShipment | null> {
    if (preferredId) {
      const exact = await Shipment.findOne({
        shipmentId: preferredId.toUpperCase(),
        status: { $in: ['Processing', 'Dispatched', 'In Transit'] },
      });
      if (exact) return exact;
    }

    const inTransit = await Shipment.findOne({ status: 'In Transit' }).sort({ updatedAt: -1 });
    if (inTransit) return inTransit;

    const dispatched = await Shipment.findOne({ status: 'Dispatched' }).sort({ updatedAt: -1 });
    if (dispatched) return dispatched;

    return Shipment.findOne({ status: 'Processing' }).sort({ updatedAt: -1 });
  }

  private interpolateCoordinates(shipment: IShipment, fraction: number) {
    const lat = Number(
      (
        shipment.originCoordinates.lat +
        (shipment.destinationCoordinates.lat - shipment.originCoordinates.lat) * fraction
      ).toFixed(4)
    );
    const lng = Number(
      (
        shipment.originCoordinates.lng +
        (shipment.destinationCoordinates.lng - shipment.originCoordinates.lng) * fraction
      ).toFixed(4)
    );
    return { lat, lng };
  }

  private async executeNextStep(io: SocketIOServer | undefined): Promise<void> {
    if (!this.running || !this.activeShipmentId || this.stepInFlight) return;
    if (this.stepIndex >= SIMULATION_STEPS.length) {
      this.stop(io, `Completed live simulation for ${this.activeShipmentId}`);
      return;
    }

    this.stepInFlight = true;
    try {
      const shipment = await Shipment.findOne({ shipmentId: this.activeShipmentId });
      if (!shipment) {
        this.stop(io, `Simulation stopped: shipment ${this.activeShipmentId} no longer exists.`);
        return;
      }

      if (shipment.status === 'Delivered') {
        this.stop(io, `Simulation completed: ${shipment.shipmentId} already Delivered.`);
        return;
      }

      const step = SIMULATION_STEPS[this.stepIndex];
      const nextCoords = this.interpolateCoordinates(shipment, step.progressFraction);
      const prevStatus: ShipmentStatus = shipment.status;

      shipment.currentCoordinates = nextCoords;
      shipment.isSimulatedGps = true;
      if (shipment.currentLocation) {
        shipment.currentLocation.lat = nextCoords.lat;
        shipment.currentLocation.lng = nextCoords.lng;
        if (step.kind === 'deliver' && shipment.destinationLocation) {
          shipment.currentLocation = { ...shipment.destinationLocation };
        } else {
          shipment.currentLocation.city = step.label.split('—')[0].trim();
        }
      }

      if (step.etaShiftMinutes) {
        shipment.estimatedDelivery = new Date(
          new Date(shipment.estimatedDelivery).getTime() + step.etaShiftMinutes * 60000
        );
      }

      if (step.kind === 'location') {
        // Location checkpoint keeps status In Transit and persists trackingHistory in MongoDB
        shipment.trackingHistory.push({
          status: shipment.status,
          location: step.label,
          coordinates: nextCoords,
          timestamp: new Date(),
          notes: step.notes,
        });
        await shipment.save();

        const savedObj = shipment.toObject();
        emitShipmentEvent(io, 'shipment:locationUpdated', savedObj, { source: 'simulator' });
        emitShipmentEvent(io, 'shipment:updated', savedObj, { source: 'simulator' });
      } else if (step.kind === 'delay') {
        shipment.status = 'Delayed';
        shipment.delayRisk = 'High';
        shipment.trackingHistory.push({
          status: 'Delayed',
          location: step.label,
          coordinates: nextCoords,
          timestamp: new Date(),
          notes: step.notes,
        });
        await shipment.save();

        const savedObj = shipment.toObject();
        emitShipmentEvent(io, 'shipment:locationUpdated', savedObj, { source: 'simulator' });
        emitStatusLifecycleEvents(io, savedObj, prevStatus, 'Delayed', 'simulator');
      } else if (step.kind === 'resume') {
        shipment.status = 'In Transit';
        shipment.delayRisk = 'Medium';
        shipment.trackingHistory.push({
          status: 'In Transit',
          location: step.label,
          coordinates: nextCoords,
          timestamp: new Date(),
          notes: step.notes,
        });
        await shipment.save();

        const savedObj = shipment.toObject();
        emitShipmentEvent(io, 'shipment:locationUpdated', savedObj, { source: 'simulator' });
        emitStatusLifecycleEvents(io, savedObj, prevStatus, 'In Transit', 'simulator');
      } else if (step.kind === 'deliver') {
        shipment.status = 'Delivered';
        shipment.delayRisk = 'Low';
        shipment.actualDelivery = new Date();
        shipment.currentCoordinates = shipment.destinationCoordinates;
        shipment.trackingHistory.push({
          status: 'Delivered',
          location: shipment.destination,
          coordinates: shipment.destinationCoordinates,
          timestamp: new Date(),
          notes: step.notes,
        });
        await shipment.save();

        const savedObj = shipment.toObject();
        emitShipmentEvent(io, 'shipment:locationUpdated', savedObj, { source: 'simulator' });
        emitStatusLifecycleEvents(io, savedObj, prevStatus, 'Delivered', 'simulator');
      }

      if (shipment.targetInventoryProductId) {
        await syncInventoryForShipment(shipment, io, 'simulator');
        await inventoryMonitorService.runSweep('event_sync', io).catch(() => undefined);
      } else if (step.kind !== 'location') {
        emitSupplierEvent(io, {
          supplierId: shipment.supplierId ?? null,
          supplierName: shipment.supplierName,
          reason: `Simulated ${shipment.shipmentId} -> ${shipment.status}`,
          source: 'simulator',
        });
      }

      this.stepIndex += 1;
      this.lastEventAt = new Date().toISOString();
      this.lastAction = `${shipment.shipmentId}: ${step.notes}`;
      emitSimulationState(io, this.getStatus());

      if (this.stepIndex >= SIMULATION_STEPS.length) {
        this.stop(io, `Completed live simulation for ${shipment.shipmentId}`);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Simulation step failed';
      this.stop(io, `Simulation halted: ${msg}`);
    } finally {
      this.stepInFlight = false;
    }
  }
}

export const simulationService = new SimulationService();
