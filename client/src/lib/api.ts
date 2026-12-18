import type {
  AssistantQueryResponse,
  CreateShipmentPayload,
  ExceptionsSummary,
  HealthStatus,
  HighRiskShipmentItem,
  OverviewAnalytics,
  PaginationMeta,
  Shipment,
  ShipmentStatus,
  SimulationState,
  SupplyAlert,
  UpdateShipmentPayload,
  UpdateShipmentStatusPayload,
} from '@/types/shipment';
import type {
  AdjustStockPayload,
  InventoryItemRecord,
  InventoryOverviewData,
  InventoryRiskCategory,
} from '@/types/inventory';
import type {
  CreateSupplierPayload,
  ReliabilityWeights,
  SupplierCandidateRecommendation,
  SupplierComparisonRow,
  SupplierPerformanceStatus,
  SupplierScorecardRecord,
  SuppliersOverviewData,
  SupplierStatus,
} from '@/types/supplier';
import type {
  InventoryAlertRecord,
  InventoryAlertStatus,
  MonitorRunSummary,
  MonitorStatusSnapshot,
} from '@/types/automation';
import type {
  MultiStopOptimizationResponse,
  OptimizeMultiRoutePayload,
  RecommendRoutePayload,
  RouteVehiclesCatalogResponse,
  SavedRoutePlanRecord,
  SingleRouteRecommendationResponse,
} from '@/types/route';

export const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers || {}),
      },
    });
  } catch {
    throw new ApiError(
      0,
      'NETWORK_UNREACHABLE',
      `Unable to reach CHAIN SIGHT backend at ${API_BASE_URL}. Ensure the Express server is running.`
    );
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    throw new ApiError(
      response.status,
      'INVALID_RESPONSE',
      `Unexpected non-JSON response (HTTP ${response.status}).`
    );
  }

  if (!response.ok) {
    const errObj =
      typeof body === 'object' && body !== null && 'error' in body
        ? (body as { error?: { code?: string; message?: string; details?: unknown } }).error
        : undefined;

    throw new ApiError(
      response.status,
      errObj?.code || `HTTP_${response.status}`,
      errObj?.message || `Request failed with HTTP ${response.status}.`,
      errObj?.details
    );
  }

  return body as T;
}

export async function fetchHealth(): Promise<HealthStatus> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/health`);
  } catch {
    throw new ApiError(
      0,
      'NETWORK_UNREACHABLE',
      `Backend server at ${API_BASE_URL} is offline or unreachable.`
    );
  }

  return (await response.json()) as HealthStatus;
}

export async function fetchOverviewAnalytics(): Promise<OverviewAnalytics> {
  const res = await requestJson<{ success: boolean; data: OverviewAnalytics }>(
    '/api/analytics/overview'
  );
  return res.data;
}

export interface ListShipmentsParams {
  search?: string;
  status?: 'All' | ShipmentStatus;
  page?: number;
  limit?: number;
  sortBy?: 'createdAt' | 'dispatchDate' | 'estimatedDelivery' | 'quantity' | 'shipmentId';
  sortOrder?: 'asc' | 'desc';
}

export async function fetchShipments(
  params: ListShipmentsParams = {}
): Promise<{ shipments: Shipment[]; meta: PaginationMeta }> {
  const qs = new URLSearchParams();
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.status && params.status !== 'All') qs.set('status', params.status);
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortOrder) qs.set('sortOrder', params.sortOrder);

  const query = qs.toString();
  const res = await requestJson<{
    success: boolean;
    data: Shipment[];
    meta: PaginationMeta;
  }>(`/api/shipments${query ? `?${query}` : ''}`);

  return { shipments: res.data, meta: res.meta };
}

export async function fetchShipmentById(id: string): Promise<Shipment> {
  const res = await requestJson<{ success: boolean; data: Shipment }>(
    `/api/shipments/${encodeURIComponent(id)}`
  );
  return res.data;
}

export async function createShipment(payload: CreateShipmentPayload): Promise<Shipment> {
  const res = await requestJson<{ success: boolean; data: Shipment }>('/api/shipments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function updateShipment(
  id: string,
  payload: UpdateShipmentPayload
): Promise<Shipment> {
  const res = await requestJson<{ success: boolean; data: Shipment }>(
    `/api/shipments/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }
  );
  return res.data;
}

