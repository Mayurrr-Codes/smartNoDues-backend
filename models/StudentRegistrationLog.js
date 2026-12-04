import mongoose from 'mongoose';

const webhookEventSchema = new mongoose.Schema(
  {
    event: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    reason: { type: String, default: '' },
  },
  { _id: false }
);

const studentRegistrationLogSchema = new mongoose.Schema(
  {
    student: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    studentId: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    enrollmentNumber: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    department: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      index: true,
    },
    registeredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    registrationType: {
      type: String,
      enum: ['SINGLE', 'BULK'],
      required: true,
    },
    batchId: {
      type: String,
      trim: true,
      index: true,
    },
    accountStatus: {
      type: String,
      enum: ['ACTIVE', 'INACTIVE'],
      default: 'ACTIVE',
    },
    emailStatus: {
      type: String,
      enum: ['PENDING', 'ACCEPTED_BY_BREVO', 'DELIVERED', 'FAILED', 'BOUNCED'],
      default: 'PENDING',
      index: true,
    },
    brevoMessageId: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    emailAttempts: {
      type: Number,
      default: 0,
    },
    lastEmailAttemptAt: {
      type: Date,
    },
    lastEmailError: {
      type: String,
      default: '',
    },
    webhookEvents: [webhookEventSchema],
    idempotencyKey: {
      type: String,
      trim: true,
      sparse: true,
    },
  },
  { timestamps: true }
);

studentRegistrationLogSchema.index({ createdAt: -1 });
studentRegistrationLogSchema.index({ registeredBy: 1, createdAt: -1 });

export const StudentRegistrationLog = mongoose.model(
  'StudentRegistrationLog',
  studentRegistrationLogSchema
);
