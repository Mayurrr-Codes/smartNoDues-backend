import { z } from 'zod';
import {
  User,
  Subject,
  Department,
  CoordinatorAssignment,
  NoDuesTemplate,
  NoDuesApplication,
  ClearanceItem,
} from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { createNotification, notifyMany } from '../services/notificationService.js';

const requirementInputSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  type: z
    .enum([
      'assignment',
      'presentation',
      'practical',
      'lab_record',
      'attendance',
      'project',
      'custom',
    ])
    .default('custom'),
  required: z.boolean().default(true),
  requiresUpload: z.boolean().default(false),
});

export const formTemplateSchema = z.object({
  title: z.string().trim().min(3, 'Form title must be at least 3 characters'),
  department: z.string().min(1, 'Department is required'),
  academicYear: z.string().trim().min(4, 'Academic session is required'),
  semester: z.coerce.number().int().min(1).max(8),
  startDate: z.coerce.date(),
  lastSubmissionDate: z.coerce.date(),
  eligibility: z
    .object({
      semesters: z.array(z.coerce.number().int().min(1).max(8)).optional(),
      minAttendance: z.coerce.number().min(0).max(100).default(75),
      batch: z.string().optional(),
      description: z.string().optional(),
    })
    .optional(),
  instructions: z.string().max(2000).optional(),
  subjects: z
    .array(
      z.object({
        subject: z.string().optional().nullable(),
        subjectName: z.string().trim().min(2),
        subjectCode: z.string().trim().min(2),
        assignedTeacher: z.string().min(1, 'Assigned teacher is required'),
        requirements: z.array(requirementInputSchema).min(1, 'At least 1 requirement per subject'),
      })
    )
    .default([]),
  departmentClearances: z
    .array(
      z.object({
        departmentName: z.string().trim().min(2),
        assignedVerifier: z.string().min(1, 'Assigned verifier is required'),
        requirements: z.array(requirementInputSchema).default([]),
      })
    )
    .default([]),
  supersedeExisting: z.boolean().optional(),
});

const verifyCoordinatorScope = (assignments, departmentId, academicYear, semester) => {
  return assignments.find(
    (a) =>
      String(a.department._id || a.department) === String(departmentId) &&
      a.academicYear === String(academicYear) &&
      Number(a.semester) === Number(semester)
  );
};

export const getDashboard = asyncHandler(async (req, res) => {
  const assignments = req.user.coordinatorAssignments || [];
  const scopeFilters = assignments.map((a) => ({
    department: a.department._id || a.department,
    academicYear: a.academicYear,
    semester: a.semester,
  }));

  if (!scopeFilters.length) {
    return res.json({
      success: true,
      assignments: [],
      stats: { totalForms: 0, publishedForms: 0, totalApplications: 0, approved: 0, pending: 0, rejected: 0 },
      semesterAnalytics: [],
      recentForms: [],
    });
  }

  const [forms, applications] = await Promise.all([
    NoDuesTemplate.find({ $or: scopeFilters })
      .populate('department', 'name code')
      .sort({ createdAt: -1 })
      .lean(),
    NoDuesApplication.find({ $or: scopeFilters })
      .populate('student', 'name enrollmentNumber')
      .populate('department', 'name code')
      .lean(),
  ]);

  const approved = applications.filter((a) => a.status === 'APPROVED').length;
  const rejected = applications.filter((a) => a.status === 'REJECTED').length;
  const pending = applications.filter((a) =>
    ['PENDING', 'UNDER_REVIEW', 'READY_FOR_HOD', 'ON_HOLD'].includes(a.status)
  ).length;

  const semMap = new Map();
  assignments.forEach((a) => {
    const label = `${a.department.code} Sem ${a.semester}`;
    semMap.set(label, {
      label,
      semester: a.semester,
      academicYear: a.academicYear,
      total: 0,
      approved: 0,
      pending: 0,
      rejected: 0,
    });
  });

  applications.forEach((app) => {
    const label = `${app.department?.code || 'DEPT'} Sem ${app.semester}`;
    if (!semMap.has(label)) {
      semMap.set(label, {
        label,
        semester: app.semester,
        academicYear: app.academicYear,
        total: 0,
        approved: 0,
        pending: 0,
        rejected: 0,
      });
    }
    const entry = semMap.get(label);
    entry.total += 1;
    if (app.status === 'APPROVED') entry.approved += 1;
    else if (app.status === 'REJECTED') entry.rejected += 1;
    else entry.pending += 1;
  });

  res.json({
    success: true,
    assignments,
    stats: {
      totalForms: forms.length,
      publishedForms: forms.filter((f) => f.status === 'PUBLISHED').length,
      totalApplications: applications.length,
      approved,
      pending,
      rejected,
    },
    semesterAnalytics: Array.from(semMap.values()),
    recentForms: forms.slice(0, 5),
  });
});

