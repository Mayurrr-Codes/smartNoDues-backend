import crypto from 'crypto';
import fs from 'fs';
import {
  NoDuesTemplate,
  NoDuesApplication,
  ClearanceItem,
  FeeVerification,
  Certificate,
  ApprovalLog,
  Notification,
  User,
} from '../models/index.js';
import { runWithOptionalTransaction } from '../config/db.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { createNotification, notifyMany } from '../services/notificationService.js';
import { logApprovalAction, recalculateApplicationProgress } from '../services/applicationService.js';
import { buildCertificatePdf, getCertificatePdfPath } from '../services/certificateService.js';

const generateApplicationNumber = (deptCode = 'GEN', semester = 1) => {
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `APP-${year}-${deptCode}-S${semester}-${suffix}`;
};

export const getDashboard = asyncHandler(async (req, res) => {
  const student = req.user;

  const [publishedForms, applications, certificates, unreadNotifications] = await Promise.all([
    NoDuesTemplate.find({
      status: 'PUBLISHED',
      department: student.department._id || student.department,
      $or: [
        { semester: student.semester },
        { 'eligibility.semesters': student.semester },
      ],
    })
      .populate('department', 'name code')
      .sort({ createdAt: -1 })
      .lean(),
    NoDuesApplication.find({ student: student._id })
      .populate('department', 'name code')
      .populate('certificate')
      .sort({ createdAt: -1 })
      .lean(),
    Certificate.find({ student: student._id }).sort({ approvalDate: -1 }).lean(),
    Notification.countDocuments({ recipient: student._id, isRead: false }),
  ]);

  const activeAppIds = applications.map((a) => a._id);
  const [clearanceItems, feeDocs] = await Promise.all([
    ClearanceItem.find({ application: { $in: activeAppIds } })
      .populate('verifier', 'name email designation')
      .sort({ category: 1, subjectName: 1, departmentName: 1 })
      .lean(),
    FeeVerification.find({ application: { $in: activeAppIds } }).lean(),
  ]);

  const clearancesByApp = new Map();
  clearanceItems.forEach((item) => {
    const key = String(item.application);
    if (!clearancesByApp.has(key)) clearancesByApp.set(key, []);
    clearancesByApp.get(key).push(item);
  });

  const feeByApp = new Map(feeDocs.map((f) => [String(f.application), f]));

  const enrichedApplications = applications.map((app) => ({
    ...app,
    clearances: clearancesByApp.get(String(app._id)) || [],
    feeVerification: feeByApp.get(String(app._id)) || null,
  }));

  const appliedTemplateIds = new Set(applications.map((a) => String(a.template)));
  const annotatedForms = publishedForms.map((f) => ({
    ...f,
    alreadyApplied: appliedTemplateIds.has(String(f._id)),
  }));

  res.json({
    success: true,
    profile: student,
    releasedForms: annotatedForms,
    applications: enrichedApplications,
    certificates,
    unreadNotifications,
  });
});

export const getReleasedForms = asyncHandler(async (req, res) => {
  const student = req.user;
  const forms = await NoDuesTemplate.find({
    status: 'PUBLISHED',
    department: student.department._id || student.department,
    $or: [{ semester: student.semester }, { 'eligibility.semesters': student.semester }],
  })
    .populate('department', 'name code')
    .sort({ createdAt: -1 })
    .lean();

  const existingApps = await NoDuesApplication.find({
    student: student._id,
    template: { $in: forms.map((f) => f._id) },
  })
    .select('template _id status applicationNumber')
    .lean();

  const appMap = new Map(existingApps.map((a) => [String(a.template), a]));

  const result = forms.map((f) => ({
    ...f,
    application: appMap.get(String(f._id)) || null,
  }));

  res.json({ success: true, forms: result });
});

