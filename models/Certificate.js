import mongoose from 'mongoose';

const certificateSchema = new mongoose.Schema(
  {
    certificateId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    application: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'NoDuesApplication',
      required: true,
      unique: true,
    },
    student: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    studentName: {
      type: String,
      required: true,
    },
    enrollmentNumber: {
      type: String,
      required: true,
    },
    departmentName: {
      type: String,
      required: true,
    },
    departmentCode: {
      type: String,
    },
    semester: {
      type: Number,
      required: true,
    },
    academicYear: {
      type: String,
      required: true,
    },
    hod: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    hodName: {
      type: String,
      required: true,
    },
    approvalDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    verificationUrl: {
      type: String,
      required: true,
    },
    qrCodeDataUrl: {
      type: String,
      required: true,
    },
    pdfFilename: {
      type: String,
    },
    isValid: {
      type: Boolean,
      default: true,
    },
    revokedReason: {
      type: String,
    },
  },
  { timestamps: true }
);

certificateSchema.index({ student: 1, createdAt: -1 });

export const Certificate = mongoose.model('Certificate', certificateSchema);
