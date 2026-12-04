import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import {
  User,
  Department,
  Subject,
  CoordinatorAssignment,
  NoDuesTemplate,
  NoDuesApplication,
  ClearanceItem,
  FeeVerification,
  Notification,
  ApprovalLog,
  Certificate,
} from '../models/index.js';
import { createAndIssueCertificate } from '../services/certificateService.js';

const DEV_PASSWORD = 'Password@123';

const seed = async () => {
  await connectDB();
  console.log('Clearing existing database collections...');

  await Promise.all([
    User.deleteMany({}),
    Department.deleteMany({}),
    Subject.deleteMany({}),
    CoordinatorAssignment.deleteMany({}),
    NoDuesTemplate.deleteMany({}),
    NoDuesApplication.deleteMany({}),
    ClearanceItem.deleteMany({}),
    FeeVerification.deleteMany({}),
    Notification.deleteMany({}),
    ApprovalLog.deleteMany({}),
    Certificate.deleteMany({}),
  ]);

  console.log('Creating departments...');
  const [cseDept, eceDept] = await Department.create([
    {
      name: 'Computer Science & Engineering',
      code: 'CSE',
      description: 'Department of Computer Science, AI & Software Systems',
      totalSemesters: 8,
    },
    {
      name: 'Electronics & Communication Engineering',
      code: 'ECE',
      description: 'Department of VLSI, Embedded Systems & Communications',
      totalSemesters: 8,
    },
  ]);

  console.log('Creating HOD, Teachers, and Students...');
  const hod = await User.create({
    name: 'Dr. Vikramaditya Rao',
    email: 'hod@college.edu',
    password: DEV_PASSWORD,
    role: 'HOD',
    department: cseDept._id,
    employeeId: 'FAC-HOD-001',
    designation: 'Professor & Head of Department',
    phone: '+91 98200 11001',
  });

  cseDept.hod = hod._id;
  await cseDept.save();

  const teachersData = [
    {
      name: 'Prof. Meera Deshmukh',
      email: 'teacher1@college.edu',
      password: DEV_PASSWORD,
      role: 'TEACHER',
      department: cseDept._id,
      employeeId: 'FAC-CSE-101',
      designation: 'Associate Professor (CSE)',
      phone: '+91 98200 22001',
    },
    {
      name: 'Prof. Arjun Kulkarni',
      email: 'teacher2@college.edu',
      password: DEV_PASSWORD,
      role: 'TEACHER',
      department: cseDept._id,
      employeeId: 'FAC-CSE-102',
      designation: 'Assistant Professor (CSE)',
      phone: '+91 98200 22002',
    },
    {
      name: 'Dr. Neha Iyer',
      email: 'teacher3@college.edu',
      password: DEV_PASSWORD,
      role: 'TEACHER',
      department: cseDept._id,
      employeeId: 'FAC-CSE-103',
      designation: 'Professor (CSE & Lab In-Charge)',
      phone: '+91 98200 22003',
    },
    {
      name: 'Prof. Siddharth Nair',
      email: 'teacher4@college.edu',
      password: DEV_PASSWORD,
      role: 'TEACHER',
      department: eceDept._id,
      employeeId: 'FAC-ECE-201',
      designation: 'Associate Professor (ECE)',
      phone: '+91 98200 22004',
    },
    {
      name: 'Prof. Kavita Menon',
      email: 'teacher5@college.edu',
      password: DEV_PASSWORD,
      role: 'TEACHER',
      department: eceDept._id,
      employeeId: 'FAC-ECE-202',
      designation: 'Assistant Professor (ECE)',
      phone: '+91 98200 22005',
    },
  ];

  const teachers = [];
  for (const t of teachersData) {
    teachers.push(await User.create(t));
  }
  const [teacher1, teacher2, teacher3, teacher4, teacher5] = teachers;

  const studentsData = [
    {
      name: 'Aarav Sharma',
      email: 'student1@college.edu',
      enrollmentNumber: 'AIET2023CSE001',
      department: cseDept._id,
      semester: 6,
      academicYear: '2025-2026',
    },
    {
      name: 'Priya Patel',
      email: 'student2@college.edu',
      enrollmentNumber: 'AIET2023CSE002',
      department: cseDept._id,
      semester: 6,
      academicYear: '2025-2026',
    },
    {
      name: 'Rohan Verma',
      email: 'student3@college.edu',
      enrollmentNumber: 'AIET2023CSE003',
      department: cseDept._id,
      semester: 6,
      academicYear: '2025-2026',
    },
    {
      name: 'Ananya Nair',
      email: 'student4@college.edu',
      enrollmentNumber: 'AIET2023CSE004',
      department: cseDept._id,
      semester: 6,
      academicYear: '2025-2026',
    },
    {
      name: 'Kabir Mehta',
      email: 'student5@college.edu',
      enrollmentNumber: 'AIET2023CSE005',
      department: cseDept._id,
      semester: 6,
      academicYear: '2025-2026',
    },
    {
      name: 'Sneha Joshi',
      email: 'student6@college.edu',
      enrollmentNumber: 'AIET2023CSE006',
      department: cseDept._id,
      semester: 6,
      academicYear: '2025-2026',
    },
    {
      name: 'Devansh Kapoor',
      email: 'student7@college.edu',
      enrollmentNumber: 'AIET2022CSE014',
      department: cseDept._id,
      semester: 8,
      academicYear: '2025-2026',
    },
    {
      name: 'Ishita Bose',
      email: 'student8@college.edu',
      enrollmentNumber: 'AIET2023ECE001',
      department: eceDept._id,
      semester: 6,
      academicYear: '2025-2026',
    },
    {
      name: 'Manav Gupta',
      email: 'student9@college.edu',
      enrollmentNumber: 'AIET2023ECE002',
      department: eceDept._id,
      semester: 6,
      academicYear: '2025-2026',
    },
    {
      name: 'Tanvi Reddy',
      email: 'student10@college.edu',
      enrollmentNumber: 'AIET2023ECE003',
      department: eceDept._id,
      semester: 6,
      academicYear: '2025-2026',
    },
  ];

  const students = [];
  for (let i = 0; i < studentsData.length; i += 1) {
    students.push(
      await User.create({
        ...studentsData[i],
        password: DEV_PASSWORD,
        role: 'STUDENT',
        phone: `+91 98300 3300${i}`,
      })
    );
  }
  const [student1, student2, student3, student4, student5] = students;

  console.log('Creating subjects...');
  const [subCN, subSE, subML, subCloud, subVLSI, subDSP] = await Subject.create([
    {
      name: 'Computer Networks',
      code: 'CS601',
      department: cseDept._id,
      semester: 6,
      credits: 4,
      defaultTeacher: teacher1._id,
    },
    {
      name: 'Software Engineering',
      code: 'CS602',
      department: cseDept._id,
      semester: 6,
      credits: 4,
      defaultTeacher: teacher2._id,
    },
    {
      name: 'Machine Learning',
      code: 'CS603',
      department: cseDept._id,
      semester: 6,
      credits: 4,
      defaultTeacher: teacher3._id,
    },
    {
      name: 'Cloud Architecture',
      code: 'CS801',
      department: cseDept._id,
      semester: 8,
      credits: 4,
      defaultTeacher: teacher2._id,
    },
    {
      name: 'VLSI Design',
      code: 'EC601',
      department: eceDept._id,
      semester: 6,
      credits: 4,
      defaultTeacher: teacher4._id,
    },
    {
      name: 'Digital Signal Processing',
      code: 'EC602',
      department: eceDept._id,
      semester: 6,
      credits: 4,
      defaultTeacher: teacher5._id,
    },
  ]);

  console.log('Creating coordinator assignments (active + history)...');
  // Historical replaced assignment
  await CoordinatorAssignment.create({
    teacher: teacher2._id,
    department: cseDept._id,
    academicYear: '2024-2025',
    semester: 6,
    assignedBy: hod._id,
    status: 'REPLACED',
    assignedAt: new Date('2024-11-10'),
    endedAt: new Date('2025-05-30'),
    remarks: 'Completed 2024-2025 academic cycle',
  });

  // Active coordinator for CSE Sem 6 (2025-2026) -> teacher1 (Prof. Meera Deshmukh)
  const activeCoord = await CoordinatorAssignment.create({
    teacher: teacher1._id,
    department: cseDept._id,
    academicYear: '2025-2026',
    semester: 6,
    assignedBy: hod._id,
    status: 'ACTIVE',
    remarks: 'Assigned as CSE Sem 6 No-Dues Coordinator',
  });

  console.log('Creating published No-Dues template...');
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - 10);
  const lastSubmissionDate = new Date();
  lastSubmissionDate.setDate(lastSubmissionDate.getDate() + 30);

  const template = await NoDuesTemplate.create({
    title: 'CSE Semester 6 End-Term No-Dues Clearance (2025-2026)',
    department: cseDept._id,
    academicYear: '2025-2026',
    semester: 6,
    createdBy: teacher1._id,
    coordinatorAssignment: activeCoord._id,
    startDate,
    lastSubmissionDate,
    eligibility: {
      semesters: [6],
      minAttendance: 75,
      batch: '2023-2027 Regular',
      description: 'Mandatory for all CSE Semester 6 students prior to end-semester hall tickets.',
    },
    instructions:
      'Ensure all subject assignments, lab records, mini-project reports, library books, and fee receipts are cleared before final submission.',
    status: 'PUBLISHED',
    version: 1,
    publishedAt: new Date(Date.now() - 8 * 86400000),
    subjects: [
      {
        subject: subCN._id,
        subjectName: 'Computer Networks',
        subjectCode: 'CS601',
        assignedTeacher: teacher1._id,
        assignedTeacherName: teacher1.name,
        requirements: [
          { key: 'assignment', label: 'Assignment Completion', type: 'assignment', required: true, requiresUpload: false },
          { key: 'practical', label: 'Practical & Packet Tracer Labs', type: 'practical', required: true, requiresUpload: true },
          { key: 'attendance', label: 'Attendance Clearance (>=75%)', type: 'attendance', required: true, requiresUpload: false },
        ],
      },
      {
        subject: subSE._id,
        subjectName: 'Software Engineering',
        subjectCode: 'CS602',
        assignedTeacher: teacher2._id,
        assignedTeacherName: teacher2.name,
        requirements: [
          { key: 'assignment', label: 'SRS Document & Assignments', type: 'assignment', required: true, requiresUpload: true },
          { key: 'presentation', label: 'Sprint Presentation', type: 'presentation', required: true, requiresUpload: false },
          { key: 'project', label: 'Mini Project Repository', type: 'project', required: true, requiresUpload: false },
        ],
      },
      {
        subject: subML._id,
        subjectName: 'Machine Learning',
        subjectCode: 'CS603',
        assignedTeacher: teacher3._id,
        assignedTeacherName: teacher3.name,
        requirements: [
          { key: 'lab_record', label: 'Jupyter Lab Record Submission', type: 'lab_record', required: true, requiresUpload: true },
          { key: 'presentation', label: 'Model Evaluation Seminar', type: 'presentation', required: true, requiresUpload: false },
        ],
      },
    ],
    departmentClearances: [
      {
        departmentName: 'Library',
        assignedVerifier: teacher3._id,
        assignedVerifierName: teacher3.name,
        requirements: [
          { key: 'books', label: 'All Borrowed Books Returned & No Overdue Fine', type: 'custom', required: true, requiresUpload: false },
        ],
      },
      {
        departmentName: 'Computer Lab',
        assignedVerifier: teacher2._id,
        assignedVerifierName: teacher2.name,
        requirements: [
          { key: 'workstation', label: 'Workstation & Hardware Kit Clearance', type: 'lab_record', required: true, requiresUpload: false },
        ],
      },
      {
        departmentName: 'Accounts',
        assignedVerifier: teacher1._id,
        assignedVerifierName: teacher1.name,
        requirements: [
          { key: 'ledger', label: 'Departmental Caution Deposit & Ledger Check', type: 'custom', required: true, requiresUpload: true },
        ],
      },
    ],
  });

  const buildSnapshot = (tpl) => ({
    title: tpl.title,
    version: tpl.version,
    startDate: tpl.startDate,
    lastSubmissionDate: tpl.lastSubmissionDate,
    instructions: tpl.instructions,
    eligibility: tpl.eligibility,
    subjects: tpl.subjects,
    departmentClearances: tpl.departmentClearances,
  });

  const createStudentSampleApp = async ({
    student,
    appNumber,
    appStatus,
    progress,
    clearanceStatuses,
    feeStatus,
    feeRemarks,
    hodRemarks = '',
    issueCert = false,
  }) => {
    const app = await NoDuesApplication.create({
      applicationNumber: appNumber,
      student: student._id,
      template: template._id,
      templateVersion: template.version,
      formSnapshot: buildSnapshot(template),
      department: cseDept._id,
      academicYear: '2025-2026',
      semester: 6,
      status: appStatus,
      overallProgress: progress,
      studentNote: 'Submitted all semester records for verification.',
      submittedAt: new Date(Date.now() - 5 * 86400000),
      ...(appStatus === 'READY_FOR_HOD' ? { readyForHodAt: new Date(Date.now() - 86400000) } : {}),
      ...(hodRemarks ? { hodRemarks, hodReviewedBy: hod._id, hodReviewedAt: new Date() } : {}),
    });

    const items = [];
    let idx = 0;

    for (const sub of template.subjects) {
      const cfg = clearanceStatuses[idx++] || { status: 'PENDING', remarks: '' };
      items.push({
        application: app._id,
        student: student._id,
        template: template._id,
        department: cseDept._id,
        academicYear: '2025-2026',
        semester: 6,
        category: 'SUBJECT',
        subject: sub.subject,
        subjectName: sub.subjectName,
        subjectCode: sub.subjectCode,
        verifier: sub.assignedTeacher,
        status: cfg.status,
        remarks: cfg.remarks || (cfg.status === 'APPROVED' ? 'Verified and cleared.' : ''),
        verifiedBy: cfg.status !== 'PENDING' ? sub.assignedTeacher : undefined,
        verifiedAt: cfg.status !== 'PENDING' ? new Date() : undefined,
        requirements: sub.requirements.map((r) => ({
          ...r.toObject(),
          status:
            cfg.status === 'APPROVED'
              ? 'APPROVED'
              : cfg.status === 'REJECTED'
              ? 'REJECTED'
              : 'PENDING',
        })),
        history: [
          {
            action: 'SUBMITTED',
            status: 'PENDING',
            actor: student._id,
            actorName: student.name,
            remarks: 'Submitted by student',
          },
          ...(cfg.status !== 'PENDING'
            ? [
                {
                  action: cfg.status,
                  status: cfg.status,
                  actor: sub.assignedTeacher,
                  actorName: sub.assignedTeacherName,
                  remarks: cfg.remarks || cfg.status,
                },
              ]
            : []),
        ],
      });
    }

    for (const deptClr of template.departmentClearances) {
      const cfg = clearanceStatuses[idx++] || { status: 'PENDING', remarks: '' };
      items.push({
        application: app._id,
        student: student._id,
        template: template._id,
        department: cseDept._id,
        academicYear: '2025-2026',
        semester: 6,
        category: 'DEPARTMENT',
        departmentName: deptClr.departmentName,
        verifier: deptClr.assignedVerifier,
        status: cfg.status,
        remarks: cfg.remarks || (cfg.status === 'APPROVED' ? 'Cleared.' : ''),
        verifiedBy: cfg.status !== 'PENDING' ? deptClr.assignedVerifier : undefined,
        verifiedAt: cfg.status !== 'PENDING' ? new Date() : undefined,
        requirements: deptClr.requirements.map((r) => ({
          ...r.toObject(),
          status:
            cfg.status === 'APPROVED'
              ? 'APPROVED'
              : cfg.status === 'REJECTED'
              ? 'REJECTED'
              : 'PENDING',
        })),
        history: [
          {
            action: 'SUBMITTED',
            status: 'PENDING',
            actor: student._id,
            actorName: student.name,
            remarks: 'Submitted by student',
          },
        ],
      });
    }

    await ClearanceItem.insertMany(items);

    await FeeVerification.create({
      application: app._id,
      student: student._id,
      status: feeStatus,
      amountDue: feeStatus === 'Pending' ? 4500 : 0,
      receiptNumber: feeStatus === 'Paid' ? `RCPT-2026-${student.enrollmentNumber.slice(-3)}` : '',
      remarks: feeRemarks,
      verifiedBy: feeStatus !== 'Under Verification' ? hod._id : undefined,
      verifiedAt: feeStatus !== 'Under Verification' ? new Date() : undefined,
    });

    await ApprovalLog.create({
      application: app._id,
      actor: student._id,
      actorName: student.name,
      actorRole: 'STUDENT',
      action: 'APPLICATION_SUBMITTED',
      previousStatus: 'NOT_STARTED',
      newStatus: 'PENDING',
      remarks: `Submitted ${appNumber}`,
    });

    if (issueCert) {
      const cert = await createAndIssueCertificate({
        application: app,
        student,
        department: cseDept,
        hod,
      });
      await ApprovalLog.create({
        application: app._id,
        actor: hod._id,
        actorName: hod.name,
        actorRole: 'HOD',
        action: 'HOD_FINAL_APPROVAL',
        previousStatus: 'READY_FOR_HOD',
        newStatus: 'APPROVED',
        remarks: hodRemarks,
        metadata: { certificateId: cert.certificateId },
      });
    }

    return app;
  };

  console.log('Creating sample applications across workflow stages...');
  // 1. Fully approved + certificate issued
  await createStudentSampleApp({
    student: student1,
    appNumber: 'APP-2026-CSE-S6-A101',
    appStatus: 'APPROVED',
    progress: 100,
    clearanceStatuses: Array(6).fill({ status: 'APPROVED', remarks: 'All criteria fulfilled.' }),
    feeStatus: 'Paid',
    feeRemarks: 'Full tuition & exam fees verified.',
    hodRemarks: 'All clearances & fees verified. Final approval granted.',
    issueCert: true,
  });

  // 2. Ready for HOD approval
  await createStudentSampleApp({
    student: student2,
    appNumber: 'APP-2026-CSE-S6-A102',
    appStatus: 'READY_FOR_HOD',
    progress: 100,
    clearanceStatuses: Array(6).fill({ status: 'APPROVED', remarks: 'Approved by faculty.' }),
    feeStatus: 'Under Verification',
    feeRemarks: 'Receipt submitted, awaiting HOD verification.',
  });

  // 3. Under review with one rejection (demo rejection + resubmission)
  await createStudentSampleApp({
    student: student3,
    appNumber: 'APP-2026-CSE-S6-A103',
    appStatus: 'UNDER_REVIEW',
    progress: 50,
    clearanceStatuses: [
      { status: 'APPROVED', remarks: 'Assignments & attendance verified.' },
      { status: 'APPROVED', remarks: 'SRS and sprint presentation cleared.' },
      {
        status: 'REJECTED',
        remarks: 'Lab record #4 and #5 missing model evaluation plots. Upload updated PDF.',
      },
      { status: 'APPROVED', remarks: 'No overdue books.' },
      { status: 'PENDING', remarks: '' },
      { status: 'PENDING', remarks: '' },
    ],
    feeStatus: 'Paid',
    feeRemarks: 'Tuition fee paid in full.',
  });

  // 4. On Hold due to Pending Fees
  await createStudentSampleApp({
    student: student4,
    appNumber: 'APP-2026-CSE-S6-A104',
    appStatus: 'ON_HOLD',
    progress: 100,
    clearanceStatuses: Array(6).fill({ status: 'APPROVED', remarks: 'Cleared.' }),
    feeStatus: 'Pending',
    feeRemarks: 'Lab caution / exam fee balance of ₹4,500 pending in Accounts.',
    hodRemarks: 'On hold pending fee clearance of ₹4,500. Upload receipt once paid.',
  });

  // 5. Fresh Pending application
  await createStudentSampleApp({
    student: student5,
    appNumber: 'APP-2026-CSE-S6-A105',
    appStatus: 'PENDING',
    progress: 0,
    clearanceStatuses: Array(6).fill({ status: 'PENDING', remarks: '' }),
    feeStatus: 'Under Verification',
    feeRemarks: 'Awaiting review.',
  });

  // Seed Notifications
  await Notification.create([
    {
      recipient: teacher1._id,
      sender: hod._id,
      type: 'COORDINATOR_ASSIGNED',
      title: 'Assigned as Semester Coordinator',
      message:
        'You have been assigned as Coordinator for Computer Science & Engineering (CSE), Semester 6 (2025-2026).',
      link: '/coordinator/dashboard',
    },
    {
      recipient: student3._id,
      sender: teacher3._id,
      type: 'CLEARANCE_REJECTED',
      title: 'Action Required: Machine Learning (CS603)',
      message:
        'Dr. Neha Iyer rejected Machine Learning clearance. Remark: Lab record #4 and #5 missing model evaluation plots.',
      link: '/student/applications',
    },
    {
      recipient: student4._id,
      sender: hod._id,
      type: 'APPLICATION_ON_HOLD',
      title: 'Application Put On Hold - Fee Pending',
      message:
        'Your No-Dues application is on hold pending fee balance of ₹4,500. Clear fees and request re-verification.',
      link: '/student/applications',
    },
    {
      recipient: hod._id,
      sender: student2._id,
      type: 'APPLICATION_READY_FOR_HOD',
      title: 'Application Ready for Final Approval',
      message:
        'Priya Patel (AIET2023CSE002) completed all clearances and is awaiting HOD final verification.',
      link: '/hod/applications',
    },
  ]);

  console.log('\n========================================');
  console.log('Seed completed successfully!');
  console.log('Test Accounts (Password: Password@123):');
  console.log('  HOD:         hod@college.edu');
  console.log('  Coordinator: teacher1@college.edu (CSE Sem 6 Coordinator + Teacher)');
  console.log('  Teachers:    teacher2@college.edu .. teacher5@college.edu');
  console.log('  Students:    student1@college.edu .. student10@college.edu');
  console.log('========================================\n');

  await mongoose.disconnect();
};

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
