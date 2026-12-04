import {
  NoDuesApplication,
  ClearanceItem,
  ApprovalLog,
  User,
} from '../models/index.js';
import { createNotification, notifyMany } from './notificationService.js';

export const logApprovalAction = async ({
  applicationId,
  clearanceItemId = null,
  actor,
  action,
  previousStatus = null,
  newStatus = null,
  remarks = '',
  metadata = {},
  session = null,
}) => {
  await ApprovalLog.create(
    [
      {
        application: applicationId,
        clearanceItem: clearanceItemId,
        actor: actor._id,
        actorName: actor.name,
        actorRole: actor.role,
        action,
        previousStatus,
        newStatus,
        remarks,
        metadata,
      },
    ],
    { session }
  );
};

/**
 * Recalculates progress percentage and updates NoDuesApplication status.
 * Automatically promotes application to READY_FOR_HOD once all clearances are APPROVED.
 */
export const recalculateApplicationProgress = async (applicationId, session = null) => {
  const application = await NoDuesApplication.findById(applicationId).session(session);
  if (!application) return null;

  const items = await ClearanceItem.find({ application: applicationId }).session(session);
  const total = items.length;
  const approvedCount = items.filter((i) => i.status === 'APPROVED').length;
  const rejectedCount = items.filter((i) => i.status === 'REJECTED').length;

  const progress = total === 0 ? 0 : Math.round((approvedCount / total) * 100);
  application.overallProgress = progress;

  // Do not overwrite final APPROVED or HOD-REJECTED/ON_HOLD states unless items changed
  const prevStatus = application.status;
  if (!['APPROVED'].includes(application.status)) {
    if (total > 0 && approvedCount === total) {
      if (!['READY_FOR_HOD', 'ON_HOLD'].includes(application.status)) {
        application.status = 'READY_FOR_HOD';
        application.readyForHodAt = new Date();
      }
    } else if (rejectedCount > 0) {
      application.status = 'UNDER_REVIEW';
    } else if (approvedCount > 0) {
      application.status = 'UNDER_REVIEW';
    } else {
      application.status = 'PENDING';
    }
  }

  await application.save({ session });

  // Notify Student and HOD if it newly transitioned to READY_FOR_HOD
  if (prevStatus !== 'READY_FOR_HOD' && application.status === 'READY_FOR_HOD') {
    const hodUsers = await User.find({
      role: 'HOD',
      department: application.department,
      isActive: true,
    })
      .select('_id')
      .lean();

    const fallbackHods = hodUsers.length
      ? hodUsers
      : await User.find({ role: 'HOD', isActive: true }).select('_id').lean();

    await createNotification({
      recipient: application.student,
      type: 'ALL_CLEARANCES_COMPLETED',
      title: 'All Subject & Department Clearances Approved',
      message: `Your No-Dues application (${application.applicationNumber}) has completed all teacher & department clearances and moved to HOD for final verification.`,
      link: `/student/applications/${application._id}`,
      sendEmail: true,
    });

    await notifyMany(
      fallbackHods.map((h) => h._id),
      () => ({
        type: 'APPLICATION_READY_FOR_HOD',
        title: 'Application Ready for Final Approval',
        message: `Application ${application.applicationNumber} has completed all subject & department clearances and is awaiting HOD verification.`,
        link: `/hod/applications`,
        sendEmail: true,
      })
    );
  }

  return application;
};
