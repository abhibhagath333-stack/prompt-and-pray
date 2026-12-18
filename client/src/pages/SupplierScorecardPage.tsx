import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Award,
  Building2,
  CheckCircle2,
  Clock,
  GitCompareArrows,
  HelpCircle,
  Mail,
  MapPin,
  Package,
  Phone,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ApiError,
  compareSuppliersApi,
  createSupplier,
  fetchSuppliers,
  fetchSuppliersOverview,
  updateSupplier,
} from '@/lib/api';
import { HUB_PRESETS } from '@/lib/hubs';
import { formatDateTime, formatInr, formatIstDate, formatNumber } from '@/lib/utils';
import { useAppState } from '@/context/AppStateContext';
import { useToast } from '@/context/ToastContext';
import {
  SUPPLIER_PERFORMANCE_STATUSES,
  SUPPLIER_STATUSES,
  type CreateSupplierPayload,
  type ReliabilityWeights,
  type SupplierComparisonRow,
  type SupplierPerformanceStatus,
  type SupplierScorecardRecord,
  type SuppliersOverviewData,
  type SupplierStatus,
} from '@/types/supplier';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState, ErrorBanner } from '@/components/shared/StatePanels';
import {
  SupplierPerformanceBadge,
  SupplierStatusBadge,
} from '@/components/shared/StatusBadge';

type SortField =
  | 'reliabilityScore'
  | 'supplierName'
  | 'onTimeDeliveryRate'
  | 'orderFulfilmentRate'
  | 'averageDelayDays'
  | 'totalOrders'
  | 'completedDeliveries';

const DEFAULT_WEIGHTS: ReliabilityWeights = {
  onTimeDelivery: 40,
  orderFulfilment: 25,
  leadTimeConsistency: 20,
  shipmentIssuePerformance: 15,
};

