import { z } from 'zod';
import { User, CoordinatorAssignment, Department } from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  getCookieOptions,
} from '../utils/jwt.js';
import { validateStrongPassword } from '../utils/studentCredentials.js';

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
});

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
  const { name, email, password, departmentId, employeeId } = req.body;
  const normalizedEmail = email.toLowerCase().trim();

  const existing = await User.findOne({ email: normalizedEmail }).lean();
  if (existing) {
    throw new ApiError(409, 'An account with this email already exists.');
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
