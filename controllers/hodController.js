import { z } from 'zod';
import mongoose from 'mongoose';
import PDFDocument from 'pdfkit';
import {
  User,
  Department,
  Subject,
  CoordinatorAssignment,
  NoDuesTemplate,
  NoDuesApplication,
  ClearanceItem,
  FeeVerification,
  ApprovalLog,
  Certificate,
} from '../models/index.js';
import { runWithOptionalTransaction } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { createNotification } from '../services/notificationService.js';
import { createAndIssueCertificate } from '../services/certificateService.js';
import { logApprovalAction } from '../services/applicationService.js';

export const assignCoordinatorSchema = z.object({
  teacherId: z.string().min(1, 'Teacher is required'),
  departmentId: z.string().min(1, 'Department is required'),
  academicYear: z.string().min(4, 'Academic year is required'),
  semester: z.coerce.number().int().min(1).max(8),
  remarks: z.string().max(300).optional(),
});

export const updateCoordinatorSchema = z.object({
  teacherId: z.string().min(1, 'Teacher is required'),
  remarks: z.string().max(300).optional(),
});

export const feeVerificationSchema = z.object({
  status: z.enum(['Paid', 'Pending', 'Under Verification']),
  amountDue: z.coerce.number().min(0).optional(),
  receiptNumber: z.string().max(100).optional(),
  remarks: z.string().max(500).optional(),
});

export const hodActionRemarkSchema = z.object({
  remarks: z.string().trim().min(3, 'Remarks are mandatory (minimum 3 characters)'),
});

export const hodApproveSchema = z.object({
  remarks: z.string().max(500).optional(),
});

export const hodVerifyCloseFormSchema = z.object({
  remarks: z.string().max(500).optional(),
  forceClose: z.boolean().optional(),
});

const getHodDepartmentId = (req) => req.user?.department?._id || req.user?.department;

