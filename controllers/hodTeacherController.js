import crypto from 'crypto';
import { z } from 'zod';
import {
  User,
  Department,
  TeacherRegistrationLog,
  BulkRegistrationBatch,
} from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { generateSecurePassword } from '../utils/studentCredentials.js';
import { sendTeacherRegistrationCredentialsEmail } from '../services/brevo-email.service.js';
import {
  extractTeachersFromFile,
  validateTeacherRows,
  buildExcelReportBuffer,
} from '../services/teacherImport.service.js';
import { sanitizeText } from '../services/studentImport.service.js';

export const singleTeacherSchema = z.object({
  name: z.string().trim().min(2, 'Teacher full name must be at least 2 characters').max(120),
  employeeId: z
    .string()
    .trim()
    .min(2, 'Employee ID must be at least 2 characters')
    .max(40)
    .regex(/^[A-Za-z0-9/_-]+$/, 'Employee ID contains invalid characters'),
  email: z.string().trim().email('Please provide a valid email address'),
  designation: z.string().trim().max(100).optional(),
  phone: z.string().trim().max(30).optional(),
  departmentId: z.string().optional(),
  idempotencyKey: z.string().trim().max(120).optional(),
});

export const validateTeacherPreviewSchema = z.object({
  rows: z
    .array(
      z.object({
        rowNumber: z.coerce.number().optional(),
        name: z.string().optional().default(''),
        employeeId: z.string().optional().default(''),
        email: z.string().optional().default(''),
        designation: z.string().optional().default(''),
        phone: z.string().optional().default(''),
      })
    )
    .max(2000),
});

export const bulkTeacherRegisterSchema = z.object({
  teachers: z
    .array(
      z.object({
        rowNumber: z.coerce.number().optional(),
        name: z.string().optional().default(''),
        employeeId: z.string().optional().default(''),
        email: z.string().optional().default(''),
        designation: z.string().optional().default(''),
        phone: z.string().optional().default(''),
      })
    )
    .min(1, 'Provide at least one teacher record.')
    .max(2000),
  departmentId: z.string().optional(),
  fileName: z.string().trim().max(200).optional(),
  fileType: z.string().trim().max(20).optional(),
  idempotencyKey: z.string().trim().max(120).optional(),
});

export const teacherCredentialActionSchema = z
  .object({
    registrationId: z.string().optional(),
    teacherId: z.string().optional(),
  })
  .refine((val) => Boolean(val.registrationId || val.teacherId), {
    message: 'Either registrationId or teacherId is required.',
  });

const resolveDepartment = async (_departmentId, user) => {
  const targetId = user.department?._id || user.department;
  const dept = await Department.findById(targetId).lean();
  if (!dept) throw new ApiError(404, 'Selected department not found.');
  return dept;
};

const toSafeTeacher = (userDoc) => {
  const obj = userDoc.toObject ? userDoc.toObject() : { ...userDoc };
  delete obj.password;
  delete obj.refreshToken;
  return obj;
};

const createTeacherAndSendEmail = async ({
  name,
  employeeId,
  email,
  designation,
  phone,
  department,
  registeredBy,
  registrationType,
  batchId = '',
  idempotencyKey = '',
}) => {
  const cleanName = sanitizeText(name);
  const cleanEmpId = sanitizeText(employeeId).toUpperCase();
  const cleanEmail = sanitizeText(email).toLowerCase();
  const cleanDesignation = sanitizeText(designation) || 'Faculty Member';
  const cleanPhone = sanitizeText(phone);

  const temporaryPassword = generateSecurePassword(14);

  const teacherUser = await User.create({
    name: cleanName,
    email: cleanEmail,
    employeeId: cleanEmpId,
    password: temporaryPassword,
    role: 'TEACHER',
    department: department._id,
    designation: cleanDesignation,
    phone: cleanPhone || undefined,
    isActive: true,
    mustChangePassword: true,
    createdBy: registeredBy._id,
    registrationSource: registrationType === 'BULK' ? 'HOD_BULK' : 'HOD_SINGLE',
  });

  const emailResult = await sendTeacherRegistrationCredentialsEmail({
    teacherName: cleanName,
    employeeId: cleanEmpId,
    designation: cleanDesignation,
    email: cleanEmail,
    temporaryPassword,
    departmentName: `${department.name} (${department.code})`,
  });

  const regLog = await TeacherRegistrationLog.create({
    teacher: teacherUser._id,
    employeeId: cleanEmpId,
    name: cleanName,
    email: cleanEmail,
    designation: cleanDesignation,
    department: department._id,
    registeredBy: registeredBy._id,
    registrationType,
    batchId,
    accountStatus: teacherUser.isActive ? 'ACTIVE' : 'INACTIVE',
    emailStatus: emailResult.sent ? 'ACCEPTED_BY_BREVO' : 'FAILED',
    brevoMessageId: emailResult.messageId || '',
    emailAttempts: 1,
    lastEmailAttemptAt: new Date(),
    lastEmailError: emailResult.error || '',
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });

  return {
    teacher: toSafeTeacher(teacherUser),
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

export const parseTeacherBulkUpload = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new ApiError(400, 'Please upload an Excel (.xlsx, .xls), CSV (.csv), or PDF (.pdf) file.');
  }

  const { fileType, rows } = await extractTeachersFromFile(req.file);
  const validated = await validateTeacherRows(rows);

  res.json({
    success: true,
    fileName: req.file.originalname,
    fileType,
    rows: validated.rows,
    summary: validated.summary,
  });
});

