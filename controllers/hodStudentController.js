import crypto from 'crypto';
import { z } from 'zod';
import {
  User,
  Department,
  StudentRegistrationLog,
  BulkRegistrationBatch,
} from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import {
  generateSecurePassword,
  generateCandidateStudentId,
} from '../utils/studentCredentials.js';
import { sendStudentRegistrationCredentialsEmail } from '../services/brevo-email.service.js';
import { provisionPublishedFormsForStudent } from '../services/applicationService.js';
import {
  extractStudentsFromFile,
  validateStudentRows,
  buildExcelReportBuffer,
  sanitizeText,
} from '../services/studentImport.service.js';

export const singleStudentSchema = z.object({
  name: z.string().trim().min(2, 'Student full name must be at least 2 characters').max(120),
  enrollmentNumber: z
    .string()
    .trim()
    .min(3, 'Enrollment number must be at least 3 characters')
    .max(40)
    .regex(/^[A-Za-z0-9/_-]+$/, 'Enrollment number contains invalid characters'),
  email: z.string().trim().email('Please provide a valid email address'),
  departmentId: z.string().optional(),
  semester: z.coerce.number().int().min(1).max(8).optional(),
  academicYear: z.string().trim().max(20).optional(),
  batch: z.string().trim().max(30).optional(),
  idempotencyKey: z.string().trim().max(120).optional(),
});

export const validatePreviewSchema = z.object({
  rows: z
    .array(
      z.object({
        rowNumber: z.coerce.number().optional(),
        name: z.string().optional().default(''),
        enrollmentNumber: z.string().optional().default(''),
        email: z.string().optional().default(''),
      })
    )
    .max(2000),
});

export const bulkRegisterSchema = z.object({
  students: z
    .array(
      z.object({
        rowNumber: z.coerce.number().optional(),
        name: z.string().optional().default(''),
        enrollmentNumber: z.string().optional().default(''),
        email: z.string().optional().default(''),
      })
    )
    .min(1, 'Provide at least one student record.')
    .max(2000),
  departmentId: z.string().optional(),
  semester: z.coerce.number().int().min(1).max(8).optional(),
  academicYear: z.string().trim().max(20).optional(),
  batch: z.string().trim().max(30).optional(),
  fileName: z.string().trim().max(200).optional(),
  fileType: z.string().trim().max(20).optional(),
  idempotencyKey: z.string().trim().max(120).optional(),
});

export const credentialActionSchema = z.object({
  registrationId: z.string().optional(),
  studentId: z.string().optional(),
}).refine((val) => Boolean(val.registrationId || val.studentId), {
  message: 'Either registrationId or studentId is required.',
});

const resolveDepartment = async (_departmentId, user) => {
  const targetId = user.department?._id || user.department;
  const dept = await Department.findById(targetId).lean();
  if (!dept) {
    throw new ApiError(404, 'Selected department not found.');
  }
  return dept;
};