export const getDashboard = asyncHandler(async (req, res) => {
  const hodDeptId = getHodDepartmentId(req);
  const hodDeptObjId = new mongoose.Types.ObjectId(String(hodDeptId));
  const appFilter = { department: hodDeptObjId };

  const [
    totalStudents,
    totalTeachers,
    activeCoordinators,
    totalRequests,
    approvedRequests,
    pendingRequests,
    rejectedRequests,
    onHoldRequests,
    readyForHodRequests,
    departmentAnalytics,
    semesterAnalytics,
    recentActivities,
    departments,
    studentProgressApps,
  ] = await Promise.all([
    User.countDocuments({ role: 'STUDENT', isActive: true, department: hodDeptId }),
    User.countDocuments({ role: 'TEACHER', isActive: true, department: hodDeptId }),
    CoordinatorAssignment.countDocuments({ status: 'ACTIVE', department: hodDeptId }),
    NoDuesApplication.countDocuments(appFilter),
    NoDuesApplication.countDocuments({ ...appFilter, status: 'APPROVED' }),
    NoDuesApplication.countDocuments({
      ...appFilter,
      status: { $in: ['PENDING', 'UNDER_REVIEW', 'READY_FOR_HOD'] },
    }),
    NoDuesApplication.countDocuments({ ...appFilter, status: 'REJECTED' }),
    NoDuesApplication.countDocuments({ ...appFilter, status: 'ON_HOLD' }),
    NoDuesApplication.countDocuments({ ...appFilter, status: 'READY_FOR_HOD' }),
    NoDuesApplication.aggregate([
      { $match: appFilter },
      {
        $group: {
          _id: '$department',
          total: { $sum: 1 },
          approved: { $sum: { $cond: [{ $eq: ['$status', 'APPROVED'] }, 1, 0] } },
          pending: {
            $sum: {
              $cond: [
                { $in: ['$status', ['PENDING', 'UNDER_REVIEW', 'READY_FOR_HOD', 'ON_HOLD']] },
                1,
                0,
              ],
            },
          },
          rejected: { $sum: { $cond: [{ $eq: ['$status', 'REJECTED'] }, 1, 0] } },
        },
      },
      {
        $lookup: {
          from: 'departments',
          localField: '_id',
          foreignField: '_id',
          as: 'department',
        },
      },
      { $unwind: '$department' },
      {
        $project: {
          _id: 0,
          departmentId: '$department._id',
          name: '$department.name',
          code: '$department.code',
          total: 1,
          approved: 1,
          pending: 1,
          rejected: 1,
        },
      },
      { $sort: { name: 1 } },
    ]),
    NoDuesApplication.aggregate([
      { $match: appFilter },
      {
        $group: {
          _id: '$semester',
          total: { $sum: 1 },
          approved: { $sum: { $cond: [{ $eq: ['$status', 'APPROVED'] }, 1, 0] } },
          pending: {
            $sum: {
              $cond: [
                { $in: ['$status', ['PENDING', 'UNDER_REVIEW', 'READY_FOR_HOD', 'ON_HOLD']] },
                1,
                0,
              ],
            },
          },
          rejected: { $sum: { $cond: [{ $eq: ['$status', 'REJECTED'] }, 1, 0] } },
        },
      },
      {
        $project: {
          _id: 0,
          semester: { $concat: ['Sem ', { $toString: '$_id' }] },
          semesterNumber: '$_id',
          total: 1,
          approved: 1,
          pending: 1,
          rejected: 1,
        },
      },
      { $sort: { semesterNumber: 1 } },
    ]),
    ApprovalLog.find()
      .sort({ createdAt: -1 })
      .limit(20)
      .populate({
        path: 'application',
        select: 'applicationNumber department',
        match: { department: hodDeptId },
      })
      .lean()
      .then((logs) => logs.filter((l) => l.application).slice(0, 12)),
    Department.find({ _id: hodDeptId, isActive: true }).sort({ name: 1 }).lean(),
    NoDuesApplication.find(appFilter)
      .populate('student', 'name email enrollmentNumber semester')
      .populate('department', 'name code')
      .populate('certificate', 'certificateId approvalDate')
      .sort({ updatedAt: -1 })
      .limit(15)
      .lean(),
  ]);

  const dashAppIds = studentProgressApps.map((a) => a._id);
  const [dashClearanceAgg, dashFees] = dashAppIds.length
    ? await Promise.all([
        ClearanceItem.aggregate([
          { $match: { application: { $in: dashAppIds } } },
          {
            $group: {
              _id: '$application',
              total: { $sum: 1 },
              approved: { $sum: { $cond: [{ $eq: ['$status', 'APPROVED'] }, 1, 0] } },
              rejected: { $sum: { $cond: [{ $eq: ['$status', 'REJECTED'] }, 1, 0] } },
              pending: {
                $sum: {
                  $cond: [
                    { $in: ['$status', ['PENDING', 'UNDER_REVIEW', 'NOT_STARTED']] },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ]),
        FeeVerification.find({ application: { $in: dashAppIds } }).lean(),
      ])
    : [[], []];

  const dashClrMap = new Map(dashClearanceAgg.map((c) => [String(c._id), c]));
  const dashFeeMap = new Map(dashFees.map((f) => [String(f.application), f]));

  const studentProgressList = studentProgressApps.map((a) => ({
    ...a,
    clearanceSummary: dashClrMap.get(String(a._id)) || {
      total: 0,
      approved: 0,
      rejected: 0,
      pending: 0,
    },
    feeVerification: dashFeeMap.get(String(a._id)) || null,
  }));

  res.json({
    success: true,
    stats: {
      totalStudents,
      totalTeachers,
      totalCoordinators: activeCoordinators,
      totalRequests,
      approvedRequests,
      pendingRequests,
      rejectedRequests,
      onHoldRequests,
      readyForHodRequests,
    },
    departmentAnalytics,
    semesterAnalytics,
    recentActivities,
    departments,
    studentProgressList,
  });
});

export const getTeachers = asyncHandler(async (req, res) => {
  const { search } = req.query;
  const hodDeptId = getHodDepartmentId(req);
  const query = { role: 'TEACHER', isActive: true, department: hodDeptId };
  if (search) {
    query.$or = [
      { name: { $regex: search, $options: 'i' } },
      { email: { $regex: search, $options: 'i' } },
      { employeeId: { $regex: search, $options: 'i' } },
    ];
  }

  const teachers = await User.find(query)
    .populate('department', 'name code')
    .sort({ name: 1 })
    .lean();

  const activeAssignments = await CoordinatorAssignment.find({
    status: 'ACTIVE',
    teacher: { $in: teachers.map((t) => t._id) },
  })
    .populate('department', 'name code')
    .lean();

  const assignmentsByTeacher = new Map();
  activeAssignments.forEach((a) => {
    const key = String(a.teacher);
    if (!assignmentsByTeacher.has(key)) assignmentsByTeacher.set(key, []);
    assignmentsByTeacher.get(key).push(a);
  });

  const enriched = teachers.map((t) => ({
    ...t,
    activeCoordinations: assignmentsByTeacher.get(String(t._id)) || [],
  }));

  res.json({ success: true, teachers: enriched });
});

export const assignCoordinator = asyncHandler(async (req, res) => {
  const { teacherId, departmentId, academicYear, semester, remarks } = req.body;
  const hodDeptId = getHodDepartmentId(req);
  if (departmentId && String(departmentId) !== String(hodDeptId)) {
    throw new ApiError(403, 'You can only assign coordinators within your own department.');
  }

  const [teacher, department] = await Promise.all([
    User.findById(teacherId),
    Department.findById(hodDeptId),
  ]);

  if (!teacher || teacher.role !== 'TEACHER' || !teacher.isActive) {
    throw new ApiError(400, 'Selected user is not an active teacher.');
  }
  if (!department || !department.isActive) {
    throw new ApiError(404, 'Department not found.');
  }

  if (String(teacher.department) !== String(department._id)) {
    throw new ApiError(
      400,
      'Selected teacher does not belong to the chosen department.'
    );
  }

  const existingActive = await CoordinatorAssignment.findOne({
    department: department._id,
    academicYear,
    semester,
    status: 'ACTIVE',
  });

  let replacedTeacherId = null;

  const newAssignment = await runWithOptionalTransaction(async (session) => {
    if (existingActive) {
      if (String(existingActive.teacher) === String(teacher._id)) {
        throw new ApiError(
          409,
          'This teacher is already the active coordinator for the selected semester.'
        );
      }
      replacedTeacherId = existingActive.teacher;
      existingActive.status = 'REPLACED';
      existingActive.endedAt = new Date();
      existingActive.remarks = remarks
        ? `Replaced: ${remarks}`
        : 'Replaced by new coordinator assignment';
      await existingActive.save({ session });
    }

    const [created] = await CoordinatorAssignment.create(
      [
        {
          teacher: teacher._id,
          department: department._id,
          academicYear,
          semester,
          assignedBy: req.user._id,
          status: 'ACTIVE',
          remarks,
        },
      ],
      { session }
    );

    return created;
  });

  const populated = await CoordinatorAssignment.findById(newAssignment._id)
    .populate('teacher', 'name email employeeId designation')
    .populate('department', 'name code')
    .populate('assignedBy', 'name email')
    .lean();

  await createNotification({
    recipient: teacher._id,
    sender: req.user._id,
    type: 'COORDINATOR_ASSIGNED',
    title: 'Assigned as Semester Coordinator',
    message: `You have been assigned as Coordinator for ${department.name} (${department.code}), Semester ${semester} (${academicYear}).`,
    link: '/coordinator/dashboard',
    sendEmail: true,
  });

  if (replacedTeacherId) {
    await createNotification({
      recipient: replacedTeacherId,
      sender: req.user._id,
      type: 'COORDINATOR_REPLACED',
      title: 'Coordinator Assignment Updated',
      message: `Your coordinator role for ${department.name}, Semester ${semester} (${academicYear}) has been reassigned by HOD.`,
      link: '/teacher/dashboard',
    });
  }

  res.status(201).json({
    success: true,
    message: 'Coordinator assigned successfully.',
    assignment: populated,
  });
});

export const getCoordinators = asyncHandler(async (req, res) => {
  const { academicYear, semester, status } = req.query;
  const query = { department: getHodDepartmentId(req) };
  if (academicYear) query.academicYear = academicYear;
  if (semester) query.semester = Number(semester);
  if (status) query.status = status;

  const assignments = await CoordinatorAssignment.find(query)
    .populate('teacher', 'name email employeeId designation department')
    .populate('department', 'name code')
    .populate('assignedBy', 'name email')
    .sort({ createdAt: -1 })
    .lean();

  res.json({ success: true, assignments });
});

export const updateCoordinator = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { teacherId, remarks } = req.body;

  const current = await CoordinatorAssignment.findById(id);
  if (!current || current.status !== 'ACTIVE') {
    throw new ApiError(404, 'Active coordinator assignment not found.');
  }

  const newTeacher = await User.findById(teacherId);
  if (!newTeacher || newTeacher.role !== 'TEACHER' || !newTeacher.isActive) {
    throw new ApiError(400, 'Selected user is not an active teacher.');
  }
  if (String(newTeacher.department) !== String(current.department)) {
    throw new ApiError(400, 'Teacher must belong to the same department.');
  }

  if (String(current.teacher) === String(newTeacher._id)) {
    current.remarks = remarks ?? current.remarks;
    await current.save();
    const samePopulated = await CoordinatorAssignment.findById(current._id)
      .populate('teacher', 'name email employeeId designation')
      .populate('department', 'name code')
      .populate('assignedBy', 'name email')
      .lean();
    return res.json({
      success: true,
      message: 'Coordinator assignment updated.',
      assignment: samePopulated,
    });
  }

  const oldTeacherId = current.teacher;

  const replacement = await runWithOptionalTransaction(async (session) => {
    current.status = 'REPLACED';
    current.endedAt = new Date();
    await current.save({ session });

    const [created] = await CoordinatorAssignment.create(
      [
        {
          teacher: newTeacher._id,
          department: current.department,
          academicYear: current.academicYear,
          semester: current.semester,
          assignedBy: req.user._id,
          status: 'ACTIVE',
          remarks,
        },
      ],
      { session }
    );
    return created;
  });

  const populated = await CoordinatorAssignment.findById(replacement._id)
    .populate('teacher', 'name email employeeId designation')
    .populate('department', 'name code')
    .populate('assignedBy', 'name email')
    .lean();

  await createNotification({
    recipient: newTeacher._id,
    sender: req.user._id,
    type: 'COORDINATOR_ASSIGNED',
    title: 'Assigned as Semester Coordinator',
    message: `You have been assigned as Coordinator for ${populated.department.name}, Semester ${populated.semester} (${populated.academicYear}).`,
    link: '/coordinator/dashboard',
    sendEmail: true,
  });

  await createNotification({
    recipient: oldTeacherId,
    sender: req.user._id,
    type: 'COORDINATOR_REPLACED',
    title: 'Coordinator Assignment Ended',
    message: `Your coordinator assignment for ${populated.department.name}, Semester ${populated.semester} (${populated.academicYear}) has been reassigned.`,
    link: '/teacher/dashboard',
  });

  res.json({
    success: true,
    message: 'Coordinator changed successfully.',
    assignment: populated,
  });
});

export const removeCoordinator = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const assignment = await CoordinatorAssignment.findById(id).populate('department', 'name code');

  if (!assignment || assignment.status !== 'ACTIVE') {
    throw new ApiError(404, 'Active coordinator assignment not found.');
  }

  assignment.status = 'REMOVED';
  assignment.endedAt = new Date();
  assignment.remarks = req.body?.remarks || 'Removed by HOD';
  await assignment.save();

  await createNotification({
    recipient: assignment.teacher,
    sender: req.user._id,
    type: 'COORDINATOR_REMOVED',
    title: 'Coordinator Assignment Removed',
    message: `Your coordinator assignment for ${assignment.department.name}, Semester ${assignment.semester} (${assignment.academicYear}) has been removed by HOD.`,
    link: '/teacher/dashboard',
  });

  res.json({
    success: true,
    message: 'Coordinator assignment removed.',
  });
});

export const getApplications = asyncHandler(async (req, res) => {
  const {
    status,
    semester,
    academicYear,
    search,
    page = 1,
    limit = 15,
    scope = 'all',
  } = req.query;

  const query = { department: getHodDepartmentId(req) };
  if (semester) query.semester = Number(semester);
  if (academicYear) query.academicYear = academicYear;

  if (status && status !== 'ALL') {
    query.status = status;
  } else if (scope === 'hod_queue') {
    query.status = { $in: ['READY_FOR_HOD', 'ON_HOLD', 'APPROVED', 'REJECTED'] };
  }

  if (search) {
    const matchingStudents = await User.find({
      role: 'STUDENT',
      $or: [
        { name: { $regex: search, $options: 'i' } },
        { enrollmentNumber: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
      ],
    })
      .select('_id')
      .lean();

    query.$or = [
      { applicationNumber: { $regex: search, $options: 'i' } },
      { student: { $in: matchingStudents.map((s) => s._id) } },
    ];
  }

  const pageNum = Math.max(1, Number(page));
  const limitNum = Math.min(50, Math.max(1, Number(limit)));
  const skip = (pageNum - 1) * limitNum;

  const [applications, total] = await Promise.all([
    NoDuesApplication.find(query)
      .populate('student', 'name email enrollmentNumber semester academicYear phone')
      .populate('department', 'name code')
      .populate('certificate', 'certificateId approvalDate verificationUrl')
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    NoDuesApplication.countDocuments(query),
  ]);

  const appIds = applications.map((a) => a._id);
  const [feeDocs, clearanceAgg] = await Promise.all([
    FeeVerification.find({ application: { $in: appIds } }).lean(),
    appIds.length
      ? ClearanceItem.aggregate([
          { $match: { application: { $in: appIds } } },
          {
            $group: {
              _id: '$application',
              total: { $sum: 1 },
              approved: { $sum: { $cond: [{ $eq: ['$status', 'APPROVED'] }, 1, 0] } },
              rejected: { $sum: { $cond: [{ $eq: ['$status', 'REJECTED'] }, 1, 0] } },
              pending: {
                $sum: {
                  $cond: [
                    { $in: ['$status', ['PENDING', 'UNDER_REVIEW', 'NOT_STARTED']] },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ])
      : [],
  ]);

  const feeByApp = new Map(feeDocs.map((f) => [String(f.application), f]));
  const clrByApp = new Map(clearanceAgg.map((c) => [String(c._id), c]));

  const enriched = applications.map((a) => ({
    ...a,
    feeVerification: feeByApp.get(String(a._id)) || null,
    clearanceSummary: clrByApp.get(String(a._id)) || {
      total: 0,
      approved: 0,
      rejected: 0,
      pending: 0,
    },
  }));

  res.json({
    success: true,
    applications: enriched,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      pages: Math.ceil(total / limitNum) || 1,
    },
  });
});

export const getApplicationDetail = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const application = await NoDuesApplication.findById(id)
    .populate('student', 'name email enrollmentNumber semester academicYear phone')
    .populate('department', 'name code')
    .populate('hodReviewedBy', 'name email')
    .populate('certificate')
    .lean();

  if (!application) {
    throw new ApiError(404, 'Application not found.');
  }

  const [clearanceItems, feeVerification, logs] = await Promise.all([
    ClearanceItem.find({ application: application._id })
      .populate('verifier', 'name email employeeId designation')
      .populate('verifiedBy', 'name email')
      .sort({ category: 1, subjectName: 1, departmentName: 1 })
      .lean(),
    FeeVerification.findOne({ application: application._id })
      .populate('verifiedBy', 'name email')
      .lean(),
    ApprovalLog.find({ application: application._id }).sort({ createdAt: -1 }).lean(),
  ]);

  res.json({
    success: true,
    application,
    clearanceItems,
    feeVerification,
    logs,
  });
});

export const updateFeeVerification = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, amountDue, receiptNumber, remarks } = req.body;

  const application = await NoDuesApplication.findById(id);
  if (!application) {
    throw new ApiError(404, 'Application not found.');
  }

  let feeDoc = await FeeVerification.findOne({ application: application._id });
  if (!feeDoc) {
    feeDoc = new FeeVerification({
      application: application._id,
      student: application.student,
      status,
    });
  }

  const previousStatus = feeDoc.status;
  feeDoc.status = status;
  if (typeof amountDue === 'number') feeDoc.amountDue = amountDue;
  if (receiptNumber !== undefined) feeDoc.receiptNumber = receiptNumber;
  if (remarks !== undefined) feeDoc.remarks = remarks;
  feeDoc.verifiedBy = req.user._id;
  feeDoc.verifiedAt = new Date();
  feeDoc.history.push({
    status,
    remarks: remarks || `Fee status updated to ${status}`,
    actor: req.user._id,
    actorName: req.user.name,
    timestamp: new Date(),
  });

  await feeDoc.save();

  await logApprovalAction({
    applicationId: application._id,
    actor: req.user,
    action: 'FEE_VERIFICATION_UPDATED',
    previousStatus,
    newStatus: status,
    remarks: remarks || `Fee status set to ${status}`,
  });

  await createNotification({
    recipient: application.student,
    sender: req.user._id,
    type: 'FEE_STATUS_UPDATED',
    title: `Fee Status Updated: ${status}`,
    message:
      status === 'Pending'
        ? `Your fee verification is marked Pending. ${remarks || 'Please clear your dues and request re-verification.'}`
        : `Your fee status for ${application.applicationNumber} has been marked as ${status}.`,
    link: `/student/applications/${application._id}`,
    sendEmail: true,
  });

  res.json({
    success: true,
    message: `Fee verification updated to ${status}.`,
    feeVerification: feeDoc,
  });
});

export const approveApplication = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { remarks } = req.body || {};

  const application = await NoDuesApplication.findById(id)
    .populate('student')
    .populate('department');

  if (!application) {
    throw new ApiError(404, 'Application not found.');
  }
  if (application.status === 'APPROVED') {
    throw new ApiError(400, 'Application is already approved.');
  }

  const clearances = await ClearanceItem.find({ application: application._id });
  const unapprovedCount = clearances.filter((c) => c.status !== 'APPROVED').length;
  const feeDoc = await FeeVerification.findOne({ application: application._id });
  const feesNotPaid = !feeDoc || feeDoc.status !== 'Paid';
  const overrideUsed = unapprovedCount > 0 || feesNotPaid;

  const previousStatus = application.status;

  const certificate = await runWithOptionalTransaction(async (session) => {
    application.status = 'APPROVED';
    application.overallProgress = 100;
    application.hodRemarks =
      remarks?.trim() ||
      (overrideUsed
        ? `Final HOD verification & approval granted (${unapprovedCount} pending clearance(s) overridden by HOD).`
        : 'All clearances and fees verified. Approved.');
    application.hodReviewedBy = req.user._id;
    application.hodReviewedAt = new Date();
    await application.save({ session });

    const cert = await createAndIssueCertificate({
      application,
      student: application.student,
      department: application.department,
      hod: req.user,
      session,
    });

    await logApprovalAction({
      applicationId: application._id,
      actor: req.user,
      action: 'HOD_FINAL_APPROVAL',
      previousStatus,
      newStatus: 'APPROVED',
      remarks: application.hodRemarks,
      metadata: {
        certificateId: cert.certificateId,
        overrideUsed,
        pendingClearancesAtApproval: unapprovedCount,
        feeStatusAtApproval: feeDoc?.status || 'Under Verification',
      },
      session,
    });

    return cert;
  });

  const serverBase = `${req.protocol}://${req.get('host')}`;
  const certificateDownloadUrl = `${serverBase}/api/public/certificates/${certificate.certificateId}/pdf`;

  await createNotification({
    recipient: application.student._id,
    sender: req.user._id,
    type: 'NO_DUES_APPROVED',
    title: 'No-Dues Application Approved & Certificate Ready!',
    message: `Congratulations! Your No-Dues application (${application.applicationNumber}) has been verified and approved by HOD. Your official digital certificate (${certificate.certificateId}) is ready to download.`,
    link: '/student/certificates',
    metadata: {
      certificateId: certificate.certificateId,
      certificateDownloadUrl,
      verificationUrl: certificate.verificationUrl,
    },
    sendEmail: true,
  });

  res.json({
    success: true,
    message: 'Application approved and digital certificate issued.',
    application,
    certificate,
  });
});

