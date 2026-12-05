import express from 'express';
import rateLimit from 'express-rate-limit';
import {
  login,
  logout,
  refresh,
  me,
  updatePreferences,
  listDepartmentsPublic,
  registerHod,
  changePassword,
  loginSchema,
  registerHodSchema,
  changePasswordSchema,
} from '../controllers/authController.js';
import { authenticate } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many failed login attempts. Please try again after 15 minutes.',
  },
});

const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many session refresh requests. Please try again shortly.',
  },
});

router.post('/login', loginLimiter, validateBody(loginSchema), login);
router.post('/register-hod', loginLimiter, validateBody(registerHodSchema), registerHod);
router.post('/refresh', refreshLimiter, refresh);
router.post('/logout', logout);
router.get('/me', authenticate, me);
router.put('/preferences', authenticate, updatePreferences);
router.post('/change-password', authenticate, validateBody(changePasswordSchema), changePassword);
router.get('/departments', listDepartmentsPublic);

export default router;