export async function updateShipmentStatus(
  id: string,
  payload: UpdateShipmentStatusPayload
): Promise<Shipment> {
  const res = await requestJson<{ success: boolean; data: Shipment }>(
    `/api/shipments/${encodeURIComponent(id)}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }
  );
  return res.data;
}

export async function deleteShipment(id: string): Promise<{ id: string; shipmentId: string }> {
  const res = await requestJson<{
    success: boolean;
    data: { id: string; shipmentId: string };
  }>(`/api/shipments/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return res.data;
}

export async function fetchAlerts(params?: {
  severity?: 'All' | 'Critical' | 'Warning';
  status?: 'All' | ShipmentStatus;
}): Promise<{
  alerts: SupplyAlert[];
  resolvedAlerts: SupplyAlert[];
  highRiskShipments: HighRiskShipmentItem[];
  summary: ExceptionsSummary;
  meta: { total: number; criticalCount: number; warningCount: number };
}> {
  const qs = new URLSearchParams();
  if (params?.severity && params.severity !== 'All') qs.set('severity', params.severity);
  if (params?.status && params.status !== 'All') qs.set('status', params.status);
  const query = qs.toString();

  const res = await requestJson<{
    success: boolean;
    data: SupplyAlert[];
    resolvedAlerts?: SupplyAlert[];
    highRiskShipments?: HighRiskShipmentItem[];
    summary?: ExceptionsSummary;
    meta: { total: number; criticalCount: number; warningCount: number };
  }>(`/api/alerts${query ? `?${query}` : ''}`);

  return {
    alerts: res.data,
    resolvedAlerts: res.resolvedAlerts ?? [],
    highRiskShipments: res.highRiskShipments ?? [],
    summary: res.summary ?? {
      criticalExceptions: res.meta.criticalCount,
      warningExceptions: res.meta.warningCount,
      highRiskShipments: 0,
      delayedShipments: 0,
      missingShipments: 0,
      resolvedExceptions: 0,
    },
    meta: res.meta,
  };
}

export async function resolveExceptionAlert(
  alertId: string,
  resolutionNote?: string
): Promise<void> {
  await requestJson(`/api/alerts/${encodeURIComponent(alertId)}/resolve`, {
    method: 'PATCH',
    body: JSON.stringify(resolutionNote ? { resolutionNote } : {}),
  });
}

export async function reopenExceptionAlert(alertId: string): Promise<void> {
  await requestJson(`/api/alerts/${encodeURIComponent(alertId)}/reopen`, {
    method: 'PATCH',
  });
}

export async function fetchAssistantSuggestions(): Promise<{
  suggestions: string[];
  methodology: string;
}> {
  const res = await requestJson<{
    success: boolean;
    data: { suggestions: string[]; methodology: string };
  }>('/api/assistant/suggestions');
  return res.data;
}

export async function queryAssistant(query: string): Promise<AssistantQueryResponse> {
  const res = await requestJson<{
    success: boolean;
    data: AssistantQueryResponse;
  }>('/api/assistant/query', {
    method: 'POST',
    body: JSON.stringify({ query }),
  });
  return res.data;
}

export async function fetchSimulationStatus(): Promise<SimulationState> {
  const res = await requestJson<{ success: boolean; data: SimulationState }>(
    '/api/simulation/status'
  );
  return res.data;
}

export async function startSimulation(shipmentId?: string): Promise<SimulationState> {
  const res = await requestJson<{ success: boolean; data: SimulationState }>(
    '/api/simulation/start',
    {
      method: 'POST',
      body: JSON.stringify(shipmentId ? { shipmentId } : {}),
    }
  );
  return res.data;
}

export async function stopSimulation(): Promise<SimulationState> {
  const res = await requestJson<{ success: boolean; data: SimulationState }>(
    '/api/simulation/stop',
    {
      method: 'POST',
    }
  );
  return res.data;
}

// ==========================================
// Checkpoint 2: Inventory Predictor APIs
// ==========================================

export async function fetchInventoryOverview(
  reviewPeriodDays?: number
): Promise<InventoryOverviewData> {
  const query = reviewPeriodDays ? `?reviewPeriodDays=${reviewPeriodDays}` : '';
  const res = await requestJson<{ success: boolean; data: InventoryOverviewData }>(
    `/api/inventory/overview${query}`
  );
  return res.data;
}

export interface ListInventoryParams {
  search?: string;
  riskStatus?: 'All' | InventoryRiskCategory;
  warehouse?: string;
  reviewPeriodDays?: number;
  sortBy?:
    | 'productId'
    | 'productName'
    | 'availableStock'
    | 'daysRemaining'
    | 'averageDailyDemand'
    | 'reorderPoint'
    | 'riskStatus';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export async function fetchInventoryList(params: ListInventoryParams = {}): Promise<{
  items: InventoryItemRecord[];
  meta: PaginationMeta & { warehouses: string[] };
}> {
  const qs = new URLSearchParams();
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.riskStatus && params.riskStatus !== 'All') qs.set('riskStatus', params.riskStatus);
  if (params.warehouse && params.warehouse !== 'All') qs.set('warehouse', params.warehouse);
  if (params.reviewPeriodDays) qs.set('reviewPeriodDays', String(params.reviewPeriodDays));
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortOrder) qs.set('sortOrder', params.sortOrder);
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));

  const query = qs.toString();
  const res = await requestJson<{
    success: boolean;
    data: InventoryItemRecord[];
    meta: PaginationMeta & { warehouses: string[] };
  }>(`/api/inventory${query ? `?${query}` : ''}`);

  return { items: res.data, meta: res.meta };
}

