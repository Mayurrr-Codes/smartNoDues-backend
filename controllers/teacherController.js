import { z } from 'zod';
import { ClearanceItem, NoDuesApplication, NoDuesTemplate } from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { createNotification } from '../services/notificationService.js';
import {
  recalculateApplicationProgress,
  logApprovalAction,
  syncPublishedTemplatesForTeacher,
} from '../services/applicationService.js';

export const teacherApproveSchema = z.object({
  remarks: z.string().max(500).optional(),
  requirementResults: z
    .array(
      z.object({
        key: z.string(),
        status: z.enum(['APPROVED', 'PENDING', 'REJECTED']),
        remarks: z.string().optional(),
      })
    )
    .optional(),
});

export const teacherRejectSchema = z.object({
  remarks: z.string().trim().min(3, 'Remarks are mandatory when rejecting or requesting rework.'),
  requirementResults: z
    .array(
      z.object({
        key: z.string(),
        status: z.enum(['APPROVED', 'PENDING', 'REJECTED']),
        remarks: z.string().optional(),
      })
    )
    .optional(),
});

export const teacherScopeTasksSchema = z.object({
  category: z.enum(['SUBJECT', 'DEPARTMENT']),
  scopeName: z.string().trim().min(1, 'Subject code or department name is required'),
  requirements: z
    .array(
      z.object({
        key: z.string().trim().min(1),
        label: z.string().trim().min(2, 'Task label must be at least 2 characters').max(120),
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
      })
    )
    .min(1, 'At least one task/requirement is required'),
});

export const getAssignments = asyncHandler(async (req, res) => {
  const teacherId = req.user._id;

  // Ensure any published form assigned to this teacher has provisioned student clearances
  await syncPublishedTemplatesForTeacher(teacherId);

  const [items, assignedTemplates] = await Promise.all([
    ClearanceItem.find({ verifier: teacherId })
      .populate('department', 'name code')
      .populate('student', 'name enrollmentNumber semester')
      .populate('application', 'applicationNumber status')
      .sort({ updatedAt: -1 })
      .lean(),
    NoDuesTemplate.find({
      status: { $in: ['PUBLISHED', 'DRAFT', 'COMPLETED'] },
      $or: [
        { 'subjects.assignedTeacher': teacherId },
        { 'departmentClearances.assignedVerifier': teacherId },
      ],
    })
      .populate('department', 'name code')
      .populate('createdBy', 'name email')
      .sort({ publishedAt: -1, createdAt: -1 })
      .lean(),
  ]);

  const stats = {
    total: items.length,
    pending: items.filter((i) => ['PENDING', 'NOT_STARTED'].includes(i.status)).length,
    underReview: items.filter((i) => i.status === 'UNDER_REVIEW').length,
    approved: items.filter((i) => i.status === 'APPROVED').length,
    rejected: items.filter((i) => i.status === 'REJECTED').length,
  };

  // Group student clearance counts per template
  const itemsByTemplate = new Map();
  items.forEach((it) => {
    const key = String(it.template);
    if (!itemsByTemplate.has(key)) itemsByTemplate.set(key, []);
    itemsByTemplate.get(key).push(it);
  });

  // Extract assigned forms & individual subject/department scopes
  const assignedForms = [];
  const assignedScopes = [];

  assignedTemplates.forEach((tpl) => {
    const tplItems = itemsByTemplate.get(String(tpl._id)) || [];
    const formScopes = [];

    (tpl.subjects || []).forEach((sub) => {
      if (String(sub.assignedTeacher) === String(teacherId)) {
        const scopeObj = {
          templateId: tpl._id,
          formTitle: tpl.title,
          formStatus: tpl.status,
          department: tpl.department,
          academicYear: tpl.academicYear,
          semester: tpl.semester,
          category: 'SUBJECT',
          name: sub.subjectName,
          code: sub.subjectCode,
          requirementsCount: sub.requirements?.length || 0,
          requirements: sub.requirements || [],
        };
        assignedScopes.push(scopeObj);
        formScopes.push(scopeObj);
      }
    });

    if (req.user.role === 'HOD') {
      (tpl.departmentClearances || []).forEach((deptClr) => {
        if (String(deptClr.assignedVerifier) === String(teacherId)) {
          const scopeObj = {
            templateId: tpl._id,
            formTitle: tpl.title,
            formStatus: tpl.status,
            department: tpl.department,
            academicYear: tpl.academicYear,
            semester: tpl.semester,
            category: 'DEPARTMENT',
            name: deptClr.departmentName,
            code: 'DEPT',
            requirementsCount: deptClr.requirements?.length || 0,
            requirements: deptClr.requirements || [],
          };
          assignedScopes.push(scopeObj);
          formScopes.push(scopeObj);
        }
      });
    }

    assignedForms.push({
      _id: tpl._id,
      title: tpl.title,
      status: tpl.status,
      department: tpl.department,
      academicYear: tpl.academicYear,
      semester: tpl.semester,
      startDate: tpl.startDate,
      lastSubmissionDate: tpl.lastSubmissionDate,
      publishedAt: tpl.publishedAt,
      createdBy: tpl.createdBy,
      assignedScopes: formScopes,
      taskStats: {
        total: tplItems.length,
        pending: tplItems.filter((i) => ['PENDING', 'NOT_STARTED'].includes(i.status)).length,
        underReview: tplItems.filter((i) => i.status === 'UNDER_REVIEW').length,
        approved: tplItems.filter((i) => i.status === 'APPROVED').length,
        rejected: tplItems.filter((i) => i.status === 'REJECTED').length,
      },
    });
  });

  const recentPendingItems = items
    .filter((i) => ['PENDING', 'NOT_STARTED', 'UNDER_REVIEW'].includes(i.status))
    .slice(0, 8);

  res.json({
    success: true,
    stats,
    assignedForms,
    assignedScopes,
    recentPendingItems,
    isCoordinator: req.user.isCoordinator,
    coordinatorAssignments: req.user.coordinatorAssignments,
  });
});

