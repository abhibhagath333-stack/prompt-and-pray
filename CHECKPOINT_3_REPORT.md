# CHAIN SIGHT — Checkpoint 3 Report (`The Supplier Scorecard`)

**Challenge:** Path 4 — *The Supplier Scorecard* ("Analyse supplier performance and reliability")  
**Project Directory:** `chainsight/`  
**Dataset Scope:** India Logistics Network (`india-demo-v1` namespace, INR `₹`, IST `Asia/Kolkata`, Fictional Indian Demo Suppliers)

---

## 1. Supplier Scorecard Features Implemented

1. **Supplier Management Module (`Supplier.ts`, `/api/suppliers`, `/suppliers`):**
   - Full MongoDB-backed supplier master catalog tracking `supplierId`, `supplierName` (with normalized case/whitespace duplicate blocking via `409 DUPLICATE_SUPPLIER`), contact details (`contactPerson`, `contactEmail`, `contactPhone`), Indian location (`city`, `state`, `country`, `pinCode`), `supplierCategory`, `productsSupplied[]` (product category, INR unit cost, quantity unit, lead time, availability flag), `averagePromisedLeadTimeDays`, and `status` (`Active`, `On Hold`, `Inactive`).
   - Preserves all 6 fictional Indian demo suppliers (`SUP-IN-01` through `SUP-IN-06`), clearly flagged `isDemoSupplier: true`.
2. **Evidence-Based Performance Analytics Engine (`supplierScorecardService.ts`):**
   - Deduplicates order/shipment records across `Shipment`, `ReplenishmentRecord`, and `ExceptionRecord`.
   - Explicitly separates **pending** shipments (`Processing`, `Dispatched`, `In Transit`, `Requested`) from **completed-delivery** calculations and never treats missing dates as on-time deliveries.
   - Computes **On-Time Delivery Rate**, **Order Fulfilment Rate**, **Average Delivery Delay (days)**, **Shipment Issue Rate**, **Lead-Time Consistency**, and itemized **Order History** (`completed`, `pending`, `delayed`, `missing`, `cancelled`).
3. **Configurable Weighted Reliability Score (`0–100` or `INSUFFICIENT DATA`):**
   - Default weights: `40%` On-Time Delivery, `25%` Order Fulfilment, `20%` Lead-Time Consistency, `15%` Shipment Issue Performance. Weights normalize automatically when reconfigured via UI inputs or API query params (`wOnTime`, `wFulfilment`, `wConsistency`, `wIssues`).
   - Enforces a minimum evidence guard (`MIN_COMPLETED_DELIVERIES_FOR_SCORE = 2`): suppliers with fewer than 2 completed timestamped deliveries receive `score: null` and `performanceStatus: 'INSUFFICIENT DATA'`.
4. **Supplier Scorecard Dashboard (`/suppliers` — `SupplierScorecardPage.tsx`):**
   - **5 Top KPI Cards:** Total Suppliers, Active Suppliers, Avg On-Time Delivery Rate, Avg Reliability Score, Suppliers Requiring Attention.
   - **Scorecard Table & Visualization:** Search, status filter, performance tier filter, sortable columns, Register/Edit modal, clickable Supplier Detail dialog, and Recharts bar comparison.
   - **Reliability Analysis & Real Historical Trends:** Automated buckets (*Consistent On-Time*, *Frequent Delays*, *Low Fulfilment*, *Recurring Shipment Issues*, *Insufficient Performance History*) with explicit classification reasons + chronological trend chart strictly populated only where `>= 2` completed deliveries exist.
   - **Multi-Supplier Comparison:** Interactive comparison tab evaluating reliability, on-time rate, fulfilment rate, average delay, lead-time consistency, issue rate, product availability, and Indian location side-by-side.
5. **Checkpoint 1 & Checkpoint 2 Integration:**
   - **Restock Supplier Selection:** `buildSupplierRecommendationsForItem()` evaluates multiple active suppliers carrying an inventory SKU across reliability, promised lead time (weighted higher when stock cover is tight), delivery history, availability, and INR unit cost, surfacing recommendations inside **Inventory Predictor** (`/inventory-predictor`) with one-click order dispatch (`supplierId` + `supplierName`).
   - **Partial Fulfilment & Idempotent Receipt:** `confirmReplenishmentReceipt()` accepts optional `receivedQuantity`, updates `currentStock` once (`409 DUPLICATE_RECEIPT` on repeat), records short-fulfilment issue notes, and feeds actual delivery history back into supplier scorecards.
   - **Real-Time Socket.IO (`trackingSocket.ts`):** Emits UUID-deduplicated `supplier:updated` events on supplier registration/update, shipment create/update/status/delete, simulator status transitions, and warehouse receiving confirmations.