export async function fetchInventoryById(
  id: string,
  reviewPeriodDays?: number
): Promise<InventoryItemRecord> {
  const query = reviewPeriodDays ? `?reviewPeriodDays=${reviewPeriodDays}` : '';
  const res = await requestJson<{ success: boolean; data: InventoryItemRecord }>(
    `/api/inventory/${encodeURIComponent(id)}${query}`
  );
  return res.data;
}

export async function adjustInventoryStock(
  id: string,
  payload: AdjustStockPayload
): Promise<InventoryItemRecord> {
  const res = await requestJson<{ success: boolean; data: InventoryItemRecord }>(
    `/api/inventory/${encodeURIComponent(id)}/adjust`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  return res.data;
}

export async function createReplenishmentOrder(payload: {
  productId: string;
  orderedQuantity?: number;
  originCityKey?: string;
  supplierId?: string;
  supplierName?: string;
  notes?: string;
}): Promise<{ shipment: Shipment; inventory: InventoryItemRecord }> {
  const res = await requestJson<{
    success: boolean;
    data: { shipment: Shipment; inventory: InventoryItemRecord };
  }>('/api/inventory/replenishments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function confirmReplenishmentReceipt(
  shipmentId: string,
  receivedBy = 'Warehouse Receiving Desk',
  receivedQuantity?: number
): Promise<{ shipment: Shipment; inventory: InventoryItemRecord }> {
  const res = await requestJson<{
    success: boolean;
    data: { shipment: Shipment; inventory: InventoryItemRecord };
  }>('/api/inventory/replenishments/confirm-receipt', {
    method: 'POST',
    body: JSON.stringify({
      shipmentId,
      receivedBy,
      ...(receivedQuantity !== undefined ? { receivedQuantity } : {}),
    }),
  });
  return res.data;
}

export async function cancelReplenishmentOrder(
  shipmentId: string,
  reason?: string
): Promise<void> {
  await requestJson<{ success: boolean }>(
    `/api/inventory/replenishments/${encodeURIComponent(shipmentId)}/cancel`,
    {
      method: 'PATCH',
      body: JSON.stringify({ ...(reason ? { reason } : {}) }),
    }
  );
}

// ==========================================
// Checkpoint 3: Supplier Scorecard APIs
// ==========================================

function appendWeightParams(qs: URLSearchParams, weights?: Partial<ReliabilityWeights>) {
  if (!weights) return;
  if (weights.onTimeDelivery !== undefined) qs.set('wOnTime', String(weights.onTimeDelivery));
  if (weights.orderFulfilment !== undefined) qs.set('wFulfilment', String(weights.orderFulfilment));
  if (weights.leadTimeConsistency !== undefined)
    qs.set('wConsistency', String(weights.leadTimeConsistency));
  if (weights.shipmentIssuePerformance !== undefined)
    qs.set('wIssues', String(weights.shipmentIssuePerformance));
}

export async function fetchSuppliersOverview(
  weights?: Partial<ReliabilityWeights>
): Promise<SuppliersOverviewData> {
  const qs = new URLSearchParams();
  appendWeightParams(qs, weights);
  const query = qs.toString();
  const res = await requestJson<{ success: boolean; data: SuppliersOverviewData }>(
    `/api/suppliers/overview${query ? `?${query}` : ''}`
  );
  return res.data;
}

export interface ListSuppliersParams {
  search?: string;
  status?: 'All' | SupplierStatus;
  performanceStatus?: 'All' | SupplierPerformanceStatus;
  category?: string;
  sortBy?:
    | 'reliabilityScore'
    | 'supplierName'
    | 'onTimeDeliveryRate'
    | 'orderFulfilmentRate'
    | 'averageDelayDays'
    | 'totalOrders'
    | 'completedDeliveries';
  sortOrder?: 'asc' | 'desc';
  weights?: Partial<ReliabilityWeights>;
}

export async function fetchSuppliers(params: ListSuppliersParams = {}): Promise<{
  suppliers: SupplierScorecardRecord[];
  weightsApplied: ReliabilityWeights;
}> {
  const qs = new URLSearchParams();
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.status && params.status !== 'All') qs.set('status', params.status);
  if (params.performanceStatus && params.performanceStatus !== 'All')
    qs.set('performanceStatus', params.performanceStatus);
  if (params.category && params.category !== 'All') qs.set('category', params.category);
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortOrder) qs.set('sortOrder', params.sortOrder);
  appendWeightParams(qs, params.weights);

  const query = qs.toString();
  const res = await requestJson<{
    success: boolean;
    data: SupplierScorecardRecord[];
    meta: { total: number; weightsApplied: ReliabilityWeights };
  }>(`/api/suppliers${query ? `?${query}` : ''}`);
  return { suppliers: res.data, weightsApplied: res.meta.weightsApplied };
}