const allocateUniqueStudentId = async (deptCode) => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generateCandidateStudentId(deptCode);
    const exists = await User.exists({ studentId: candidate });
    if (!exists) return candidate;
  }
  return `STU-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
};

const toSafeStudent = (userDoc) => {
  const obj = userDoc.toObject ? userDoc.toObject() : { ...userDoc };
  delete obj.password;
  delete obj.refreshToken;
  return obj;
};

const createStudentAndSendEmail = async ({
  name,
  enrollmentNumber,
  email,
  department,
  semester,
  academicYear,
  batch = '',
  registeredBy,
  registrationType,
  batchId = '',
  idempotencyKey = '',
}) => {
  const cleanName = sanitizeText(name);
  const cleanEnrollment = sanitizeText(enrollmentNumber).toUpperCase();
  const cleanEmail = sanitizeText(email).toLowerCase();

  const temporaryPassword = generateSecurePassword(14);
  const studentId = await allocateUniqueStudentId(department.code);

  // User.pre('save') hashes temporaryPassword via bcrypt (salt rounds = 12)
  const studentUser = await User.create({
    name: cleanName,
    email: cleanEmail,
    enrollmentNumber: cleanEnrollment,
    studentId,
    password: temporaryPassword,
    role: 'STUDENT',
    department: department._id,
    semester: semester || 6,
    academicYear: academicYear || '2025-2026',
    batch: batch || '2023-27',
    isActive: true,
    mustChangePassword: true,
    createdBy: registeredBy._id,
    registrationSource: registrationType === 'BULK' ? 'HOD_BULK' : 'HOD_SINGLE',
  });

  // Auto-enroll newly registered student in any active published No-Dues forms for their dept/sem
  await provisionPublishedFormsForStudent(studentUser).catch(() => {});

  const emailResult = await sendStudentRegistrationCredentialsEmail({
    studentName: cleanName,
    studentId,
    enrollmentNumber: cleanEnrollment,
    email: cleanEmail,
    temporaryPassword,
    departmentName: `${department.name} (${department.code})`,
  });

  const regLog = await StudentRegistrationLog.create({
    student: studentUser._id,
    studentId,
    name: cleanName,
    enrollmentNumber: cleanEnrollment,
    email: cleanEmail,
    department: department._id,
    registeredBy: registeredBy._id,
    registrationType,
    batchId,
    accountStatus: studentUser.isActive ? 'ACTIVE' : 'INACTIVE',
    emailStatus: emailResult.sent ? 'ACCEPTED_BY_BREVO' : 'FAILED',
    brevoMessageId: emailResult.messageId || '',
    emailAttempts: 1,
    lastEmailAttemptAt: new Date(),
    lastEmailError: emailResult.error || '',
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });

  return {
    student: toSafeStudent(studentUser),
    registration: regLog,
    emailDelivery: {
      sent: emailResult.sent,
      status: regLog.emailStatus,
      messageId: regLog.brevoMessageId,
      error: emailResult.error || '',
      skipped: Boolean(emailResult.skipped),
    },
  };
};

export const parseBulkUpload = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new ApiError(400, 'Please upload an Excel (.xlsx, .xls), CSV (.csv), or PDF (.pdf) file.');
  }

  const { fileType, rows } = await extractStudentsFromFile(req.file);
  const validated = await validateStudentRows(rows);

  res.json({
    success: true,
    fileName: req.file.originalname,
    fileType,
    rows: validated.rows,
    summary: validated.summary,
  });
});

export const validatePreviewRows = asyncHandler(async (req, res) => {
  const validated = await validateStudentRows(req.body.rows);
  res.json({
    success: true,
    rows: validated.rows,
    summary: validated.summary,
  });
});

export const registerSingleStudent = asyncHandler(async (req, res) => {
  const { name, enrollmentNumber, email, departmentId, semester, academicYear, batch, idempotencyKey } =
    req.body;

  if (idempotencyKey) {
    const existingLog = await StudentRegistrationLog.findOne({
      idempotencyKey,
      registeredBy: req.user._id,
    })
      .populate('student', '-password -refreshToken')
      .lean();
    if (existingLog) {
      return res.status(200).json({
        success: true,
        deduplicated: true,
        message: 'Student registration already processed for this request.',
        student: existingLog.student,
        registration: existingLog,
        emailDelivery: {
          sent: existingLog.emailStatus === 'ACCEPTED_BY_BREVO' || existingLog.emailStatus === 'DELIVERED',
          status: existingLog.emailStatus,
          messageId: existingLog.brevoMessageId,
          error: existingLog.lastEmailError || '',
        },
      });
    }
  }

  const cleanEnrollment = sanitizeText(enrollmentNumber).toUpperCase();
  const cleanEmail = sanitizeText(email).toLowerCase();

  const existingDuplicate = await User.findOne({
    $or: [{ enrollmentNumber: cleanEnrollment }, { email: cleanEmail }],
  })
    .select('enrollmentNumber email')
    .lean();

  if (existingDuplicate) {
    if ((existingDuplicate.enrollmentNumber || '').toUpperCase() === cleanEnrollment) {
      throw new ApiError(409, `Enrollment number "${cleanEnrollment}" is already registered.`);
    }
    throw new ApiError(409, `Email address "${cleanEmail}" is already registered.`);
  }

  const department = await resolveDepartment(departmentId, req.user);

  const result = await createStudentAndSendEmail({
    name,
    enrollmentNumber: cleanEnrollment,
    email: cleanEmail,
    department,
    semester,
    academicYear,
    batch,
    registeredBy: req.user,
    registrationType: 'SINGLE',
    idempotencyKey: idempotencyKey || '',
  });

  res.status(201).json({
    success: true,
    message: result.emailDelivery.sent
      ? 'Student registered and credentials accepted by Brevo for delivery.'
      : 'Student account created, but email delivery failed. You can retry sending credentials.',
    ...result,
  });
});

export const registerBulkStudents = asyncHandler(async (req, res) => {
  const {
    students: rawStudents,
    departmentId,
    semester,
    academicYear,
    batch,
    fileName = 'bulk-upload',
    fileType = 'excel',
    idempotencyKey,
  } = req.body;

  if (idempotencyKey) {
    const existingBatch = await BulkRegistrationBatch.findOne({
      idempotencyKey,
      uploadedBy: req.user._id,
    }).lean();
    if (existingBatch) {
      const existingLogs = await StudentRegistrationLog.find({
        batchId: existingBatch.batchId,
      }).lean();
      return res.status(200).json({
        success: true,
        deduplicated: true,
        batchId: existingBatch.batchId,
        summary: existingBatch,
        registeredStudents: existingLogs,
        failedRecords: existingBatch.failedRecords || [],
        emailFailures: existingLogs.filter((l) => l.emailStatus === 'FAILED'),
      });
    }
  }

  const department = await resolveDepartment(departmentId, req.user);
  const validated = await validateStudentRows(rawStudents);
  const batchId = `BATCH-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const failedRecords = [];
  let duplicateEnrollmentCount = 0;
  let duplicateEmailCount = 0;

  const validCandidates = [];
  for (const row of validated.rows) {
    if (!row.isValid) {
      let category = 'VALIDATION_ERROR';
      if (row.duplicateType === 'DB_ENROLLMENT' || row.duplicateType === 'FILE_ENROLLMENT') {
        category = 'DUPLICATE_ENROLLMENT';
        duplicateEnrollmentCount += 1;
      } else if (row.duplicateType === 'DB_EMAIL' || row.duplicateType === 'FILE_EMAIL') {
        category = 'DUPLICATE_EMAIL';
        duplicateEmailCount += 1;
      }
      failedRecords.push({
        rowNumber: row.rowNumber,
        name: row.name,
        enrollmentNumber: row.enrollmentNumber,
        email: row.email,
        reason: row.errors.join(' '),
        category,
      });
    } else {
      validCandidates.push(row);
    }
  }

  const registeredStudents = [];
  const emailFailures = [];
  let emailAcceptedCount = 0;
  let emailFailedCount = 0;

  // Process valid rows in small chunks so Brevo rate limits stay healthy
  const CHUNK_SIZE = 3;
  for (let i = 0; i < validCandidates.length; i += CHUNK_SIZE) {
    const chunk = validCandidates.slice(i, i + CHUNK_SIZE);
    const chunkResults = await Promise.all(
      chunk.map(async (row) => {
        try {
          const created = await createStudentAndSendEmail({
            name: row.name,
            enrollmentNumber: row.enrollmentNumber,
            email: row.email,
            department,
            semester,
            academicYear,
            batch,
            registeredBy: req.user,
            registrationType: 'BULK',
            batchId,
          });
          return { ok: true, row, created };
        } catch (err) {
          const isDup = err?.code === 11000;
          const dupFields = Object.keys(err?.keyPattern || {});
          let category = 'ACCOUNT_CREATION_ERROR';
          let reason = err.message || 'Account creation failed.';
          if (isDup) {
            if (dupFields.includes('enrollmentNumber')) {
              category = 'DUPLICATE_ENROLLMENT';
              reason = 'Enrollment number already exists in database.';
            } else if (dupFields.includes('email')) {
              category = 'DUPLICATE_EMAIL';
              reason = 'Email address already exists in database.';
            }
          }
          return { ok: false, row, category, reason };
        }
      })
    );

    for (const item of chunkResults) {
      if (item.ok) {
        const reg = item.created.registration.toObject();
        registeredStudents.push(reg);
        if (item.created.emailDelivery.sent) {
          emailAcceptedCount += 1;
        } else {
          emailFailedCount += 1;
          emailFailures.push(reg);
        }
      } else {
        if (item.category === 'DUPLICATE_ENROLLMENT') duplicateEnrollmentCount += 1;
        if (item.category === 'DUPLICATE_EMAIL') duplicateEmailCount += 1;
        failedRecords.push({
          rowNumber: item.row.rowNumber,
          name: item.row.name,
          enrollmentNumber: item.row.enrollmentNumber,
          email: item.row.email,
          reason: item.reason,
          category: item.category,
        });
      }
    }
  }

  const batchDoc = await BulkRegistrationBatch.create({
    batchId,
    uploadedBy: req.user._id,
    department: department._id,
    fileName,
    fileType,
    totalRecords: validated.rows.length,
    successCount: registeredStudents.length,
    failedCount: failedRecords.length,
    duplicateEnrollmentCount,
    duplicateEmailCount,
    emailAcceptedCount,
    emailFailedCount,
    failedRecords,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });

  res.status(201).json({
    success: true,
    message: `Bulk registration processed: ${registeredStudents.length} registered, ${failedRecords.length} failed.`,
    batchId,
    summary: {
      batchId: batchDoc.batchId,
      totalRecords: batchDoc.totalRecords,
      successCount: batchDoc.successCount,
      failedCount: batchDoc.failedCount,
      duplicateEnrollmentCount: batchDoc.duplicateEnrollmentCount,
      duplicateEmailCount: batchDoc.duplicateEmailCount,
      emailAcceptedCount: batchDoc.emailAcceptedCount,
      emailFailedCount: batchDoc.emailFailedCount,
      createdAt: batchDoc.createdAt,
    },
    registeredStudents,
    failedRecords,
    emailFailures,
  });
});