---

## 2. Database Changes

| Model | Changes Made | Backward Compatibility |
| --- | --- | --- |
| `Supplier` *(new)* | Schema in `chainsight/server/src/models/Supplier.ts` with unique `supplierId` & `normalizedName` indexes, `productsSupplied[]`, `averagePromisedLeadTimeDays`, `status`, `isDemoSupplier`. | Separate collection; zero impact on existing records. |
| `Shipment` *(extended)* | Added optional `supplierId: string \| null` and `deliveredQuantity: number \| null`. | Optional fields with `null` defaults; all 35 existing shipments continue working unchanged. |
| `InventoryItem` *(extended)* | Added optional `supplierId: string \| null`. | Optional field with `null` default. |
| `ReplenishmentRecord` *(extended)* | Added `'Cancelled'` to `REPLENISHMENT_STATUSES`; added `supplierId`, `receivedQuantity`, `dispatchDate`, `deliveryIssueRecorded`, and `issueNote`. | Optional fields preserving all Checkpoint 2 replenishment records. |

---

## 3. Supplier Performance Metrics & Formulas

All metrics are computed deterministically in `chainsight/server/src/services/supplierScorecardService.ts`:

- **On-Time Delivery Rate (%):**
  $$\text{On-Time Delivery Rate} = \frac{\text{Completed Deliveries where } \text{actualDate} \le \text{promisedDate}}{\text{Completed Deliveries with Valid Dates}} \times 100$$
  *(Returns `null` if zero completed deliveries have timestamps; pending shipments excluded.)*
- **Order Fulfilment Rate (%):**
  $$\text{Order Fulfilment Rate} = \min\left(100, \frac{\sum \text{receivedQuantity}}{\sum \text{orderedQuantity}} \times 100\right)$$
  *(Evaluated over completed deliveries and `Cancelled` orders (`receivedQuantity = 0`); pending shipments excluded.)*
- **Average Delivery Delay (days):**
  $$\text{Average Delay} = \frac{1}{N} \sum_{i=1}^{N} \max\left(0, \frac{\text{actualDate}_i - \text{promisedDate}_i}{86\,400\,000}\right)$$
- **Shipment Issue Rate (%):**
  Percentage of non-pending supplier orders/shipments with `Delayed` status/history, `Missing` status, `Cancelled` status, logged `ExceptionRecord`, `deliveryIssueRecorded`, or short fulfilment (`receivedQuantity < orderedQuantity`).
- **Lead-Time Consistency (`0–100`):**
  Computes actual transit lead time per completed order against promised lead time (`estimatedDelivery - dispatchDate`):
  $$\text{Consistency} = \text{round}\big(\max(0, \min(100, 100 - 18 \cdot \text{MAD}_{\text{days}} - 6 \cdot \sigma_{\text{days}}))\big)$$

---

## 4. Reliability Score Formula & Classification Thresholds

- **Weighted Composite Score (`0–100`):**
  $$\text{Score} = \text{round}\big(w_{\text{ot}} \cdot \text{OnTime} + w_{\text{ful}} \cdot \text{Fulfilment} + w_{\text{lt}} \cdot \text{Consistency} + w_{\text{iss}} \cdot (100 - \text{IssueRate})\big)$$
  - Default weights: $w_{\text{ot}} = 0.40$, $w_{\text{ful}} = 0.25$, $w_{\text{lt}} = 0.20$, $w_{\text{iss}} = 0.15$.
  - Requires at least **`2` completed timestamped deliveries**; otherwise returns `score = null` (`INSUFFICIENT DATA`).
- **Application-Defined Demo Thresholds *(non-certified demo bands)*:**
  - `90–100`: **Excellent**
  - `75–89`: **Good**
  - `60–74`: **Moderate**
  - `< 60`: **Needs Improvement**
  - `< 2` completed deliveries: **INSUFFICIENT DATA**

---

## 5. Multi-Supplier Comparison & Restocking Integration

- **Comparison (`GET /api/suppliers/compare?ids=...`):** Compares selected suppliers side-by-side on Delivery Reliability, On-Time Delivery Rate, Fulfilment Rate, Average Delay, Lead-Time Consistency, Shipment Issue Rate, Product Availability (`availableProductCount` + catalog), and Location.
- **Restock Recommendations (`buildSupplierRecommendationsForItem`):** Ranks active suppliers stocking `item.productCategory` using weighted balance of Reliability Score (`INSUFFICIENT DATA` defaults cautiously to `50`), Promised Lead Time (elevated weight when stock cover is tight), On-Time Rate, Product Availability / Active Status gating, and INR Unit Cost competitiveness—never blindly picking solely on reliability score.