export const validateTeacherPreview = asyncHandler(async (req, res) => {
  const validated = await validateTeacherRows(req.body.rows);
  res.json({
    success: true,
    rows: validated.rows,
    summary: validated.summary,
  });
});

export const registerSingleTeacher = asyncHandler(async (req, res) => {
  const { name, employeeId, email, designation, phone, departmentId, idempotencyKey } = req.body;

  if (idempotencyKey) {
    const existingLog = await TeacherRegistrationLog.findOne({
      idempotencyKey,
      registeredBy: req.user._id,
    })
      .populate('teacher', '-password -refreshToken')
      .lean();
    if (existingLog) {
      return res.status(200).json({
        success: true,
        deduplicated: true,
        message: 'Teacher registration already processed for this request.',
        teacher: existingLog.teacher,
        registration: existingLog,
        emailDelivery: {
          sent:
            existingLog.emailStatus === 'ACCEPTED_BY_BREVO' ||
            existingLog.emailStatus === 'DELIVERED',
          status: existingLog.emailStatus,
          messageId: existingLog.brevoMessageId,
          error: existingLog.lastEmailError || '',
        },
      });
    }
  }

  const cleanEmpId = sanitizeText(employeeId).toUpperCase();
  const cleanEmail = sanitizeText(email).toLowerCase();

  const existingDuplicate = await User.findOne({
    $or: [{ employeeId: cleanEmpId }, { email: cleanEmail }],
  })
    .select('employeeId email')
    .lean();

  if (existingDuplicate) {
    if ((existingDuplicate.employeeId || '').toUpperCase() === cleanEmpId) {
      throw new ApiError(409, `Employee ID "${cleanEmpId}" is already registered.`);
    }
    throw new ApiError(409, `Email address "${cleanEmail}" is already registered.`);
  }

  const department = await resolveDepartment(departmentId, req.user);

  const result = await createTeacherAndSendEmail({
    name,
    employeeId: cleanEmpId,
    email: cleanEmail,
    designation,
    phone,
    department,
    registeredBy: req.user,
    registrationType: 'SINGLE',
    idempotencyKey: idempotencyKey || '',
  });

  res.status(201).json({
    success: true,
    message: result.emailDelivery.sent
      ? 'Teacher registered and credentials accepted by Brevo for delivery.'
      : 'Teacher account created, but email delivery failed. You can retry sending credentials.',
    ...result,
  });
});