export const getFormResources = asyncHandler(async (req, res) => {
  const { departmentId, semester } = req.query;
  const assignments = req.user.coordinatorAssignments || [];

  const assignedDeptIds = [...new Set(assignments.map((a) => String(a.department._id || a.department)))];
  const targetDeptId = departmentId || assignedDeptIds[0];

  const [teachers, allFaculty, subjects, departments] = await Promise.all([
    User.find({
      role: 'TEACHER',
      isActive: true,
      ...(targetDeptId ? { department: targetDeptId } : {}),
    })
      .populate('department', 'name code')
      .select('name email employeeId designation department')
      .sort({ name: 1 })
      .lean(),
    User.find({ role: { $in: ['TEACHER', 'HOD'] }, isActive: true })
      .populate('department', 'name code')
      .select('name email employeeId designation role department')
      .sort({ name: 1 })
      .lean(),
    Subject.find({
      isActive: true,
      ...(targetDeptId ? { department: targetDeptId } : {}),
      ...(semester ? { semester: Number(semester) } : {}),
    })
      .populate('defaultTeacher', 'name email')
      .sort({ semester: 1, name: 1 })
      .lean(),
    Department.find({ _id: { $in: assignedDeptIds }, isActive: true }).lean(),
  ]);

  res.json({
    success: true,
    assignments,
    departments,
    teachers,
    verifiers: allFaculty,
    subjects,
  });
});

const hydrateTemplateAssignees = async (subjects, departmentClearances) => {
  const userIds = [
    ...subjects.map((s) => s.assignedTeacher),
    ...departmentClearances.map((d) => d.assignedVerifier),
  ];
  const users = await User.find({ _id: { $in: userIds }, isActive: true })
    .select('name role')
    .lean();
  const userMap = new Map(users.map((u) => [String(u._id), u]));

  const enrichedSubjects = subjects.map((s) => {
    const teacher = userMap.get(String(s.assignedTeacher));
    if (!teacher) {
      throw new ApiError(400, `Assigned teacher not found for subject "${s.subjectName}".`);
    }
    return {
      ...s,
      subject: s.subject || undefined,
      assignedTeacherName: teacher.name,
    };
  });

  const enrichedDeptClearances = departmentClearances.map((d) => {
    const verifier = userMap.get(String(d.assignedVerifier));
    if (!verifier) {
      throw new ApiError(400, `Assigned verifier not found for "${d.departmentName}".`);
    }
    return {
      ...d,
      assignedVerifierName: verifier.name,
    };
  });

  return { enrichedSubjects, enrichedDeptClearances };
};