export const holdApplication = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { remarks } = req.body;

  const application = await NoDuesApplication.findById(id);
  if (!application) {
    throw new ApiError(404, 'Application not found.');
  }
  if (application.status === 'APPROVED') {
    throw new ApiError(400, 'Approved applications cannot be put on hold.');
  }

  const previousStatus = application.status;
  application.status = 'ON_HOLD';
  application.hodRemarks = remarks;
  application.hodReviewedBy = req.user._id;
  application.hodReviewedAt = new Date();
  await application.save();

  await logApprovalAction({
    applicationId: application._id,
    actor: req.user,
    action: 'HOD_ON_HOLD',
    previousStatus,
    newStatus: 'ON_HOLD',
    remarks,
  });

  await createNotification({
    recipient: application.student,
    sender: req.user._id,
    type: 'APPLICATION_ON_HOLD',
    title: 'No-Dues Application Put On Hold',
    message: `Your application (${application.applicationNumber}) was put on hold by HOD. Reason: ${remarks}`,
    link: `/student/applications/${application._id}`,
    sendEmail: true,
  });

  res.json({
    success: true,
    message: 'Application put on hold. All previous academic clearances remain intact.',
    application,
  });
});

export const rejectApplication = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { remarks } = req.body;

  const application = await NoDuesApplication.findById(id);
  if (!application) {
    throw new ApiError(404, 'Application not found.');
  }
  if (application.status === 'APPROVED') {
    throw new ApiError(400, 'Approved applications cannot be rejected.');
  }

  const previousStatus = application.status;
  application.status = 'REJECTED';
  application.hodRemarks = remarks;
  application.hodReviewedBy = req.user._id;
  application.hodReviewedAt = new Date();
  await application.save();

  await logApprovalAction({
    applicationId: application._id,
    actor: req.user,
    action: 'HOD_REJECTED',
    previousStatus,
    newStatus: 'REJECTED',
    remarks,
  });

  await createNotification({
    recipient: application.student,
    sender: req.user._id,
    type: 'APPLICATION_REJECTED',
    title: 'No-Dues Application Rejected by HOD',
    message: `Your application (${application.applicationNumber}) was rejected by HOD. Reason: ${remarks}`,
    link: `/student/applications/${application._id}`,
    sendEmail: true,
  });

  res.json({
    success: true,
    message: 'Application rejected with remarks.',
    application,
  });
});

