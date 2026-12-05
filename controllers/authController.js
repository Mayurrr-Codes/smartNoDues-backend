import crypto from 'crypto';
import { z } from 'zod';
import { User, CoordinatorAssignment, Department, EmailOtp } from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  getCookieOptions,
} from '../utils/jwt.js';
import { validateStrongPassword } from '../utils/studentCredentials.js';
import { sendEmailNotification } from '../services/emailService.js';
import { buildOtpEmailContent } from '../services/brevo-email.service.js';

export const loginSchema = z.object({
  email: z.string().email('Please provide a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(12, 'New password must be at least 12 characters'),
});

export const registerHodSchema = z.object({
  name: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
  email: z.string().trim().email('Please provide a valid institutional email'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  departmentId: z.string().min(1, 'Please select a department'),
  employeeId: z.string().trim().max(40).optional(),
  otp: z.string().trim().optional(),
});

export const sendOtpSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address'),
  name: z.string().trim().max(120).optional(),
});

export const verifyOtpSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address'),
  otp: z.string().trim().regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
});

export const resetPasswordSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address'),
  otp: z.string().trim().regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
  newPassword: z.string().min(6, 'New password must be at least 6 characters'),
});

const OTP_EXPIRY_MINUTES = 10;
const MAX_OTP_ATTEMPTS = 5;

const hashOtp = (email, purpose, otp) =>
  crypto
    .createHash('sha256')
    .update(`${email.toLowerCase().trim()}:${purpose}:${String(otp).trim()}`)
    .digest('hex');

const createAndSendOtp = async ({ email, purpose, recipientName = '' }) => {
  const normalizedEmail = email.toLowerCase().trim();
  const otp = String(crypto.randomInt(100000, 1000000));
  const otpHash = hashOtp(normalizedEmail, purpose, otp);
  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

  await EmailOtp.deleteMany({ email: normalizedEmail, purpose });
  await EmailOtp.create({
    email: normalizedEmail,
    purpose,
    otpHash,
    expiresAt,
  });

  const { subject, textContent, htmlContent } = buildOtpEmailContent({
    recipientName,
    otp,
    purpose,
    expiryMinutes: OTP_EXPIRY_MINUTES,
  });

  const result = await sendEmailNotification({
    to: normalizedEmail,
    toName: recipientName || undefined,
    subject,
    text: textContent,
    html: htmlContent,
    tags: ['otp-verification', purpose.toLowerCase()],
  });

  if (result?.sent === false && !result?.skipped) {
    throw new ApiError(502, 'Failed to send OTP email. Please check your email address and try again.');
  }

  return result;
};

const verifyStoredOtp = async ({ email, purpose, otp, markVerified = true }) => {
  const normalizedEmail = email.toLowerCase().trim();
  const record = await EmailOtp.findOne({ email: normalizedEmail, purpose }).sort({ createdAt: -1 });

  if (!record || record.expiresAt < new Date()) {
    throw new ApiError(400, 'OTP has expired or was not requested. Please request a new OTP.');
  }

  if (record.attempts >= MAX_OTP_ATTEMPTS) {
    throw new ApiError(429, 'Too many invalid OTP attempts. Please request a new OTP.');
  }

  const candidateHash = hashOtp(normalizedEmail, purpose, otp);
  if (record.otpHash !== candidateHash) {
    record.attempts += 1;
    await record.save();
    throw new ApiError(400, 'Invalid OTP code. Please check and try again.');
  }

  if (markVerified && !record.verifiedAt) {
    record.verifiedAt = new Date();
    await record.save();
  }

  return record;
};

const buildUserResponse = async (userDoc) => {
  const userObj = userDoc.toObject ? userDoc.toObject() : { ...userDoc };
  delete userObj.password;
  delete userObj.refreshToken;

  let coordinatorAssignments = [];
  if (userObj.role === 'TEACHER') {
    coordinatorAssignments = await CoordinatorAssignment.find({
      teacher: userObj._id,
      status: 'ACTIVE',
    })
      .populate('department', 'name code')
      .lean();
  }

  return {
    ...userObj,
    coordinatorAssignments,
    isCoordinator: coordinatorAssignments.length > 0,
  };
};

