import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { ApiError } from '../utils/ApiError.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const uploadsDir = path.resolve(__dirname, '../uploads');

if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const allowedMimeTypes = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeRandom = crypto.randomBytes(12).toString('hex');
    cb(null, `${Date.now()}-${safeRandom}${ext}`);
  },
});

export const uploadMiddleware = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB
    files: 5,
  },
  fileFilter: (_req, file, cb) => {
    if (!allowedMimeTypes.has(file.mimetype)) {
      return cb(
        new ApiError(
          400,
          'Unsupported file type. Allowed: PDF, JPG, PNG, WEBP, DOC, DOCX.'
        )
      );
    }
    return cb(null, true);
  },
});

const allowedBulkExtensions = new Set(['.xlsx', '.xls', '.csv', '.pdf']);
const allowedBulkMimeTypes = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'application/csv',
  'text/plain',
  'application/pdf',
  'application/octet-stream', // Some browsers send this for .xlsx/.csv
]);

export const studentImportUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowedBulkExtensions.has(ext) || !allowedBulkMimeTypes.has(file.mimetype)) {
      return cb(
        new ApiError(
          400,
          'Unsupported file format. Allowed: Excel (.xlsx, .xls), CSV (.csv), or PDF (.pdf).'
        )
      );
    }
    return cb(null, true);
  },
});