export function SupplierScorecardPage() {
  const { lastMutationVersion, notifyDataChanged } = useAppState();
  const { toast } = useToast();

  const [weights, setWeights] = useState<ReliabilityWeights>(DEFAULT_WEIGHTS);
  const [showWeightsPanel, setShowWeightsPanel] = useState(false);

  const [overview, setOverview] = useState<SuppliersOverviewData | null>(null);
  const [suppliers, setSuppliers] = useState<SupplierScorecardRecord[]>([]);
  const [comparisons, setComparisons] = useState<SupplierComparisonRow[]>([]);
  const [compareIds, setCompareIds] = useState<string[]>([]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | SupplierStatus>('All');
  const [perfFilter, setPerfFilter] = useState<'All' | SupplierPerformanceStatus>('All');
  const [sortBy, setSortBy] = useState<SortField>('reliabilityScore');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [activeTab, setActiveTab] = useState<'scorecard' | 'analysis' | 'compare'>('scorecard');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  const [selectedSupplier, setSelectedSupplier] = useState<SupplierScorecardRecord | null>(null);
  const [trendSupplierId, setTrendSupplierId] = useState<string>('');

  // Create / Edit dialog state
  const [formOpen, setFormOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<SupplierScorecardRecord | null>(null);
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState('Commercial Copier & Office Paper Distributor');
  const [formCityKey, setFormCityKey] = useState('Bengaluru');
  const [formLeadTime, setFormLeadTime] = useState('4');
  const [formStatus, setFormStatus] = useState<SupplierStatus>('Active');
  const [formContactPerson, setFormContactPerson] = useState('');
  const [formContactEmail, setFormContactEmail] = useState('');
  const [formContactPhone, setFormContactPhone] = useState('');
  const [formProductCat, setFormProductCat] = useState('A4 Copier Paper');
  const [formUnitCost, setFormUnitCost] = useState('245');
  const [formBusy, setFormBusy] = useState(false);

  const loadData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError(null);
      try {
        const [ov, listRes] = await Promise.all([
          fetchSuppliersOverview(weights),
          fetchSuppliers({
            search,
            status: statusFilter,
            performanceStatus: perfFilter,
            sortBy,
            sortOrder,
            weights,
          }),
        ]);
        setOverview(ov);
        setSuppliers(listRes.suppliers);

        setCompareIds((prev) => {
          if (prev.length >= 2) return prev;
          return ov.scorecards.slice(0, 3).map((s) => s.supplierId);
        });

        setTrendSupplierId((prev) => {
          if (prev) return prev;
          const withTrends = ov.scorecards.find((s) => s.historicalTrend.length >= 2);
          return withTrends?.supplierId || '';
        });
      } catch (err) {
        const apiErr = err instanceof ApiError ? err : null;
        setError({
          message:
            apiErr?.message ||
            'Unable to reach CHAIN SIGHT Supplier Scorecard backend.',
          code: apiErr?.code,
        });
      } finally {
        setLoading(false);
      }
    },
    [weights, search, statusFilter, perfFilter, sortBy, sortOrder]
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    if (lastMutationVersion > 0) {
      void loadData(true);
    }
  }, [lastMutationVersion, loadData]);

  useEffect(() => {
    if (compareIds.length === 0) return;
    let active = true;
    compareSuppliersApi(compareIds, weights)
      .then((res) => {
        if (active) setComparisons(res.suppliers);
      })
      .catch(() => {
        if (active) setComparisons([]);
      });
    return () => {
      active = false;
    };
  }, [compareIds, weights, lastMutationVersion]);

  const toggleSort = (field: SortField) => {
    if (sortBy === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortOrder(field === 'averageDelayDays' || field === 'supplierName' ? 'asc' : 'desc');
    }
  };

  const toggleCompareSupplier = (supplierId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(supplierId)) {
        return prev.length > 1 ? prev.filter((id) => id !== supplierId) : prev;
      }
      if (prev.length >= 6) return prev;
      return [...prev, supplierId];
    });
  };

  const openCreateDialog = () => {
    setEditingSupplier(null);
    setFormName('');
    setFormCategory('Regional Paper Distributor');
    setFormCityKey('Bengaluru');
    setFormLeadTime('4');
    setFormStatus('Active');
    setFormContactPerson('');
    setFormContactEmail('');
    setFormContactPhone('');
    setFormProductCat('A4 Copier Paper');
    setFormUnitCost('245');
    setFormOpen(true);
  };

  const openEditDialog = (supplier: SupplierScorecardRecord) => {
    setEditingSupplier(supplier);
    setFormName(supplier.supplierName);
    setFormCategory(supplier.supplierCategory);
    setFormCityKey(supplier.city);
    setFormLeadTime(String(supplier.averagePromisedLeadTimeDays));
    setFormStatus(supplier.status);
    setFormContactPerson(supplier.contactPerson || '');
    setFormContactEmail(supplier.contactEmail || '');
    setFormContactPhone(supplier.contactPhone || '');
    const firstProd = supplier.productsSupplied[0];
    setFormProductCat(firstProd?.productCategory || 'A4 Copier Paper');
    setFormUnitCost(String(firstProd?.unitCostInr ?? 245));
    setFormOpen(true);
  };

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    const hub = HUB_PRESETS.find((h) => h.city === formCityKey) || HUB_PRESETS[0];
    const leadDays = Math.max(1, Number(formLeadTime) || 4);

    setFormBusy(true);
    try {
      if (editingSupplier) {
        await updateSupplier(editingSupplier.supplierId, {
          supplierName: formName.trim(),
          supplierCategory: formCategory.trim(),
          city: hub.city,
          state: hub.state,
          country: 'India',
          pinCode: hub.pinCode,
          averagePromisedLeadTimeDays: leadDays,
          status: formStatus,
          contactPerson: formContactPerson.trim() || undefined,
          contactEmail: formContactEmail.trim() || undefined,
          contactPhone: formContactPhone.trim() || undefined,
        });
        toast({
          variant: 'success',
          title: 'Supplier updated',
          description: `${formName.trim()} details saved.`,
        });
      } else {
        const payload: CreateSupplierPayload = {
          supplierName: formName.trim(),
          supplierCategory: formCategory.trim(),
          city: hub.city,
          state: hub.state,
          country: 'India',
          pinCode: hub.pinCode,
          averagePromisedLeadTimeDays: leadDays,
          status: formStatus,
          contactPerson: formContactPerson.trim() || undefined,
          contactEmail: formContactEmail.trim() || undefined,
          contactPhone: formContactPhone.trim() || undefined,
          productsSupplied: [
            {
              productCategory: formProductCat,
              unitCostInr: Math.max(0, Number(formUnitCost) || 245),
              quantityUnit: 'Reams',
              available: true,
              leadTimeDays: leadDays,
            },
          ],
        };
        const created = await createSupplier(payload);
        toast({
          variant: 'success',
          title: `Registered ${created.supplierName}`,
          description: 'New supplier starts with INSUFFICIENT DATA until 2 completed deliveries are logged.',
        });
      }
      setFormOpen(false);
      notifyDataChanged();
    } catch (err) {
      toast({
        variant: 'error',
        title: 'Supplier save failed',
        description: err instanceof Error ? err.message : 'Unable to save supplier record.',
      });
    } finally {
      setFormBusy(false);
    }
  };

  const chartData = useMemo(() => {
    if (!overview) return [];
    return overview.scorecards.map((s) => ({
      name: s.supplierName.split(' ').slice(0, 2).join(' '),
      reliability: s.reliability.score ?? 0,
      onTime: s.metrics.onTimeDeliveryRate ?? 0,
      fulfilment: s.metrics.orderFulfilmentRate ?? 0,
      insufficient: s.reliability.score === null,
    }));
  }, [overview]);

  const compareChartData = useMemo(() => {
    return comparisons.map((c) => ({
      name: c.supplierName.split(' ').slice(0, 2).join(' '),
      Reliability: c.reliabilityScore ?? 0,
      'On-Time %': c.onTimeDeliveryRate ?? 0,
      'Fulfilment %': c.orderFulfilmentRate ?? 0,
      Consistency: c.leadTimeConsistencyScore ?? 0,
    }));
  }, [comparisons]);

  const trendSupplier = useMemo(
    () => overview?.scorecards.find((s) => s.supplierId === trendSupplierId) || null,
    [overview, trendSupplierId]
  );

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-full rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-72 w-full rounded-xl" />
        <Skeleton className="h-80 w-full rounded-xl" />
      </div>
    );
  }

  if (error || !overview) {
    return (
      <ErrorBanner
        title="Supplier Scorecard Unavailable"
        message={error?.message || 'Unable to load supplier performance data.'}
        code={error?.code}
        onRetry={() => void loadData(false)}
      />
    );
  }

  const kpis = [
    {
      label: 'Total Suppliers',
      value: overview.totalSuppliers,
      subtext: `${overview.insufficientDataCount} marked INSUFFICIENT DATA`,
      icon: Building2,
      border: 'border-t-slate-500',
      iconClass: 'bg-slate-100 text-slate-700',
    },
    {
      label: 'Active Suppliers',
      value: overview.activeSuppliers,
      subtext: 'Eligible for active replenishment dispatch',
      icon: CheckCircle2,
      border: 'border-t-emerald-500',
      iconClass: 'bg-emerald-50 text-emerald-600',
    },
    {
      label: 'Avg On-Time Delivery Rate',
      value:
        overview.averageOnTimeDeliveryRate !== null
          ? `${overview.averageOnTimeDeliveryRate}%`
          : 'N/A',
      subtext: 'Completed deliveries only (pending excluded)',
      icon: Clock,
      border: 'border-t-blue-600',
      iconClass: 'bg-blue-50 text-blue-600',
    },
    {
      label: 'Avg Reliability Score',
      value:
        overview.averageReliabilityScore !== null
          ? `${overview.averageReliabilityScore}/100`
          : 'INSUFFICIENT',
      subtext: `Across ${overview.scoredSupplierCount} scored suppliers`,
      icon: Award,
      border: 'border-t-indigo-600',
      iconClass: 'bg-indigo-50 text-indigo-600',
    },
    {
      label: 'Suppliers Requiring Attention',
      value: overview.suppliersRequiringAttention,
      subtext: 'Moderate, Needs Improvement, or active incidents',
      icon: AlertTriangle,
      border: 'border-t-red-600',
      iconClass: 'bg-red-50 text-red-600',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-blue-700 border border-blue-200">
              CHECKPOINT 3 &bull; SUPPLIER SCORECARD
            </span>
            <span className="text-xs font-medium text-muted-foreground">
              Fictional Demo Indian Suppliers &bull; Application-Defined Thresholds (Non-Certified)
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            Weighted scoring from real completed shipments &amp; replenishments (
            <span className="font-mono font-medium">
              {overview.weightsApplied.onTimeDelivery}% On-Time /{' '}
              {overview.weightsApplied.orderFulfilment}% Fulfilment /{' '}
              {overview.weightsApplied.leadTimeConsistency}% Consistency /{' '}
              {overview.weightsApplied.shipmentIssuePerformance}% Issue Perf
            </span>
            ).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowWeightsPanel((prev) => !prev)}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Configure Weights
          </Button>
          <Button variant="outline" size="sm" onClick={() => void loadData(false)}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          <Button size="sm" onClick={openCreateDialog}>
            <Plus className="h-3.5 w-3.5" />
            Add Supplier
          </Button>
        </div>
      </div>

      {/* Configurable Reliability Weights Drawer */}
      {showWeightsPanel && (
        <Card className="border-blue-200 bg-blue-50/30">
          <CardContent className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Configurable Reliability Model Weights
                </h3>
                <p className="text-xs text-slate-600">
                  Weights automatically normalize to 100% on the backend. Demo bands: 90–100 Excellent,
                  75–89 Good, 60–74 Moderate, &lt;60 Needs Improvement, &lt;2 completed = INSUFFICIENT DATA.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setWeights(DEFAULT_WEIGHTS)}
              >
                Reset (40/25/20/15)
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700">
                  On-Time Delivery (%)
                </label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={weights.onTimeDelivery}
                  onChange={(e) =>
                    setWeights((w) => ({ ...w, onTimeDelivery: Number(e.target.value) || 0 }))
                  }
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700">
                  Order Fulfilment (%)
                </label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={weights.orderFulfilment}
                  onChange={(e) =>
                    setWeights((w) => ({ ...w, orderFulfilment: Number(e.target.value) || 0 }))
                  }
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700">
                  Lead-Time Consistency (%)
                </label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={weights.leadTimeConsistency}
                  onChange={(e) =>
                    setWeights((w) => ({
                      ...w,
                      leadTimeConsistency: Number(e.target.value) || 0,
                    }))
                  }
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-700">
                  Shipment Issue Perf (%)
                </label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={weights.shipmentIssuePerformance}
                  onChange={(e) =>
                    setWeights((w) => ({
                      ...w,
                      shipmentIssuePerformance: Number(e.target.value) || 0,
                    }))
                  }
                />
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* 5 Top KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <Card key={kpi.label} className={`border-t-4 ${kpi.border}`}>
              <CardContent className="p-5">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-xs font-medium text-muted-foreground">{kpi.label}</p>
                    <p className="mt-2 text-2xl font-bold tracking-tight text-slate-900">
                      {kpi.value}
                    </p>
                  </div>
                  <div className={`rounded-lg p-2.5 ${kpi.iconClass}`}>
                    <Icon className="h-5 w-5" />
                  </div>
                </div>
                <p className="mt-3 text-[11px] text-muted-foreground">{kpi.subtext}</p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Main Content Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as 'scorecard' | 'analysis' | 'compare')}
      >
        <TabsList className="bg-slate-100">
          <TabsTrigger value="scorecard">
            Scorecard Table ({suppliers.length})
          </TabsTrigger>
          <TabsTrigger value="analysis">Reliability Analysis &amp; Trends</TabsTrigger>
          <TabsTrigger value="compare">
            Compare Suppliers ({comparisons.length})
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: SCORECARD TABLE & CHART */}
        <TabsContent value="scorecard" className="space-y-6">
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <Card className="xl:col-span-8">
              <CardHeader className="pb-2">
                <CardTitle>Supplier Reliability vs. Execution Metrics</CardTitle>
                <CardDescription>
                  0–100 normalized comparison across Reliability Score, On-Time Delivery %, and Order Fulfilment %
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#64748b' }} />
                      <Tooltip
                        contentStyle={{
                          borderRadius: '8px',
                          borderColor: '#e2e8f0',
                          fontSize: '12px',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                      <Bar dataKey="reliability" name="Reliability Score" fill="#2563eb" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="onTime" name="On-Time %" fill="#10b981" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="fulfilment" name="Fulfilment %" fill="#6366f1" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>

            <Card className="xl:col-span-4">
              <CardHeader className="pb-2">
                <CardTitle>Performance Tier Summary</CardTitle>
                <CardDescription>
                  Application-defined demo thresholds across Indian vendors
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {(
                  [
                    { label: 'Excellent (90–100)', key: 'Excellent', color: 'bg-emerald-500' },
                    { label: 'Good (75–89)', key: 'Good', color: 'bg-blue-600' },
                    { label: 'Moderate (60–74)', key: 'Moderate', color: 'bg-amber-500' },
                    { label: 'Needs Improvement (<60)', key: 'Needs Improvement', color: 'bg-red-600' },
                    { label: 'INSUFFICIENT DATA (<2 completed)', key: 'INSUFFICIENT DATA', color: 'bg-slate-400' },
                  ] as const
                ).map((band) => {
                  const count = overview.performanceBreakdown[band.key] || 0;
                  const pct =
                    overview.totalSuppliers > 0
                      ? Math.round((count / overview.totalSuppliers) * 100)
                      : 0;
                  return (
                    <div key={band.key} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-700">{band.label}</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {count} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className={`h-full rounded-full ${band.color}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
                <p className="pt-2 text-[11px] text-muted-foreground border-t border-border">
                  {overview.thresholdNote}
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardContent className="p-4">
              <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <div className="relative flex-1 max-w-md">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search supplier name, ID, city, or product category..."
                    className="pl-9"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={perfFilter}
                    onChange={(e) =>
                      setPerfFilter(e.target.value as 'All' | SupplierPerformanceStatus)
                    }
                    className="h-9 rounded-md border border-input bg-white px-2.5 text-xs font-medium text-slate-700"
                  >
                    <option value="All">All Performance Tiers</option>
                    {SUPPLIER_PERFORMANCE_STATUSES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  <select
                    value={statusFilter}
                    onChange={(e) =>
                      setStatusFilter(e.target.value as 'All' | SupplierStatus)
                    }
                    className="h-9 rounded-md border border-input bg-white px-2.5 text-xs font-medium text-slate-700"
                  >
                    <option value="All">All Statuses</option>
                    {SUPPLIER_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </CardContent>

            <CardContent className="p-0 border-t border-border">
              {suppliers.length === 0 ? (
                <EmptyState
                  icon={Building2}
                  title="No matching suppliers"
                  description="Clear filters or register a new paper supplier."
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <button
                          type="button"
                          onClick={() => toggleSort('supplierName')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-slate-900"
                        >
                          Supplier Name
                          <SortIcon active={sortBy === 'supplierName'} order={sortOrder} />
                        </button>
                      </TableHead>
                      <TableHead>Location</TableHead>
                      <TableHead className="text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('totalOrders')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-slate-900"
                        >
                          Orders
                          <SortIcon active={sortBy === 'totalOrders'} order={sortOrder} />
                        </button>
                      </TableHead>
                      <TableHead className="text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('completedDeliveries')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-slate-900"
                        >
                          Completed
                          <SortIcon active={sortBy === 'completedDeliveries'} order={sortOrder} />
                        </button>
                      </TableHead>
                      <TableHead className="text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('onTimeDeliveryRate')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-slate-900"
                        >
                          On-Time Rate
                          <SortIcon active={sortBy === 'onTimeDeliveryRate'} order={sortOrder} />
                        </button>
                      </TableHead>
                      <TableHead className="text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('averageDelayDays')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-slate-900"
                        >
                          Avg Delay
                          <SortIcon active={sortBy === 'averageDelayDays'} order={sortOrder} />
                        </button>
                      </TableHead>
                      <TableHead className="text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('orderFulfilmentRate')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-slate-900"
                        >
                          Fulfilment
                          <SortIcon active={sortBy === 'orderFulfilmentRate'} order={sortOrder} />
                        </button>
                      </TableHead>
                      <TableHead className="text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('reliabilityScore')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-slate-900"
                        >
                          Score
                          <SortIcon active={sortBy === 'reliabilityScore'} order={sortOrder} />
                        </button>
                      </TableHead>
                      <TableHead>Performance Status</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {suppliers.map((s) => (
                      <TableRow
                        key={s.supplierId}
                        className="cursor-pointer"
                        onClick={() => setSelectedSupplier(s)}
                      >
                        <TableCell>
                          <div className="font-medium text-slate-900">{s.supplierName}</div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span className="font-mono text-[11px] font-semibold text-primary">
                              {s.supplierId}
                            </span>
                            <SupplierStatusBadge status={s.status} />
                            {s.isDemoSupplier && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                Fictional Demo
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs text-slate-600">
                          <div>{s.city}, {s.state}</div>
                          <div className="text-[11px] text-muted-foreground">
                            Promised: {s.averagePromisedLeadTimeDays}d lead
                          </div>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {s.metrics.totalOrders}
                          <div className="text-[10px] text-muted-foreground">
                            {s.metrics.pendingDeliveries} pending
                          </div>
                        </TableCell>
                        <TableCell className="text-right font-mono font-semibold text-slate-900">
                          {s.metrics.completedDeliveries}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {s.metrics.onTimeDeliveryRate !== null
                            ? `${s.metrics.onTimeDeliveryRate}%`
                            : '—'}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {s.metrics.averageDelayDays !== null
                            ? `${s.metrics.averageDelayDays}d`
                            : '—'}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {s.metrics.orderFulfilmentRate !== null
                            ? `${s.metrics.orderFulfilmentRate}%`
                            : '—'}
                        </TableCell>
                        <TableCell className="text-right font-mono text-sm font-bold text-slate-900">
                          {s.reliability.score !== null ? `${s.reliability.score}/100` : 'N/A'}
                        </TableCell>
                        <TableCell>
                          <SupplierPerformanceBadge status={s.reliability.performanceStatus} />
                        </TableCell>
                        <TableCell
                          className="text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-[11px]"
                              onClick={() => openEditDialog(s)}
                            >
                              Edit
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-[11px]"
                              onClick={() => setSelectedSupplier(s)}
                            >
                              Inspect
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 2: RELIABILITY ANALYSIS & REAL HISTORICAL TRENDS */}
        <TabsContent value="analysis" className="space-y-6">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <AnalysisBucketCard
              title="Consistent On-Time Deliveries"
              icon={CheckCircle2}
              tone="emerald"
              emptyText="No suppliers meet the >=85% on-time threshold yet."
              items={overview.analysis.consistentOnTime}
              onSelect={setSelectedSupplier}
            />
            <AnalysisBucketCard
              title="Frequent Delays"
              icon={Clock}
              tone="amber"
              emptyText="No suppliers show recurring delays (>=1d avg or >=2 delayed orders)."
              items={overview.analysis.frequentDelays}
              onSelect={setSelectedSupplier}
            />
            <AnalysisBucketCard
              title="Low Fulfilment Rates (<95%)"
              icon={Package}
              tone="red"
              emptyText="All scored suppliers are achieving >=95% quantity fulfilment."
              items={overview.analysis.lowFulfilment}
              onSelect={setSelectedSupplier}
            />
            <AnalysisBucketCard
              title="Recurring Shipment Issues"
              icon={AlertOctagon}
              tone="red"
              emptyText="No recurring missing/issue escalation flags detected."
              items={overview.analysis.recurringIssues}
              onSelect={setSelectedSupplier}
            />
            <AnalysisBucketCard
              title="Insufficient Performance History"
              icon={HelpCircle}
              tone="slate"
              emptyText="Every registered supplier meets the minimum completed-delivery evidence requirement."
              items={overview.analysis.insufficientData}
              onSelect={setSelectedSupplier}
            />
          </div>

          {/* Historical Performance Trend (Strictly from actual completed records) */}
          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle>Completed-Delivery Historical Trend</CardTitle>
                <CardDescription>
                  Derived exclusively from timestamped completed deliveries (never invented where insufficient records exist)
                </CardDescription>
              </div>
              <select
                value={trendSupplierId}
                onChange={(e) => setTrendSupplierId(e.target.value)}
                className="h-9 rounded-md border border-input bg-white px-3 text-xs font-medium text-slate-700"
              >
                {overview.scorecards.map((s) => (
                  <option key={s.supplierId} value={s.supplierId}>
                    {s.supplierName} ({s.historicalTrend.length} completed pts)
                  </option>
                ))}
              </select>
            </CardHeader>
            <CardContent>
              {!trendSupplier || trendSupplier.historicalTrend.length < 2 ? (
                <EmptyState
                  icon={HelpCircle}
                  title="INSUFFICIENT DATA for Historical Trend"
                  description={`${
                    trendSupplier?.supplierName || 'Selected supplier'
                  } has ${trendSupplier?.historicalTrend.length ?? 0} completed delivery records. Minimum 2 timestamped deliveries are required to plot historical trends.`}
                />
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={trendSupplier.historicalTrend}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#64748b' }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                      <Line
                        type="monotone"
                        dataKey="fulfilmentPct"
                        name="Quantity Fulfilment %"
                        stroke="#2563eb"
                        strokeWidth={2.5}
                        dot={{ r: 4 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="onTimePct"
                        name="On-Time (100 / 0)"
                        stroke="#10b981"
                        strokeWidth={2}
                        dot={{ r: 3 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TAB 3: MULTI-SUPPLIER COMPARISON */}
        <TabsContent value="compare" className="space-y-6">
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <GitCompareArrows className="h-4 w-4 text-primary" />
                <CardTitle>Select Suppliers to Compare (2–6)</CardTitle>
              </div>
              <CardDescription>
                Toggle Indian paper suppliers to compare delivery reliability, fulfilment, delay, lead-time consistency, issue rates, location, and product availability
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {overview.scorecards.map((s) => {
                const selected = compareIds.includes(s.supplierId);
                return (
                  <button
                    key={s.supplierId}
                    type="button"
                    onClick={() => toggleCompareSupplier(s.supplierId)}
                    className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                      selected
                        ? 'border-blue-600 bg-blue-50 text-blue-800 shadow-xs'
                        : 'border-border bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <span>{s.supplierName}</span>
                    <span className="font-mono text-[10px] opacity-80">
                      {s.reliability.score !== null ? `${s.reliability.score}/100` : 'INSUFF'}
                    </span>
                  </button>
                );
              })}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>Visual Benchmark Comparison</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={compareChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#64748b' }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar dataKey="Reliability" fill="#2563eb" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="On-Time %" fill="#10b981" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Fulfilment %" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Consistency" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Comparison Dimension</TableHead>
                    {comparisons.map((c) => (
                      <TableHead key={c.supplierId}>
                        <div className="font-semibold text-slate-900">{c.supplierName}</div>
                        <div className="font-mono text-[10px] text-primary">{c.supplierId}</div>
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell className="font-medium">Delivery Reliability</TableCell>
                    {comparisons.map((c) => (
                      <TableCell key={c.supplierId}>
                        <div className="font-mono font-bold text-slate-900 mb-1">
                          {c.reliabilityScore !== null ? `${c.reliabilityScore}/100` : 'N/A'}
                        </div>
                        <SupplierPerformanceBadge status={c.performanceStatus} />
                      </TableCell>
                    ))}
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">On-Time Delivery Rate</TableCell>
                    {comparisons.map((c) => (
                      <TableCell key={c.supplierId} className="font-mono">
                        {c.onTimeDeliveryRate !== null ? `${c.onTimeDeliveryRate}%` : 'INSUFFICIENT DATA'}
                      </TableCell>
                    ))}
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Order Fulfilment Rate</TableCell>
                    {comparisons.map((c) => (
                      <TableCell key={c.supplierId} className="font-mono">
                        {c.orderFulfilmentRate !== null ? `${c.orderFulfilmentRate}%` : 'INSUFFICIENT DATA'}
                      </TableCell>
                    ))}
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Average Delivery Delay</TableCell>
                    {comparisons.map((c) => (
                      <TableCell key={c.supplierId} className="font-mono">
                        {c.averageDelayDays !== null ? `${c.averageDelayDays} days` : '—'}
                      </TableCell>
                    ))}
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Lead-Time Consistency</TableCell>
                    {comparisons.map((c) => (
                      <TableCell key={c.supplierId} className="font-mono">
                        {c.leadTimeConsistencyScore !== null
                          ? `${c.leadTimeConsistencyScore}/100 (Actual ${c.averageActualLeadTimeDays}d vs ${c.averagePromisedLeadTimeDays}d)`
                          : `Promised ${c.averagePromisedLeadTimeDays}d (insufficient)`}
                      </TableCell>
                    ))}
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Shipment Issue Rate</TableCell>
                    {comparisons.map((c) => (
                      <TableCell key={c.supplierId} className="font-mono">
                        {c.shipmentIssueRate !== null ? `${c.shipmentIssueRate}%` : '—'}
                      </TableCell>
                    ))}
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Product Availability</TableCell>
                    {comparisons.map((c) => (
                      <TableCell key={c.supplierId} className="text-xs">
                        <span className="font-semibold text-slate-900">
                          {c.availableProductCount}/{c.productsSupplied.length} available
                        </span>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {c.productsSupplied.map((p) => (
                            <span
                              key={p.productCategory}
                              className={`rounded px-1.5 py-0.5 text-[10px] ${
                                p.available
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-red-50 text-red-700 border border-red-200 line-through'
                              }`}
                            >
                              {p.productCategory} ({formatInr(p.unitCostInr)})
                            </span>
                          ))}
                        </div>
                      </TableCell>
                    ))}
                  </TableRow>
                  <TableRow>
                    <TableCell className="font-medium">Supplier Location</TableCell>
                    {comparisons.map((c) => (
                      <TableCell key={c.supplierId} className="text-xs text-slate-700">
                        {c.location}
                      </TableCell>
                    ))}
                  </TableRow>
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Supplier Detail Dialog */}
      <Dialog
        open={Boolean(selectedSupplier)}
        onOpenChange={(open) => !open && setSelectedSupplier(null)}
      >
        <DialogContent className="max-w-3xl max-h-[88vh] overflow-y-auto">
          {selectedSupplier && (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-bold text-primary">
                    {selectedSupplier.supplierId}
                  </span>
                  <SupplierPerformanceBadge
                    status={selectedSupplier.reliability.performanceStatus}
                  />
                  <SupplierStatusBadge status={selectedSupplier.status} />
                  {selectedSupplier.isDemoSupplier && (
                    <span className="rounded bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 border border-amber-200">
                      FICTIONAL DEMO SUPPLIER
                    </span>
                  )}
                </div>
                <DialogTitle>{selectedSupplier.supplierName}</DialogTitle>
                <DialogDescription>
                  {selectedSupplier.supplierCategory} &bull; {selectedSupplier.city},{' '}
                  {selectedSupplier.state}, {selectedSupplier.country} (
                  {selectedSupplier.pinCode || 'PIN N/A'})
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4 text-xs">
                {/* Contact & Lead Time */}
                <div className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-slate-50 p-3 sm:grid-cols-3">
                  <div className="flex items-center gap-1.5 text-slate-700">
                    <MapPin className="h-3.5 w-3.5 text-slate-400" />
                    <span>
                      {selectedSupplier.city}, {selectedSupplier.state}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-slate-700">
                    <Mail className="h-3.5 w-3.5 text-slate-400" />
                    <span>{selectedSupplier.contactEmail || 'No email recorded'}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-slate-700">
                    <Phone className="h-3.5 w-3.5 text-slate-400" />
                    <span>{selectedSupplier.contactPhone || 'No phone recorded'}</span>
                  </div>
                </div>

                {/* Metric Cards */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  <div className="rounded-lg border p-2.5">
                    <span className="text-muted-foreground">Reliability</span>
                    <p className="font-mono text-base font-bold text-slate-900">
                      {selectedSupplier.reliability.score !== null
                        ? `${selectedSupplier.reliability.score}/100`
                        : 'INSUFFICIENT'}
                    </p>
                  </div>
                  <div className="rounded-lg border p-2.5">
                    <span className="text-muted-foreground">On-Time Rate</span>
                    <p className="font-mono text-base font-bold text-emerald-700">
                      {selectedSupplier.metrics.onTimeDeliveryRate !== null
                        ? `${selectedSupplier.metrics.onTimeDeliveryRate}%`
                        : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border p-2.5">
                    <span className="text-muted-foreground">Fulfilment Rate</span>
                    <p className="font-mono text-base font-bold text-blue-700">
                      {selectedSupplier.metrics.orderFulfilmentRate !== null
                        ? `${selectedSupplier.metrics.orderFulfilmentRate}%`
                        : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border p-2.5">
                    <span className="text-muted-foreground">Avg Delay</span>
                    <p className="font-mono text-base font-bold text-amber-700">
                      {selectedSupplier.metrics.averageDelayDays !== null
                        ? `${selectedSupplier.metrics.averageDelayDays}d`
                        : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border p-2.5">
                    <span className="text-muted-foreground">Issue Rate</span>
                    <p className="font-mono text-base font-bold text-red-700">
                      {selectedSupplier.metrics.shipmentIssueRate !== null
                        ? `${selectedSupplier.metrics.shipmentIssueRate}%`
                        : '—'}
                    </p>
                  </div>
                </div>

                {/* Classification Reasons & Explanations */}
                <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3 space-y-1.5">
                  <p className="font-semibold text-blue-950">
                    Reliability Classification Rationale:
                  </p>
                  <ul className="list-disc pl-4 space-y-0.5 text-slate-700">
                    {selectedSupplier.reliability.classificationReasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                  <p className="text-[10px] text-slate-500 pt-1">
                    {selectedSupplier.reliability.thresholdMethodology}
                  </p>
                </div>

                {/* Products Supplied */}
                <div>
                  <h4 className="mb-2 font-semibold text-slate-900">
                    Products Supplied (INR Unit Catalog)
                  </h4>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {selectedSupplier.productsSupplied.map((p) => (
                      <div
                        key={p.productCategory}
                        className="flex items-center justify-between rounded-lg border px-3 py-2"
                      >
                        <div>
                          <div className="font-medium text-slate-900">{p.productCategory}</div>
                          <div className="text-[11px] text-muted-foreground">
                            Lead Time: {p.leadTimeDays}d &bull; Unit: {p.quantityUnit}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="font-mono font-bold text-slate-900">
                            {formatInr(p.unitCostInr)}
                          </div>
                          <span
                            className={`text-[10px] font-semibold ${
                              p.available ? 'text-emerald-600' : 'text-red-600'
                            }`}
                          >
                            {p.available ? 'Available' : 'Unavailable'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Order History */}
                <div>
                  <h4 className="mb-2 font-semibold text-slate-900">
                    Order &amp; Shipment History ({selectedSupplier.orderHistory.length} total —{' '}
                    {selectedSupplier.metrics.completedDeliveries} completed
                    {(selectedSupplier.metrics.lateDeliveriesCount ?? 0) > 0
                      ? ` (${selectedSupplier.metrics.lateDeliveriesCount} arrived late)`
                      : ''}
                    , {selectedSupplier.metrics.pendingDeliveries} pending,{' '}
                    {selectedSupplier.metrics.delayedOrders} active delayed,{' '}
                    {selectedSupplier.metrics.missingShipments} missing,{' '}
                    {selectedSupplier.metrics.cancelledOrders} cancelled)
                  </h4>
                  <div className="max-h-56 overflow-y-auto rounded-lg border border-border divide-y">
                    {selectedSupplier.orderHistory.map((ord) => (
                      <div
                        key={`${ord.orderId}-${ord.shipmentId}`}
                        className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-primary">
                              {ord.orderId}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                              {ord.rawStatus}
                            </span>
                            {ord.hadIssue && (
                              <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                                Issue
                              </span>
                            )}
                          </div>
                          <div className="text-slate-700">{ord.productName}</div>
                          {ord.issueSummary && (
                            <div className="text-[11px] text-red-600">{ord.issueSummary}</div>
                          )}
                        </div>
                        <div className="text-right font-mono text-[11px] text-slate-600">
                          <div>
                            Qty:{' '}
                            {ord.receivedQuantity !== null
                              ? ord.receivedQuantity
                              : ord.lifecycleState === 'completed'
                                ? 'Awaiting Receipt'
                                : 'Pending'}{' '}
                            / {formatNumber(ord.orderedQuantity)} {ord.quantityUnit}
                          </div>
                          <div>
                            Promised: {formatIstDate(ord.promisedDate)} &bull; Actual:{' '}
                            {ord.actualDate ? formatDateTime(ord.actualDate) : 'Pending'}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Register / Edit Supplier Dialog */}
      <Dialog open={formOpen} onOpenChange={(open) => !open && setFormOpen(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingSupplier ? `Edit ${editingSupplier.supplierName}` : 'Register New Supplier'}
            </DialogTitle>
            <DialogDescription>
              Duplicate supplier names are blocked automatically. New suppliers without completed
              deliveries default to INSUFFICIENT DATA.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveSupplier} className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-700">Supplier Name *</label>
              <Input
                required
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. Kaveri Specialty Paper Co."
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Indian Hub City</label>
                <select
                  value={formCityKey}
                  onChange={(e) => setFormCityKey(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-sm"
                >
                  {HUB_PRESETS.map((h) => (
                    <option key={h.city} value={h.city}>
                      {h.city}, {h.state}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Status</label>
                <select
                  value={formStatus}
                  onChange={(e) => setFormStatus(e.target.value as SupplierStatus)}
                  className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-sm"
                >
                  {SUPPLIER_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Category</label>
                <Input
                  required
                  value={formCategory}
                  onChange={(e) => setFormCategory(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">Promised Lead Time (Days)</label>
                <Input
                  type="number"
                  min={1}
                  max={60}
                  required
                  value={formLeadTime}
                  onChange={(e) => setFormLeadTime(e.target.value)}
                />
              </div>
            </div>
            {!editingSupplier && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700">Primary Product Supplied</label>
                  <select
                    value={formProductCat}
                    onChange={(e) => setFormProductCat(e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-white px-2.5 text-sm"
                  >
                    {[
                      'A4 Copier Paper',
                      'A3 Printing Paper',
                      'Premium Office Paper',
                      'Recycled Paper',
                      'Kraft Paper',
                      'Notebook Paper',
                      'Bond Paper',
                      'Thermal Paper Rolls',
                    ].map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700">Unit Cost (INR)</label>
                  <Input
                    type="number"
                    min={0}
                    required
                    value={formUnitCost}
                    onChange={(e) => setFormUnitCost(e.target.value)}
                  />
                </div>
              </div>
            )}
            <div className="grid grid-cols-3 gap-2">
              <Input
                value={formContactPerson}
                onChange={(e) => setFormContactPerson(e.target.value)}
                placeholder="Contact Person"
              />
              <Input
                type="email"
                value={formContactEmail}
                onChange={(e) => setFormContactEmail(e.target.value)}
                placeholder="Email"
              />
              <Input
                value={formContactPhone}
                onChange={(e) => setFormContactPhone(e.target.value)}
                placeholder="Phone (+91-...)"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setFormOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={formBusy}>
                {formBusy ? 'Saving...' : editingSupplier ? 'Save Changes' : 'Register Supplier'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SortIcon({ active, order }: { active: boolean; order: 'asc' | 'desc' }) {
  if (!active) return <ArrowUpDown className="h-3 w-3 text-slate-400" />;
  return order === 'asc' ? (
    <ArrowUp className="h-3 w-3 text-primary" />
  ) : (
    <ArrowDown className="h-3 w-3 text-primary" />
  );
}

function AnalysisBucketCard({
  title,
  icon: Icon,
  tone,
  emptyText,
  items,
  onSelect,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: 'emerald' | 'amber' | 'red' | 'slate';
  emptyText: string;
  items: SupplierScorecardRecord[];
  onSelect: (supplier: SupplierScorecardRecord) => void;
}) {
  const borderClass =
    tone === 'emerald'
      ? 'border-t-emerald-500'
      : tone === 'amber'
        ? 'border-t-amber-500'
        : tone === 'red'
          ? 'border-t-red-600'
          : 'border-t-slate-400';
  const iconClass =
    tone === 'emerald'
      ? 'text-emerald-600'
      : tone === 'amber'
        ? 'text-amber-600'
        : tone === 'red'
          ? 'text-red-600'
          : 'text-slate-600';

  return (
    <Card className={`border-t-4 ${borderClass}`}>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-2">
            <Icon className={`h-4 w-4 ${iconClass}`} />
            {title}
          </CardTitle>
          <span className="font-mono text-xs font-bold text-slate-700">{items.length}</span>
        </div>
      </CardHeader>
      <CardContent className="space-y-2.5 text-xs">
        {items.length === 0 ? (
          <p className="text-muted-foreground">{emptyText}</p>
        ) : (
          items.map((s) => (
            <button
              key={s.supplierId}
              type="button"
              onClick={() => onSelect(s)}
              className="w-full rounded-lg border border-border bg-slate-50/70 p-2.5 text-left transition hover:bg-slate-100"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">{s.supplierName}</span>
                <SupplierPerformanceBadge status={s.reliability.performanceStatus} />
              </div>
              <p className="mt-1 text-[11px] text-slate-600 line-clamp-2">
                {s.reliability.classificationReasons[0]}
              </p>
            </button>
          ))
        )}
      </CardContent>
    </Card>
  );
}