export async function fetchSupplierById(
  id: string,
  weights?: Partial<ReliabilityWeights>
): Promise<SupplierScorecardRecord> {
  const qs = new URLSearchParams();
  appendWeightParams(qs, weights);
  const query = qs.toString();
  const res = await requestJson<{ success: boolean; data: SupplierScorecardRecord }>(
    `/api/suppliers/${encodeURIComponent(id)}${query ? `?${query}` : ''}`
  );
  return res.data;
}

export async function compareSuppliersApi(
  ids: string[],
  weights?: Partial<ReliabilityWeights>
): Promise<{ weightsApplied: ReliabilityWeights; suppliers: SupplierComparisonRow[] }> {
  const qs = new URLSearchParams();
  if (ids.length > 0) qs.set('ids', ids.join(','));
  appendWeightParams(qs, weights);
  const res = await requestJson<{
    success: boolean;
    data: { weightsApplied: ReliabilityWeights; suppliers: SupplierComparisonRow[] };
  }>(`/api/suppliers/compare?${qs.toString()}`);
  return res.data;
}

export async function createSupplier(
  payload: CreateSupplierPayload
): Promise<SupplierScorecardRecord> {
  const res = await requestJson<{ success: boolean; data: SupplierScorecardRecord }>(
    '/api/suppliers',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  return res.data;
}

export async function updateSupplier(
  id: string,
  payload: Partial<CreateSupplierPayload>
): Promise<SupplierScorecardRecord> {
  const res = await requestJson<{ success: boolean; data: SupplierScorecardRecord }>(
    `/api/suppliers/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }
  );
  return res.data;
}

export async function deleteSupplier(id: string): Promise<void> {
  await requestJson<{ success: boolean }>(`/api/suppliers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchSupplierRecommendations(
  productId: string
): Promise<{ recommendations: SupplierCandidateRecommendation[] }> {
  const res = await requestJson<{
    success: boolean;
    data: { recommendations: SupplierCandidateRecommendation[] };
  }>(`/api/suppliers/recommendations/${encodeURIComponent(productId)}`);
  return res.data;
}

// ==========================================
// Checkpoint 4 (Stage 4.1): Automated Inventory Monitor APIs
// ==========================================

export async function fetchMonitorStatus(): Promise<MonitorStatusSnapshot> {
  const res = await requestJson<{ success: boolean; data: MonitorStatusSnapshot }>(
    '/api/automation/inventory/status'
  );
  return res.data;
}

export async function updateMonitorPolicy(payload: {
  enabled?: boolean;
  intervalSeconds?: number;
  recoveryBufferPct?: number;
}): Promise<MonitorStatusSnapshot> {
  const res = await requestJson<{ success: boolean; data: MonitorStatusSnapshot }>(
    '/api/automation/inventory/policy',
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }
  );
  return res.data;
}

export async function triggerMonitorScan(): Promise<{
  run: MonitorRunSummary | null;
  status: MonitorStatusSnapshot;
}> {
  const res = await requestJson<{
    success: boolean;
    data: { run: MonitorRunSummary | null; status: MonitorStatusSnapshot };
  }>('/api/automation/inventory/scan', {
    method: 'POST',
  });
  return res.data;
}

export async function fetchInventoryAlerts(params?: {
  status?: 'All' | InventoryAlertStatus;
  severity?: 'All' | 'Warning' | 'Critical';
}): Promise<{ alerts: InventoryAlertRecord[]; counts: MonitorStatusSnapshot['counts'] }> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.severity) qs.set('severity', params.severity);
  const query = qs.toString();
  const res = await requestJson<{
    success: boolean;
    data: InventoryAlertRecord[];
    meta: { total: number; counts: MonitorStatusSnapshot['counts'] };
  }>(`/api/automation/inventory/alerts${query ? `?${query}` : ''}`);
  return { alerts: res.data, counts: res.meta.counts };
}