export const getApplications = asyncHandler(async (req, res) => {
  const teacherId = req.user._id;
  await syncPublishedTemplatesForTeacher(teacherId);

  const { status, category, semester, templateId, search, page = 1, limit = 20 } = req.query;

  const query = { verifier: teacherId };
  if (req.user.role !== 'HOD') {
    query.category = 'SUBJECT';
  } else if (category && category !== 'ALL') {
    query.category = category;
  }
  if (status && status !== 'ALL') query.status = status;
  if (semester) query.semester = Number(semester);
  if (templateId) query.template = templateId;

  let items = await ClearanceItem.find(query)
    .populate('student', 'name email enrollmentNumber semester phone')
    .populate('department', 'name code')
    .populate('template', 'title status lastSubmissionDate')
    .populate('application', 'applicationNumber status overallProgress submittedAt')
    .sort({ updatedAt: -1 })
    .lean();

  if (search) {
    const q = search.toLowerCase();
    items = items.filter(
      (i) =>
        i.student?.name?.toLowerCase().includes(q) ||
        i.student?.enrollmentNumber?.toLowerCase().includes(q) ||
        i.subjectName?.toLowerCase().includes(q) ||
        i.subjectCode?.toLowerCase().includes(q) ||
        i.departmentName?.toLowerCase().includes(q) ||
        i.application?.applicationNumber?.toLowerCase().includes(q)
    );
  }

  const total = items.length;
  const pageNum = Math.max(1, Number(page));
  const limitNum = Math.min(50, Math.max(1, Number(limit)));
  const paged = items.slice((pageNum - 1) * limitNum, pageNum * limitNum);

  res.json({
    success: true,
    items: paged,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      pages: Math.ceil(total / limitNum) || 1,
    },
  });
});

