import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { HUB_PRESETS } from '@/lib/hubs';
import type { Coordinates, Shipment, ShipmentStatus } from '@/types/shipment';
import type { MultiStopOptimizedStop, RouteGeoJsonGeometry } from '@/types/route';

export interface RouteOverlay {
  routeIndex: number;
  label: string;
  isSelected: boolean;
  routingSource: 'OSRM_OSM' | 'CORRIDOR_FALLBACK';
  distanceKm: number;
  durationMinutes: number | null;
  geometry: RouteGeoJsonGeometry | null;
}

export interface RouteEndpointsOverlay {
  origin: { label: string; coordinates: Coordinates };
  destination: { label: string; coordinates: Coordinates };
}

export interface MultiStopMapOverlay {
  origin: { label: string; coordinates: Coordinates };
  orderedStops: MultiStopOptimizedStop[];
  routingSource: 'OSRM_OSM' | 'CORRIDOR_FALLBACK';
  geometry: RouteGeoJsonGeometry | null;
  returnToOrigin: boolean;
}

interface ShipmentMapProps {
  shipments: Shipment[];
  selectedShipmentId?: string | null;
  onSelectShipment?: (shipmentId: string) => void;
  simulatedCoordinates?: Record<string, Coordinates>;
  routeOverlays?: RouteOverlay[];
  routeEndpoints?: RouteEndpointsOverlay | null;
  multiStopOverlay?: MultiStopMapOverlay | null;
  heightClassName?: string;
}

const STATUS_COLOR: Record<ShipmentStatus, string> = {
  Processing: '#64748B',
  Dispatched: '#6366F1',
  'In Transit': '#2563EB',
  Delayed: '#D97706',
  Delivered: '#059669',
  Missing: '#DC2626',
};

// Geographic center of India
const INDIA_CENTER: L.LatLngExpression = [21.5, 78.9];
const INDIA_INITIAL_ZOOM = 5;