export async function acknowledgeInventoryAlert(
  alertId: string,
  acknowledgedBy = 'Operations Operator',
  note?: string
): Promise<InventoryAlertRecord> {
  const res = await requestJson<{ success: boolean; data: InventoryAlertRecord }>(
    `/api/automation/inventory/alerts/${encodeURIComponent(alertId)}/acknowledge`,
    {
      method: 'PATCH',
      body: JSON.stringify({ acknowledgedBy, ...(note ? { note } : {}) }),
    }
  );
  return res.data;
}

export async function resolveInventoryAlert(
  alertId: string,
  resolvedBy = 'Operations Operator',
  resolutionNote?: string
): Promise<InventoryAlertRecord> {
  const res = await requestJson<{ success: boolean; data: InventoryAlertRecord }>(
    `/api/automation/inventory/alerts/${encodeURIComponent(alertId)}/resolve`,
    {
      method: 'PATCH',
      body: JSON.stringify({ resolvedBy, ...(resolutionNote ? { resolutionNote } : {}) }),
    }
  );
  return res.data;
}

export async function reopenInventoryAlert(alertId: string): Promise<InventoryAlertRecord> {
  const res = await requestJson<{ success: boolean; data: InventoryAlertRecord }>(
    `/api/automation/inventory/alerts/${encodeURIComponent(alertId)}/reopen`,
    {
      method: 'PATCH',
    }
  );
  return res.data;
}

