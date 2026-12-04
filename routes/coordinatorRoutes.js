import express from 'express';
import {
  getDashboard,
  getFormResources,
  createForm,
  getForms,
  getFormById,
  updateForm,
  releaseForm,
  archiveForm,
  getStudentsMonitoring,
  sendReminder,
  formTemplateSchema,
} from '../controllers/coordinatorController.js';
import { authenticate, authorizeRoles, requireCoordinator } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = express.Router();

router.use(authenticate, authorizeRoles('TEACHER'), requireCoordinator());

router.get('/dashboard', getDashboard);
router.get('/resources', getFormResources);
router.post('/forms', validateBody(formTemplateSchema), createForm);
router.get('/forms', getForms);
router.get('/forms/:id', getFormById);
router.put('/forms/:id', validateBody(formTemplateSchema), updateForm);
router.post('/forms/:id/release', releaseForm);
router.post('/forms/:id/archive', archiveForm);
router.get('/students', getStudentsMonitoring);
router.post('/reminders', sendReminder);

export default router;
