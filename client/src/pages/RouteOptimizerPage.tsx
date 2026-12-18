import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clock,
  IndianRupee,
  Layers,
  MapPin,
  Navigation,
  RefreshCw,
  Route as RouteIcon,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import { MultiStopOptimizerPanel } from '@/components/routes/MultiStopOptimizerPanel';
import { ApiError, fetchShipments, recommendSingleRoute } from '@/lib/api';
import { HUB_PRESETS } from '@/lib/hubs';
import { formatInr, formatNumber } from '@/lib/utils';
import type { Shipment } from '@/types/shipment';
import type {
  SingleRouteOption,
  SingleRouteRecommendationResponse,
} from '@/types/route';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner } from '@/components/shared/StatePanels';
import { ShipmentMap, type RouteOverlay } from '@/components/tracking/ShipmentMap';

function toCityKey(city: string): string {
  const lower = city.trim().toLowerCase();
  return lower === 'new delhi' ? 'delhi' : lower;
}

function formatDurationHm(minutes: number | null): string {
  if (minutes === null) return 'Unavailable (Fallback)';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

export function RouteOptimizerPage() {
  const [searchParams] = useSearchParams();
  const initialShipmentId = searchParams.get('shipmentId') || '';

  const [activeTab, setActiveTab] = useState<'single' | 'multi'>('single');
  const [originKey, setOriginKey] = useState('bengaluru');
  const [destinationKey, setDestinationKey] = useState('chennai');
  const [selectedShipmentId, setSelectedShipmentId] = useState(initialShipmentId);
  const [useCurrentPos, setUseCurrentPos] = useState(false);
  const [freightRate, setFreightRate] = useState('42');

  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [routeResult, setRouteResult] = useState<SingleRouteRecommendationResponse | null>(null);
  const [selectedRouteIndex, setSelectedRouteIndex] = useState<number>(0);
  const [expandedStepsIdx, setExpandedStepsIdx] = useState<number | null>(0);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  useEffect(() => {
    void fetchShipments({ limit: 50 })
      .then((res) => setShipments(res.shipments))
      .catch(() => setShipments([]));
  }, []);

  const handleCalculate = useCallback(async () => {
    setLoading(true);
    setError(null);
    const parsedRate = Math.max(1, Number(freightRate) || 42);

    try {
      const payload = selectedShipmentId
        ? {
            shipmentId: selectedShipmentId,
            useCurrentPosition: useCurrentPos,
            freightRateInrPerKm: parsedRate,
          }
        : {
            originCityKey: originKey,
            destinationCityKey: destinationKey,
            freightRateInrPerKm: parsedRate,
          };

      const data = await recommendSingleRoute(payload);
      setRouteResult(data);
      setSelectedRouteIndex(0);
      setExpandedStepsIdx(0);
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ message: err.message, code: err.code });
      } else {
        setError({ message: 'Unable to calculate route recommendation.' });
      }
    } finally {
      setLoading(false);
    }
  }, [selectedShipmentId, useCurrentPos, originKey, destinationKey, freightRate]);

  // Run initial route calculation on page open so map shows an immediate corridor
  useEffect(() => {
    void handleCalculate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allRoutes: SingleRouteOption[] = useMemo(() => {
    if (!routeResult) return [];
    return [routeResult.primaryRoute, ...routeResult.alternativeRoutes];
  }, [routeResult]);

  const mapOverlays: RouteOverlay[] = useMemo(() => {
    return allRoutes.map((r) => ({
      routeIndex: r.routeIndex,
      label: r.label,
      isSelected: r.routeIndex === selectedRouteIndex,
      routingSource: r.routingSource,
      distanceKm: r.distanceKm,
      durationMinutes: r.durationMinutes,
      geometry: r.geometry,
    }));
  }, [allRoutes, selectedRouteIndex]);

  const activeRoute =
    allRoutes.find((r) => r.routeIndex === selectedRouteIndex) ?? allRoutes[0] ?? null;

  return (
    <div className="space-y-6">
      {/* Mode Switcher Tabs: Stage 4.2A (Single Route) & Stage 4.2B (Multi-Stop) */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-white p-1.5 w-fit shadow-xs">
        <button
          type="button"
          onClick={() => setActiveTab('single')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            activeTab === 'single'
              ? 'bg-primary text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <RouteIcon className="h-3.5 w-3.5" />
          Single Route &amp; Alternatives (Stage 4.2A)
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('multi')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            activeTab === 'multi'
              ? 'bg-primary text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <Layers className="h-3.5 w-3.5" />
          Multi-Destination Route Optimizer (Stage 4.2B)
        </button>
      </div>

      {activeTab === 'multi' ? (
        <MultiStopOptimizerPanel shipments={shipments} />
      ) : (
        <>
          {/* Header & Single-Route Planner Form */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 border border-blue-200 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-blue-700">
                  CHECKPOINT 4 · STAGE 4.2A
                </span>
                <span className="text-xs font-medium text-muted-foreground">
                  OpenStreetMap OSRM Single-Route Optimization
                </span>
              </div>
              <CardTitle className="mt-1.5 flex items-center gap-2 text-base">
                <RouteIcon className="h-4 w-4 text-primary" />
                Intercity Road Route &amp; Alternative Comparison
              </CardTitle>
              <CardDescription>
                Queries actual OpenStreetMap driving geometry via OSRM with alternative corridor comparison and configurable INR freight cost estimation.
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700" htmlFor="route-origin-select">
                Origin Indian Hub
              </label>
              <select
                id="route-origin-select"
                value={originKey}
                disabled={Boolean(selectedShipmentId)}
                onChange={(e) => setOriginKey(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-xs font-medium disabled:bg-slate-100"
              >
                {HUB_PRESETS.map((h) => (
                  <option key={toCityKey(h.city)} value={toCityKey(h.city)}>
                    {h.city}, {h.state}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700" htmlFor="route-dest-select">
                Destination Indian Hub
              </label>
              <select
                id="route-dest-select"
                value={destinationKey}
                disabled={Boolean(selectedShipmentId)}
                onChange={(e) => setDestinationKey(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-xs font-medium disabled:bg-slate-100"
              >
                {HUB_PRESETS.map((h) => (
                  <option key={toCityKey(h.city)} value={toCityKey(h.city)}>
                    {h.city}, {h.state}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700" htmlFor="route-shipment-select">
                Optional Shipment Link
              </label>
              <select
                id="route-shipment-select"
                value={selectedShipmentId}
                onChange={(e) => setSelectedShipmentId(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-xs font-medium"
              >
                <option value="">Manual City Pair (No Shipment)</option>
                {shipments.map((s) => (
                  <option key={s.shipmentId} value={s.shipmentId}>
                    {s.shipmentId} ({s.origin.split(',')[0]} &rarr; {s.destination.split(',')[0]})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700" htmlFor="route-freight-rate">
                Demo Freight Rate (₹ / km)
              </label>
              <Input
                id="route-freight-rate"
                type="number"
                min={1}
                max={500}
                value={freightRate}
                onChange={(e) => setFreightRate(e.target.value)}
                className="h-9 font-mono text-xs"
              />
            </div>

            <div className="flex items-end">
              <Button
                type="button"
                className="w-full h-9"
                disabled={loading}
                onClick={() => void handleCalculate()}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                {loading ? 'Calculating...' : 'Calculate Route'}
              </Button>
            </div>
          </div>

          {selectedShipmentId && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-blue-200 bg-blue-50/40 px-3 py-2 text-xs">
              <Truck className="h-4 w-4 text-primary shrink-0" />
              <span>
                Routing linked shipment <strong className="font-mono">{selectedShipmentId}</strong>.
              </span>
              <label className="inline-flex items-center gap-1.5 font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useCurrentPos}
                  onChange={(e) => setUseCurrentPos(e.target.checked)}
                />
                Route from current GPS checkpoint instead of origin
              </label>
            </div>
          )}
        </CardContent>
      </Card>

      {error && (
        <ErrorBanner
          title="Route Calculation Error"
          message={error.message}
          code={error.code}
          onRetry={() => void handleCalculate()}
        />
      )}

      {/* Provenance & Data Honest Disclosure Banner */}
      {routeResult && (
        <div
          className={`flex flex-col gap-1.5 rounded-xl border px-4 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between ${
            routeResult.routingSource === 'OSRM_OSM'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
              : 'border-amber-300 bg-amber-50 text-amber-950'
          }`}
        >
          <div className="flex items-center gap-2">
            {routeResult.routingSource === 'OSRM_OSM' ? (
              <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" />
            )}
            <span>
              <strong>{routeResult.routingSource}:</strong> {routeResult.provenance}
              {routeResult.fallbackReason ? ` (${routeResult.fallbackReason})` : ''}
            </span>
          </div>
          <span className="font-mono text-[11px] font-semibold">
            {routeResult.cacheHit ? '10m Cache Hit' : 'Live Computed'} &bull;{' '}
            {allRoutes.length} route(s)
          </span>
        </div>
      )}

      {loading && !routeResult ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <Skeleton className="h-[460px] lg:col-span-7 rounded-xl" />
          <Skeleton className="h-[460px] lg:col-span-5 rounded-xl" />
        </div>
      ) : (
        routeResult && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Leaflet Road Geometry Map */}
            <Card className="lg:col-span-7">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <MapPin className="h-4 w-4 text-primary" />
                  {routeResult.origin.label} <ArrowRight className="h-3.5 w-3.5" />{' '}
                  {routeResult.destination.label}
                </CardTitle>
                <CardDescription>
                  {routeResult.isActualRoadGeometry
                    ? 'Solid blue = selected OSRM OpenStreetMap road route; dashed purple = alternative route.'
                    : 'OSRM unavailable: endpoint pins shown without fabricated road geometry.'}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ShipmentMap
                  shipments={[]}
                  routeOverlays={mapOverlays}
                  routeEndpoints={{
                    origin: routeResult.origin,
                    destination: routeResult.destination,
                  }}
                  heightClassName="h-[430px]"
                />
              </CardContent>
            </Card>

            {/* Primary & Alternative Route Cards */}
            <div className="lg:col-span-5 space-y-4">
              {allRoutes.map((route) => {
                const isSelected = route.routeIndex === selectedRouteIndex;
                const stepsOpen = expandedStepsIdx === route.routeIndex;

                return (
                  <Card
                    key={route.routeIndex}
                    onClick={() => setSelectedRouteIndex(route.routeIndex)}
                    className={`cursor-pointer transition ${
                      isSelected
                        ? 'ring-2 ring-primary border-primary'
                        : 'hover:border-slate-300'
                    }`}
                  >
                    <CardContent className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                                route.isPrimary
                                  ? 'bg-blue-100 text-blue-800'
                                  : 'bg-purple-100 text-purple-800'
                              }`}
                            >
                              {route.isPrimary ? 'Primary Route' : `Alternative #${route.routeIndex}`}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                              {route.routingSource}
                            </span>
                          </div>
                          <h3 className="mt-1 text-sm font-semibold text-slate-900">
                            {route.label}
                          </h3>
                        </div>
                        {route.deltaDistanceKm !== 0 && (
                          <span className="font-mono text-[11px] font-semibold text-slate-600">
                            {route.deltaDistanceKm > 0 ? '+' : ''}
                            {route.deltaDistanceKm} km
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-3 gap-2 rounded-lg border border-border bg-slate-50/70 p-2.5 text-xs">
                        <div>
                          <span className="text-muted-foreground flex items-center gap-1">
                            <Navigation className="h-3 w-3" /> Distance
                          </span>
                          <p className="font-mono text-sm font-bold text-slate-900 mt-0.5">
                            {formatNumber(route.distanceKm)} km
                          </p>
                        </div>
                        <div>
                          <span className="text-muted-foreground flex items-center gap-1">
                            <Clock className="h-3 w-3" /> Base Drive Time
                          </span>
                          <p className="font-mono text-sm font-bold text-slate-900 mt-0.5">
                            {formatDurationHm(route.durationMinutes)}
                          </p>
                        </div>
                        <div>
                          <span className="text-muted-foreground flex items-center gap-1">
                            <IndianRupee className="h-3 w-3" /> Est. Freight
                          </span>
                          <p className="font-mono text-sm font-bold text-emerald-700 mt-0.5">
                            {formatInr(route.estimatedFreightCostInr)}
                          </p>
                        </div>
                      </div>

                      <p className="text-[11px] text-amber-800">{route.freightCostDisclaimer}</p>

                      {route.steps.length > 0 && (
                        <div className="border-t border-border pt-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedStepsIdx(stepsOpen ? null : route.routeIndex);
                            }}
                            className="flex w-full items-center justify-between text-xs font-semibold text-primary"
                          >
                            <span>Road Turn Instructions ({route.steps.length} steps)</span>
                            {stepsOpen ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>

                          {stepsOpen && (
                            <div className="mt-2 max-h-44 overflow-y-auto space-y-1 text-[11px] text-slate-700">
                              {route.steps.slice(0, 12).map((st, idx) => (
                                <div
                                  key={idx}
                                  className="flex items-center justify-between rounded bg-slate-50 px-2 py-1"
                                >
                                  <span className="truncate pr-2">
                                    {idx + 1}. {st.instruction}
                                  </span>
                                  <span className="font-mono shrink-0 text-muted-foreground">
                                    {st.distanceKm} km ({st.durationMinutes}m)
                                  </span>
                                </div>
                              ))}
                              {route.steps.length > 12 && (
                                <p className="text-[10px] text-muted-foreground pl-1">
                                  + {route.steps.length - 12} more road steps along corridor
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}

              {activeRoute && activeRoute.routingSource === 'CORRIDOR_FALLBACK' && (
                <Card className="border-amber-200 bg-amber-50/40">
                  <CardContent className="p-3 text-xs text-amber-900">
                    <strong>Straight-Line vs Corridor Notice:</strong> Straight-line geodesic
                    distance is <span className="font-mono">{activeRoute.straightLineKm} km</span>;
                    corridor factor 1.18x yields{' '}
                    <span className="font-mono">{activeRoute.distanceKm} km</span>. Travel time &amp;
                    road geometry are intentionally marked unavailable without OSRM.
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        )
      )}
        </>
      )}
    </div>
  );
}