export const getRegistrationHistory = asyncHandler(async (req, res) => {
  const {
    search = '',
    emailStatus = '',
    registrationType = '',
    departmentId = '',
    startDate = '',
    endDate = '',
    page = 1,
    limit = 15,
  } = req.query;

  const hodDeptId = req.user?.department?._id || req.user?.department;
  const filter = { department: hodDeptId };
  if (emailStatus) filter.emailStatus = emailStatus;
  if (registrationType) filter.registrationType = registrationType;

  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      filter.createdAt.$lte = end;
    }
  }

  if (search.trim()) {
    const q = search.trim();
    filter.$or = [
      { name: { $regex: q, $options: 'i' } },
      { studentId: { $regex: q, $options: 'i' } },
      { enrollmentNumber: { $regex: q, $options: 'i' } },
      { email: { $regex: q, $options: 'i' } },
      { brevoMessageId: { $regex: q, $options: 'i' } },
    ];
  }

  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.min(100, Math.max(1, Number(limit) || 15));
  const skip = (pageNum - 1) * limitNum;

  const [records, total] = await Promise.all([
    StudentRegistrationLog.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .populate('department', 'name code')
      .populate('student', 'isActive mustChangePassword semester academicYear')
      .lean(),
    StudentRegistrationLog.countDocuments(filter),
  ]);

  res.json({
    success: true,
    records,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(total / limitNum)),
    },
  });
});

