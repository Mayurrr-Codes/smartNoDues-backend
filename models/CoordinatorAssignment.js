import mongoose from 'mongoose';

const coordinatorAssignmentSchema = new mongoose.Schema(
  {
    teacher: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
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
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'REPLACED', 'REMOVED'],
      default: 'ACTIVE',
    },
    assignedAt: {
      type: Date,
      default: Date.now,
    },
    endedAt: {
      type: Date,
    },
    remarks: {
      type: String,
      trim: true,
    },
  },
  { timestamps: true }
);

// Only one ACTIVE coordinator per department + academicYear + semester
coordinatorAssignmentSchema.index(
  { department: 1, academicYear: 1, semester: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'ACTIVE' },
  }
);

coordinatorAssignmentSchema.index({ teacher: 1, status: 1 });

export const CoordinatorAssignment = mongoose.model(
  'CoordinatorAssignment',
  coordinatorAssignmentSchema
);