export const createForm = asyncHandler(async (req, res) => {
  const data = req.body;
  const matchedAssignment = verifyCoordinatorScope(
    req.user.coordinatorAssignments,
    data.department,
    data.academicYear,
    data.semester
  );

  if (!matchedAssignment) {
    throw new ApiError(
      403,
      'You are not assigned as coordinator for the selected department, academic year, and semester.'
    );
  }

  if (new Date(data.lastSubmissionDate) <= new Date(data.startDate)) {
    throw new ApiError(400, 'Last submission date must be after the start date.');
  }

  if (!data.subjects.length && !data.departmentClearances.length) {
    throw new ApiError(
      400,
      'Add at least one subject or department clearance requirement.'
    );
  }

  const existingActive = await NoDuesTemplate.findOne({
    department: data.department,
    academicYear: data.academicYear,
    semester: data.semester,
    status: { $in: ['DRAFT', 'PUBLISHED'] },
  });

  if (existingActive) {
    if (!data.supersedeExisting) {
      throw new ApiError(
        409,
        `An active (${existingActive.status}) No-Dues form "${existingActive.title}" already exists for Semester ${data.semester} (${data.academicYear}). Archive or supersede it first.`
      );
    }
    existingActive.status = 'SUPERSEDED';
    existingActive.archivedAt = new Date();
    await existingActive.save();
  }

  const { enrichedSubjects, enrichedDeptClearances } = await hydrateTemplateAssignees(
    data.subjects,
    data.departmentClearances
  );

  const template = await NoDuesTemplate.create({
    title: data.title,
    department: data.department,
    academicYear: data.academicYear,
    semester: data.semester,
    createdBy: req.user._id,
    coordinatorAssignment: matchedAssignment._id,
    startDate: data.startDate,
    lastSubmissionDate: data.lastSubmissionDate,
    eligibility: {
      semesters: data.eligibility?.semesters?.length
        ? data.eligibility.semesters
        : [data.semester],
      minAttendance: data.eligibility?.minAttendance ?? 75,
      batch: data.eligibility?.batch || 'Regular',
      description: data.eligibility?.description || '',
    },
    instructions: data.instructions || '',
    subjects: enrichedSubjects,
    departmentClearances: enrichedDeptClearances,
    status: 'DRAFT',
    version: existingActive ? existingActive.version + 1 : 1,
  });

  if (existingActive) {
    existingActive.supersededBy = template._id;
    await existingActive.save();
  }

  const populated = await NoDuesTemplate.findById(template._id)
    .populate('department', 'name code')
    .lean();

  res.status(201).json({
    success: true,
    message: 'No-Dues form draft created successfully.',
    form: populated,
  });
});

export const getForms = asyncHandler(async (req, res) => {
  const assignments = req.user.coordinatorAssignments || [];
  const scopeFilters = assignments.map((a) => ({
    department: a.department._id || a.department,
    academicYear: a.academicYear,
    semester: a.semester,
  }));

  if (!scopeFilters.length) {
    return res.json({ success: true, forms: [] });
  }

  const { status } = req.query;
  const query = { $or: scopeFilters };
  if (status && status !== 'ALL') query.status = status;

  const forms = await NoDuesTemplate.find(query)
    .populate('department', 'name code')
    .populate('createdBy', 'name email')
    .sort({ createdAt: -1 })
    .lean();

  const appCounts = await NoDuesApplication.aggregate([
    { $match: { template: { $in: forms.map((f) => f._id) } } },
    {
      $group: {
        _id: '$template',
        total: { $sum: 1 },
        approved: { $sum: { $cond: [{ $eq: ['$status', 'APPROVED'] }, 1, 0] } },
      },
    },
  ]);

  const countMap = new Map(appCounts.map((c) => [String(c._id), c]));
  const enriched = forms.map((f) => ({
    ...f,
    applicationStats: countMap.get(String(f._id)) || { total: 0, approved: 0 },
  }));

  res.json({ success: true, forms: enriched });
});

export const getFormById = asyncHandler(async (req, res) => {
  const form = await NoDuesTemplate.findById(req.params.id)
    .populate('department', 'name code')
    .populate('createdBy', 'name email')
    .lean();

  if (!form) {
    throw new ApiError(404, 'No-Dues form not found.');
  }

  const hasScope = verifyCoordinatorScope(
    req.user.coordinatorAssignments,
    form.department._id || form.department,
    form.academicYear,
    form.semester
  );
  if (!hasScope) {
    throw new ApiError(403, 'You are not authorized to access this semester form.');
  }

  res.json({ success: true, form });
});