export const getRegistrationSummary = asyncHandler(async (_req, res) => {
  const [
    totalRegistered,
    activeAccounts,
    pending,
    acceptedByBrevo,
    delivered,
    failed,
    bounced,
    recentBatches,
  ] = await Promise.all([
    StudentRegistrationLog.countDocuments(),
    StudentRegistrationLog.countDocuments({ accountStatus: 'ACTIVE' }),
    StudentRegistrationLog.countDocuments({ emailStatus: 'PENDING' }),
    StudentRegistrationLog.countDocuments({ emailStatus: 'ACCEPTED_BY_BREVO' }),
    StudentRegistrationLog.countDocuments({ emailStatus: 'DELIVERED' }),
    StudentRegistrationLog.countDocuments({ emailStatus: 'FAILED' }),
    StudentRegistrationLog.countDocuments({ emailStatus: 'BOUNCED' }),
    BulkRegistrationBatch.find()
      .sort({ createdAt: -1 })
      .limit(10)
      .populate('department', 'name code')
      .lean(),
  ]);

  res.json({
    success: true,
    summary: {
      totalRegistered,
      activeAccounts,
      pending,
      acceptedByBrevo,
      delivered,
      failed,
      bounced,
    },
    recentBatches,
  });
});

const findLogAndStudent = async ({ registrationId, studentId }) => {
  let regLog = null;
  if (registrationId) {
    regLog = await StudentRegistrationLog.findById(registrationId);
  } else if (studentId) {
    regLog = await StudentRegistrationLog.findOne({
      $or: [{ student: studentId }, { studentId: String(studentId).toUpperCase() }],
    }).sort({ createdAt: -1 });
  }

  if (!regLog) {
    throw new ApiError(404, 'Registration record not found.');
  }

  const user = await User.findById(regLog.student).populate('department', 'name code');
  if (!user) {
    throw new ApiError(404, 'Associated student account not found.');
  }

  return { regLog, user };
};

