import mongoose from 'mongoose';

const requirementSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ['assignment', 'presentation', 'practical', 'lab_record', 'attendance', 'project', 'custom'],
      default: 'custom',
    },
    required: { type: Boolean, default: true },
    requiresUpload: { type: Boolean, default: false },
  },
  { _id: false }
);

const subjectConfigSchema = new mongoose.Schema(
  {
    subject: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Subject',
    },
    subjectName: { type: String, required: true, trim: true },
    subjectCode: { type: String, required: true, trim: true, uppercase: true },
    assignedTeacher: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    assignedTeacherName: { type: String, trim: true },
    requirements: {
      type: [requirementSchema],
      default: [],
    },
  },
  { _id: true }
);

const departmentClearanceConfigSchema = new mongoose.Schema(
  {
    departmentName: {
      type: String,
      required: true,
      trim: true,
    },
    assignedVerifier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    assignedVerifierName: { type: String, trim: true },
    requirements: {
      type: [requirementSchema],
      default: [],
    },
  },
  { _id: true }
);

const noDuesTemplateSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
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
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    coordinatorAssignment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CoordinatorAssignment',
      required: true,
    },
    startDate: {
      type: Date,
      required: true,
    },
    lastSubmissionDate: {
      type: Date,
      required: true,
    },
    eligibility: {
      semesters: { type: [Number], default: [] },
      minAttendance: { type: Number, default: 75, min: 0, max: 100 },
      batch: { type: String, trim: true, default: 'Regular' },
      description: { type: String, trim: true },
    },
    instructions: {
      type: String,
      trim: true,
    },
    subjects: {
      type: [subjectConfigSchema],
      default: [],
    },
    departmentClearances: {
      type: [departmentClearanceConfigSchema],
      default: [],
    },
    status: {
      type: String,
      enum: ['DRAFT', 'PUBLISHED', 'COMPLETED', 'ARCHIVED', 'SUPERSEDED'],
      default: 'DRAFT',
    },
    version: {
      type: Number,
      default: 1,
    },
    publishedAt: {
      type: Date,
    },
    hodVerifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    hodVerifiedAt: {
      type: Date,
    },
    hodClosureRemarks: {
      type: String,
      trim: true,
    },
    closedAt: {
      type: Date,
    },
    archivedAt: {
      type: Date,
    },
    supersededBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'NoDuesTemplate',
    },
  },
  { timestamps: true }
);

// Prevent duplicate active (DRAFT or PUBLISHED) forms for same department + academicYear + semester
noDuesTemplateSchema.index(
  { department: 1, academicYear: 1, semester: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['DRAFT', 'PUBLISHED'] } },
  }
);

export const NoDuesTemplate = mongoose.model('NoDuesTemplate', noDuesTemplateSchema);