export const registerBulkTeachers = asyncHandler(async (req, res) => {
  const {
    teachers: rawTeachers,
    departmentId,
    fileName = 'bulk-upload',
    fileType = 'excel',
    idempotencyKey,
  } = req.body;

  if (idempotencyKey) {
    const existingBatch = await BulkRegistrationBatch.findOne({
      idempotencyKey,
      uploadedBy: req.user._id,
      targetRole: 'TEACHER',
    }).lean();
    if (existingBatch) {
      const existingLogs = await TeacherRegistrationLog.find({
        batchId: existingBatch.batchId,
      }).lean();
      return res.status(200).json({
        success: true,
        deduplicated: true,
        batchId: existingBatch.batchId,
        summary: existingBatch,
        registeredTeachers: existingLogs,
        failedRecords: existingBatch.failedRecords || [],
        emailFailures: existingLogs.filter((l) => l.emailStatus === 'FAILED'),
      });
    }
  }

  const department = await resolveDepartment(departmentId, req.user);
  const validated = await validateTeacherRows(rawTeachers);
  const batchId = `TBATCH-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  const failedRecords = [];
  let duplicateEmployeeIdCount = 0;
  let duplicateEmailCount = 0;

  const validCandidates = [];
  for (const row of validated.rows) {
    if (!row.isValid) {
      let category = 'VALIDATION_ERROR';
      if (row.duplicateType === 'DB_EMPLOYEE_ID' || row.duplicateType === 'FILE_EMPLOYEE_ID') {
        category = 'DUPLICATE_ENROLLMENT';
        duplicateEmployeeIdCount += 1;
      } else if (row.duplicateType === 'DB_EMAIL' || row.duplicateType === 'FILE_EMAIL') {
        category = 'DUPLICATE_EMAIL';
        duplicateEmailCount += 1;
      }
      failedRecords.push({
        rowNumber: row.rowNumber,
        name: row.name,
        enrollmentNumber: row.employeeId,
        email: row.email,
        reason: row.errors.join(' '),
        category,
      });
    } else {
      validCandidates.push(row);
    }
  }

  const registeredTeachers = [];
  const emailFailures = [];
  let emailAcceptedCount = 0;
  let emailFailedCount = 0;

  const CHUNK_SIZE = 3;
  for (let i = 0; i < validCandidates.length; i += CHUNK_SIZE) {
    const chunk = validCandidates.slice(i, i + CHUNK_SIZE);
    const chunkResults = await Promise.all(
      chunk.map(async (row) => {
        try {
          const created = await createTeacherAndSendEmail({
            name: row.name,
            employeeId: row.employeeId,
            email: row.email,
            designation: row.designation,
            phone: row.phone,
            department,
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
            if (dupFields.includes('employeeId')) {
              category = 'DUPLICATE_ENROLLMENT';
              reason = 'Employee ID already exists in database.';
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
        registeredTeachers.push(reg);
        if (item.created.emailDelivery.sent) {
          emailAcceptedCount += 1;
        } else {
          emailFailedCount += 1;
          emailFailures.push(reg);
        }
      } else {
        if (item.category === 'DUPLICATE_ENROLLMENT') duplicateEmployeeIdCount += 1;
        if (item.category === 'DUPLICATE_EMAIL') duplicateEmailCount += 1;
        failedRecords.push({
          rowNumber: item.row.rowNumber,
          name: item.row.name,
          enrollmentNumber: item.row.employeeId,
          email: item.row.email,
          reason: item.reason,
          category: item.category,
        });
      }
    }
  }

  const batchDoc = await BulkRegistrationBatch.create({
    batchId,
    targetRole: 'TEACHER',
    uploadedBy: req.user._id,
    department: department._id,
    fileName,
    fileType,
    totalRecords: validated.rows.length,
    successCount: registeredTeachers.length,
    failedCount: failedRecords.length,
    duplicateEnrollmentCount: duplicateEmployeeIdCount,
    duplicateEmailCount,
    emailAcceptedCount,
    emailFailedCount,
    failedRecords,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });

  res.status(201).json({
    success: true,
    message: `Bulk teacher registration processed: ${registeredTeachers.length} registered, ${failedRecords.length} failed.`,
    batchId,
    summary: {
      batchId: batchDoc.batchId,
      totalRecords: batchDoc.totalRecords,
      successCount: batchDoc.successCount,
      failedCount: batchDoc.failedCount,
      duplicateEmployeeIdCount: batchDoc.duplicateEnrollmentCount,
      duplicateEmailCount: batchDoc.duplicateEmailCount,
      emailAcceptedCount: batchDoc.emailAcceptedCount,
      emailFailedCount: batchDoc.emailFailedCount,
      createdAt: batchDoc.createdAt,
    },
    registeredTeachers,
    failedRecords,
    emailFailures,
  });
});

export const getTeacherRegistrationHistory = asyncHandler(async (req, res) => {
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
      { employeeId: { $regex: q, $options: 'i' } },
      { email: { $regex: q, $options: 'i' } },
      { designation: { $regex: q, $options: 'i' } },
      { brevoMessageId: { $regex: q, $options: 'i' } },
    ];
  }

  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.min(100, Math.max(1, Number(limit) || 15));
  const skip = (pageNum - 1) * limitNum;

  const [records, total] = await Promise.all([
    TeacherRegistrationLog.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .populate('department', 'name code')
      .populate('teacher', 'isActive mustChangePassword designation')
      .lean(),
    TeacherRegistrationLog.countDocuments(filter),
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

export const getTeacherRegistrationSummary = asyncHandler(async (_req, res) => {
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
    TeacherRegistrationLog.countDocuments(),
    TeacherRegistrationLog.countDocuments({ accountStatus: 'ACTIVE' }),
    TeacherRegistrationLog.countDocuments({ emailStatus: 'PENDING' }),
    TeacherRegistrationLog.countDocuments({ emailStatus: 'ACCEPTED_BY_BREVO' }),
    TeacherRegistrationLog.countDocuments({ emailStatus: 'DELIVERED' }),
    TeacherRegistrationLog.countDocuments({ emailStatus: 'FAILED' }),
    TeacherRegistrationLog.countDocuments({ emailStatus: 'BOUNCED' }),
    BulkRegistrationBatch.find({ targetRole: 'TEACHER' })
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

const findTeacherLogAndUser = async ({ registrationId, teacherId }) => {
  let regLog = null;
  if (registrationId) {
    regLog = await TeacherRegistrationLog.findById(registrationId);
  } else if (teacherId) {
    regLog = await TeacherRegistrationLog.findOne({
      $or: [{ teacher: teacherId }, { employeeId: String(teacherId).toUpperCase() }],
    }).sort({ createdAt: -1 });
  }

  if (!regLog) throw new ApiError(404, 'Teacher registration record not found.');

  const user = await User.findById(regLog.teacher).populate('department', 'name code');
  if (!user) throw new ApiError(404, 'Associated teacher account not found.');

  return { regLog, user };
};

export const resendTeacherCredentials = asyncHandler(async (req, res) => {
  const { regLog, user } = await findTeacherLogAndUser(req.body);

  if (
    regLog.lastEmailAttemptAt &&
    Date.now() - new Date(regLog.lastEmailAttemptAt).getTime() < 8000
  ) {
    throw new ApiError(429, 'Please wait a few seconds before retrying email delivery.');
  }

  if (!user.mustChangePassword) {
    throw new ApiError(
      400,
      'This teacher has already changed their temporary password. Use "Reset Temporary Password" if they need new credentials.'
    );
  }

  const freshTempPassword = generateSecurePassword(14);
  user.password = freshTempPassword;
  user.mustChangePassword = true;
  await user.save();

  const emailResult = await sendTeacherRegistrationCredentialsEmail({
    teacherName: user.name,
    employeeId: user.employeeId,
    designation: user.designation,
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

export const resetTeacherTemporaryPassword = asyncHandler(async (req, res) => {
  const { regLog, user } = await findTeacherLogAndUser(req.body);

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

  const emailResult = await sendTeacherRegistrationCredentialsEmail({
    teacherName: user.name,
    employeeId: user.employeeId,
    designation: user.designation,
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

export const exportTeacherBulkBatchReport = asyncHandler(async (req, res) => {
  const { batchId } = req.params;
  const { type = 'registered' } = req.query;

  const batch = await BulkRegistrationBatch.findOne({ batchId, targetRole: 'TEACHER' }).lean();
  if (!batch) {
    throw new ApiError(404, 'Bulk teacher registration batch not found.');
  }

  let rows = [];
  let fileSuffix = 'report';

  if (type === 'registered') {
    fileSuffix = 'registered-teachers';
    const logs = await TeacherRegistrationLog.find({ batchId })
      .sort({ createdAt: 1 })
      .populate('department', 'name code')
      .lean();
    rows = logs.map((l) => ({
      'Teacher Name': l.name,
      'Employee ID': l.employeeId,
      Email: l.email,
      Designation: l.designation || '',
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
      'Teacher Name': f.name || '',
      'Employee ID': f.enrollmentNumber || '',
      Email: f.email || '',
      Category: f.category || '',
      'Failure Reason': f.reason || '',
    }));
  } else if (type === 'email_failed') {
    fileSuffix = 'email-delivery-failures';
    const failedLogs = await TeacherRegistrationLog.find({
      batchId,
      emailStatus: { $in: ['FAILED', 'BOUNCED'] },
    })
      .sort({ createdAt: 1 })
      .lean();
    rows = failedLogs.map((l) => ({
      'Teacher Name': l.name,
      'Employee ID': l.employeeId,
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
  res.setHeader('Content-Disposition', `attachment; filename="${batchId}-${fileSuffix}.xlsx"`);
  res.send(buffer);
});