export const submitApplication = asyncHandler(async (req, res) => {
  const { templateId, studentNote, receiptNumber } = req.body;
  const student = req.user;

  if (!templateId) {
    throw new ApiError(400, 'templateId is required.');
  }

  const template = await NoDuesTemplate.findById(templateId).populate('department', 'name code');
  if (!template || template.status !== 'PUBLISHED') {
    throw new ApiError(404, 'Released No-Dues form not found.');
  }

  // Eligibility check
  const studentDeptId = String(student.department._id || student.department);
  if (String(template.department._id) !== studentDeptId) {
    throw new ApiError(403, 'You are not eligible for a form outside your department.');
  }

  const eligibleSemesters = template.eligibility?.semesters?.length
    ? template.eligibility.semesters
    : [template.semester];
  if (!eligibleSemesters.includes(Number(student.semester))) {
    throw new ApiError(
      403,
      `This form is only for Semester ${eligibleSemesters.join(', ')} students.`
    );
  }

  const duplicate = await NoDuesApplication.findOne({
    student: student._id,
    template: template._id,
  });
  if (duplicate) {
    throw new ApiError(409, 'You have already submitted an application for this No-Dues form.');
  }

  const now = new Date();
  if (now > new Date(template.lastSubmissionDate)) {
    throw new ApiError(400, 'The submission deadline for this No-Dues form has passed.');
  }

  // Build immutable snapshot of template at time of application
  const formSnapshot = {
    title: template.title,
    version: template.version,
    startDate: template.startDate,
    lastSubmissionDate: template.lastSubmissionDate,
    instructions: template.instructions,
    eligibility: template.eligibility,
    subjects: template.subjects.map((s) => ({
      subjectName: s.subjectName,
      subjectCode: s.subjectCode,
      assignedTeacher: s.assignedTeacher,
      assignedTeacherName: s.assignedTeacherName,
      requirements: s.requirements,
    })),
    departmentClearances: template.departmentClearances.map((d) => ({
      departmentName: d.departmentName,
      assignedVerifier: d.assignedVerifier,
      assignedVerifierName: d.assignedVerifierName,
      requirements: d.requirements,
    })),
  };

  const applicationNumber = generateApplicationNumber(
    template.department.code,
    template.semester
  );

  const createdApp = await runWithOptionalTransaction(async (session) => {
    const [application] = await NoDuesApplication.create(
      [
        {
          applicationNumber,
          student: student._id,
          template: template._id,
          templateVersion: template.version,
          formSnapshot,
          department: template.department._id,
          academicYear: template.academicYear,
          semester: template.semester,
          status: 'PENDING',
          overallProgress: 0,
          studentNote: studentNote || '',
          submittedAt: new Date(),
        },
      ],
      { session }
    );

    const clearancePayloads = [];

    template.subjects.forEach((sub) => {
      clearancePayloads.push({
        application: application._id,
        student: student._id,
        template: template._id,
        department: template.department._id,
        academicYear: template.academicYear,
        semester: template.semester,
        category: 'SUBJECT',
        subject: sub.subject || undefined,
        subjectName: sub.subjectName,
        subjectCode: sub.subjectCode,
        verifier: sub.assignedTeacher,
        status: 'PENDING',
        requirements: sub.requirements.map((r) => ({
          key: r.key,
          label: r.label,
          type: r.type || 'custom',
          required: r.required,
          requiresUpload: r.requiresUpload,
          status: 'PENDING',
        })),
        history: [
          {
            action: 'SUBMITTED',
            status: 'PENDING',
            actor: student._id,
            actorName: student.name,
            remarks: 'Application submitted by student',
            timestamp: new Date(),
          },
        ],
      });
    });

    template.departmentClearances.forEach((deptClr) => {
      clearancePayloads.push({
        application: application._id,
        student: student._id,
        template: template._id,
        department: template.department._id,
        academicYear: template.academicYear,
        semester: template.semester,
        category: 'DEPARTMENT',
        departmentName: deptClr.departmentName,
        verifier: deptClr.assignedVerifier,
        status: 'PENDING',
        requirements: deptClr.requirements.map((r) => ({
          key: r.key,
          label: r.label,
          type: r.type || 'custom',
          required: r.required,
          requiresUpload: r.requiresUpload,
          status: 'PENDING',
        })),
        history: [
          {
            action: 'SUBMITTED',
            status: 'PENDING',
            actor: student._id,
            actorName: student.name,
            remarks: 'Application submitted by student',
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
          receiptNumber: receiptNumber || '',
          remarks: receiptNumber
            ? `Receipt ${receiptNumber} submitted for verification`
            : 'Pending HOD fee verification',
          history: [
            {
              status: 'Under Verification',
              remarks: 'Initial fee verification created upon submission',
              actor: student._id,
              actorName: student.name,
              timestamp: new Date(),
            },
          ],
        },
      ],
      { session }
    );

    await logApprovalAction({
      applicationId: application._id,
      actor: student,
      action: 'APPLICATION_SUBMITTED',
      previousStatus: 'NOT_STARTED',
      newStatus: 'PENDING',
      remarks: `Submitted for ${template.title}`,
      session,
    });

    return application;
  });

  // Notify all assigned subject teachers and department verifiers
  const verifierIds = [
    ...template.subjects.map((s) => s.assignedTeacher),
    ...template.departmentClearances.map((d) => d.assignedVerifier),
  ];

  await notifyMany(verifierIds, () => ({
    type: 'VERIFICATION_REQUEST',
    title: 'New No-Dues Verification Request',
    message: `${student.name} (${student.enrollmentNumber}) submitted a No-Dues application (${createdApp.applicationNumber}) requiring your clearance.`,
    link: '/teacher/applications',
  }));

  await createNotification({
    recipient: student._id,
    type: 'APPLICATION_SUBMITTED',
    title: 'No-Dues Application Submitted',
    message: `Your No-Dues application ${createdApp.applicationNumber} has been submitted and sent to ${verifierIds.length} verifier(s).`,
    link: `/student/applications/${createdApp._id}`,
  });

  res.status(201).json({
    success: true,
    message: 'No-Dues application submitted successfully.',
    application: createdApp,
  });
});

export const getApplications = asyncHandler(async (req, res) => {
  const applications = await NoDuesApplication.find({ student: req.user._id })
    .populate('department', 'name code')
    .populate('certificate')
    .sort({ createdAt: -1 })
    .lean();

  const feeDocs = await FeeVerification.find({
    application: { $in: applications.map((a) => a._id) },
  }).lean();
  const feeMap = new Map(feeDocs.map((f) => [String(f.application), f]));

  res.json({
    success: true,
    applications: applications.map((a) => ({
      ...a,
      feeVerification: feeMap.get(String(a._id)) || null,
    })),
  });
});

export const getApplicationById = asyncHandler(async (req, res) => {
  const application = await NoDuesApplication.findById(req.params.id)
    .populate('department', 'name code')
    .populate('hodReviewedBy', 'name email')
    .populate('certificate')
    .lean();

  if (!application) {
    throw new ApiError(404, 'Application not found.');
  }
  if (String(application.student) !== String(req.user._id)) {
    throw new ApiError(403, 'Unauthorized access to another student’s application.');
  }

  const [clearances, feeVerification, logs] = await Promise.all([
    ClearanceItem.find({ application: application._id })
      .populate('verifier', 'name email designation employeeId')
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
    clearances,
    feeVerification,
    logs,
  });
});

export const resubmitClearance = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { studentResponseNote } = req.body;

  const item = await ClearanceItem.findById(id);
  if (!item) {
    throw new ApiError(404, 'Clearance item not found.');
  }
  if (String(item.student) !== String(req.user._id)) {
    throw new ApiError(403, 'Unauthorized: You cannot modify another student’s clearance.');
  }
  if (item.status === 'APPROVED') {
    throw new ApiError(400, 'This clearance is already approved.');
  }

  const uploadedFiles = (req.files || []).map((file) => ({
    originalName: file.originalname,
    filename: file.filename,
    path: `/uploads/${file.filename}`,
    mimetype: file.mimetype,
    size: file.size,
    uploadedAt: new Date(),
  }));

  const prevStatus = item.status;
  item.status = 'UNDER_REVIEW';
  item.studentResponseNote = studentResponseNote || 'Updated and submitted for re-verification.';
  item.resubmittedAt = new Date();
  if (uploadedFiles.length) {
    item.attachments.push(...uploadedFiles);
  }
  item.history.push({
    action: 'RESUBMITTED',
    status: 'UNDER_REVIEW',
    actor: req.user._id,
    actorName: req.user.name,
    remarks: item.studentResponseNote,
    timestamp: new Date(),
  });

  await item.save();

  await logApprovalAction({
    applicationId: item.application,
    clearanceItemId: item._id,
    actor: req.user,
    action: 'STUDENT_RESUBMITTED',
    previousStatus: prevStatus,
    newStatus: 'UNDER_REVIEW',
    remarks: item.studentResponseNote,
  });

  await recalculateApplicationProgress(item.application);

  const label = item.category === 'SUBJECT' ? `${item.subjectName} (${item.subjectCode})` : item.departmentName;
  await createNotification({
    recipient: item.verifier,
    sender: req.user._id,
    type: 'REVERIFICATION_REQUESTED',
    title: `Re-verification Requested: ${label}`,
    message: `${req.user.name} (${req.user.enrollmentNumber}) resolved remarks and requested re-verification for ${label}.`,
    link: '/teacher/applications',
    sendEmail: true,
  });

  res.json({
    success: true,
    message: 'Clearance resubmitted for teacher re-verification.',
    item,
  });
});

export const requestFeeReverification = asyncHandler(async (req, res) => {
  const { applicationId } = req.params;
  const { receiptNumber, remarks } = req.body;

  const application = await NoDuesApplication.findById(applicationId);
  if (!application) {
    throw new ApiError(404, 'Application not found.');
  }
  if (String(application.student) !== String(req.user._id)) {
    throw new ApiError(403, 'Unauthorized.');
  }

  const feeDoc = await FeeVerification.findOne({ application: application._id });
  if (!feeDoc) {
    throw new ApiError(404, 'Fee verification record not found.');
  }
  if (feeDoc.status === 'Paid') {
    throw new ApiError(400, 'Fees are already verified as Paid.');
  }

  feeDoc.status = 'Under Verification';
  if (receiptNumber) feeDoc.receiptNumber = receiptNumber;
  if (remarks) feeDoc.remarks = remarks;
  feeDoc.reverificationRequestedAt = new Date();
  if (req.file) {
    feeDoc.receiptFile = {
      originalName: req.file.originalname,
      filename: req.file.filename,
      path: `/uploads/${req.file.filename}`,
      mimetype: req.file.mimetype,
      size: req.file.size,
      uploadedAt: new Date(),
    };
  }
  feeDoc.history.push({
    status: 'Under Verification',
    remarks: remarks || `Student requested fee re-verification${receiptNumber ? ` (Receipt: ${receiptNumber})` : ''}`,
    actor: req.user._id,
    actorName: req.user.name,
    timestamp: new Date(),
  });
  await feeDoc.save();

  const hods = await User.find({ role: 'HOD', isActive: true }).select('_id').lean();
  await notifyMany(
    hods.map((h) => h._id),
    () => ({
      type: 'FEE_REVERIFICATION_REQUESTED',
      title: 'Fee Re-verification Requested',
      message: `${req.user.name} (${req.user.enrollmentNumber}) requested fee re-verification for ${application.applicationNumber}.`,
      link: `/hod/applications`,
    })
  );

  res.json({
    success: true,
    message: 'Fee re-verification requested.',
    feeVerification: feeDoc,
  });
});

export const getCertificates = asyncHandler(async (req, res) => {
  const certificates = await Certificate.find({ student: req.user._id })
    .sort({ approvalDate: -1 })
    .lean();

  res.json({ success: true, certificates });
});

export const downloadCertificatePdf = asyncHandler(async (req, res) => {
  const cert = await Certificate.findById(req.params.id);
  if (!cert) {
    throw new ApiError(404, 'Certificate not found.');
  }

  const isOwner = String(cert.student) === String(req.user._id);
  const isHod = req.user.role === 'HOD';
  if (!isOwner && !isHod) {
    throw new ApiError(403, 'Unauthorized to download this certificate.');
  }

  let pdfPath = getCertificatePdfPath(cert.pdfFilename);
  if (!pdfPath || !fs.existsSync(pdfPath)) {
    const filename = `${cert.certificateId}.pdf`;
    pdfPath = getCertificatePdfPath(filename);
    await buildCertificatePdf(cert.toObject(), pdfPath);
    cert.pdfFilename = filename;
    await cert.save();
  }

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${cert.certificateId}.pdf"`);
  fs.createReadStream(pdfPath).pipe(res);
});