export const updateForm = asyncHandler(async (req, res) => {
  const form = await NoDuesTemplate.findById(req.params.id);
  if (!form) {
    throw new ApiError(404, 'No-Dues form not found.');
  }

  const hasScope = verifyCoordinatorScope(
    req.user.coordinatorAssignments,
    form.department,
    form.academicYear,
    form.semester
  );
  if (!hasScope) {
    throw new ApiError(403, 'You are not the assigned coordinator for this semester.');
  }

  if (form.status === 'PUBLISHED') {
    throw new ApiError(
      400,
      'Published forms are locked to protect existing student applications. Create a superseding version or archive this form first.'
    );
  }
  if (form.status !== 'DRAFT') {
    throw new ApiError(400, `Cannot edit a form with status "${form.status}".`);
  }

  const data = req.body;
  if (new Date(data.lastSubmissionDate) <= new Date(data.startDate)) {
    throw new ApiError(400, 'Last submission date must be after start date.');
  }

  const { enrichedSubjects, enrichedDeptClearances } = await hydrateTemplateAssignees(
    data.subjects,
    data.departmentClearances
  );

  form.title = data.title;
  form.startDate = data.startDate;
  form.lastSubmissionDate = data.lastSubmissionDate;
  form.instructions = data.instructions || '';
  form.eligibility = {
    semesters: data.eligibility?.semesters?.length
      ? data.eligibility.semesters
      : [form.semester],
    minAttendance: data.eligibility?.minAttendance ?? 75,
    batch: data.eligibility?.batch || 'Regular',
    description: data.eligibility?.description || '',
  };
  form.subjects = enrichedSubjects;
  form.departmentClearances = enrichedDeptClearances;
  form.version += 1;

  await form.save();

  const updated = await NoDuesTemplate.findById(form._id)
    .populate('department', 'name code')
    .lean();

  res.json({
    success: true,
    message: 'Draft form updated successfully.',
    form: updated,
  });
});

export const releaseForm = asyncHandler(async (req, res) => {
  const form = await NoDuesTemplate.findById(req.params.id).populate('department', 'name code');
  if (!form) {
    throw new ApiError(404, 'Form not found.');
  }

  const hasScope = verifyCoordinatorScope(
    req.user.coordinatorAssignments,
    form.department._id,
    form.academicYear,
    form.semester
  );
  if (!hasScope) {
    throw new ApiError(
      403,
      'Only the active coordinator assigned to this semester can release this form.'
    );
  }

  if (form.status === 'PUBLISHED') {
    throw new ApiError(400, 'Form is already published.');
  }
  if (form.status !== 'DRAFT') {
    throw new ApiError(400, `Cannot release form in "${form.status}" state.`);
  }
  if (!form.subjects.length && !form.departmentClearances.length) {
    throw new ApiError(400, 'Form must contain at least one subject or department clearance.');
  }

  form.status = 'PUBLISHED';
  form.publishedAt = new Date();
  await form.save();

  const eligibleSemesters = form.eligibility?.semesters?.length
    ? form.eligibility.semesters
    : [form.semester];

  const eligibleStudents = await User.find({
    role: 'STUDENT',
    isActive: true,
    department: form.department._id,
    semester: { $in: eligibleSemesters },
  })
    .select('_id')
    .lean();

  await notifyMany(
    eligibleStudents.map((s) => s._id),
    () => ({
      type: 'FORM_RELEASED',
      title: `New No-Dues Form Released: ${form.title}`,
      message: `Coordinator released "${form.title}" for ${form.department.name} Semester ${form.semester} (${form.academicYear}). Submit before ${new Date(
        form.lastSubmissionDate
      ).toLocaleDateString()}.`,
      link: '/student/forms',
      sendEmail: true,
    })
  );

  res.json({
    success: true,
    message: `Form released to ${eligibleStudents.length} eligible student(s).`,
    form,
  });
});

export const archiveForm = asyncHandler(async (req, res) => {
  const form = await NoDuesTemplate.findById(req.params.id);
  if (!form) throw new ApiError(404, 'Form not found.');

  const hasScope = verifyCoordinatorScope(
    req.user.coordinatorAssignments,
    form.department,
    form.academicYear,
    form.semester
  );
  if (!hasScope) {
    throw new ApiError(403, 'Not authorized to archive this form.');
  }

  form.status = 'ARCHIVED';
  form.archivedAt = new Date();
  await form.save();

  res.json({ success: true, message: 'Form archived successfully.', form });
});

