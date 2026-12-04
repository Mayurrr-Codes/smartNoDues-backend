import mongoose from 'mongoose';

const failedRecordSchema = new mongoose.Schema(
  {
    rowNumber: { type: Number },
    name: { type: String, default: '' },
    enrollmentNumber: { type: String, default: '' },
    email: { type: String, default: '' },
    reason: { type: String, required: true },
    category: {
      type: String,
      enum: [
        'DUPLICATE_ENROLLMENT',
        'DUPLICATE_EMAIL',
        'VALIDATION_ERROR',
        'ACCOUNT_CREATION_ERROR',
      ],
      default: 'VALIDATION_ERROR',
    },
  },
  { _id: false }
);

const bulkRegistrationBatchSchema = new mongoose.Schema(
  {
    batchId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    targetRole: {
      type: String,
      enum: ['STUDENT', 'TEACHER'],
      default: 'STUDENT',
      index: true,
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    department: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
    },
    fileName: {
      type: String,
      default: 'manual-upload',
    },
    fileType: {
      type: String,
      default: 'unknown',
    },
    totalRecords: { type: Number, default: 0 },
    successCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    duplicateEnrollmentCount: { type: Number, default: 0 },
    duplicateEmailCount: { type: Number, default: 0 },
    emailAcceptedCount: { type: Number, default: 0 },
    emailFailedCount: { type: Number, default: 0 },
    failedRecords: [failedRecordSchema],
    idempotencyKey: {
      type: String,
      trim: true,
      sparse: true,
      index: true,
    },
  },
  { timestamps: true }
);

export const BulkRegistrationBatch = mongoose.model(
  'BulkRegistrationBatch',
  bulkRegistrationBatchSchema
);
