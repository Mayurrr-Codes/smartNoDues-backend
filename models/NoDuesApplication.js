import mongoose from 'mongoose';

const noDuesApplicationSchema = new mongoose.Schema(
  {
    applicationNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    student: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    template: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'NoDuesTemplate',
      required: true,
    },
    templateVersion: {
      type: Number,
      required: true,
      default: 1,
    },
    // Immutable snapshot of form configuration at the time of application submission
    formSnapshot: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    department: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      required: true,
    },
    academicYear: {
      type: String,
      required: true,
      trim: true,
    },
    semester: {
      type: Number,
      required: true,
      min: 1,
      max: 8,
    },
    status: {
      type: String,
      enum: [
        'NOT_STARTED',
        'PENDING',
        'UNDER_REVIEW',
        'READY_FOR_HOD',
        'ON_HOLD',
        'APPROVED',
        'REJECTED',
      ],
      default: 'PENDING',
    },
    overallProgress: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    studentNote: {
      type: String,
      trim: true,
    },
    submittedAt: {
      type: Date,
      default: Date.now,
    },
    readyForHodAt: {
      type: Date,
    },
    hodRemarks: {
      type: String,
      trim: true,
    },
    hodReviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    hodReviewedAt: {
      type: Date,
    },
    certificate: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Certificate',
    },
  },
  { timestamps: true }
);

noDuesApplicationSchema.index({ student: 1, template: 1 }, { unique: true });
noDuesApplicationSchema.index({ department: 1, academicYear: 1, semester: 1, status: 1 });
noDuesApplicationSchema.index({ student: 1, createdAt: -1 });

export const NoDuesApplication = mongoose.model('NoDuesApplication', noDuesApplicationSchema);
