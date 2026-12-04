import mongoose from 'mongoose';

const feeVerificationSchema = new mongoose.Schema(
  {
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
    status: {
      type: String,
      enum: ['Paid', 'Pending', 'Under Verification'],
      default: 'Under Verification',
    },
    amountDue: {
      type: Number,
      default: 0,
      min: 0,
    },
    receiptNumber: {
      type: String,
      trim: true,
    },
    receiptFile: {
      originalName: String,
      filename: String,
      path: String,
      mimetype: String,
      size: Number,
      uploadedAt: Date,
    },
    remarks: {
      type: String,
      trim: true,
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    verifiedAt: {
      type: Date,
    },
    reverificationRequestedAt: {
      type: Date,
    },
    history: [
      {
        status: String,
        remarks: String,
        actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        actorName: String,
        timestamp: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

feeVerificationSchema.index({ student: 1, status: 1 });

export const FeeVerification = mongoose.model('FeeVerification', feeVerificationSchema);