export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email: email.toLowerCase().trim() })
    .select('+password +refreshToken')
    .populate('department', 'name code totalSemesters');

  if (!user || !user.isActive) {
    throw new ApiError(401, 'Invalid email or password.');
  }

  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    throw new ApiError(401, 'Invalid email or password.');
  }

  const payload = { sub: String(user._id), role: user.role };
  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);

  user.refreshToken = refreshToken;

  await user.save();

  res.cookie('accessToken', accessToken, getCookieOptions(15 * 60 * 1000));
  res.cookie('refreshToken', refreshToken, getCookieOptions(7 * 24 * 60 * 60 * 1000));

  const userResponse = await buildUserResponse(user);

  res.json({
    success: true,
    message: 'Logged in successfully.',
    user: userResponse,
    accessToken,
  });
});

export const refresh = asyncHandler(async (req, res) => {
  const token = req.cookies?.refreshToken;
  if (!token) {
    throw new ApiError(401, 'Refresh token missing.');
  }

  let decoded;
  try {
    decoded = verifyRefreshToken(token);
  } catch {
    throw new ApiError(401, 'Invalid or expired refresh token.');
  }

  const user = await User.findById(decoded.sub)
    .select('+refreshToken')
    .populate('department', 'name code totalSemesters');

  if (!user || !user.isActive || user.refreshToken !== token) {
    throw new ApiError(401, 'Refresh session is no longer valid.');
  }

  const payload = { sub: String(user._id), role: user.role };
  const newAccessToken = signAccessToken(payload);
  const newRefreshToken = signRefreshToken(payload);

  user.refreshToken = newRefreshToken;
  await user.save();

  res.cookie('accessToken', newAccessToken, getCookieOptions(15 * 60 * 1000));
  res.cookie('refreshToken', newRefreshToken, getCookieOptions(7 * 24 * 60 * 60 * 1000));

  const userResponse = await buildUserResponse(user);

  res.json({
    success: true,
    user: userResponse,
    accessToken: newAccessToken,
  });
});

export const logout = asyncHandler(async (req, res) => {
  const token = req.cookies?.refreshToken;
  if (token) {
    await User.findOneAndUpdate({ refreshToken: token }, { $unset: { refreshToken: 1 } });
  }

  res.clearCookie('accessToken', getCookieOptions());
  res.clearCookie('refreshToken', getCookieOptions());

  res.json({
    success: true,
    message: 'Logged out successfully.',
  });
});

export const me = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    user: req.user,
  });
});

export const updatePreferences = asyncHandler(async (req, res) => {
  const { darkMode, emailNotifications } = req.body;
  const update = {};
  if (typeof darkMode === 'boolean') update['preferences.darkMode'] = darkMode;
  if (typeof emailNotifications === 'boolean') {
    update['preferences.emailNotifications'] = emailNotifications;
  }

  const updated = await User.findByIdAndUpdate(
    req.user._id,
    { $set: update },
    { new: true }
  )
    .populate('department', 'name code totalSemesters')
    .lean();

  res.json({
    success: true,
    user: {
      ...updated,
      coordinatorAssignments: req.user.coordinatorAssignments || [],
      isCoordinator: req.user.isCoordinator || false,
    },
  });
});

export const listDepartmentsPublic = asyncHandler(async (_req, res) => {
  const departments = await Department.find({ isActive: true }).sort({ name: 1 }).lean();
  res.json({ success: true, departments });
});

export const registerHod = asyncHandler(async (req, res) => {
  const { name, email, password, departmentId, employeeId, otp } = req.body;
  const normalizedEmail = email.toLowerCase().trim();

  const existing = await User.findOne({ email: normalizedEmail }).lean();
  if (existing) {
    throw new ApiError(409, 'An account with this email already exists.');
  }

  const otpRecord = await EmailOtp.findOne({
    email: normalizedEmail,
    purpose: 'HOD_REGISTER',
  }).sort({ createdAt: -1 });

  if (!otpRecord || otpRecord.expiresAt < new Date()) {
    throw new ApiError(400, 'Please verify your email with an OTP before registering as HOD.');
  }

  if (!otpRecord.verifiedAt) {
    if (!otp || !/^\d{6}$/.test(String(otp).trim())) {
      throw new ApiError(400, 'Please verify the 6-digit email OTP before completing registration.');
    }
    await verifyStoredOtp({ email: normalizedEmail, purpose: 'HOD_REGISTER', otp });
  }

  const department = await Department.findById(departmentId).lean();
  if (!department || !department.isActive) {
    throw new ApiError(404, 'Selected department was not found.');
  }

  const hod = await User.create({
    name: name.trim(),
    email: normalizedEmail,
    password,
    role: 'HOD',
    department: department._id,
    employeeId: employeeId?.trim() || undefined,
    mustChangePassword: false,
    isActive: true,
  });

  await EmailOtp.deleteMany({ email: normalizedEmail, purpose: 'HOD_REGISTER' });

  const payload = { sub: String(hod._id), role: hod.role };
  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);
  hod.refreshToken = refreshToken;
  await hod.save();

  res.cookie('accessToken', accessToken, getCookieOptions(15 * 60 * 1000));
  res.cookie('refreshToken', refreshToken, getCookieOptions(7 * 24 * 60 * 60 * 1000));

  const populated = await User.findById(hod._id)
    .populate('department', 'name code totalSemesters');
  const userResponse = await buildUserResponse(populated);

  res.status(201).json({
    success: true,
    message: 'HOD account registered successfully.',
    user: userResponse,
    accessToken,
  });
});

