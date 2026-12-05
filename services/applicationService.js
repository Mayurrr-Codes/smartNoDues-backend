import crypto from 'crypto';
import {
  NoDuesTemplate,
  NoDuesApplication,
  ClearanceItem,
  FeeVerification,
  ApprovalLog,
  User,
} from '../models/index.js';
import { runWithOptionalTransaction } from '../config/db.js';
import { createNotification, notifyMany } from './notificationService.js';

const generateApplicationNumber = (deptCode = 'GEN', semester = 1) => {
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `APP-${year}-${deptCode}-S${semester}-${suffix}`;
};

export const buildTemplateSnapshot = (template) => ({
  title: template.title,
  version: template.version,
  startDate: template.startDate,
  lastSubmissionDate: template.lastSubmissionDate,
  instructions: template.instructions,
  eligibility: template.eligibility,
  subjects: (template.subjects || []).map((s) => ({
    subjectName: s.subjectName,
    subjectCode: s.subjectCode,
    assignedTeacher: s.assignedTeacher,
    assignedTeacherName: s.assignedTeacherName,
    requirements: s.requirements,
  })),
  departmentClearances: (template.departmentClearances || []).map((d) => ({
    departmentName: d.departmentName,
    assignedVerifier: d.assignedVerifier,
    assignedVerifierName: d.assignedVerifierName,
    requirements: d.requirements,
  })),
});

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
 * Provisions a NoDuesApplication + ClearanceItems + FeeVerification for one student and
 * one published template, idempotently (skips if application already exists).
 */
export const provisionApplicationForStudentAndTemplate = async ({
  template,
  student,
  actor = null,
  studentNote = 'Auto-assigned upon department No-Dues form release.',
  receiptNumber = '',
}) => {
  const existing = await NoDuesApplication.findOne({
    student: student._id,
    template: template._id,
  });
  if (existing) {
    return { created: false, application: existing };
  }

  const deptId = template.department?._id || template.department;
  const deptCode = template.department?.code || 'GEN';
  const formSnapshot = buildTemplateSnapshot(template);
  const applicationNumber = generateApplicationNumber(deptCode, template.semester);
  const actorDoc = actor || student;

  const createdApp = await runWithOptionalTransaction(async (session) => {
    const [application] = await NoDuesApplication.create(
      [
        {
          applicationNumber,
          student: student._id,
          template: template._id,
          templateVersion: template.version,
          formSnapshot,
          department: deptId,
          academicYear: template.academicYear,
          semester: template.semester,
          status: 'PENDING',
          overallProgress: 0,
          studentNote,
          submittedAt: new Date(),
        },
      ],
      { session }
    );

    const clearancePayloads = [];

    (template.subjects || []).forEach((sub) => {
      clearancePayloads.push({
        application: application._id,
        student: student._id,
        template: template._id,
        department: deptId,
        academicYear: template.academicYear,
        semester: template.semester,
        category: 'SUBJECT',
        subject: sub.subject || undefined,
        subjectName: sub.subjectName,
        subjectCode: sub.subjectCode,
        verifier: sub.assignedTeacher,
        status: 'PENDING',
        requirements: (sub.requirements || []).map((r) => ({
          key: r.key,
          label: r.label,
          type: r.type || 'custom',
          required: r.required,
          requiresUpload: r.requiresUpload,
          status: 'PENDING',
        })),
        history: [
          {
            action: 'ASSIGNED',
            status: 'PENDING',
            actor: actorDoc._id,
            actorName: actorDoc.name,
            remarks: 'Automatically assigned when No-Dues form was released',
            timestamp: new Date(),
          },
        ],
      });
    });

    (template.departmentClearances || []).forEach((deptClr) => {
      clearancePayloads.push({
        application: application._id,
        student: student._id,
        template: template._id,
        department: deptId,
        academicYear: template.academicYear,
        semester: template.semester,
        category: 'DEPARTMENT',
        departmentName: deptClr.departmentName,
        verifier: deptClr.assignedVerifier,
        status: 'PENDING',
        requirements: (deptClr.requirements || []).map((r) => ({
          key: r.key,
          label: r.label,
          type: r.type || 'custom',
          required: r.required,
          requiresUpload: r.requiresUpload,
          status: 'PENDING',
        })),
        history: [
          {
            action: 'ASSIGNED',
            status: 'PENDING',
            actor: actorDoc._id,
            actorName: actorDoc.name,
            remarks: 'Automatically assigned when No-Dues form was released',
            timestamp: new Date(),
          },
        ],
      });
    });

    if (clearancePayloads.length) {
      await ClearanceItem.insertMany(clearancePayloads, { session });
    }

    await FeeVerification.create(
      [
        {
          application: application._id,
          student: student._id,
          status: 'Under Verification',
          amountDue: 0,
          receiptNumber,
          remarks: receiptNumber
            ? `Receipt ${receiptNumber} submitted for verification`
            : 'Pending HOD fee verification',
          history: [
            {
              status: 'Under Verification',
              remarks: 'Initial fee verification created upon form release',
              actor: actorDoc._id,
              actorName: actorDoc.name,
              timestamp: new Date(),
            },
          ],
        },
      ],
      { session }
    );

    await logApprovalAction({
      applicationId: application._id,
      actor: actorDoc,
      action: 'APPLICATION_AUTO_ASSIGNED',
      previousStatus: 'NOT_STARTED',
      newStatus: 'PENDING',
      remarks: `Auto-assigned from released form "${template.title}" for ${student.name}`,
      session,
    });

    return application;
  });

  return { created: true, application: createdApp };
};

