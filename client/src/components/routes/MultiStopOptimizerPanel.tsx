import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  IndianRupee,
  Layers,
  MapPin,
  Navigation,
  Plus,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Truck,
} from 'lucide-react';
import {
  ApiError,
  fetchRouteVehiclesCatalog,
  fetchSavedRoutePlans,
  optimizeMultiStopRoute,
  saveRoutePlan,
} from '@/lib/api';
import { HUB_PRESETS } from '@/lib/hubs';
import { formatDateTime, formatInr, formatNumber } from '@/lib/utils';
import { useToast } from '@/context/ToastContext';
import type { Shipment } from '@/types/shipment';
import type {
  DemoVehicleProfile,
  MultiStopOptimizationResponse,
  RouteVehiclesCatalogResponse,
  SavedRoutePlanRecord,
} from '@/types/route';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner } from '@/components/shared/StatePanels';
import { ShipmentMap, type MultiStopMapOverlay } from '@/components/tracking/ShipmentMap';

interface QueuedStopDraft {
  uid: string;
  kind: 'hub' | 'shipment';
  cityKey?: string;
  shipmentId?: string;
  shipmentStatus?: string;
  label: string;
  estimatedWeightKg: number;
}

const DEMO_UNIT_WEIGHTS: Record<string, number> = {
  Boxes: 12.5,
  Reams: 2.5,
  Kilograms: 1,
  Tonnes: 1000,
};

function toCityKey(city: string): string {
  const lower = city.trim().toLowerCase();
  return lower === 'new delhi' ? 'delhi' : lower;
}

function estimateShipmentKg(s: Shipment): number {
  const unitFactor = DEMO_UNIT_WEIGHTS[s.quantityUnit ?? 'Boxes'] ?? 12.5;
  return Number((Math.max(0, s.quantity) * unitFactor).toFixed(1));
}