const ensureTeacherOwnsClearance = async (clearanceId, teacherId) => {
  const item = await ClearanceItem.findById(clearanceId);
  if (!item) {
    throw new ApiError(404, 'Clearance record not found.');
  }
  if (String(item.verifier) !== String(teacherId)) {
    throw new ApiError(
      403,
      'Unauthorized: You cannot modify another teacher or verifier’s clearance.'
    );
  }
  const application = await NoDuesApplication.findById(item.application);
  if (!application) {
    throw new ApiError(404, 'Associated No-Dues application not found.');
  }
  if (application.status === 'APPROVED') {
    throw new ApiError(400, 'Application has already received final HOD approval.');
  }
  return { item, application };
};

export const approveClearance = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { remarks, requirementResults } = req.body || {};

  const { item, application } = await ensureTeacherOwnsClearance(id, req.user._id);
  const previousStatus = item.status;

  if (Array.isArray(requirementResults) && requirementResults.length) {
    const resMap = new Map(requirementResults.map((r) => [r.key, r]));
    item.requirements = item.requirements.map((reqItem) => {
      const match = resMap.get(reqItem.key);
      return {
        ...reqItem.toObject(),
        status: match ? match.status : reqItem.status || 'PENDING',
        remarks: match?.remarks ?? reqItem.remarks,
      };
    });
  } else {
    item.requirements = item.requirements.map((reqItem) => ({
      ...reqItem.toObject(),
      status: 'APPROVED',
    }));
  }

  item.status = 'APPROVED';
  item.remarks = remarks || 'All requirements verified and approved.';
  item.verifiedBy = req.user._id;
  item.verifiedAt = new Date();
  item.history.push({
    action: previousStatus === 'UNDER_REVIEW' ? 'REVERIFIED_APPROVED' : 'APPROVED',
    status: 'APPROVED',
    actor: req.user._id,
    actorName: req.user.name,
    remarks: item.remarks,
    timestamp: new Date(),
  });

  await item.save();

  await logApprovalAction({
    applicationId: application._id,
    clearanceItemId: item._id,
    actor: req.user,
    action: 'CLEARANCE_APPROVED',
    previousStatus,
    newStatus: 'APPROVED',
    remarks: item.remarks,
    metadata: {
      subjectName: item.subjectName || item.departmentName,
    },
  });

  const updatedApp = await recalculateApplicationProgress(application._id);

  const label = item.category === 'SUBJECT' ? `${item.subjectName} (${item.subjectCode})` : item.departmentName;
  await createNotification({
    recipient: item.student,
    sender: req.user._id,
    type: 'CLEARANCE_APPROVED',
    title: `Clearance Approved: ${label}`,
    message: `${req.user.name} approved your ${label} clearance.${remarks ? ` Remark: ${remarks}` : ''}`,
    link: `/student/applications/${application._id}`,
    sendEmail: true,
  });

  res.json({
    success: true,
    message: `${label} clearance approved.`,
    item,
    applicationProgress: updatedApp?.overallProgress,
  });
});

export const rejectClearance = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { remarks, requirementResults } = req.body;

  const { item, application } = await ensureTeacherOwnsClearance(id, req.user._id);
  const previousStatus = item.status;

  if (Array.isArray(requirementResults) && requirementResults.length) {
    const resMap = new Map(requirementResults.map((r) => [r.key, r]));
    item.requirements = item.requirements.map((reqItem) => {
      const match = resMap.get(reqItem.key);
      return {
        ...reqItem.toObject(),
        status: match ? match.status : reqItem.status,
        remarks: match?.remarks ?? reqItem.remarks,
      };
    });
  } else {
    item.requirements = item.requirements.map((reqItem) => ({
      ...reqItem.toObject(),
      status: reqItem.status === 'APPROVED' ? 'APPROVED' : 'REJECTED',
    }));
  }

  item.status = 'REJECTED';
  item.remarks = remarks;
  item.verifiedBy = req.user._id;
  item.verifiedAt = new Date();
  item.history.push({
    action: 'REJECTED',
    status: 'REJECTED',
    actor: req.user._id,
    actorName: req.user.name,
    remarks,
    timestamp: new Date(),
  });

  await item.save();

  await logApprovalAction({
    applicationId: application._id,
    clearanceItemId: item._id,
    actor: req.user,
    action: 'CLEARANCE_REJECTED',
    previousStatus,
    newStatus: 'REJECTED',
    remarks,
    metadata: {
      subjectName: item.subjectName || item.departmentName,
    },
  });

  const updatedApp = await recalculateApplicationProgress(application._id);

  const label = item.category === 'SUBJECT' ? `${item.subjectName} (${item.subjectCode})` : item.departmentName;
  await createNotification({
    recipient: item.student,
    sender: req.user._id,
    type: 'CLEARANCE_REJECTED',
    title: `Action Required: ${label}`,
    message: `${req.user.name} rejected / requested rework on ${label}. Remark: ${remarks}`,
    link: `/student/applications/${application._id}`,
    sendEmail: true,
  });

  res.json({
    success: true,
    message: `${label} clearance marked as rejected with remarks.`,
    item,
    applicationProgress: updatedApp?.overallProgress,
  });
});