export const resendStudentCredentials = asyncHandler(async (req, res) => {
  const { regLog, user } = await findLogAndStudent(req.body);

  // Prevent accidental double-click duplicate emails within 8 seconds
  if (
    regLog.lastEmailAttemptAt &&
    Date.now() - new Date(regLog.lastEmailAttemptAt).getTime() < 8000
  ) {
    throw new ApiError(429, 'Please wait a few seconds before retrying email delivery.');
  }

  if (!user.mustChangePassword) {
    throw new ApiError(
      400,
      'This student has already changed their temporary password. Use "Reset Temporary Password" if they need new credentials.'
    );
  }

  // Because plaintext passwords are never stored in MongoDB, issue a fresh secure temp password
  const freshTempPassword = generateSecurePassword(14);
  user.password = freshTempPassword;
  user.mustChangePassword = true;
  await user.save();

  const emailResult = await sendStudentRegistrationCredentialsEmail({
    studentName: user.name,
    studentId: regLog.studentId,
    enrollmentNumber: user.enrollmentNumber,
    email: user.email,
    temporaryPassword: freshTempPassword,
    departmentName: user.department
      ? `${user.department.name} (${user.department.code})`
      : '',
  });

  regLog.emailStatus = emailResult.sent ? 'ACCEPTED_BY_BREVO' : 'FAILED';
  if (emailResult.messageId) regLog.brevoMessageId = emailResult.messageId;
  regLog.emailAttempts = (regLog.emailAttempts || 0) + 1;
  regLog.lastEmailAttemptAt = new Date();
  regLog.lastEmailError = emailResult.error || '';
  await regLog.save();

  res.json({
    success: true,
    message: emailResult.sent
      ? 'Credentials re-sent and accepted by Brevo.'
      : `Email delivery failed: ${emailResult.error}`,
    registration: regLog,
    emailDelivery: {
      sent: emailResult.sent,
      status: regLog.emailStatus,
      messageId: regLog.brevoMessageId,
      error: emailResult.error || '',
    },
  });
});