function formatDurationHm(minutes: number | null): string {
  if (minutes === null) return 'Unavailable (Fallback)';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

export function MultiStopOptimizerPanel({ shipments }: { shipments: Shipment[] }) {
  const { toast: showToast } = useToast();

  const [catalog, setCatalog] = useState<RouteVehiclesCatalogResponse | null>(null);
  const [savedPlans, setSavedPlans] = useState<SavedRoutePlanRecord[]>([]);

  const [originKey, setOriginKey] = useState('bengaluru');
  const [vehicleKey, setVehicleKey] = useState('eicher_14ft');
  const [capacityOverride, setCapacityOverride] = useState('3500');
  const [freightRate, setFreightRate] = useState('42');
  const [returnToOrigin, setReturnToOrigin] = useState(false);

  const [hubToAdd, setHubToAdd] = useState('chennai');
  const [shipmentToAdd, setShipmentToAdd] = useState('');

  // Pre-seed 3 distant southern/western corridor stops in intentionally sub-optimal input order to show 2-opt savings immediately
  const [queuedStops, setQueuedStops] = useState<QueuedStopDraft[]>([
    { uid: 'hub-pune', kind: 'hub', cityKey: 'pune', label: 'Pune, Maharashtra', estimatedWeightKg: 650 },
    { uid: 'hub-chennai', kind: 'hub', cityKey: 'chennai', label: 'Chennai, Tamil Nadu', estimatedWeightKg: 800 },
    { uid: 'hub-hyderabad', kind: 'hub', cityKey: 'hyderabad', label: 'Hyderabad, Telangana', estimatedWeightKg: 700 },
  ]);

  const [result, setResult] = useState<MultiStopOptimizationResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  const eligibleShipments = useMemo(
    () => shipments.filter((s) => s.status !== 'Delivered' && s.status !== 'Missing'),
    [shipments]
  );

  const excludedCount = shipments.length - eligibleShipments.length;

  useEffect(() => {
    void fetchRouteVehiclesCatalog()
      .then((c) => {
        setCatalog(c);
        const def = c.vehicles.find((v) => v.key === 'eicher_14ft') || c.vehicles[0];
        if (def) {
          setVehicleKey(def.key);
          setCapacityOverride(String(def.maxCapacityKg));
        }
      })
      .catch(() => null);

    void fetchSavedRoutePlans(8)
      .then(setSavedPlans)
      .catch(() => setSavedPlans([]));
  }, []);

  const handleVehicleChange = (nextKey: string) => {
    setVehicleKey(nextKey);
    const match: DemoVehicleProfile | undefined = catalog?.vehicles.find((v) => v.key === nextKey);
    if (match) {
      setCapacityOverride(String(match.maxCapacityKg));
    }
  };

  const handleAddHubStop = () => {
    if (queuedStops.length >= 12) return;
    const hub = HUB_PRESETS.find((h) => toCityKey(h.city) === hubToAdd);
    if (!hub) return;
    const key = toCityKey(hub.city);
    if (key === originKey) {
      showToast({
        title: 'Origin selected',
        description: 'Pick a destination hub different from the origin depot.',
        variant: 'info',
      });
      return;
    }
    if (queuedStops.some((s) => s.kind === 'hub' && s.cityKey === key)) {
      showToast({
        title: 'Hub already queued',
        description: `${hub.city} is already in your stop list.`,
        variant: 'info',
      });
      return;
    }
    setQueuedStops((prev) => [
      ...prev,
      {
        uid: `hub-${key}-${Date.now()}`,
        kind: 'hub',
        cityKey: key,
        label: `${hub.city}, ${hub.state}`,
        estimatedWeightKg: catalog?.defaultManualHubStopWeightKg ?? 500,
      },
    ]);
  };

  const handleAddShipmentStop = () => {
    if (queuedStops.length >= 12 || !shipmentToAdd) return;
    const s = eligibleShipments.find((item) => item.shipmentId === shipmentToAdd);
    if (!s) return;
    if (queuedStops.some((q) => q.kind === 'shipment' && q.shipmentId === s.shipmentId)) {
      showToast({
        title: 'Shipment already queued',
        description: `${s.shipmentId} is already in your stop list.`,
        variant: 'info',
      });
      return;
    }
    const kg = estimateShipmentKg(s);
    const locNote =
      s.status === 'In Transit'
        ? `${s.shipmentId} (In-Transit GPS: ${s.currentLocation?.city || 'En-Route'})`
        : `${s.shipmentId} (${s.destination})`;
    setQueuedStops((prev) => [
      ...prev,
      {
        uid: `ship-${s.shipmentId}`,
        kind: 'shipment',
        shipmentId: s.shipmentId,
        shipmentStatus: s.status,
        label: locNote,
        estimatedWeightKg: kg,
      },
    ]);
    setShipmentToAdd('');
  };

  const handleOptimize = useCallback(async () => {
    if (queuedStops.length < 2) {
      setError({
        message: 'Select at least 2 destination stops for multi-stop sequencing.',
        code: 'INVALID_STOP_COUNT',
      });
      return;
    }

    setLoading(true);
    setError(null);
    const parsedRate = Math.max(1, Number(freightRate) || 42);
    const parsedCap = Math.max(100, Number(capacityOverride) || 3500);

    try {
      const data = await optimizeMultiStopRoute({
        originCityKey: originKey,
        stops: queuedStops.map((q) =>
          q.kind === 'shipment'
            ? { shipmentId: q.shipmentId, estimatedWeightKg: q.estimatedWeightKg }
            : { cityKey: q.cityKey, estimatedWeightKg: q.estimatedWeightKg }
        ),
        vehicleKey,
        vehicleCapacityKg: parsedCap,
        returnToOrigin,
        freightRateInrPerKm: parsedRate,
      });
      setResult(data);
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ message: err.message, code: err.code });
      } else {
        setError({ message: 'Unable to optimize multi-stop sequence.' });
      }
    } finally {
      setLoading(false);
    }
  }, [queuedStops, freightRate, capacityOverride, originKey, vehicleKey, returnToOrigin]);

  useEffect(() => {
    void handleOptimize();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConfirmPlan = async () => {
    if (!result) return;
    setConfirming(true);
    try {
      const saved = await saveRoutePlan(result, 'Confirmed', 'Logistics Coordinator');
      setSavedPlans((prev) => [saved, ...prev.slice(0, 9)]);
      showToast({
        title: `Route Plan ${saved.planId} Confirmed`,
        description:
          'Plan saved to MongoDB for review. Shipments were NOT dispatched automatically.',
        variant: 'success',
      });
    } catch (err) {
      showToast({
        title: 'Save Failed',
        description: err instanceof ApiError ? err.message : 'Unable to save route plan.',
        variant: 'error',
      });
    } finally {
      setConfirming(false);
    }
  };

  const mapOverlay: MultiStopMapOverlay | null = useMemo(() => {
    if (!result) return null;
    return {
      origin: result.origin,
      orderedStops: result.orderedStops,
      routingSource: result.routingSource,
      geometry: result.geometry,
      returnToOrigin: result.returnToOrigin,
    };
  }, [result]);

  const draftTotalKg = useMemo(
    () => Number(queuedStops.reduce((sum, s) => sum + Math.max(0, s.estimatedWeightKg), 0).toFixed(1)),
    [queuedStops]
  );

  return (
    <div className="space-y-6">
      {/* Multi-Stop Planner & Vehicle Capacity Setup */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-md bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-indigo-700">
              CHECKPOINT 4 · STAGE 4.2B
            </span>
            <span className="text-xs font-medium text-muted-foreground">
              Multi-Destination Sequencing (Nearest Neighbor + 2-Opt on OSRM Road Matrix)
            </span>
          </div>
          <CardTitle className="mt-1.5 flex items-center gap-2 text-base">
            <Layers className="h-4 w-4 text-primary" />
            Multi-Stop Delivery Planner &amp; Capacity Validator
          </CardTitle>
          <CardDescription>
            Select an origin warehouse and 2–12 delivery stops. In-Transit shipments use their current GPS checkpoint; Delivered and Missing shipments ({excludedCount}) are excluded from dispatch plans.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700" htmlFor="multi-origin">
                Origin Warehouse / Hub
              </label>
              <select
                id="multi-origin"
                value={originKey}
                onChange={(e) => setOriginKey(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-xs font-medium"
              >
                {HUB_PRESETS.map((h) => (
                  <option key={toCityKey(h.city)} value={toCityKey(h.city)}>
                    {h.city}, {h.state}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1 lg:col-span-2">
              <label className="text-xs font-medium text-slate-700" htmlFor="multi-vehicle">
                Vehicle Capacity Profile (Demo Payload)
              </label>
              <select
                id="multi-vehicle"
                value={vehicleKey}
                onChange={(e) => handleVehicleChange(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-xs font-medium"
              >
                {(catalog?.vehicles || [
                  { key: 'tata_ace', label: 'Tata Ace Mini Truck', maxCapacityKg: 1200 },
                  { key: 'eicher_14ft', label: 'Eicher 14ft Light Commercial', maxCapacityKg: 3500 },
                  { key: 'ashok_19ft', label: 'Ashok Leyland 19ft Medium Duty', maxCapacityKg: 7000 },
                  { key: 'bharatbenz_heavy', label: 'BharatBenz 10-Wheeler Heavy', maxCapacityKg: 15000 },
                ]).map((v) => (
                  <option key={v.key} value={v.key}>
                    {v.label} ({formatNumber(v.maxCapacityKg)} kg demo cap)
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700" htmlFor="multi-cap-kg">
                Max Payload (kg)
              </label>
              <Input
                id="multi-cap-kg"
                type="number"
                min={100}
                max={100000}
                value={capacityOverride}
                onChange={(e) => setCapacityOverride(e.target.value)}
                className="h-9 font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700" htmlFor="multi-rate-inr">
                Freight Rate (₹ / km)
              </label>
              <Input
                id="multi-rate-inr"
                type="number"
                min={1}
                max={500}
                value={freightRate}
                onChange={(e) => setFreightRate(e.target.value)}
                className="h-9 font-mono text-xs"
              />
            </div>
          </div>

          {/* Add Stops Controls */}
          <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-slate-50/70 p-3 md:grid-cols-2">
            <div className="flex items-end gap-2">
              <div className="flex-1 space-y-1">
                <label className="text-xs font-medium text-slate-700" htmlFor="add-hub-stop">
                  Add City Hub Destination
                </label>
                <select
                  id="add-hub-stop"
                  value={hubToAdd}
                  onChange={(e) => setHubToAdd(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-xs"
                >
                  {HUB_PRESETS.map((h) => (
                    <option key={toCityKey(h.city)} value={toCityKey(h.city)}>
                      {h.city}, {h.state}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9"
                disabled={queuedStops.length >= 12}
                onClick={handleAddHubStop}
              >
                <Plus className="h-3.5 w-3.5" /> Add Hub
              </Button>
            </div>

            <div className="flex items-end gap-2">
              <div className="flex-1 space-y-1">
                <label className="text-xs font-medium text-slate-700" htmlFor="add-shipment-stop">
                  Add Active Shipment ({eligibleShipments.length} eligible)
                </label>
                <select
                  id="add-shipment-stop"
                  value={shipmentToAdd}
                  onChange={(e) => setShipmentToAdd(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-xs"
                >
                  <option value="">Select active shipment...</option>
                  {eligibleShipments.map((s) => (
                    <option key={s.shipmentId} value={s.shipmentId}>
                      {s.shipmentId} [{s.status}] &rarr; {s.destination.split(',')[0]} (~
                      {estimateShipmentKg(s)} kg est.)
                    </option>
                  ))}
                </select>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9"
                disabled={!shipmentToAdd || queuedStops.length >= 12}
                onClick={handleAddShipmentStop}
              >
                <Plus className="h-3.5 w-3.5" /> Add Stop
              </Button>
            </div>
          </div>

          {/* Queued Stops Chips */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-700">
                Selected Stops ({queuedStops.length}/12) &bull; Estimated Load:{' '}
                <span className="font-mono">{formatNumber(draftTotalKg)} kg</span>
              </span>
              <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={returnToOrigin}
                  onChange={(e) => setReturnToOrigin(e.target.checked)}
                />
                Return vehicle to origin warehouse after final stop
              </label>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {queuedStops.map((stop, idx) => (
                <div
                  key={stop.uid}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border bg-white px-2.5 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">
                      {idx + 1}. {stop.label}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {stop.kind === 'shipment' ? `Shipment (${stop.shipmentStatus})` : 'Hub Stop'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Input
                      type="number"
                      min={0}
                      max={100000}
                      aria-label={`Estimated weight kg for ${stop.label}`}
                      value={stop.estimatedWeightKg}
                      onChange={(e) => {
                        const val = Math.max(0, Number(e.target.value) || 0);
                        setQueuedStops((prev) =>
                          prev.map((q) => (q.uid === stop.uid ? { ...q, estimatedWeightKg: val } : q))
                        );
                      }}
                      className="h-7 w-20 font-mono text-[11px] px-1.5"
                    />
                    <span className="text-[10px] text-muted-foreground">kg</span>
                    <button
                      type="button"
                      onClick={() =>
                        setQueuedStops((prev) => prev.filter((q) => q.uid !== stop.uid))
                      }
                      className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      title="Remove stop"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-[11px] text-amber-800 flex items-center gap-1">
                <Scale className="h-3.5 w-3.5 shrink-0" />
                {catalog?.disclaimer ||
                  'Demo Unit-Weight Assumptions (Box=12.5 kg, Ream=2.5 kg) — Estimated Cargo Weight Only, Not Verified Physical Scale Weight.'}
              </span>
              <Button
                type="button"
                disabled={loading || queuedStops.length < 2}
                onClick={() => void handleOptimize()}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                {loading ? 'Optimizing Sequence...' : 'Optimize Multi-Stop Sequence'}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {error && (
        <ErrorBanner
          title="Multi-Stop Optimization Error"
          message={error.message}
          code={error.code}
          onRetry={() => void handleOptimize()}
        />
      )}

      {loading && !result ? (
        <Skeleton className="h-[440px] rounded-xl" />
      ) : (
        result && (
          <>
            {/* Provenance + Capacity Warning Banners */}
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div
                className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
                  result.routingSource === 'OSRM_OSM'
                    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                    : 'border-amber-300 bg-amber-50 text-amber-950'
                }`}
              >
                {result.routingSource === 'OSRM_OSM' ? (
                  <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="font-semibold">
                    {result.routingSource}: {result.provenance}
                  </div>
                  <div className="mt-0.5 text-[11px] opacity-90">
                    {result.distanceSavedKm > 0
                      ? `2-Opt Sequence Saved ${formatNumber(result.distanceSavedKm)} km vs unoptimized stop order (${formatNumber(result.baselineDistanceKm)} km -> ${formatNumber(result.totalDistanceKm)} km).`
                      : `Sequence verified at ${formatNumber(result.totalDistanceKm)} km.${result.fallbackReason ? ` (${result.fallbackReason})` : ''}`}
                  </div>
                </div>
              </div>

              <div
                className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
                  result.exceedsCapacity
                    ? 'border-red-300 bg-red-50 text-red-950'
                    : 'border-blue-200 bg-blue-50/70 text-slate-900'
                }`}
              >
                {result.exceedsCapacity ? (
                  <ShieldAlert className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="font-semibold">
                    {result.exceedsCapacity
                      ? `EXCEEDS VEHICLE CAPACITY by ${formatNumber(result.excessWeightKg)} kg`
                      : `Within Capacity (${result.capacityUtilizationPct}% Load)`}
                  </div>
                  <div className="mt-0.5 text-[11px]">
                    Estimated Payload:{' '}
                    <strong className="font-mono">{formatNumber(result.estimatedTotalWeightKg)} kg</strong>{' '}
                    / Vehicle Limit:{' '}
                    <strong className="font-mono">{formatNumber(result.vehicleCapacityKg)} kg</strong> (
                    {result.vehicleLabel}) — <em>Estimated Cargo Weight Only</em>
                  </div>
                </div>
              </div>
            </div>

            {/* KPI Summary Row */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Card>
                <CardContent className="p-3.5">
                  <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <Navigation className="h-3 w-3" /> Total Road Distance
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold text-slate-900">
                    {formatNumber(result.totalDistanceKm)} km
                  </div>
                  <div className="text-[11px] text-emerald-700 font-medium">
                    Saved {formatNumber(result.distanceSavedKm)} km via 2-Opt
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-3.5">
                  <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <Clock className="h-3 w-3" /> Est. Base Drive Time
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold text-slate-900">
                    {formatDurationHm(result.totalDurationMinutes)}
                  </div>
                  <div className="text-[11px] text-muted-foreground">Live traffic not included</div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-3.5">
                  <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <IndianRupee className="h-3 w-3" /> Est. Corridor Freight
                  </div>
                  <div className="mt-1 font-mono text-lg font-bold text-emerald-700">
                    {formatInr(result.estimatedFreightCostInr)}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Demo rate: ₹{result.freightRateInrPerKm}/km
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-3.5">
                  <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                    <Truck className="h-3 w-3" /> Load Utilization
                  </div>
                  <div
                    className={`mt-1 font-mono text-lg font-bold ${
                      result.exceedsCapacity ? 'text-red-600' : 'text-slate-900'
                    }`}
                  >
                    {result.capacityUtilizationPct}%
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {formatNumber(result.estimatedTotalWeightKg)} / {formatNumber(result.vehicleCapacityKg)} kg
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Map + Ordered Stops Table */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <Card className="lg:col-span-6">
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <MapPin className="h-4 w-4 text-primary" />
                    Ordered Stop Map (O &rarr; 1 &rarr; {result.orderedStops.length}
                    {result.returnToOrigin ? ' → O' : ''})
                  </CardTitle>
                  <CardDescription>
                    {result.isActualRoadGeometry
                      ? 'Numbered markers show optimized stop order along OpenStreetMap OSRM geometry (amber = In-Transit GPS checkpoint).'
                      : 'OSRM unavailable: numbered markers plotted without fabricated road geometry.'}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <ShipmentMap
                    shipments={[]}
                    multiStopOverlay={mapOverlay}
                    heightClassName="h-[430px]"
                  />
                </CardContent>
              </Card>

              <Card className="lg:col-span-6 flex flex-col justify-between">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Optimized Stop Sequence Review</CardTitle>
                  <CardDescription>
                    Review stop order, leg distances, and estimated weights before confirming. Confirming saves the plan without auto-dispatching shipments.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 text-left text-[11px] text-muted-foreground">
                        <tr>
                          <th className="px-2.5 py-2">#</th>
                          <th className="px-2.5 py-2">Stop / Source</th>
                          <th className="px-2.5 py-2 text-right">Est. Weight</th>
                          <th className="px-2.5 py-2 text-right">Leg km</th>
                          <th className="px-2.5 py-2 text-right">Base Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border bg-white">
                        <tr className="bg-slate-50/50">
                          <td className="px-2.5 py-2 font-mono font-bold">O</td>
                          <td className="px-2.5 py-2 font-medium text-slate-900">
                            {result.origin.label}
                            <div className="text-[10px] text-muted-foreground">Origin Depot</div>
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono">—</td>
                          <td className="px-2.5 py-2 text-right font-mono">0 km</td>
                          <td className="px-2.5 py-2 text-right font-mono">Start</td>
                        </tr>
                        {result.orderedStops.map((stop) => (
                          <tr key={`${stop.sequence}-${stop.label}`}>
                            <td className="px-2.5 py-2 font-mono font-bold text-primary">
                              {stop.sequence}
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="font-medium text-slate-900">{stop.label}</div>
                              <div className="text-[10px] text-muted-foreground">
                                {stop.locationSource === 'shipment_current_gps'
                                  ? 'In-Transit GPS Checkpoint'
                                  : stop.shipmentId
                                    ? `Shipment (${stop.shipmentStatus})`
                                    : 'Indian Hub'}
                              </div>
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono">
                              {formatNumber(stop.estimatedWeightKg)} kg
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono">
                              {formatNumber(stop.legDistanceKm)} km
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono">
                              {formatDurationHm(stop.legDurationMinutes)}
                            </td>
                          </tr>
                        ))}
                        {result.returnToOrigin && (
                          <tr className="bg-slate-50/50">
                            <td className="px-2.5 py-2 font-mono font-bold">O</td>
                            <td className="px-2.5 py-2 font-medium">
                              Return to {result.origin.label}
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono">—</td>
                            <td className="px-2.5 py-2 text-right font-mono">
                              {formatNumber(result.returnLegDistanceKm)} km
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono">
                              {formatDurationHm(result.returnLegDurationMinutes)}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="text-[11px] text-slate-700">
                      <strong>Human Confirmation Guard:</strong> Shipments are{' '}
                      <span className="font-semibold">never auto-dispatched</span>. Reviewing and
                      confirming records an auditable route plan only.
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={confirming}
                      onClick={() => void handleConfirmPlan()}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {confirming ? 'Saving...' : 'Confirm & Save Plan'}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </div>
          </>
        )
      )}

      {/* Saved Route Plans */}
      {savedPlans.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">
              Confirmed Multi-Stop Route Plans ({savedPlans.length})
            </CardTitle>
            <CardDescription>
              Persisted in MongoDB with provenance, capacity check snapshot, and non-auto-dispatch guarantee.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {savedPlans.map((p) => (
              <div
                key={p.planId}
                className="rounded-lg border border-border bg-white p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-bold text-slate-900">{p.planId}</span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        p.exceedsCapacity
                          ? 'bg-red-100 text-red-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {p.exceedsCapacity ? 'Overweight Flagged' : 'Capacity OK'}
                    </span>
                    <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800">
                      {p.status}
                    </span>
                  </div>
                </div>
                <div className="text-slate-700 truncate">
                  {p.origin.label.split(',')[0]} &rarr;{' '}
                  {p.stops.map((s) => s.label.split(',')[0].split(' (')[0]).join(' → ')}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground pt-1">
                  <span>
                    {formatNumber(p.totalDistanceKm)} km ({p.routingSource}) &bull;{' '}
                    {formatInr(p.estimatedFreightCostInr)}
                  </span>
                  <span>{formatDateTime(p.createdAt)}</span>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