export const reverifyClearance = asyncHandler(async (req, res) => {
  const { decision = 'APPROVED', remarks, requirementResults } = req.body || {};
  if (decision === 'REJECTED') {
    if (!remarks || remarks.trim().length < 3) {
      throw new ApiError(400, 'Remarks are mandatory when rejecting during re-verification.');
    }
    req.body = { remarks, requirementResults };
    return rejectClearance(req, res);
  }
  req.body = { remarks: remarks || 'Re-verified and approved.', requirementResults };
  return approveClearance(req, res);
});

/**
 * Allows an assigned teacher/verifier to define or customize their own unit tasks/assignments
 * for a No-Dues form scope, and syncs them to all students' ClearanceItems.
 */
export const updateTeacherScopeTasks = asyncHandler(async (req, res) => {
  const { templateId } = req.params;
  const { category, scopeName, requirements } = req.body;
  const teacherId = req.user._id;

  const template = await NoDuesTemplate.findById(templateId);
  if (!template) {
    throw new ApiError(404, 'No-Dues form not found.');
  }
  if (template.status === 'COMPLETED' || template.status === 'ARCHIVED') {
    throw new ApiError(400, `Cannot modify tasks on a ${template.status.toLowerCase()} form.`);
  }

  let matchedScope = null;
  if (category === 'SUBJECT') {
    matchedScope = template.subjects.find(
      (s) =>
        String(s.assignedTeacher) === String(teacherId) &&
        String(s.subjectCode).toUpperCase() === String(scopeName).toUpperCase()
    );
  } else {
    matchedScope = template.departmentClearances.find(
      (d) =>
        String(d.assignedVerifier) === String(teacherId) &&
        String(d.departmentName).toLowerCase() === String(scopeName).toLowerCase()
    );
  }

  if (!matchedScope) {
    throw new ApiError(403, 'You are not assigned to this subject/department scope in this form.');
  }

  matchedScope.requirements = requirements;
  await template.save();

  const itemQuery = {
    template: template._id,
    verifier: teacherId,
    category,
    ...(category === 'SUBJECT'
      ? { subjectCode: String(scopeName).toUpperCase() }
      : { departmentName: matchedScope.departmentName }),
  };

  const items = await ClearanceItem.find(itemQuery);
  const affectedAppIds = new Set();

  for (const item of items) {
    const existingByKey = new Map(
      (item.requirements || []).map((r) => [r.key, r.toObject ? r.toObject() : r])
    );
    item.requirements = requirements.map((reqDef) => {
      const prev = existingByKey.get(reqDef.key);
      return {
        key: reqDef.key,
        label: reqDef.label,
        type: reqDef.type || 'custom',
        required: reqDef.required !== false,
        requiresUpload: Boolean(reqDef.requiresUpload),
        status: prev?.status || 'PENDING',
        remarks: prev?.remarks || '',
      };
    });
    await item.save();
    affectedAppIds.add(String(item.application));
  }

  await Promise.all(
    [...affectedAppIds].map((appId) => recalculateApplicationProgress(appId))
  );

  res.json({
    success: true,
    message: `Updated ${requirements.length} task(s) and synced to ${items.length} student clearance(s).`,
    requirements: matchedScope.requirements,
    syncedStudents: items.length,
  });
});