export const getReports = asyncHandler(async (req, res) => {
  const { semester, academicYear, status, format = 'json' } = req.query;
  const query = { department: getHodDepartmentId(req) };
  if (semester) query.semester = Number(semester);
  if (academicYear) query.academicYear = academicYear;
  if (status && status !== 'ALL') {
    if (status === 'PENDING_ALL') {
      query.status = { $in: ['PENDING', 'UNDER_REVIEW', 'READY_FOR_HOD', 'ON_HOLD'] };
    } else {
      query.status = status;
    }
  }

  const applications = await NoDuesApplication.find(query)
    .populate('student', 'name email enrollmentNumber semester')
    .populate('department', 'name code')
    .populate('certificate', 'certificateId')
    .sort({ department: 1, semester: 1, createdAt: -1 })
    .lean();

  const feeDocs = await FeeVerification.find({
    application: { $in: applications.map((a) => a._id) },
  }).lean();
  const feeMap = new Map(feeDocs.map((f) => [String(f.application), f.status]));

  const rows = applications.map((a) => ({
    applicationNumber: a.applicationNumber,
    studentName: a.student?.name || 'N/A',
    enrollmentNumber: a.student?.enrollmentNumber || 'N/A',
    email: a.student?.email || 'N/A',
    department: a.department?.name || 'N/A',
    departmentCode: a.department?.code || '',
    semester: a.semester,
    academicYear: a.academicYear,
    progress: a.overallProgress,
    feeStatus: feeMap.get(String(a._id)) || 'Pending',
    status: a.status,
    certificateId: a.certificate?.certificateId || '-',
    submittedAt: a.submittedAt ? new Date(a.submittedAt).toISOString().split('T')[0] : '-',
  }));

  if (format === 'csv') {
    const headers = [
      'Application No',
      'Student Name',
      'Enrollment No',
      'Email',
      'Department',
      'Semester',
      'Academic Year',
      'Progress (%)',
      'Fee Status',
      'Status',
      'Certificate ID',
      'Submitted Date',
    ];
    const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const csvLines = [
      headers.join(','),
      ...rows.map((r) =>
        [
          r.applicationNumber,
          r.studentName,
          r.enrollmentNumber,
          r.email,
          r.department,
          r.semester,
          r.academicYear,
          r.progress,
          r.feeStatus,
          r.status,
          r.certificateId,
          r.submittedAt,
        ]
          .map(escapeCsv)
          .join(',')
      ),
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="no-dues-report.csv"');
    return res.send(csvLines.join('\n'));
  }

  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="no-dues-report.pdf"');

    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36 });
    doc.pipe(res);

    doc.font('Helvetica-Bold').fontSize(16).fillColor('#1e3a8a').text('Smart No-Dues Management Report');
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#475569')
      .text(`Generated on ${new Date().toLocaleString()} • Total Records: ${rows.length}`);
    doc.moveDown(1);

    const colWidths = [95, 115, 95, 110, 45, 70, 55, 70, 95];
    const headers = [
      'App No',
      'Student',
      'Enrollment',
      'Department',
      'Sem',
      'Session',
      'Fee',
      'Progress',
      'Status',
    ];

    let y = doc.y;
    const drawRow = (cells, isHeader = false) => {
      if (y > 530) {
        doc.addPage();
        y = 40;
      }
      let x = 36;
      doc.font(isHeader ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
      if (isHeader) {
        doc.rect(36, y - 4, 745, 20).fill('#eff6ff');
        doc.fillColor('#1e3a8a');
      } else {
        doc.fillColor('#1e293b');
      }
      cells.forEach((cell, idx) => {
        doc.text(String(cell), x + 4, y, { width: colWidths[idx] - 6, ellipsis: true });
        x += colWidths[idx];
      });
      y += 20;
      doc.moveTo(36, y - 4).lineTo(781, y - 4).lineWidth(0.4).stroke('#e2e8f0');
    };

    drawRow(headers, true);
    rows.forEach((r) =>
      drawRow([
        r.applicationNumber,
        r.studentName,
        r.enrollmentNumber,
        r.departmentCode || r.department,
        `S${r.semester}`,
        r.academicYear,
        r.feeStatus,
        `${r.progress}%`,
        r.status,
      ])
    );

    doc.end();
    return;
  }

  res.json({ success: true, rows, total: rows.length });
});

