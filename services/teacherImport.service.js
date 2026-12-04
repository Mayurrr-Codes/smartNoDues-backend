import { User } from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { isValidEmailAddress } from './brevo-email.service.js';
import {
  sanitizeText,
  normalizeHeaderKey,
  readSpreadsheetMatrix,
  extractPdfLines,
  buildExcelReportBuffer,
} from './studentImport.service.js';

const EMP_ID_RE = /^[A-Za-z0-9/_-]{2,40}$/;

const NAME_KEYS = new Set(['teachername', 'facultyname', 'name', 'fullname', 'teacher']);
const EMP_ID_KEYS = new Set([
  'employeeid',
  'empid',
  'facultyid',
  'staffid',
  'id',
  'employeecode',
  'code',
]);
const EMAIL_KEYS = new Set(['email', 'emailaddress', 'emailid', 'mail', 'teacheremail']);
const DESIGNATION_KEYS = new Set(['designation', 'role', 'position', 'title']);
const PHONE_KEYS = new Set(['phone', 'mobile', 'contact', 'phonenumber']);

const classifyTeacherHeader = (val) => {
  const k = normalizeHeaderKey(val);
  if (NAME_KEYS.has(k)) return 'name';
  if (EMP_ID_KEYS.has(k)) return 'employeeId';
  if (EMAIL_KEYS.has(k)) return 'email';
  if (DESIGNATION_KEYS.has(k)) return 'designation';
  if (PHONE_KEYS.has(k)) return 'phone';
  return null;
};

const parseTeacherSpreadsheet = (buffer) => {
  const nonEmptyRows = readSpreadsheetMatrix(buffer);

  let headerIdx = -1;
  let colMap = {};

  for (let i = 0; i < Math.min(5, nonEmptyRows.length); i += 1) {
    const candidate = {};
    nonEmptyRows[i].row.forEach((cell, colIndex) => {
      const field = classifyTeacherHeader(cell);
      if (field && candidate[field] === undefined) {
        candidate[field] = colIndex;
      }
    });
    if (
      candidate.name !== undefined ||
      candidate.employeeId !== undefined ||
      candidate.email !== undefined
    ) {
      headerIdx = i;
      colMap = candidate;
      break;
    }
  }

  const startIdx = headerIdx >= 0 ? headerIdx + 1 : 0;
  if (headerIdx === -1) {
    colMap = { name: 0, employeeId: 1, email: 2, designation: 3 };
  }

  const extracted = [];
  for (let i = startIdx; i < nonEmptyRows.length; i += 1) {
    const { row, rowNumber } = nonEmptyRows[i];
    const name = sanitizeText(colMap.name !== undefined ? row[colMap.name] : '');
    const employeeId = sanitizeText(
      colMap.employeeId !== undefined ? row[colMap.employeeId] : ''
    ).toUpperCase();
    const email = sanitizeText(colMap.email !== undefined ? row[colMap.email] : '').toLowerCase();
    const designation = sanitizeText(
      colMap.designation !== undefined ? row[colMap.designation] : ''
    );
    const phone = sanitizeText(colMap.phone !== undefined ? row[colMap.phone] : '');

    if (!name && !employeeId && !email) continue;
    extracted.push({ rowNumber, name, employeeId, email, designation, phone });
  }

  return extracted;
};

const parseTeacherPdf = async (buffer) => {
  const allLines = await extractPdfLines(buffer);
  const extracted = [];
  let rowCounter = 1;

  for (const cells of allLines) {
    const joined = cells.map((c) => c.text).join(' ');
    const lowerJoined = joined.toLowerCase();

    if (
      (lowerJoined.includes('teacher name') ||
        lowerJoined.includes('faculty name') ||
        lowerJoined.includes('full name')) &&
      (lowerJoined.includes('employee') || lowerJoined.includes('email'))
    ) {
      continue;
    }

    if (cells.length >= 3) {
      const emailCellIdx = cells.findIndex((c) => isValidEmailAddress(c.text));
      if (emailCellIdx >= 2) {
        const email = sanitizeText(cells[emailCellIdx].text).toLowerCase();
        const employeeId = sanitizeText(cells[emailCellIdx - 1].text).toUpperCase();
        const name = sanitizeText(
          cells
            .slice(0, emailCellIdx - 1)
            .map((c) => c.text)
            .join(' ')
        );
        const designation =
          cells.length > emailCellIdx + 1
            ? sanitizeText(cells[emailCellIdx + 1].text)
            : '';
        extracted.push({
          rowNumber: rowCounter++,
          name,
          employeeId,
          email,
          designation,
          phone: '',
        });
        continue;
      }

      if (cells.length >= 3 && !cells[0].text.includes('@')) {
        extracted.push({
          rowNumber: rowCounter++,
          name: sanitizeText(cells[0].text),
          employeeId: sanitizeText(cells[1].text).toUpperCase(),
          email: sanitizeText(cells[2].text).toLowerCase(),
          designation: cells[3] ? sanitizeText(cells[3].text) : '',
          phone: '',
        });
        continue;
      }
    }

    const emailMatch = joined.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
    if (emailMatch) {
      const email = emailMatch[1].toLowerCase();
      const withoutEmail = sanitizeText(joined.replace(emailMatch[1], ' '));
      const tokens = withoutEmail.split(/[\s,|;]+/).filter(Boolean);
      if (tokens.length >= 2) {
        const employeeId = tokens[tokens.length - 1].toUpperCase();
        const name = tokens.slice(0, -1).join(' ');
        extracted.push({
          rowNumber: rowCounter++,
          name,
          employeeId,
          email,
          designation: '',
          phone: '',
        });
      } else {
        extracted.push({
          rowNumber: rowCounter++,
          name: tokens[0] || '',
          employeeId: '',
          email,
          designation: '',
          phone: '',
        });
      }
    }
  }

  if (!extracted.length) {
    throw new ApiError(
      422,
      'Could not detect teacher rows (Teacher Name, Employee ID, Email) inside the PDF. Please upload a text-based PDF table or Excel/CSV file.'
    );
  }

  return extracted;
};

