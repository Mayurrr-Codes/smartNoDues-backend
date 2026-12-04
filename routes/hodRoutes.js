import express from 'express';
import rateLimit from 'express-rate-limit';
import {
  getDashboard,
  getTeachers,
  assignCoordinator,
  getCoordinators,
  updateCoordinator,
  removeCoordinator,
  getApplications,
  getApplicationDetail,
  updateFeeVerification,
  approveApplication,
  holdApplication,
  rejectApplication,
  getReports,
  getDepartmentsAndSubjects,
  assignCoordinatorSchema,
  updateCoordinatorSchema,
  feeVerificationSchema,
  hodActionRemarkSchema,
  hodApproveSchema,
} from '../controllers/hodController.js';
import {
  parseBulkUpload,
  validatePreviewRows,
  registerSingleStudent,
  registerBulkStudents,
  getRegistrationHistory,
  getRegistrationSummary,
  resendStudentCredentials,
  resetTemporaryPassword,
  exportBulkBatchReport,
  singleStudentSchema,
  validatePreviewSchema,
  bulkRegisterSchema,
  credentialActionSchema,
} from '../controllers/hodStudentController.js';
import { authenticate, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { studentImportUploadMiddleware } from '../middleware/upload.js';

const router = express.Router();

const studentRegistrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 80,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many student registration requests. Please try again shortly.',
  },
});

router.use(authenticate, authorizeRoles('HOD'));

router.get('/dashboard', getDashboard);
router.get('/catalog', getDepartmentsAndSubjects);
router.get('/teachers', getTeachers);
router.post('/coordinators', validateBody(assignCoordinatorSchema), assignCoordinator);
router.get('/coordinators', getCoordinators);
router.put('/coordinators/:id', validateBody(updateCoordinatorSchema), updateCoordinator);
router.delete('/coordinators/:id', removeCoordinator);

router.get('/applications', getApplications);
router.get('/applications/:id', getApplicationDetail);
router.put(
  '/applications/:id/fee',
  validateBody(feeVerificationSchema),
  updateFeeVerification
);
router.post('/applications/:id/approve', validateBody(hodApproveSchema), approveApplication);
router.post('/applications/:id/hold', validateBody(hodActionRemarkSchema), holdApplication);
router.post('/applications/:id/reject', validateBody(hodActionRemarkSchema), rejectApplication);
router.get('/reports', getReports);

// Student Registration Management & Brevo Credential Delivery
router.post(
  '/students/parse-upload',
  studentRegistrationLimiter,
  studentImportUploadMiddleware.single('file'),
  parseBulkUpload
);
router.post(
  '/students/validate-preview',
  studentRegistrationLimiter,
  validateBody(validatePreviewSchema),
  validatePreviewRows
);
router.post(
  '/students/register-single',
  studentRegistrationLimiter,
  validateBody(singleStudentSchema),
  registerSingleStudent
);
router.post(
  '/students/register-bulk',
  studentRegistrationLimiter,
  validateBody(bulkRegisterSchema),
  registerBulkStudents
);
router.get('/students/registration-history', getRegistrationHistory);
router.get('/students/registration-summary', getRegistrationSummary);
router.post(
  '/students/resend-credentials',
  studentRegistrationLimiter,
  validateBody(credentialActionSchema),
  resendStudentCredentials
);
router.post(
  '/students/reset-temporary-password',
  studentRegistrationLimiter,
  validateBody(credentialActionSchema),
  resetTemporaryPassword
);
router.get('/students/reports/:batchId/export', exportBulkBatchReport);

export default router;
