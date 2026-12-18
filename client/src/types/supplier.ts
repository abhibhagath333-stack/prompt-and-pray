import type { QuantityUnit } from '@/types/shipment';

export const SUPPLIER_STATUSES = ['Active', 'On Hold', 'Inactive'] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];

export const SUPPLIER_PERFORMANCE_STATUSES = [
  'Excellent',
  'Good',
  'Moderate',
  'Needs Improvement',
  'INSUFFICIENT DATA',
] as const;

export type SupplierPerformanceStatus = (typeof SUPPLIER_PERFORMANCE_STATUSES)[number];

export interface SupplierProductOffering {
  productCategory: string;
  unitCostInr: number;
  quantityUnit: QuantityUnit;
  available: boolean;
  leadTimeDays: number;
}

export interface ReliabilityWeights {
  onTimeDelivery: number;
  orderFulfilment: number;
  leadTimeConsistency: number;
  shipmentIssuePerformance: number;
}

export interface SupplierOrderHistoryEntry {
  orderId: string;
  shipmentId: string;
  productName: string;
  productCategory: string;
  orderedQuantity: number;
  receivedQuantity: number | null;
  quantityUnit: string;
  estimatedValueInr: number;
  lifecycleState: 'completed' | 'pending' | 'delayed' | 'missing' | 'cancelled';
  rawStatus: string;
  dispatchDate: string | null;
  promisedDate: string | null;
  actualDate: string | null;
  delayDays: number | null;
  actualLeadTimeDays: number | null;
  onTime: boolean | null;
  hadIssue: boolean;
  issueTelemetryVerified?: boolean;
  issueSummary: string | null;
}

export interface SupplierHistoricalTrendPoint {
  date: string;
  orderId: string;
  onTimePct: number;
  fulfilmentPct: number;
  delayDays: number;
}

export interface SupplierScorecardMetrics {
  totalOrders: number;
  completedDeliveries: number;
  pendingDeliveries: number;
  delayedOrders: number;
  lateDeliveriesCount?: number;
  missingShipments: number;
  cancelledOrders: number;
  unverifiedFulfilmentCount?: number;
  unverifiedIssueCount?: number;
  onTimeDeliveryRate: number | null;
  orderFulfilmentRate: number | null;
  averageDelayDays: number | null;
  shipmentIssueRate: number | null;
  leadTimeConsistencyScore: number | null;
  averageActualLeadTimeDays: number | null;
  leadTimeStdDevDays: number | null;
  totalOrderedQuantity: number;
  totalReceivedQuantity: number;
  totalOrderValueInr: number;
}

export interface SupplierScorecardRecord {
  _id?: string;
  supplierId: string;
  supplierName: string;
  contactPerson?: string;
  contactEmail?: string;
  contactPhone?: string;
  city: string;
  state: string;
  country: string;
  pinCode?: string;
  supplierCategory: string;
  productsSupplied: SupplierProductOffering[];
  availableProductCount: number;
  averagePromisedLeadTimeDays: number;
  status: SupplierStatus;
  isDemoSupplier: boolean;
  isDemo: boolean;
  datasetNamespace: string;
  notes?: string;
  metrics: SupplierScorecardMetrics;
  reliability: {
    score: number | null;
    performanceStatus: SupplierPerformanceStatus;
    thresholdMethodology: string;
    weightsApplied: ReliabilityWeights;
    insufficientDataReason: string | null;
    components: {
      onTimeDeliveryScore: number | null;
      orderFulfilmentScore: number | null;
      leadTimeConsistencyScore: number | null;
      shipmentIssueScore: number | null;
    };
    classificationReasons: string[];
  };
  metricExplanations: Record<string, string>;
  analysisTags: string[];
  orderHistory: SupplierOrderHistoryEntry[];
  historicalTrend: SupplierHistoricalTrendPoint[];
  updatedAt?: string;
}

export interface SuppliersOverviewData {
  totalSuppliers: number;
  activeSuppliers: number;
  averageOnTimeDeliveryRate: number | null;
  averageReliabilityScore: number | null;
  scoredSupplierCount: number;
  insufficientDataCount: number;
  suppliersRequiringAttention: number;
  weightsApplied: ReliabilityWeights;
  thresholdNote: string;
  performanceBreakdown: Record<SupplierPerformanceStatus, number>;
  categories: string[];
  analysis: {
    consistentOnTime: SupplierScorecardRecord[];
    frequentDelays: SupplierScorecardRecord[];
    lowFulfilment: SupplierScorecardRecord[];
    recurringIssues: SupplierScorecardRecord[];
    insufficientData: SupplierScorecardRecord[];
  };
  scorecards: SupplierScorecardRecord[];
}

export interface SupplierComparisonRow {
  supplierId: string;
  supplierName: string;
  location: string;
  status: SupplierStatus;
  isDemoSupplier: boolean;
  reliabilityScore: number | null;
  performanceStatus: SupplierPerformanceStatus;
  onTimeDeliveryRate: number | null;
  orderFulfilmentRate: number | null;
  averageDelayDays: number | null;
  leadTimeConsistencyScore: number | null;
  shipmentIssueRate: number | null;
  averagePromisedLeadTimeDays: number;
  averageActualLeadTimeDays: number | null;
  totalOrders: number;
  completedDeliveries: number;
  availableProductCount: number;
  productsSupplied: SupplierProductOffering[];
}

export interface SupplierCandidateRecommendation {
  supplierId: string;
  supplierName: string;
  city: string;
  state: string;
  isDemoSupplier: boolean;
  supplierStatus: SupplierStatus;
  productAvailable: boolean;
  unitCostInr: number;
  estimatedOrderCostInr: number;
  promisedLeadTimeDays: number;
  reliabilityScore: number | null;
  performanceStatus: SupplierPerformanceStatus;
  onTimeDeliveryRate: number | null;
  orderFulfilmentRate: number | null;
  averageDelayDays: number | null;
  compositeRankScore: number;
  recommended: boolean;
  selectionReasons: string[];
  tradeoffNote: string;
}

export interface CreateSupplierPayload {
  supplierId?: string;
  supplierName: string;
  contactPerson?: string;
  contactEmail?: string;
  contactPhone?: string;
  city: string;
  state: string;
  country?: string;
  pinCode?: string;
  supplierCategory: string;
  productsSupplied: SupplierProductOffering[];
  averagePromisedLeadTimeDays: number;
  status: SupplierStatus;
  notes?: string;
}
