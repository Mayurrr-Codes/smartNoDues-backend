import express from 'express';
import rateLimit from 'express-rate-limit';
import {
  login,
  logout,
  refresh,
  me,
  updatePreferences,
  listDepartmentsPublic,
  changePassword,
  loginSchema,
  changePasswordSchema,
} from '../controllers/authController.js';
import { authenticate } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = express.Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many authentication attempts. Please try again later.',
  },
});

router.post('/login', authLimiter, validateBody(loginSchema), login);
router.post('/refresh', authLimiter, refresh);
router.post('/logout', logout);
router.get('/me', authenticate, me);
router.put('/preferences', authenticate, updatePreferences);
router.post('/change-password', authenticate, validateBody(changePasswordSchema), changePassword);
router.get('/departments', listDepartmentsPublic);

export default router;
