import { User, CoordinatorAssignment } from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { verifyAccessToken } from '../utils/jwt.js';

/**
 * Authenticates request via HTTP-only accessToken cookie or Bearer Authorization header.
 * Attaches active coordinator assignments dynamically for TEACHER users.
 */
export const authenticate = asyncHandler(async (req, res, next) => {
  let token = req.cookies?.accessToken;
  if (!token && req.headers.authorization?.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    throw new ApiError(401, 'Authentication required. Please log in.');
  }

  let decoded;
  try {
    decoded = verifyAccessToken(token);
  } catch (err) {
    throw new ApiError(401, 'Session expired or invalid token.');
  }

  const user = await User.findById(decoded.sub)
    .populate('department', 'name code totalSemesters')
    .lean();

  if (!user || !user.isActive) {
    throw new ApiError(401, 'User account is inactive or no longer exists.');
  }

  let coordinatorAssignments = [];
  if (user.role === 'TEACHER') {
    coordinatorAssignments = await CoordinatorAssignment.find({
      teacher: user._id,
      status: 'ACTIVE',
    })
      .populate('department', 'name code')
      .lean();
  }

  req.user = {
    ...user,
    coordinatorAssignments,
    isCoordinator: coordinatorAssignments.length > 0,
  };

  next();
});

/**
 * Enforces primary role authorization.
 */
export const authorizeRoles = (...allowedRoles) => (req, res, next) => {
  if (!req.user) {
    return next(new ApiError(401, 'Authentication required.'));
  }
  if (!allowedRoles.includes(req.user.role)) {
    return next(
      new ApiError(403, `Access denied. Required role: ${allowedRoles.join(' or ')}.`)
    );
  }
  return next();
};

/**
 * Dynamically checks if a TEACHER has an ACTIVE CoordinatorAssignment.
 * Optionally validates against specific department, academicYear, and semester.
 */
export const requireCoordinator = (options = {}) =>
  asyncHandler(async (req, res, next) => {
    if (!req.user) {
      throw new ApiError(401, 'Authentication required.');
    }
    if (req.user.role !== 'TEACHER') {
      throw new ApiError(403, 'Coordinator access is restricted to assigned teachers.');
    }

    const activeAssignments = await CoordinatorAssignment.find({
      teacher: req.user._id,
      status: 'ACTIVE',
    })
      .populate('department', 'name code')
      .lean();

    if (!activeAssignments.length) {
      throw new ApiError(
        403,
        'You do not have any active Coordinator assignment. Contact your HOD.'
      );
    }

    req.user.coordinatorAssignments = activeAssignments;
    req.user.isCoordinator = true;

    if (options.checkScopeFromBody) {
      const { department, academicYear, semester } = req.body;
      if (department && academicYear && semester) {
        const match = activeAssignments.find(
          (a) =>
            String(a.department._id || a.department) === String(department) &&
            a.academicYear === String(academicYear) &&
            Number(a.semester) === Number(semester)
        );
        if (!match) {
          throw new ApiError(
            403,
            'You are not assigned as the active coordinator for the selected department, academic year, and semester.'
          );
        }
        req.matchedCoordinatorAssignment = match;
      }
    }

    next();
  });
