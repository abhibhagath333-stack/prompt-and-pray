import { Router } from 'express';
import {
  compareSuppliers,
  createSupplier,
  deleteSupplier,
  getSupplierById,
  getSupplierRecommendationsForProduct,
  getSuppliersOverview,
  listSuppliers,
  updateSupplier,
} from '../controllers/supplierController.js';
import { requireDatabase } from '../middleware/requireDatabase.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import {
  compareSuppliersQuerySchema,
  createSupplierSchema,
  listSuppliersQuerySchema,
  updateSupplierSchema,
} from '../validators/supplierValidators.js';

const router = Router();

router.use(requireDatabase);

router.get('/overview', getSuppliersOverview);
router.get('/compare', validateQuery(compareSuppliersQuerySchema), compareSuppliers);
router.get('/recommendations/:productId', getSupplierRecommendationsForProduct);
router.get('/', validateQuery(listSuppliersQuerySchema), listSuppliers);
router.get('/:id', getSupplierById);
router.post('/', validateBody(createSupplierSchema), createSupplier);
router.patch('/:id', validateBody(updateSupplierSchema), updateSupplier);
router.delete('/:id', deleteSupplier);

export default router;