export function ShipmentMap({
  shipments,
  selectedShipmentId,
  onSelectShipment,
  simulatedCoordinates,
  routeOverlays,
  routeEndpoints,
  multiStopOverlay,
  heightClassName = 'h-[480px]',
}: ShipmentMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: INDIA_CENTER,
      zoom: INDIA_INITIAL_ZOOM,
      minZoom: 4,
      maxBounds: [
        [5.0, 65.0],
        [37.5, 99.0],
      ],
      zoomControl: true,
      scrollWheelZoom: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;

    return () => {
      try {
        map.stop();
        map.off();
        map.remove();
      } catch {
        // Ignore teardown race if Leaflet pane already unmounted
      }
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();

    // Subtle Indian city hub reference markers
    HUB_PRESETS.forEach((hub) => {
      L.circleMarker([hub.coordinates.lat, hub.coordinates.lng], {
        radius: 3.5,
        color: '#0B162C',
        fillColor: '#94A3B8',
        fillOpacity: 0.7,
        weight: 1,
      })
        .bindTooltip(`${hub.city}, ${hub.state}`, { direction: 'top', opacity: 0.85 })
        .addTo(group);
    });

    shipments.forEach((shipment) => {
      const color = STATUS_COLOR[shipment.status];
      const isSelected = shipment.shipmentId === selectedShipmentId;
      const simCoord = simulatedCoordinates?.[shipment.shipmentId];
      const currentCoord = simCoord || shipment.currentCoordinates;
      const isSimulated = Boolean(simCoord) || shipment.isSimulatedGps !== false;

      const routePoints: L.LatLngExpression[] = [
        [shipment.originCoordinates.lat, shipment.originCoordinates.lng],
        [currentCoord.lat, currentCoord.lng],
        [shipment.destinationCoordinates.lat, shipment.destinationCoordinates.lng],
      ];

      // Route polyline from origin -> current -> destination
      L.polyline(routePoints, {
        color,
        weight: isSelected ? 4 : 2,
        opacity: isSelected ? 0.95 : 0.36,
        dashArray:
          shipment.status === 'Missing' || shipment.status === 'Delayed' ? '6 6' : undefined,
      }).addTo(group);

      // Origin & Destination pins for selected shipment
      if (isSelected || shipments.length === 1) {
        L.circleMarker([shipment.originCoordinates.lat, shipment.originCoordinates.lng], {
          radius: 6.5,
          color: '#0B162C',
          fillColor: '#FFFFFF',
          fillOpacity: 1,
          weight: 2.5,
        })
          .bindTooltip(`Origin: ${shipment.origin}`, { direction: 'top' })
          .addTo(group);

        L.circleMarker(
          [shipment.destinationCoordinates.lat, shipment.destinationCoordinates.lng],
          {
            radius: 6.5,
            color: '#059669',
            fillColor: '#ECFDF5',
            fillOpacity: 1,
            weight: 2.5,
          }
        )
          .bindTooltip(`Destination: ${shipment.destination}`, { direction: 'top' })
          .addTo(group);
      }

      const iconHtml = `
        <div class="chainsight-marker-pulse" style="width:28px;height:28px;">
          ${
            shipment.status === 'In Transit' || shipment.status === 'Missing'
              ? `<span class="chainsight-marker-ring" style="background:${color}33;border:1.5px solid ${color};"></span>`
              : ''
          }
          <span style="
            position:relative;
            width:${isSelected ? '16px' : '12px'};
            height:${isSelected ? '16px' : '12px'};
            border-radius:9999px;
            background:${color};
            border:2.5px solid ${isSimulated ? '#F59E0B' : '#FFFFFF'};
            box-shadow:0 2px 8px rgba(11,22,44,0.35);
            display:block;
          "></span>
        </div>
      `;

      const marker = L.marker([currentCoord.lat, currentCoord.lng], {
        icon: L.divIcon({
          className: '',
          html: iconHtml,
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        }),
      });

      marker.bindPopup(`
        <div style="min-width:230px;font-family:Inter,sans-serif;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <strong style="font-size:12px;color:#0f172a;font-family:JetBrains Mono,monospace;">${shipment.shipmentId}</strong>
            <span style="font-size:11px;font-weight:600;color:${color};">${shipment.status}</span>
          </div>
          <div style="font-size:12px;color:#334155;font-weight:500;margin-bottom:2px;">
            ${shipment.productName}
          </div>
          <div style="font-size:11px;color:#64748b;margin-bottom:4px;">
            ${shipment.origin} &rarr; ${shipment.destination}
          </div>
          ${
            shipment.distanceKm
              ? `<div style="font-size:11px;color:#334155;margin-bottom:4px;">Route Distance: <strong>${shipment.distanceKm} km</strong></div>`
              : ''
          }
          <div style="font-size:10px;font-weight:700;color:${isSimulated ? '#b45309' : '#047857'};border-top:1px solid #e2e8f0;padding-top:4px;">
            ${isSimulated ? 'DEMO GPS DATA' : 'VERIFIED GPS'}: ${currentCoord.lat.toFixed(4)}, ${currentCoord.lng.toFixed(4)}
          </div>
        </div>
      `);

      marker.on('click', () => {
        onSelectShipment?.(shipment.shipmentId);
      });

      marker.addTo(group);

      if (isSelected) {
        const bounds = L.latLngBounds([
          [shipment.originCoordinates.lat, shipment.originCoordinates.lng],
          [currentCoord.lat, currentCoord.lng],
          [shipment.destinationCoordinates.lat, shipment.destinationCoordinates.lng],
        ]);
        map.fitBounds(bounds, {
          padding: [55, 55],
          maxZoom: 7,
          animate: false,
        });
      }
    });

    // Checkpoint 4 (Stage 4.2A): Backward-compatible single-route GeoJSON overlays
    if (routeEndpoints) {
      const { origin, destination } = routeEndpoints;
      L.circleMarker([origin.coordinates.lat, origin.coordinates.lng], {
        radius: 7.5,
        color: '#0B162C',
        fillColor: '#FFFFFF',
        fillOpacity: 1,
        weight: 3,
      })
        .bindTooltip(`Origin: ${origin.label}`, { permanent: false, direction: 'top' })
        .addTo(group);

      L.circleMarker([destination.coordinates.lat, destination.coordinates.lng], {
        radius: 7.5,
        color: '#059669',
        fillColor: '#ECFDF5',
        fillOpacity: 1,
        weight: 3,
      })
        .bindTooltip(`Destination: ${destination.label}`, { permanent: false, direction: 'top' })
        .addTo(group);

      const boundCoords: L.LatLngExpression[] = [
        [origin.coordinates.lat, origin.coordinates.lng],
        [destination.coordinates.lat, destination.coordinates.lng],
      ];

      (routeOverlays || []).forEach((overlay) => {
        if (overlay.routingSource === 'OSRM_OSM' && overlay.geometry?.coordinates?.length) {
          const latLngs: L.LatLngExpression[] = overlay.geometry.coordinates.map(([lng, lat]) => [
            lat,
            lng,
          ]);
          const durText =
            overlay.durationMinutes !== null
              ? ` · ${Math.floor(overlay.durationMinutes / 60)}h ${overlay.durationMinutes % 60}m (Base OSRM)`
              : '';
          L.polyline(latLngs, {
            color: overlay.isSelected ? '#2563EB' : '#7C3AED',
            weight: overlay.isSelected ? 5 : 3.5,
            opacity: overlay.isSelected ? 0.92 : 0.65,
            dashArray: overlay.isSelected ? undefined : '8 6',
          })
            .bindTooltip(`${overlay.label}: ${overlay.distanceKm} km${durText}`, { sticky: true })
            .addTo(group);

          if (overlay.isSelected) {
            latLngs.forEach((pt) => boundCoords.push(pt));
          }
        }
      });

      map.fitBounds(L.latLngBounds(boundCoords), {
        padding: [55, 55],
        maxZoom: 8,
        animate: false,
      });
    }

    // Checkpoint 4 (Stage 4.2B): Multi-stop numbered route overlay
    if (multiStopOverlay) {
      const boundCoords: L.LatLngExpression[] = [
        [multiStopOverlay.origin.coordinates.lat, multiStopOverlay.origin.coordinates.lng],
      ];

      if (
        multiStopOverlay.routingSource === 'OSRM_OSM' &&
        multiStopOverlay.geometry?.coordinates?.length
      ) {
        const latLngs: L.LatLngExpression[] = multiStopOverlay.geometry.coordinates.map(
          ([lng, lat]) => [lat, lng]
        );
        L.polyline(latLngs, {
          color: '#2563EB',
          weight: 4.5,
          opacity: 0.9,
        })
          .bindTooltip('Optimized OSRM Multi-Stop Corridor', { sticky: true })
          .addTo(group);
        latLngs.forEach((pt) => boundCoords.push(pt));
      }

      const originIcon = L.divIcon({
        className: 'chainsight-stop-pin',
        html: `<div style="width:26px;height:26px;border-radius:9999px;background:#0B162C;color:#fff;border:2.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;font-family:Inter,sans-serif;">O</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });
      L.marker([multiStopOverlay.origin.coordinates.lat, multiStopOverlay.origin.coordinates.lng], {
        icon: originIcon,
      })
        .bindTooltip(`Origin Hub: ${multiStopOverlay.origin.label}`, { direction: 'top' })
        .addTo(group);

      multiStopOverlay.orderedStops.forEach((stop) => {
        boundCoords.push([stop.coordinates.lat, stop.coordinates.lng]);
        const stopBg =
          stop.locationSource === 'shipment_current_gps' ? '#D97706' : '#2563EB';
        const stopIcon = L.divIcon({
          className: 'chainsight-stop-pin',
          html: `<div style="width:26px;height:26px;border-radius:9999px;background:${stopBg};color:#fff;border:2.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;font-family:Inter,sans-serif;">${stop.sequence}</div>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        });

        const durPart =
          stop.legDurationMinutes !== null ? ` · ${stop.legDurationMinutes}m` : '';
        L.marker([stop.coordinates.lat, stop.coordinates.lng], { icon: stopIcon })
          .bindTooltip(
            `Stop #${stop.sequence}: ${stop.label} (${stop.legDistanceKm} km${durPart} · ${stop.estimatedWeightKg} kg est.)`,
            { direction: 'top' }
          )
          .addTo(group);
      });

      map.fitBounds(L.latLngBounds(boundCoords), {
        padding: [55, 55],
        maxZoom: 7,
        animate: false,
      });
    }
  }, [
    shipments,
    selectedShipmentId,
    onSelectShipment,
    simulatedCoordinates,
    routeOverlays,
    routeEndpoints,
    multiStopOverlay,
  ]);

  return (
    <div
      ref={containerRef}
      className={`w-full overflow-hidden rounded-xl border border-border bg-slate-100 ${heightClassName}`}
    />
  );
}
