import express from 'express';
import {
  getAssignments,
  getApplications,
  approveClearance,
  rejectClearance,
  reverifyClearance,
  updateTeacherScopeTasks,
  teacherApproveSchema,
  teacherRejectSchema,
  teacherScopeTasksSchema,
} from '../controllers/teacherController.js';
import { authenticate, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = express.Router();

router.use(authenticate, authorizeRoles('TEACHER', 'HOD'));

router.get('/assignments', getAssignments);
router.put(
  '/assignments/:templateId/tasks',
  validateBody(teacherScopeTasksSchema),
  updateTeacherScopeTasks
);
router.get('/applications', getApplications);
router.post(
  '/clearances/:id/approve',
  validateBody(teacherApproveSchema),
  approveClearance
);
router.post(
  '/clearances/:id/reject',
  validateBody(teacherRejectSchema),
  rejectClearance
);
router.post('/clearances/:id/reverify', reverifyClearance);

export default router;
