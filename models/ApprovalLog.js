import mongoose from 'mongoose';

const approvalLogSchema = new mongoose.Schema(
  {
    application: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'NoDuesApplication',
    },
    clearanceItem: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ClearanceItem',
    },
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    actorName: {
      type: String,
      required: true,
    },
    actorRole: {
      type: String,
      required: true,
    },
    action: {
      type: String,
      required: true,
    },
    previousStatus: {
      type: String,
    },
    newStatus: {
      type: String,
    },
    remarks: {
      type: String,
      trim: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
    },
  },
  { timestamps: true }
);

approvalLogSchema.index({ application: 1, createdAt: -1 });
approvalLogSchema.index({ createdAt: -1 });

export const ApprovalLog = mongoose.model('ApprovalLog', approvalLogSchema);
