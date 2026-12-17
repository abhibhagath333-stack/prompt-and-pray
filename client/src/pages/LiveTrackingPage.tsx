import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity,
  Database,
  ExternalLink,
  MapPin,
  Navigation,
  Play,
  Radio,
  RefreshCw,
  Square,
} from 'lucide-react';
import { ApiError, fetchShipments } from '@/lib/api';
import { formatDateTime, formatInr, formatKm, formatRelativeTime } from '@/lib/utils';
import { useAppState } from '@/context/AppStateContext';
import {
  SHIPMENT_STATUSES,
  type Shipment,
  type ShipmentStatus,
} from '@/types/shipment';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState, ErrorBanner } from '@/components/shared/StatePanels';
import { DelayRiskBadge, ShipmentStatusBadge } from '@/components/shared/StatusBadge';
import { ShipmentMap } from '@/components/tracking/ShipmentMap';
import { TrackingTimeline } from '@/components/tracking/TrackingTimeline';

export function LiveTrackingPage() {
  const {
    lastMutationVersion,
    latestSocketEvent,
    liveFeed,
    socketConnected,
    simulationState,
    simulationBusy,
    triggerSimulateLiveUpdates,
    haltSimulateLiveUpdates,
  } = useAppState();
  const [searchParams] = useSearchParams();
  const focusParam = searchParams.get('focus');

  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  const [statusFilter, setStatusFilter] = useState<'All' | ShipmentStatus>('All');
  const [selectedId, setSelectedId] = useState<string | null>(focusParam);

  const loadFleet = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await fetchShipments({ limit: 100 });
        setShipments(res.shipments);
        setSelectedId((prev) => prev || focusParam || res.shipments[0]?.shipmentId || null);
      } catch (err) {
        if (err instanceof ApiError) {
          setError({ message: err.message, code: err.code });
        } else {
          setError({ message: 'Unable to load fleet coordinates from backend.' });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [focusParam]
  );

  useEffect(() => {
    void loadFleet(shipments.length > 0 && lastMutationVersion > 0);
  }, [loadFleet, lastMutationVersion]);

  // Immediately update marker position & status from Socket.IO event without browser refresh
  useEffect(() => {
    if (!latestSocketEvent) return;
    const payloadShipment = latestSocketEvent.shipment as Shipment;
    if (!payloadShipment?.shipmentId) return;

    if (latestSocketEvent.eventType === 'shipment:deleted') {
      setShipments((prev) => prev.filter((s) => s.shipmentId !== payloadShipment.shipmentId));
      return;
    }

    setShipments((prev) => {
      const idx = prev.findIndex((s) => s.shipmentId === payloadShipment.shipmentId);
      if (idx === -1) return [payloadShipment, ...prev];
      const next = [...prev];
      next[idx] = payloadShipment;
      return next;
    });

    if (latestSocketEvent.source === 'simulator' && payloadShipment.shipmentId) {
      setSelectedId(payloadShipment.shipmentId);
    }
  }, [latestSocketEvent]);

  useEffect(() => {
    if (focusParam) {
      setSelectedId(focusParam);
    }
  }, [focusParam]);

  useEffect(() => {
    if (simulationState.running && simulationState.shipmentId) {
      setSelectedId(simulationState.shipmentId);
    }
  }, [simulationState.running, simulationState.shipmentId]);

  const visibleShipments = useMemo(() => {
    return shipments.filter((s) => (statusFilter === 'All' ? true : s.status === statusFilter));
  }, [shipments, statusFilter]);

  const selectedShipment = useMemo(() => {
    return (
      visibleShipments.find((s) => s.shipmentId === selectedId) ?? visibleShipments[0] ?? null
    );
  }, [visibleShipments, selectedId]);

  const isSelectedSimulated =
    Boolean(simulationState.running) &&
    selectedShipment?.shipmentId === simulationState.shipmentId;

  if (loading) {
    return (
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-4">
          <CardContent className="p-4 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-20 w-full" />
            ))}
          </CardContent>
        </Card>
        <div className="lg:col-span-8 space-y-4">
          <Skeleton className="h-[460px] w-full rounded-xl" />
          <Skeleton className="h-36 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <ErrorBanner
        title="Live Fleet Coordinates Unavailable"
        message={error.message}
        code={error.code}
        onRetry={() => void loadFleet(false)}
      />
    );
  }

  const eligibleSimTarget =
    selectedShipment &&
    ['Processing', 'Dispatched', 'In Transit'].includes(selectedShipment.status)
      ? selectedShipment.shipmentId
      : undefined;

  return (
    <div className="space-y-5">
      {/* Control Strip with Backend Socket.IO Simulator Button */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5 shadow-card lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {(['All', ...SHIPMENT_STATUSES] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setStatusFilter(status)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                statusFilter === status
                  ? 'bg-navy-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              {status}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {simulationState.running ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={simulationBusy}
              onClick={() => void haltSimulateLiveUpdates()}
            >
              <Square className="h-3.5 w-3.5" />
              Stop Simulation ({simulationState.shipmentId})
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={simulationBusy}
              onClick={() => void triggerSimulateLiveUpdates(eligibleSimTarget)}
            >
              <Play className="h-3.5 w-3.5" />
              Simulate Live Updates
            </Button>
          )}

          <Button size="sm" variant="outline" onClick={() => void loadFleet(false)}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh DB
          </Button>
        </div>
      </div>

      {/* Coordinate & Socket Provenance Banner */}
      {simulationState.running ? (
        <div className="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 animate-pulse text-amber-600 shrink-0" />
            <span>
              <strong>DEMO GPS DATA (LIVE SIMULATOR):</strong> Advancing{' '}
              <span className="font-mono font-bold">{simulationState.shipmentId}</span> along its
              Indian highway route, saving to MongoDB, and broadcasting via Socket.IO (
              {simulationState.stepIndex}/{simulationState.totalSteps}).
            </span>
          </div>
          <span className="font-mono text-[11px] font-semibold">
            {simulationState.lastAction}
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Database className="h-3.5 w-3.5 text-amber-700 shrink-0" />
            <span>
              <strong>DEMO GPS DATA:</strong> Showing simulated Indian city/corridor coordinates
              stored in MongoDB over{' '}
              <strong>{socketConnected ? 'Socket.IO Live' : 'REST API'}</strong>.
            </span>
          </div>
          <span className="text-[11px] text-amber-800">
            Click <strong>Simulate Live Updates</strong> to stream real Socket.IO route progression.
          </span>
        </div>
      )}

      {visibleShipments.length === 0 ? (
        <EmptyState
          icon={Radio}
          title="No shipments match this status filter"
          description="Select another status filter or register shipments in the Shipments tab."
          actionLabel="Show All Shipments"
          onAction={() => setStatusFilter('All')}
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Column: Fleet Selector + Real-time Socket Feed */}
          <div className="lg:col-span-4 space-y-5">
            <Card className="flex flex-col max-h-[420px]">
              <CardHeader className="pb-3 border-b border-border/80">
                <CardTitle className="flex items-center justify-between text-sm">
                  <span>Tracked Fleet ({visibleShipments.length})</span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                    <Radio className="h-3.5 w-3.5" />
                    OpenStreetMap
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex-1 overflow-y-auto p-3 space-y-2.5">
                {visibleShipments.map((s) => {
                  const isSelected = selectedShipment?.shipmentId === s.shipmentId;
                  const isSimRow =
                    simulationState.running && s.shipmentId === simulationState.shipmentId;
                  return (
                    <button
                      key={s._id}
                      type="button"
                      onClick={() => setSelectedId(s.shipmentId)}
                      className={`w-full rounded-xl border p-3 text-left transition-all ${
                        isSelected
                          ? 'border-primary bg-blue-50/50 shadow-sm'
                          : 'border-border/80 bg-white hover:border-slate-300 hover:bg-slate-50/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900">
                          {s.shipmentId}
                        </span>
                        <ShipmentStatusBadge status={s.status} />
                      </div>
                      <p className="mt-1 truncate text-xs font-medium text-slate-800">
                        {s.productName}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {s.origin} &rarr; {s.destination}
                      </p>
                      <div className="mt-2 flex items-center justify-between text-[10px]">
                        <span className="text-muted-foreground">
                          {s.distanceKm ? formatKm(s.distanceKm) : s.supplierName}
                        </span>
                        <span
                          className={`font-semibold ${
                            isSimRow ? 'text-amber-700' : 'text-amber-700'
                          }`}
                        >
                          {isSimRow ? 'DEMO GPS LIVE' : 'DEMO GPS DATA'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </CardContent>
            </Card>

            {/* Live Socket.IO Stream Log */}
            <Card>
              <CardHeader className="pb-2.5">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Activity className="h-4 w-4 text-primary" />
                  Socket.IO Event Stream
                </CardTitle>
                <CardDescription>
                  Live server broadcasts received in this browser session
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 max-h-[240px] overflow-y-auto">
                {liveFeed.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    Waiting for Socket.IO shipment events. Click &ldquo;Simulate Live Updates&rdquo;
                    or edit a shipment in another tab.
                  </p>
                ) : (
                  liveFeed.map((item) => (
                    <div
                      key={item.eventId}
                      className="rounded-lg border border-border/80 bg-slate-50/70 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-bold text-primary">
                          {item.eventType}
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          {formatRelativeTime(item.timestamp)}
                        </span>
                      </div>
                      <p className="mt-0.5 text-slate-700">{item.message}</p>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          {/* Right Column: Interactive Map + Telemetry Inspector + Tracking Timeline */}
          <div className="lg:col-span-8 space-y-5">
            <ShipmentMap
              shipments={visibleShipments}
              selectedShipmentId={selectedShipment?.shipmentId}
              onSelectShipment={(id) => setSelectedId(id)}
              heightClassName="h-[420px] lg:h-[440px]"
            />

            {selectedShipment && (
              <>
                <Card>
                  <CardContent className="p-4 space-y-3">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-slate-900">
                            {selectedShipment.shipmentId}
                          </span>
                          <ShipmentStatusBadge status={selectedShipment.status} />
                          <DelayRiskBadge risk={selectedShipment.delayRisk} />
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                              isSelectedSimulated
                                ? 'border-amber-300 bg-amber-50 text-amber-800'
                                : 'border-amber-200 bg-amber-50/70 text-amber-800'
                            }`}
                          >
                            {isSelectedSimulated ? 'DEMO GPS DATA (Live)' : 'DEMO GPS DATA'}
                          </span>
                        </div>
                        <p className="mt-1 text-xs font-medium text-slate-700">
                          {selectedShipment.productName} &bull; {selectedShipment.supplierName}{' '}
                          {selectedShipment.estimatedValueInr
                            ? `• ${formatInr(selectedShipment.estimatedValueInr)}`
                            : ''}
                          {selectedShipment.distanceKm
                            ? ` • ${formatKm(selectedShipment.distanceKm)}`
                            : ''}
                        </p>
                      </div>

                      <Button size="sm" variant="outline" asChild>
                        <Link to={`/shipments/${selectedShipment.shipmentId}`}>
                          Full Details
                          <ExternalLink className="h-3.5 w-3.5" />
                        </Link>
                      </Button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 border-t border-border/80 pt-3 text-xs sm:grid-cols-3">
                      <div className="flex items-start gap-2">
                        <MapPin className="mt-0.5 h-3.5 w-3.5 text-slate-500 shrink-0" />
                        <div>
                          <span className="text-muted-foreground">Origin Coordinates</span>
                          <p className="font-mono text-[11px] font-medium text-slate-800">
                            {selectedShipment.originCoordinates.lat.toFixed(4)},{' '}
                            {selectedShipment.originCoordinates.lng.toFixed(4)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-start gap-2">
                        <Radio
                          className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                            isSelectedSimulated ? 'text-amber-600' : 'text-primary'
                          }`}
                        />
                        <div>
                          <span className="text-muted-foreground">
                            Current {isSelectedSimulated ? '(Simulated)' : '(Database)'}
                          </span>
                          <p className="font-mono text-[11px] font-semibold text-slate-900">
                            {selectedShipment.currentCoordinates.lat.toFixed(4)},{' '}
                            {selectedShipment.currentCoordinates.lng.toFixed(4)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-start gap-2">
                        <Navigation className="mt-0.5 h-3.5 w-3.5 text-emerald-600 shrink-0" />
                        <div>
                          <span className="text-muted-foreground">Estimated Delivery</span>
                          <p className="font-medium text-slate-800">
                            {formatDateTime(selectedShipment.estimatedDelivery)}
                          </p>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                {/* Live Tracking Timeline */}
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm">
                      Tracking Timeline — {selectedShipment.shipmentId}
                    </CardTitle>
                    <CardDescription>
                      Live milestone progression synced from MongoDB `trackingHistory`
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <TrackingTimeline shipment={selectedShipment} />
                  </CardContent>
                </Card>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
