import express from 'express';
import {
  getDashboard,
  getReleasedForms,
  submitApplication,
  getApplications,
  getApplicationById,
  resubmitClearance,
  requestFeeReverification,
  getCertificates,
  downloadCertificatePdf,
} from '../controllers/studentController.js';
import { authenticate, authorizeRoles } from '../middleware/auth.js';
import { uploadMiddleware } from '../middleware/upload.js';

const router = express.Router();

router.get('/certificates/:id/pdf', authenticate, downloadCertificatePdf);

router.use(authenticate, authorizeRoles('STUDENT'));

router.get('/dashboard', getDashboard);
router.get('/forms', getReleasedForms);
router.post('/applications', submitApplication);
router.get('/applications', getApplications);
router.get('/applications/:id', getApplicationById);
router.post(
  '/clearances/:id/resubmit',
  uploadMiddleware.array('files', 5),
  resubmitClearance
);
router.post(
  '/applications/:applicationId/fee-reverify',
  uploadMiddleware.single('receipt'),
  requestFeeReverification
);
router.get('/certificates', getCertificates);

export default router;