export const resetTemporaryPassword = asyncHandler(async (req, res) => {
  const { regLog, user } = await findLogAndStudent(req.body);

  if (
    regLog.lastEmailAttemptAt &&
    Date.now() - new Date(regLog.lastEmailAttemptAt).getTime() < 8000
  ) {
    throw new ApiError(429, 'Please wait a few seconds before sending another reset email.');
  }

  const freshTempPassword = generateSecurePassword(14);
  user.password = freshTempPassword;
  user.mustChangePassword = true;
  await user.save();

  const emailResult = await sendStudentRegistrationCredentialsEmail({
    studentName: user.name,
    studentId: regLog.studentId,
    enrollmentNumber: user.enrollmentNumber,
    email: user.email,
    temporaryPassword: freshTempPassword,
    departmentName: user.department
      ? `${user.department.name} (${user.department.code})`
      : '',
  });

  regLog.emailStatus = emailResult.sent ? 'ACCEPTED_BY_BREVO' : 'FAILED';
  if (emailResult.messageId) regLog.brevoMessageId = emailResult.messageId;
  regLog.emailAttempts = (regLog.emailAttempts || 0) + 1;
  regLog.lastEmailAttemptAt = new Date();
  regLog.lastEmailError = emailResult.error || '';
  await regLog.save();

  res.json({
    success: true,
    message: emailResult.sent
      ? 'Temporary password reset and emailed via Brevo.'
      : `Temporary password was reset, but Brevo email failed: ${emailResult.error}`,
    registration: regLog,
    emailDelivery: {
      sent: emailResult.sent,
      status: regLog.emailStatus,
      messageId: regLog.brevoMessageId,
      error: emailResult.error || '',
    },
  });
});

export const exportBulkBatchReport = asyncHandler(async (req, res) => {
  const { batchId } = req.params;
  const { type = 'registered' } = req.query;

  const batch = await BulkRegistrationBatch.findOne({ batchId }).lean();
  if (!batch) {
    throw new ApiError(404, 'Bulk registration batch not found.');
  }

  let rows = [];
  let fileSuffix = 'report';

  if (type === 'registered') {
    fileSuffix = 'registered-students';
    const logs = await StudentRegistrationLog.find({ batchId })
      .sort({ createdAt: 1 })
      .populate('department', 'name code')
      .lean();
    rows = logs.map((l) => ({
      'Student Name': l.name,
      'Student ID': l.studentId,
      'Enrollment Number': l.enrollmentNumber,
      Email: l.email,
      Department: l.department?.code || '',
      'Account Status': l.accountStatus,
      'Email Status': l.emailStatus,
      'Brevo Message ID': l.brevoMessageId || '',
      'Registered At': new Date(l.createdAt).toISOString(),
    }));
  } else if (type === 'failed') {
    fileSuffix = 'failed-records';
    rows = (batch.failedRecords || []).map((f) => ({
      'Row Number': f.rowNumber || '',
      'Student Name': f.name || '',
      'Enrollment Number': f.enrollmentNumber || '',
      Email: f.email || '',
      Category: f.category || '',
      'Failure Reason': f.reason || '',
    }));
  } else if (type === 'email_failed') {
    fileSuffix = 'email-delivery-failures';
    const failedLogs = await StudentRegistrationLog.find({
      batchId,
      emailStatus: { $in: ['FAILED', 'BOUNCED'] },
    })
      .sort({ createdAt: 1 })
      .lean();
    rows = failedLogs.map((l) => ({
      'Student Name': l.name,
      'Student ID': l.studentId,
      'Enrollment Number': l.enrollmentNumber,
      Email: l.email,
      'Email Status': l.emailStatus,
      Attempts: l.emailAttempts,
      'Last Error': l.lastEmailError || '',
    }));
  } else {
    throw new ApiError(400, 'Invalid report type. Use registered, failed, or email_failed.');
  }

  const buffer = buildExcelReportBuffer(rows, fileSuffix);
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${batchId}-${fileSuffix}.xlsx"`
  );
  res.send(buffer);
});
