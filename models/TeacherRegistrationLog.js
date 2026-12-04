import mongoose from 'mongoose';

const webhookEventSchema = new mongoose.Schema(
  {
    event: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    reason: { type: String, default: '' },
  },
  { _id: false }
);

const teacherRegistrationLogSchema = new mongoose.Schema(
  {
    teacher: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    employeeId: {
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
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    designation: {
      type: String,
      trim: true,
      default: 'Faculty Member',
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

teacherRegistrationLogSchema.index({ createdAt: -1 });
teacherRegistrationLogSchema.index({ registeredBy: 1, createdAt: -1 });

export const TeacherRegistrationLog = mongoose.model(
  'TeacherRegistrationLog',
  teacherRegistrationLogSchema
);
