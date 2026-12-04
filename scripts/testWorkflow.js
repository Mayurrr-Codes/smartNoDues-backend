import assert from 'node:assert/strict';

const BASE = process.env.TEST_API_URL || 'http://localhost:5000/api';

class ApiClient {
  constructor(name) {
    this.name = name;
    this.cookies = new Map();
  }

  _cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async req(method, path, body = null, isFormData = false) {
    const headers = {};
    const cookieStr = this._cookieHeader();
    if (cookieStr) headers.Cookie = cookieStr;
    if (body && !isFormData) headers['Content-Type'] = 'application/json';

    const res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body ? (isFormData ? body : JSON.stringify(body)) : undefined,
    });

    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const [pair] = sc.split(';');
      const eqIdx = pair.indexOf('=');
      if (eqIdx > -1) {
        this.cookies.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
      }
    }

    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, data };
  }
}

const runTests = async () => {
  console.log('Starting End-to-End API Workflow Verification...');

  const hod = new ApiClient('HOD');
  const teacher1 = new ApiClient('Teacher1/Coord');
  const teacher2 = new ApiClient('Teacher2');
  const teacher4 = new ApiClient('Teacher4/ECE');
  const teacher5 = new ApiClient('Teacher5/ECE');
  const student8 = new ApiClient('Student8/ECE');
  const student1 = new ApiClient('Student1/CSE');

  // 1. Login all actors
  for (const [client, email] of [
    [hod, 'hod@college.edu'],
    [teacher1, 'teacher1@college.edu'],
    [teacher2, 'teacher2@college.edu'],
    [teacher4, 'teacher4@college.edu'],
    [teacher5, 'teacher5@college.edu'],
    [student8, 'student8@college.edu'],
    [student1, 'student1@college.edu'],
  ]) {
    const r = await client.req('POST', '/auth/login', { email, password: 'Password@123' });
    assert.equal(r.status, 200, `Login failed for ${email}`);
  }
  console.log('✓ All test accounts logged in via HTTP-only cookies');

  // 2. Unauthorized access checks
  const unauthHod = await student1.req('GET', '/hod/dashboard');
  assert.equal(unauthHod.status, 403, 'Student must not access HOD dashboard');

  const unauthCoord = await teacher2.req('GET', '/coordinator/forms');
  assert.equal(unauthCoord.status, 403, 'Non-coordinator teacher must not access coordinator APIs');
  console.log('✓ Role & coordinator authorization boundaries enforced');

  // 3. HOD assigns teacher4 as ECE Sem 6 Coordinator
  const catalogRes = await hod.req('GET', '/hod/catalog');
  assert.equal(catalogRes.status, 200);
  const eceDept = catalogRes.data.departments.find((d) => d.code === 'ECE');
  assert.ok(eceDept, 'ECE department must exist');

  const meT4Before = await teacher4.req('GET', '/auth/me');
  assert.equal(meT4Before.data.user.isCoordinator, false, 'teacher4 should not be coordinator yet');

  const teachersRes = await hod.req('GET', `/hod/teachers?departmentId=${eceDept._id}`);
  const t4User = teachersRes.data.teachers.find((t) => t.email === 'teacher4@college.edu');
  const t5User = teachersRes.data.teachers.find((t) => t.email === 'teacher5@college.edu');

  const assignRes = await hod.req('POST', '/hod/coordinators', {
    teacherId: t4User._id,
    departmentId: eceDept._id,
    academicYear: '2025-2026',
    semester: 6,
    remarks: 'API Test Coordinator Assignment',
  });
  assert.equal(assignRes.status, 201, `Assign coordinator failed: ${JSON.stringify(assignRes.data)}`);

  const meT4After = await teacher4.req('GET', '/auth/me');
  assert.equal(meT4After.data.user.isCoordinator, true, 'teacher4 must now dynamically have coordinator role');
  console.log('✓ HOD coordinator assignment dynamically elevated teacher4');

  // 4. Coordinator creates & releases ECE Sem 6 form
  const createFormRes = await teacher4.req('POST', '/coordinator/forms', {
    title: 'ECE Semester 6 End-Term No-Dues (2025-2026)',
    department: eceDept._id,
    academicYear: '2025-2026',
    semester: 6,
    startDate: new Date(Date.now() - 86400000).toISOString(),
    lastSubmissionDate: new Date(Date.now() + 15 * 86400000).toISOString(),
    eligibility: { semesters: [6], minAttendance: 75, batch: 'Regular' },
    instructions: 'Complete VLSI and DSP lab clearances.',
    subjects: [
      {
        subjectName: 'VLSI Design',
        subjectCode: 'EC601',
        assignedTeacher: t4User._id,
        requirements: [
          { key: 'assignment', label: 'Assignment Completion', type: 'assignment', required: true, requiresUpload: false },
        ],
      },
      {
        subjectName: 'Digital Signal Processing',
        subjectCode: 'EC602',
        assignedTeacher: t5User._id,
        requirements: [
          { key: 'lab_record', label: 'MATLAB Lab Record', type: 'lab_record', required: true, requiresUpload: true },
        ],
      },
    ],
    departmentClearances: [
      {
        departmentName: 'Library',
        assignedVerifier: t4User._id,
        requirements: [{ key: 'books', label: 'No overdue books', type: 'custom', required: true, requiresUpload: false }],
      },
    ],
  });
  assert.equal(createFormRes.status, 201, `Form create failed: ${JSON.stringify(createFormRes.data)}`);
  const formId = createFormRes.data.form._id;

  const releaseRes = await teacher4.req('POST', `/coordinator/forms/${formId}/release`);
  assert.equal(releaseRes.status, 200, 'Coordinator release form failed');
  console.log('✓ Coordinator created & released ECE Sem 6 No-Dues form');

  // 5. Student8 sees released form and submits application
  const formsRes = await student8.req('GET', '/student/forms');
  assert.ok(formsRes.data.forms.some((f) => f._id === formId), 'Student8 should see ECE released form');

  const submitRes = await student8.req('POST', '/student/applications', {
    templateId: formId,
    studentNote: 'Submitting ECE Sem 6 No-Dues',
    receiptNumber: 'RCPT-ECE-808',
  });
  assert.equal(submitRes.status, 201, `Submit failed: ${JSON.stringify(submitRes.data)}`);
  const appId = submitRes.data.application._id;
  console.log('✓ Student8 submitted application successfully');

  // 6. Parallel teacher verifications + IDOR check + rejection & resubmission
  const t5Apps = await teacher5.req('GET', `/teacher/applications?status=PENDING`);
  const dspItem = t5Apps.data.items.find(
    (i) => i.application._id === appId && i.subjectCode === 'EC602'
  );
  assert.ok(dspItem, 'Teacher5 should see EC602 clearance item');

  // Teacher2 trying to approve Teacher5's clearance item must fail (403)
  const crossApprove = await teacher2.req('POST', `/teacher/clearances/${dspItem._id}/approve`, {});
  assert.equal(crossApprove.status, 403, 'Teacher must not modify another teacher clearance');

  // Teacher5 rejects EC602
  const rejectRes = await teacher5.req('POST', `/teacher/clearances/${dspItem._id}/reject`, {
    remarks: 'Missing MATLAB lab report #3',
  });
  assert.equal(rejectRes.status, 200);

  // Student8 resubmits EC602
  const resubmitRes = await student8.req('POST', `/student/clearances/${dspItem._id}/resubmit`, {
    studentResponseNote: 'Uploaded MATLAB lab report #3 and verified plots.',
  });
  assert.equal(resubmitRes.status, 200);

  // Teacher5 reverifies & approves
  const reverifyRes = await teacher5.req('POST', `/teacher/clearances/${dspItem._id}/reverify`, {
    decision: 'APPROVED',
    remarks: 'MATLAB lab report verified.',
  });
  assert.equal(reverifyRes.status, 200);

  // Teacher4 approves VLSI & Library in parallel
  const t4Apps = await teacher4.req('GET', `/teacher/applications?status=PENDING`);
  const t4Items = t4Apps.data.items.filter((i) => i.application._id === appId);
  for (const item of t4Items) {
    const appRes = await teacher4.req('POST', `/teacher/clearances/${item._id}/approve`, {
      remarks: 'Cleared by Prof. Siddharth',
    });
    assert.equal(appRes.status, 200);
  }
  console.log('✓ Parallel teacher approvals, IDOR guard, rejection & resubmission verified');

  // 7. Check application promoted to READY_FOR_HOD
  const studentAppDetail = await student8.req('GET', `/student/applications/${appId}`);
  assert.equal(studentAppDetail.data.application.status, 'READY_FOR_HOD');
  assert.equal(studentAppDetail.data.application.overallProgress, 100);

  // 8. HOD tries final approval before Fee is Paid -> must be blocked (400)
  const blockedHod = await hod.req('POST', `/hod/applications/${appId}/approve`, {});
  assert.equal(blockedHod.status, 400, 'HOD approval must be blocked when fees are not Paid');

  // HOD verifies fee as Paid
  const feeRes = await hod.req('PUT', `/hod/applications/${appId}/fee`, {
    status: 'Paid',
    amountDue: 0,
    receiptNumber: 'RCPT-ECE-808',
    remarks: 'Tuition & lab fees verified.',
  });
  assert.equal(feeRes.status, 200);

  // HOD performs final approval -> issues certificate
  const finalApprove = await hod.req('POST', `/hod/applications/${appId}/approve`, {
    remarks: 'All clearances and fees verified.',
  });
  assert.equal(finalApprove.status, 200, `Final approval failed: ${JSON.stringify(finalApprove.data)}`);
  const certId = finalApprove.data.certificate.certificateId;
  assert.ok(certId, 'Certificate ID must be generated');
  console.log(`✓ Fee guard & HOD final approval succeeded (Cert: ${certId})`);

  // 9. Public verification endpoint
  const publicClient = new ApiClient('Public');
  const verifyRes = await publicClient.req('GET', `/public/verify/${certId}`);
  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.data.certificate.isValid, true);
  assert.equal(verifyRes.data.certificate.enrollmentNumber, 'AIET2023ECE001');
  console.log('✓ Public certificate QR verification passed');

  // 10. Certificate PDF download check
  const pdfRes = await student8.req('GET', `/student/certificates/${finalApprove.data.certificate._id}/pdf`);
  assert.equal(pdfRes.status, 200);
  assert.ok(String(pdfRes.data).startsWith('%PDF'), 'Downloaded response must be valid PDF');
  console.log('✓ Digital PDF certificate generation & authorized download passed');

  console.log('\nALL E2E API WORKFLOW TESTS PASSED!');
};

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