export async function confirmAlertProposal(
  alertId: string,
  confirmedBy = 'Inventory Manager'
): Promise<{ alert: InventoryAlertRecord; shipment: Shipment }> {
  const res = await requestJson<{
    success: boolean;
    data: { alert: InventoryAlertRecord; shipment: Shipment };
  }>(`/api/automation/inventory/alerts/${encodeURIComponent(alertId)}/confirm-proposal`, {
    method: 'POST',
    body: JSON.stringify({ confirmedBy }),
  });
  return res.data;
}

// ==========================================
// Checkpoint 4 (Stage 4.2A): Route Optimizer API
// ==========================================

export async function recommendSingleRoute(
  payload: RecommendRoutePayload
): Promise<SingleRouteRecommendationResponse> {
  const res = await requestJson<{
    success: boolean;
    data: SingleRouteRecommendationResponse;
  }>('/api/routes/recommend', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

// ==========================================
// Checkpoint 4 (Stage 4.2B): Multi-Stop Route Optimizer API
// ==========================================

export async function fetchRouteVehiclesCatalog(): Promise<RouteVehiclesCatalogResponse> {
  const res = await requestJson<{ success: boolean; data: RouteVehiclesCatalogResponse }>(
    '/api/routes/vehicles'
  );
  return res.data;
}

export async function optimizeMultiStopRoute(
  payload: OptimizeMultiRoutePayload
): Promise<MultiStopOptimizationResponse> {
  const res = await requestJson<{
    success: boolean;
    data: MultiStopOptimizationResponse;
  }>('/api/routes/optimize-multi', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function fetchSavedRoutePlans(limit = 10): Promise<SavedRoutePlanRecord[]> {
  const res = await requestJson<{ success: boolean; data: SavedRoutePlanRecord[] }>(
    `/api/routes/plans?limit=${limit}`
  );
  return res.data;
}

export async function saveRoutePlan(
  plan: MultiStopOptimizationResponse,
  status: 'Draft' | 'Confirmed' = 'Confirmed',
  confirmedBy = 'Logistics Coordinator'
): Promise<SavedRoutePlanRecord> {
  const res = await requestJson<{ success: boolean; data: SavedRoutePlanRecord }>(
    '/api/routes/plans',
    {
      method: 'POST',
      body: JSON.stringify({
        origin: plan.origin,
        orderedStops: plan.orderedStops,
        returnToOrigin: plan.returnToOrigin,
        vehicleKey: plan.vehicleKey,
        vehicleLabel: plan.vehicleLabel,
        vehicleCapacityKg: plan.vehicleCapacityKg,
        estimatedTotalWeightKg: plan.estimatedTotalWeightKg,
        capacityUtilizationPct: plan.capacityUtilizationPct,
        exceedsCapacity: plan.exceedsCapacity,
        excessWeightKg: plan.excessWeightKg,
        weightAssumptionNote: plan.weightAssumptionNote,
        totalDistanceKm: plan.totalDistanceKm,
        baselineDistanceKm: plan.baselineDistanceKm,
        distanceSavedKm: plan.distanceSavedKm,
        totalDurationMinutes: plan.totalDurationMinutes,
        estimatedFreightCostInr: plan.estimatedFreightCostInr,
        freightRateInrPerKm: plan.freightRateInrPerKm,
        routingSource: plan.routingSource,
        isActualRoadGeometry: plan.isActualRoadGeometry,
        provenance: plan.provenance,
        geometry: plan.geometry,
        status,
        confirmedBy,
      }),
    }
  );
  return res.data;
}