export const getDepartmentsAndSubjects = asyncHandler(async (req, res) => {
  const { semester } = req.query;
  const hodDeptId = getHodDepartmentId(req);
  const subQuery = { isActive: true, department: hodDeptId };
  if (semester) subQuery.semester = Number(semester);

  const [departments, subjects] = await Promise.all([
    Department.find({ _id: hodDeptId, isActive: true }).sort({ name: 1 }).lean(),
    Subject.find(subQuery).populate('defaultTeacher', 'name email').sort({ semester: 1, name: 1 }).lean(),
  ]);

  res.json({ success: true, departments, subjects });
});

export const getHodForms = asyncHandler(async (req, res) => {
  const { status } = req.query;
  const query = { status: { $in: ['PUBLISHED', 'COMPLETED'] }, department: getHodDepartmentId(req) };
  if (status && status !== 'ALL') query.status = status;

  const forms = await NoDuesTemplate.find(query)
    .populate('department', 'name code')
    .populate('createdBy', 'name email')
    .populate('hodVerifiedBy', 'name email')
    .sort({ publishedAt: -1, createdAt: -1 })
    .lean();

  const templateIds = forms.map((f) => f._id);
  const appStats = templateIds.length
    ? await NoDuesApplication.aggregate([
        { $match: { template: { $in: templateIds } } },
        {
          $group: {
            _id: '$template',
            total: { $sum: 1 },
            pending: { $sum: { $cond: [{ $eq: ['$status', 'PENDING'] }, 1, 0] } },
            underReview: { $sum: { $cond: [{ $eq: ['$status', 'UNDER_REVIEW'] }, 1, 0] } },
            readyForHod: { $sum: { $cond: [{ $eq: ['$status', 'READY_FOR_HOD'] }, 1, 0] } },
            onHold: { $sum: { $cond: [{ $eq: ['$status', 'ON_HOLD'] }, 1, 0] } },
            approved: { $sum: { $cond: [{ $eq: ['$status', 'APPROVED'] }, 1, 0] } },
            rejected: { $sum: { $cond: [{ $eq: ['$status', 'REJECTED'] }, 1, 0] } },
          },
        },
      ])
    : [];

  const statsMap = new Map(appStats.map((s) => [String(s._id), s]));

  res.json({
    success: true,
    forms: forms.map((f) => ({
      ...f,
      stats: statsMap.get(String(f._id)) || {
        total: 0,
        pending: 0,
        underReview: 0,
        readyForHod: 0,
        onHold: 0,
        approved: 0,
        rejected: 0,
      },
    })),
  });
});