export const getStudentsMonitoring = asyncHandler(async (req, res) => {
  const assignments = req.user.coordinatorAssignments || [];
  if (!assignments.length) {
    return res.json({ success: true, students: [] });
  }

  const { semester, status, search } = req.query;
  const targetScopes = semester
    ? assignments.filter((a) => Number(a.semester) === Number(semester))
    : assignments;

  if (!targetScopes.length) {
    return res.json({ success: true, students: [] });
  }

  const studentScopeFilter = targetScopes.map((a) => ({
    department: a.department._id || a.department,
    semester: a.semester,
  }));

  const studentQuery = {
    role: 'STUDENT',
    isActive: true,
    $or: studentScopeFilter,
  };
  if (search) {
    studentQuery.$and = [
      {
        $or: [
          { name: { $regex: search, $options: 'i' } },
          { enrollmentNumber: { $regex: search, $options: 'i' } },
          { email: { $regex: search, $options: 'i' } },
        ],
      },
    ];
  }

  const students = await User.find(studentQuery)
    .populate('department', 'name code')
    .sort({ semester: 1, enrollmentNumber: 1 })
    .lean();

  const apps = await NoDuesApplication.find({
    student: { $in: students.map((s) => s._id) },
    $or: targetScopes.map((a) => ({
      department: a.department._id || a.department,
      academicYear: a.academicYear,
      semester: a.semester,
    })),
  })
    .populate('certificate', 'certificateId')
    .lean();

  const appByStudent = new Map(apps.map((a) => [String(a.student), a]));

  const clearanceCounts = await ClearanceItem.aggregate([
    { $match: { application: { $in: apps.map((a) => a._id) } } },
    {
      $group: {
        _id: '$application',
        total: { $sum: 1 },
        approved: { $sum: { $cond: [{ $eq: ['$status', 'APPROVED'] }, 1, 0] } },
        rejected: { $sum: { $cond: [{ $eq: ['$status', 'REJECTED'] }, 1, 0] } },
        pending: {
          $sum: {
            $cond: [{ $in: ['$status', ['PENDING', 'UNDER_REVIEW', 'NOT_STARTED']] }, 1, 0],
          },
        },
      },
    },
  ]);

  const countMap = new Map(clearanceCounts.map((c) => [String(c._id), c]));

  let rows = students.map((s) => {
    const app = appByStudent.get(String(s._id));
    const counts = app ? countMap.get(String(app._id)) : null;
    return {
      studentId: s._id,
      name: s.name,
      email: s.email,
      enrollmentNumber: s.enrollmentNumber,
      department: s.department,
      semester: s.semester,
      academicYear: s.academicYear,
      applicationId: app?._id || null,
      applicationNumber: app?.applicationNumber || null,
      status: app ? app.status : 'NOT_STARTED',
      progress: app ? app.overallProgress : 0,
      clearances: counts || { total: 0, approved: 0, rejected: 0, pending: 0 },
      certificateId: app?.certificate?.certificateId || null,
    };
  });

  if (status && status !== 'ALL') {
    rows = rows.filter((r) => r.status === status);
  }

  res.json({ success: true, students: rows });
});

export const sendReminder = asyncHandler(async (req, res) => {
  const { studentIds = [], message } = req.body;
  if (!Array.isArray(studentIds) || !studentIds.length) {
    throw new ApiError(400, 'Select at least one student to send a reminder.');
  }

  await notifyMany(studentIds, () => ({
    type: 'COORDINATOR_REMINDER',
    title: 'No-Dues Submission / Clearance Reminder',
    message:
      message?.trim() ||
      'Reminder from your Semester Coordinator: Please complete and submit your pending No-Dues clearances before the deadline.',
    link: '/student/dashboard',
    sendEmail: true,
  }));

  res.json({
    success: true,
    message: `Reminder sent to ${studentIds.length} student(s).`,
  });
});
