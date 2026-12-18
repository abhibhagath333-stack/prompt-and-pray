import { z } from 'zod';
import { QUANTITY_UNITS } from '../models/Shipment.js';
import { SUPPLIER_STATUSES } from '../models/Supplier.js';

export const supplierProductOfferingSchema = z.object({
  productCategory: z.string().trim().min(2).max(120),
  unitCostInr: z.number().min(0),
  quantityUnit: z.enum(QUANTITY_UNITS).default('Reams'),
  available: z.boolean().default(true),
  leadTimeDays: z.number().int().min(1).max(60),
});

export const createSupplierSchema = z.object({
  supplierId: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^SUP-[A-Z0-9-]+$/, 'supplierId must look like SUP-IN-07')
    .optional(),
  supplierName: z.string().trim().min(2).max(150),
  contactPerson: z.string().trim().max(120).optional(),
  contactEmail: z.string().trim().email('Invalid email format').optional().or(z.literal('')),
  contactPhone: z.string().trim().max(30).optional(),
  city: z.string().trim().min(2).max(100),
  state: z.string().trim().min(2).max(100),
  country: z.string().trim().default('India'),
  pinCode: z.string().trim().max(12).optional(),
  supplierCategory: z.string().trim().min(2).max(120).default('Paper Distributor'),
  productsSupplied: z.array(supplierProductOfferingSchema).default([]),
  averagePromisedLeadTimeDays: z.number().int().min(1).max(60).default(4),
  status: z.enum(SUPPLIER_STATUSES).default('Active'),
  isDemoSupplier: z.boolean().default(false),
  notes: z.string().trim().max(400).optional(),
});

export const updateSupplierSchema = createSupplierSchema
  .omit({ supplierId: true })
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one updatable field must be provided.',
  });

export const reliabilityWeightsQuerySchema = z.object({
  wOnTime: z.coerce.number().min(0).max(100).optional(),
  wFulfilment: z.coerce.number().min(0).max(100).optional(),
  wConsistency: z.coerce.number().min(0).max(100).optional(),
  wIssues: z.coerce.number().min(0).max(100).optional(),
});

export const listSuppliersQuerySchema = reliabilityWeightsQuerySchema.extend({
  search: z.string().trim().optional(),
  status: z.enum(['All', ...SUPPLIER_STATUSES]).optional(),
  performanceStatus: z
    .enum(['All', 'Excellent', 'Good', 'Moderate', 'Needs Improvement', 'INSUFFICIENT DATA'])
    .optional(),
  category: z.string().trim().optional(),
  sortBy: z
    .enum([
      'reliabilityScore',
      'supplierName',
      'onTimeDeliveryRate',
      'orderFulfilmentRate',
      'averageDelayDays',
      'totalOrders',
      'completedDeliveries',
    ])
    .default('reliabilityScore'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});

export const compareSuppliersQuerySchema = reliabilityWeightsQuerySchema.extend({
  ids: z.string().trim().optional(),
});

export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;
export type ListSuppliersQuery = z.infer<typeof listSuppliersQuerySchema>;
export type CompareSuppliersQuery = z.infer<typeof compareSuppliersQuerySchema>;