export const extractTeachersFromFile = async (file) => {
  if (!file || !file.buffer) {
    throw new ApiError(400, 'Please upload a valid Excel, CSV, or PDF file.');
  }

  const ext = (file.originalname || '').split('.').pop()?.toLowerCase() || '';

  if (['xlsx', 'xls', 'csv'].includes(ext)) {
    return { fileType: ext, rows: parseTeacherSpreadsheet(file.buffer) };
  }

  if (ext === 'pdf' || file.mimetype === 'application/pdf') {
    return { fileType: 'pdf', rows: await parseTeacherPdf(file.buffer) };
  }

  throw new ApiError(
    400,
    'Unsupported file format. Allowed formats: .xlsx, .xls, .csv, .pdf'
  );
};

export const validateTeacherRows = async (rawRows = []) => {
  const sanitized = rawRows.map((row, idx) => ({
    rowNumber: Number(row.rowNumber) || idx + 1,
    name: sanitizeText(row.name),
    employeeId: sanitizeText(row.employeeId).toUpperCase(),
    email: sanitizeText(row.email).toLowerCase(),
    designation: sanitizeText(row.designation) || 'Faculty Member',
    phone: sanitizeText(row.phone),
  }));

  const empIds = [...new Set(sanitized.map((r) => r.employeeId).filter(Boolean))];
  const emails = [...new Set(sanitized.map((r) => r.email).filter(Boolean))];

  const existingUsers =
    empIds.length || emails.length
      ? await User.find({
          $or: [
            ...(empIds.length ? [{ employeeId: { $in: empIds } }] : []),
            ...(emails.length ? [{ email: { $in: emails } }] : []),
          ],
        })
          .select('email employeeId')
          .lean()
      : [];

  const existingEmailSet = new Set(existingUsers.map((u) => (u.email || '').toLowerCase()));
  const existingEmpIdSet = new Set(
    existingUsers.map((u) => (u.employeeId || '').toUpperCase())
  );

  const seenEmpInFile = new Set();
  const seenEmailInFile = new Set();

  let validCount = 0;
  let invalidCount = 0;
  let duplicateEmployeeIdCount = 0;
  let duplicateEmailCount = 0;

  const validatedRows = sanitized.map((row) => {
    const errors = [];
    let duplicateType = null;

    if (!row.name || row.name.length < 2) {
      errors.push('Teacher name must be at least 2 characters.');
    } else if (row.name.length > 120) {
      errors.push('Teacher name cannot exceed 120 characters.');
    }

    if (!row.employeeId) {
      errors.push('Employee ID is required.');
    } else if (!EMP_ID_RE.test(row.employeeId)) {
      errors.push('Employee ID format is invalid (use 2-40 alphanumeric/-/_ chars).');
    } else if (existingEmpIdSet.has(row.employeeId)) {
      errors.push('Employee ID is already registered.');
      duplicateType = 'DB_EMPLOYEE_ID';
      duplicateEmployeeIdCount += 1;
    } else if (seenEmpInFile.has(row.employeeId)) {
      errors.push('Duplicate Employee ID within uploaded file.');
      duplicateType = 'FILE_EMPLOYEE_ID';
      duplicateEmployeeIdCount += 1;
    } else {
      seenEmpInFile.add(row.employeeId);
    }

    if (!row.email) {
      errors.push('Email address is required.');
    } else if (!isValidEmailAddress(row.email)) {
      errors.push('Invalid email address format.');
    } else if (existingEmailSet.has(row.email)) {
      errors.push('Email address is already registered.');
      duplicateType = duplicateType || 'DB_EMAIL';
      duplicateEmailCount += 1;
    } else if (seenEmailInFile.has(row.email)) {
      errors.push('Duplicate email address within uploaded file.');
      duplicateType = duplicateType || 'FILE_EMAIL';
      duplicateEmailCount += 1;
    } else {
      seenEmailInFile.add(row.email);
    }

    const isValid = errors.length === 0;
    if (isValid) validCount += 1;
    else invalidCount += 1;

    return { ...row, isValid, errors, duplicateType };
  });

  return {
    rows: validatedRows,
    summary: {
      totalCount: validatedRows.length,
      validCount,
      invalidCount,
      duplicateEmployeeIdCount,
      duplicateEmailCount,
    },
  };
};

export { buildExcelReportBuffer };