export const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  const complexityError = validateStrongPassword(newPassword);
  if (complexityError) {
    throw new ApiError(400, complexityError);
  }

  if (currentPassword === newPassword) {
    throw new ApiError(400, 'New password must be different from your current password.');
  }

  const user = await User.findById(req.user._id)
    .select('+password')
    .populate('department', 'name code totalSemesters');

  if (!user || !user.isActive) {
    throw new ApiError(401, 'User account not found or inactive.');
  }

  const isMatch = await user.comparePassword(currentPassword);
  if (!isMatch) {
    throw new ApiError(400, 'Current password is incorrect.');
  }

  user.password = newPassword;
  user.mustChangePassword = false;
  user.passwordChangedAt = new Date();
  await user.save();

  const userResponse = await buildUserResponse(user);

  res.json({
    success: true,
    message: 'Password changed successfully.',
    user: userResponse,
  });
});

export const sendHodRegisterOtp = asyncHandler(async (req, res) => {
  const { email, name } = req.body;
  const normalizedEmail = email.toLowerCase().trim();

  const existing = await User.findOne({ email: normalizedEmail }).lean();
  if (existing) {
    throw new ApiError(409, 'An account with this email already exists.');
  }

  await createAndSendOtp({
    email: normalizedEmail,
    purpose: 'HOD_REGISTER',
    recipientName: name?.trim() || '',
  });

  res.json({
    success: true,
    message: 'Verification OTP sent to your institutional email.',
  });
});

export const verifyHodRegisterOtp = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;
  await verifyStoredOtp({ email, purpose: 'HOD_REGISTER', otp, markVerified: true });

  res.json({
    success: true,
    message: 'Email OTP verified. You can now complete HOD registration.',
  });
});

export const sendForgotPasswordOtp = asyncHandler(async (req, res) => {
  const { email } = req.body;
  const normalizedEmail = email.toLowerCase().trim();

  const user = await User.findOne({ email: normalizedEmail }).select('name isActive').lean();
  if (!user || !user.isActive) {
    throw new ApiError(404, 'No active account found with this email address.');
  }

  await createAndSendOtp({
    email: normalizedEmail,
    purpose: 'FORGOT_PASSWORD',
    recipientName: user.name,
  });

  res.json({
    success: true,
    message: 'Password reset OTP sent to your registered email.',
  });
});

export const verifyForgotPasswordOtp = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;
  await verifyStoredOtp({ email, purpose: 'FORGOT_PASSWORD', otp, markVerified: true });

  res.json({
    success: true,
    message: 'OTP verified. Please enter your new password.',
  });
});

export const resetPasswordWithOtp = asyncHandler(async (req, res) => {
  const { email, otp, newPassword } = req.body;
  const normalizedEmail = email.toLowerCase().trim();

  await verifyStoredOtp({ email: normalizedEmail, purpose: 'FORGOT_PASSWORD', otp, markVerified: true });

  const user = await User.findOne({ email: normalizedEmail }).select('+password +refreshToken');
  if (!user || !user.isActive) {
    throw new ApiError(404, 'User account not found or inactive.');
  }

  user.password = newPassword;
  user.mustChangePassword = false;
  user.passwordChangedAt = new Date();
  user.refreshToken = undefined;
  await user.save();

  await EmailOtp.deleteMany({ email: normalizedEmail, purpose: 'FORGOT_PASSWORD' });

  res.json({
    success: true,
    message: 'Password reset successfully. You can now sign in with your new password.',
  });
});