export const verifyAndCloseForm = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { remarks, forceClose = false } = req.body || {};

  const form = await NoDuesTemplate.findById(id).populate('department', 'name code');
  if (!form) {
    throw new ApiError(404, 'No-Dues form not found.');
  }
  if (form.status === 'COMPLETED') {
    throw new ApiError(400, 'This No-Dues form has already been verified and closed by HOD.');
  }
  if (form.status !== 'PUBLISHED') {
    throw new ApiError(400, `Only published No-Dues forms can be verified and closed (current status: ${form.status}).`);
  }

  const unresolvedCount = await NoDuesApplication.countDocuments({
    template: form._id,
    status: { $in: ['PENDING', 'UNDER_REVIEW', 'READY_FOR_HOD', 'ON_HOLD'] },
  });

  if (unresolvedCount > 0 && !forceClose) {
    throw new ApiError(
      400,
      `${unresolvedCount} student application(s) are still pending or awaiting HOD decision. Review them first or select "Force Close with Remarks".`
    );
  }

  if (forceClose && (!remarks || remarks.trim().length < 3)) {
    throw new ApiError(400, 'Remarks (minimum 3 characters) are required when force-closing with pending applications.');
  }

  form.status = 'COMPLETED';
  form.hodVerifiedBy = req.user._id;
  form.hodVerifiedAt = new Date();
  form.closedAt = new Date();
  form.hodClosureRemarks =
    remarks?.trim() || 'Verified and closed successfully by HOD.';
  await form.save();

  if (form.createdBy) {
    await createNotification({
      recipient: form.createdBy,
      sender: req.user._id,
      type: 'FORM_VERIFIED_CLOSED',
      title: `No-Dues Form Verified & Closed: ${form.title}`,
      message: `HOD (${req.user.name}) verified and closed "${form.title}" for ${form.department?.name || ''} Semester ${form.semester}.`,
      link: '/coordinator/forms',
      sendEmail: true,
    });
  }

  const populated = await NoDuesTemplate.findById(form._id)
    .populate('department', 'name code')
    .populate('createdBy', 'name email')
    .populate('hodVerifiedBy', 'name email')
    .lean();

  res.json({
    success: true,
    message: 'No-Dues form verified and closed successfully.',
    form: populated,
  });
});