---

## 6. APIs Added or Changed

### New Endpoints (`/api/suppliers`)
- `GET /api/suppliers/overview`
- `GET /api/suppliers`
- `GET /api/suppliers/compare`
- `GET /api/suppliers/:id`
- `POST /api/suppliers`
- `PATCH /api/suppliers/:id`
- `GET /api/suppliers/recommendations/:productId`

### Updated Endpoints & Socket Events
- `GET /api/inventory/overview`: Now enriches `restockRecommendations[]` with `supplierRecommendations[]` and auto-switches blocked `On Hold`/`Inactive` default suppliers to eligible alternatives.
- `POST /api/inventory/replenishments`: Accepts optional `supplierId` / `supplierName`, rejects `On Hold`/`Inactive` suppliers (`400 SUPPLIER_NOT_ACTIVE`) and unavailable products, and resolves supplier lead time and INR unit cost.
- `POST /api/inventory/replenishments/confirm-receipt`: Accepts optional `receivedQuantity` to support partial fulfilment tracking.
- `PATCH /api/inventory/replenishments/:shipmentId/cancel`: Cancels unconfirmed replenishment orders, drops incoming inventory expectation, and records `'Cancelled'` status in supplier metrics.
- `DELETE /api/suppliers/:id`: Deletes unused user-created suppliers while guarding referenced ones (`409 SUPPLIER_IN_USE`).
- Socket.IO: Added `supplier:updated` event in `trackingSocket.ts` with bounded 250-event client deduplication.

---

## 7. Tests Executed & Results

| Check | Command | Scope & Method | Observed Result |
| --- | --- | --- | --- |
| Backend TypeScript Build | `cd chainsight/server; npm run build` | `tsc` | **Exited 0** (`0` errors). |
| Complete Backend & Integration Test Suite | `cd chainsight/server; npm test` | `tsx --test` across `shipments.api.test.ts`, `realtime.socket.test.ts`, `intelligence.test.ts`, `india.dataset.test.ts`, `inventory.test.ts`, `suppliers.test.ts` (`mongodb-memory-server` + `socket.io-client`) | **37/37 tests passed across 7 suites** (`0` failed, `4.03s`). Covers all Checkpoint 3 test cases, audit fixes (unconfirmed delivered fulfilment exclusion, non-overlapping status bucket invariant, symmetric late-issue detection, `On Hold` dispatch guard, shipment rename/delete sync, replenishment cancel, partial receipt fulfilment, Socket.IO `supplier:updated`), plus Checkpoint 1 & 2 regression. |
| Frontend TypeScript + Vite Build | `cd chainsight/client; npm run build` | `tsc -b && vite build` | **Exited 0** (`2157` modules transformed, built cleanly). |
| Live MongoDB Atlas Idempotent Seed | `cd chainsight/server; npm run seed -- --refresh-demo` | Executed against configured Atlas cluster (`chainsight`) | **Exited 0**: `shipmentsInserted=0, suppliersInserted=6, inventoryInserted=0, replenishmentsInserted=14, removedLegacyUS=0, preservedUserRecords=2`. |
| Live Server API Verification | `Invoke-RestMethod http://localhost:5000/api/suppliers/overview` & `/api/suppliers/recommendations/INV-NAG-A3-10` | Live Express + Atlas API probe | Returned HTTP `200`: `totalSuppliers: 6`, `activeSuppliers: 5`, `avgOnTime: 60%`, `avgReliability: 68`; verified live score distribution (`SUP-IN-02` `95 Excellent`, `SUP-IN-03` `77 Good`, `SUP-IN-01` `75 Good`, `SUP-IN-04` `54 Needs Improvement`, `SUP-IN-06` `38 Needs Improvement`, `SUP-IN-05` `INSUFFICIENT DATA`). |

---

## 8. Remaining Limitations

1. **Application-Defined Demo Weights & Thresholds:** Performance tiers (`90–100 Excellent`, etc.) and weights (`40/25/20/15`) are demo heuristics calibrated for the paper supply-chain dataset, not ISO/industry-certified vendor ratings.
2. **Historical Replenishment Baseline Uses Demo Dates:** Completed-delivery history (`REP-HIST-3001..3014`) consists of explicitly labeled synthetic demo order records seeded relative to the seed execution date until live procurement orders accumulate.
3. **Headless Browser UI Walkthrough Not Re-Run:** Frontend TypeScript compilation (`tsc -b`), Vite bundling (`vite build`), and backend live JSON integration ran cleanly; interactive visual clicks on the new `/suppliers` page were not run inside the automated browser after earlier user browser takeover.