/**
 * Provisions applications for all eligible active students when a Coordinator releases a form.
 */
export const provisionApplicationsForReleasedTemplate = async (template, coordinatorActor) => {
  const deptId = template.department?._id || template.department;
  const eligibleSemesters = template.eligibility?.semesters?.length
    ? template.eligibility.semesters
    : [template.semester];

  const eligibleStudents = await User.find({
    role: 'STUDENT',
    isActive: true,
    department: deptId,
    semester: { $in: eligibleSemesters },
  })
    .select('_id name email enrollmentNumber semester')
    .lean();

  const createdApps = [];
  for (const student of eligibleStudents) {
    try {
      const result = await provisionApplicationForStudentAndTemplate({
        template,
        student,
        actor: coordinatorActor,
      });
      if (result.created) {
        createdApps.push({ student, application: result.application });
      }
    } catch (err) {
      if (err?.code !== 11000) {
        console.warn(
          `[Provision] Failed for student ${student.email} on template ${template._id}:`,
          err.message
        );
      }
    }
  }

  return {
    eligibleStudents,
    createdApps,
    newlyProvisionedCount: createdApps.length,
  };
};

/**
 * Ensures a student has applications for any active PUBLISHED forms matching their department & semester
 * (for students registered after a form was already released, or existing published forms).
 */
export const provisionPublishedFormsForStudent = async (student) => {
  if (!student?._id || !student.department || !student.semester) return [];

  const deptId = student.department?._id || student.department;
  const publishedForms = await NoDuesTemplate.find({
    status: 'PUBLISHED',
    department: deptId,
    $or: [{ semester: student.semester }, { 'eligibility.semesters': student.semester }],
  })
    .populate('department', 'name code')
    .lean();

  const newlyCreated = [];
  for (const tpl of publishedForms) {
    try {
      const res = await provisionApplicationForStudentAndTemplate({
        template: tpl,
        student,
        actor: null,
      });
      if (res.created) {
        newlyCreated.push({ template: tpl, application: res.application });
      }
    } catch (err) {
      if (err?.code !== 11000) {
        console.warn(`[Provision] Student sync error:`, err.message);
      }
    }
  }
  return newlyCreated;
};

/**
 * Ensures all PUBLISHED forms where a teacher is assigned have provisioned student clearances.
 */
export const syncPublishedTemplatesForTeacher = async (teacherId) => {
  const templates = await NoDuesTemplate.find({
    status: 'PUBLISHED',
    $or: [
      { 'subjects.assignedTeacher': teacherId },
      { 'departmentClearances.assignedVerifier': teacherId },
    ],
  })
    .populate('department', 'name code')
    .lean();

  for (const tpl of templates) {
    await provisionApplicationsForReleasedTemplate(tpl, null);
  }
  return templates;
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

  // Compute progress from granular requirement tasks when available so HOD sees exact completion %
  let totalTasks = 0;
  let passedTasks = 0;
  for (const item of items) {
    if (Array.isArray(item.requirements) && item.requirements.length > 0) {
      totalTasks += item.requirements.length;
      passedTasks += item.requirements.filter((r) => r.status === 'APPROVED').length;
    } else {
      totalTasks += 1;
      if (item.status === 'APPROVED') passedTasks += 1;
    }
  }

  const progress = totalTasks === 0 ? 0 : Math.round((passedTasks / totalTasks) * 100);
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
