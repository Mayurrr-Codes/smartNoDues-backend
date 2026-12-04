import { ApiError } from '../utils/ApiError.js';

export const validateBody = (schema) => (req, _res, next) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
    return next(
      new ApiError(400, details[0]?.message || 'Invalid request payload.', details)
    );
  }
  req.body = result.data;
  return next();
};
