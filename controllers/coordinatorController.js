import mongoose from 'mongoose';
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
import { provisionApplicationsForReleasedTemplate } from '../services/applicationService.js';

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

  const [teachers, allFaculty, subjects, departments, studentCounts] = await Promise.all([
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
    targetDeptId
      ? User.aggregate([
          {
            $match: {
              role: 'STUDENT',
              isActive: true,
              department: new mongoose.Types.ObjectId(targetDeptId),
            },
          },
          { $group: { _id: '$semester', count: { $sum: 1 } } },
        ])
      : [],
  ]);

  const studentCountsBySemester = {};
  let totalDeptStudents = 0;
  for (const row of studentCounts) {
    if (row._id) {
      studentCountsBySemester[row._id] = row.count;
    }
    totalDeptStudents += row.count;
  }

  res.json({
    success: true,
    assignments,
    departments,
    teachers,
    verifiers: allFaculty,
    subjects,
    studentCountsBySemester,
    totalDeptStudents,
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

  const accountsOnlyClearances = (departmentClearances || []).filter(
    (d) => String(d.departmentName || '').trim().toLowerCase() === 'accounts'
  );
  if ((departmentClearances || []).length > accountsOnlyClearances.length) {
    throw new ApiError(
      400,
      'Only the "Accounts" unit is permitted in Department Clearances (HOD-only).'
    );
  }

  const enrichedDeptClearances = accountsOnlyClearances.map((d) => {
    const verifier = userMap.get(String(d.assignedVerifier));
    if (!verifier) {
      throw new ApiError(400, `Assigned verifier not found for "${d.departmentName}".`);
    }
    if (verifier.role !== 'HOD') {
      throw new ApiError(400, 'Accounts clearance can only be assigned to an HOD.');
    }
    return {
      ...d,
      departmentName: 'Accounts',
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

  // Auto-provision No-Dues applications & clearance items for all eligible students in this department/semester
  const { eligibleStudents, createdApps, newlyProvisionedCount } =
    await provisionApplicationsForReleasedTemplate(form, req.user);

  const appByStudentMap = new Map(
    createdApps.map(({ student, application }) => [String(student._id), application])
  );

  // Notify every eligible student in the department/semester directly to their clearance tracker
  await Promise.all(
    eligibleStudents.map((s) => {
      const app = appByStudentMap.get(String(s._id));
      return createNotification({
        recipient: s._id,
        sender: req.user._id,
        type: 'FORM_RELEASED',
        title: `No-Dues Form Released: ${form.title}`,
        message: `Your department coordinator released "${form.title}" for ${form.department.name} Semester ${form.semester} (${form.academicYear}). Your No-Dues clearance tracker is now active—complete requirements before ${new Date(
          form.lastSubmissionDate
        ).toLocaleDateString()}.`,
        link: app ? `/student/applications/${app._id}` : '/student/applications',
        sendEmail: true,
      });
    })
  );

  // Notify every assigned subject teacher & department verifier so they immediately see assigned work
  const assignedVerifierIds = [
    ...new Set(
      [
        ...(form.subjects || []).map((s) => String(s.assignedTeacher)),
        ...(form.departmentClearances || []).map((d) => String(d.assignedVerifier)),
      ].filter(Boolean)
    ),
  ];

  await notifyMany(assignedVerifierIds, (verifierId) => {
    const teacherSubjects = (form.subjects || [])
      .filter((s) => String(s.assignedTeacher) === verifierId)
      .map((s) => `${s.subjectName} (${s.subjectCode})`);
    const teacherDepts = (form.departmentClearances || [])
      .filter((d) => String(d.assignedVerifier) === verifierId)
      .map((d) => d.departmentName);
    const scopeSummary = [...teacherSubjects, ...teacherDepts].join(', ');

    return {
      sender: req.user._id,
      type: 'FORM_ASSIGNED',
      title: `No-Dues Form Assigned: ${form.title}`,
      message: `You have been assigned to verify [${scopeSummary}] for ${form.department.name} Semester ${form.semester} (${eligibleStudents.length} student(s)).`,
      link: '/teacher/applications',
      sendEmail: true,
    };
  });

  res.json({
    success: true,
    message: `Form released to ${eligibleStudents.length} student(s) (${newlyProvisionedCount} clearance tracker(s) auto-created) and ${assignedVerifierIds.length} teacher(s)/verifier(s) notified.`,
    form,
    provisionedCount: newlyProvisionedCount,
    notifiedStudents: eligibleStudents.length,
    notifiedVerifiers: assignedVerifierIds.length,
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

  if (form.status !== 'DRAFT') {
    throw new ApiError(
      403,
      'Only unpublished draft forms can be archived by a coordinator. Published No-Dues forms must be verified and closed by the HOD.'
    );
  }

  form.status = 'ARCHIVED';
  form.archivedAt = new Date();
  await form.save();

  res.json({ success: true, message: 'Draft form archived successfully.', form });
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

  const scopeTemplates = await NoDuesTemplate.find({
    status: { $in: ['PUBLISHED', 'COMPLETED'] },
    $or: targetScopes.map((a) => ({
      department: a.department._id || a.department,
      academicYear: a.academicYear,
      semester: a.semester,
    })),
  })
    .select('_id department eligibility semester academicYear')
    .lean();

  const studentScopeFilter = [];
  targetScopes.forEach((a) => {
    studentScopeFilter.push({
      department: a.department._id || a.department,
      semester: a.semester,
    });
  });
  scopeTemplates.forEach((tpl) => {
    const eligSems = tpl.eligibility?.semesters?.length
      ? tpl.eligibility.semesters
      : [tpl.semester];
    studentScopeFilter.push({
      department: tpl.department,
      semester: { $in: eligSems },
    });
  });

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

  const templateIds = scopeTemplates.map((t) => t._id);
  const apps = await NoDuesApplication.find({
    student: { $in: students.map((s) => s._id) },
    $or: [
      ...(templateIds.length ? [{ template: { $in: templateIds } }] : []),
      ...targetScopes.map((a) => ({
        department: a.department._id || a.department,
        academicYear: a.academicYear,
        semester: a.semester,
      })),
    ],
  })
    .populate('certificate', 'certificateId')
    .sort({ createdAt: -1 })
    .lean();

  const appByStudent = new Map();
  for (const a of apps) {
    const key = String(a.student);
    if (!appByStudent.has(key)) appByStudent.set(key, a);
  }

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
