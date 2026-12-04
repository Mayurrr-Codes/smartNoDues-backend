import XLSX from 'xlsx';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { User } from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { isValidEmailAddress } from './brevo-email.service.js';

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;
const HTML_TAG_RE = /<[^>]*>/g;
const ENROLLMENT_RE = /^[A-Za-z0-9/_-]{3,40}$/;

export const sanitizeText = (value) =>
  String(value ?? '')
    .replace(HTML_TAG_RE, '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const normalizeHeaderKey = (value) =>
  sanitizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

export const readSpreadsheetMatrix = (buffer) => {
  const workbook = XLSX.read(buffer, { type: 'buffer', raw: false });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new ApiError(400, 'Uploaded spreadsheet contains no worksheets.');
  }

  const sheet = workbook.Sheets[firstSheetName];
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

  const nonEmptyRows = matrix
    .map((row, idx) => ({ row: Array.isArray(row) ? row : [], rowNumber: idx + 1 }))
    .filter(({ row }) => row.some((cell) => sanitizeText(cell) !== ''));

  if (!nonEmptyRows.length) {
    throw new ApiError(400, 'Uploaded file is empty.');
  }

  return nonEmptyRows;
};

const NAME_KEYS = new Set([
  'studentname',
  'name',
  'fullname',
  'student',
  'candidatename',
]);
const ENROLL_KEYS = new Set([
  'enrollmentnumber',
  'enrollmentno',
  'enrollment',
  'enrolmentnumber',
  'enrolmentno',
  'enrolment',
  'rollnumber',
  'rollno',
  'regno',
  'registrationnumber',
]);
const EMAIL_KEYS = new Set([
  'email',
  'emailaddress',
  'emailid',
  'mail',
  'studentemail',
]);

const classifyHeaderColumn = (headerVal) => {
  const k = normalizeHeaderKey(headerVal);
  if (NAME_KEYS.has(k)) return 'name';
  if (ENROLL_KEYS.has(k)) return 'enrollmentNumber';
  if (EMAIL_KEYS.has(k)) return 'email';
  return null;
};

/**
 * Extracts raw { name, enrollmentNumber, email, rowNumber } records from .xlsx, .xls, or .csv buffer.
 */
const parseSpreadsheetBuffer = (buffer) => {
  const nonEmptyRows = readSpreadsheetMatrix(buffer);

  // Locate header row within first 5 non-empty rows
  let headerIdx = -1;
  let colMap = {};

  for (let i = 0; i < Math.min(5, nonEmptyRows.length); i += 1) {
    const candidateMap = {};
    nonEmptyRows[i].row.forEach((cell, colIndex) => {
      const field = classifyHeaderColumn(cell);
      if (field && candidateMap[field] === undefined) {
        candidateMap[field] = colIndex;
      }
    });
    if (
      candidateMap.name !== undefined ||
      candidateMap.enrollmentNumber !== undefined ||
      candidateMap.email !== undefined
    ) {
      headerIdx = i;
      colMap = candidateMap;
      break;
    }
  }

  const extracted = [];
  const startIdx = headerIdx >= 0 ? headerIdx + 1 : 0;

  // Fallback for headerless 3-column sheet: [Name, Enrollment, Email]
  if (headerIdx === -1) {
    colMap = { name: 0, enrollmentNumber: 1, email: 2 };
  }

  for (let i = startIdx; i < nonEmptyRows.length; i += 1) {
    const { row, rowNumber } = nonEmptyRows[i];
    const name = sanitizeText(colMap.name !== undefined ? row[colMap.name] : '');
    const enrollmentNumber = sanitizeText(
      colMap.enrollmentNumber !== undefined ? row[colMap.enrollmentNumber] : ''
    ).toUpperCase();
    const email = sanitizeText(colMap.email !== undefined ? row[colMap.email] : '').toLowerCase();

    if (!name && !enrollmentNumber && !email) continue;

    extracted.push({
      rowNumber,
      name,
      enrollmentNumber,
      email,
    });
  }

  return extracted;
};

/**
 * Groups PDF.js text items into horizontal lines using Y-coordinate clustering,
 * then parses table columns or inline student records.
 */
export const extractPdfLines = async (buffer) => {
  const uint8 = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8,
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: 0,
  });

  const pdfDoc = await loadingTask.promise;
  const allLines = [];
  let totalTextChars = 0;

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const items = (textContent.items || []).filter(
      (item) => typeof item.str === 'string' && item.str.trim() !== ''
    );

    totalTextChars += items.reduce((sum, it) => sum + it.str.trim().length, 0);

    // Group by Y coordinate (PDF Y goes bottom-to-top)
    const rows = [];
    for (const item of items) {
      const x = item.transform?.[4] ?? 0;
      const y = item.transform?.[5] ?? 0;
      let targetRow = rows.find((r) => Math.abs(r.y - y) <= 4.5);
      if (!targetRow) {
        targetRow = { y, cells: [] };
        rows.push(targetRow);
      }
      targetRow.cells.push({ x, text: item.str });
    }

    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.cells.sort((a, b) => a.x - b.x);
      const mergedCells = [];
      for (const cell of r.cells) {
        const clean = sanitizeText(cell.text);
        if (!clean) continue;
        const prev = mergedCells[mergedCells.length - 1];
        if (prev && cell.x - prev.endX < 14) {
          prev.text = `${prev.text} ${clean}`.trim();
          prev.endX = cell.x + clean.length * 4.5;
        } else {
          mergedCells.push({
            x: cell.x,
            endX: cell.x + clean.length * 4.5,
            text: clean,
          });
        }
      }
      if (mergedCells.length) {
        allLines.push(mergedCells);
      }
    }
  }

  if (totalTextChars < 10 || !allLines.length) {
    throw new ApiError(
      422,
      'Scanned or image-only PDF detected (no selectable text found). OCR is not available for scanned image PDFs; please upload an Excel (.xlsx/.xls), CSV (.csv), or text-based PDF file.'
    );
  }

  return allLines;
};

const parsePdfBuffer = async (buffer) => {
  const allLines = await extractPdfLines(buffer);

  const extracted = [];
  let rowCounter = 1;

  for (const cells of allLines) {
    const joined = cells.map((c) => c.text).join(' ');
    const lowerJoined = joined.toLowerCase();

    // Skip obvious header lines
    if (
      (lowerJoined.includes('student name') || lowerJoined.includes('full name')) &&
      (lowerJoined.includes('enrollment') || lowerJoined.includes('email'))
    ) {
      continue;
    }

    // Strategy 1: If line splits cleanly into >= 3 cells
    if (cells.length >= 3) {
      const emailCellIdx = cells.findIndex((c) => isValidEmailAddress(c.text));
      if (emailCellIdx >= 2) {
        const email = sanitizeText(cells[emailCellIdx].text).toLowerCase();
        const enrollmentNumber = sanitizeText(cells[emailCellIdx - 1].text).toUpperCase();
        const name = sanitizeText(
          cells
            .slice(0, emailCellIdx - 1)
            .map((c) => c.text)
            .join(' ')
        );
        extracted.push({ rowNumber: rowCounter++, name, enrollmentNumber, email });
        continue;
      }

      // Or if cell 0=name, cell 1=enrollment, cell 2=email even if email is malformed
      if (cells.length === 3 && !cells[0].text.includes('@')) {
        extracted.push({
          rowNumber: rowCounter++,
          name: sanitizeText(cells[0].text),
          enrollmentNumber: sanitizeText(cells[1].text).toUpperCase(),
          email: sanitizeText(cells[2].text).toLowerCase(),
        });
        continue;
      }
    }

    // Strategy 2: Delimited or token-based extraction on lines containing an email
    const emailMatch = joined.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
    if (emailMatch) {
      const email = emailMatch[1].toLowerCase();
      const withoutEmail = sanitizeText(joined.replace(emailMatch[1], ' '));
      const tokens = withoutEmail.split(/[\s,|;]+/).filter(Boolean);
      if (tokens.length >= 2) {
        const enrollmentNumber = tokens[tokens.length - 1].toUpperCase();
        const name = tokens.slice(0, -1).join(' ');
        extracted.push({ rowNumber: rowCounter++, name, enrollmentNumber, email });
      } else {
        extracted.push({
          rowNumber: rowCounter++,
          name: tokens[0] || '',
          enrollmentNumber: '',
          email,
        });
      }
    }
  }

  if (!extracted.length) {
    throw new ApiError(
      422,
      'Could not detect student rows (Student Name, Enrollment Number, Email) inside the PDF. Please ensure the PDF contains a selectable text table or upload an Excel/CSV file.'
    );
  }

  return extracted;
};

/**
 * Parses an uploaded file (.xlsx, .xls, .csv, .pdf) into candidate student rows.
 */
export const extractStudentsFromFile = async (file) => {
  if (!file || !file.buffer) {
    throw new ApiError(400, 'Please upload a valid Excel, CSV, or PDF file.');
  }

  const ext = (file.originalname || '').split('.').pop()?.toLowerCase() || '';

  if (['xlsx', 'xls', 'csv'].includes(ext)) {
    return {
      fileType: ext,
      rows: parseSpreadsheetBuffer(file.buffer),
    };
  }

  if (ext === 'pdf' || file.mimetype === 'application/pdf') {
    return {
      fileType: 'pdf',
      rows: await parsePdfBuffer(file.buffer),
    };
  }

  throw new ApiError(
    400,
    'Unsupported file format. Allowed formats: .xlsx, .xls, .csv, .pdf'
  );
};

/**
 * Validates extracted or edited student rows against field rules,
 * intra-file duplicates, and existing MongoDB users.
 */
export const validateStudentRows = async (rawRows = []) => {
  const sanitized = rawRows.map((row, idx) => ({
    rowNumber: Number(row.rowNumber) || idx + 1,
    name: sanitizeText(row.name),
    enrollmentNumber: sanitizeText(row.enrollmentNumber).toUpperCase(),
    email: sanitizeText(row.email).toLowerCase(),
  }));

  const enrollmentCounts = new Map();
  const emailCounts = new Map();

  for (const r of sanitized) {
    if (r.enrollmentNumber) {
      enrollmentCounts.set(
        r.enrollmentNumber,
        (enrollmentCounts.get(r.enrollmentNumber) || 0) + 1
      );
    }
    if (r.email) {
      emailCounts.set(r.email, (emailCounts.get(r.email) || 0) + 1);
    }
  }

  const uniqueEnrollments = [...enrollmentCounts.keys()];
  const uniqueEmails = [...emailCounts.keys()];

  const existingUsers =
    uniqueEnrollments.length || uniqueEmails.length
      ? await User.find({
          $or: [
            ...(uniqueEnrollments.length
              ? [{ enrollmentNumber: { $in: uniqueEnrollments } }]
              : []),
            ...(uniqueEmails.length ? [{ email: { $in: uniqueEmails } }] : []),
          ],
        })
          .select('email enrollmentNumber name')
          .lean()
      : [];

  const existingEmailSet = new Set(
    existingUsers.map((u) => (u.email || '').toLowerCase()).filter(Boolean)
  );
  const existingEnrollmentSet = new Set(
    existingUsers.map((u) => (u.enrollmentNumber || '').toUpperCase()).filter(Boolean)
  );

  const seenEnrollmentInFile = new Set();
  const seenEmailInFile = new Set();

  let validCount = 0;
  let invalidCount = 0;
  let duplicateEnrollmentCount = 0;
  let duplicateEmailCount = 0;

  const validatedRows = sanitized.map((row) => {
    const errors = [];
    let duplicateType = null;

    if (!row.name || row.name.length < 2) {
      errors.push('Student name must be at least 2 characters.');
    } else if (row.name.length > 120) {
      errors.push('Student name cannot exceed 120 characters.');
    }

    if (!row.enrollmentNumber) {
      errors.push('Enrollment number is required.');
    } else if (!ENROLLMENT_RE.test(row.enrollmentNumber)) {
      errors.push('Enrollment number format is invalid (use 3-40 alphanumeric/-/_ chars).');
    } else if (existingEnrollmentSet.has(row.enrollmentNumber)) {
      errors.push('Enrollment number is already registered.');
      duplicateType = 'DB_ENROLLMENT';
      duplicateEnrollmentCount += 1;
    } else if (seenEnrollmentInFile.has(row.enrollmentNumber)) {
      errors.push('Duplicate enrollment number within uploaded file.');
      duplicateType = 'FILE_ENROLLMENT';
      duplicateEnrollmentCount += 1;
    } else {
      seenEnrollmentInFile.add(row.enrollmentNumber);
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

    return {
      ...row,
      isValid,
      errors,
      duplicateType,
    };
  });

  return {
    rows: validatedRows,
    summary: {
      totalCount: validatedRows.length,
      validCount,
      invalidCount,
      duplicateEnrollmentCount,
      duplicateEmailCount,
    },
  };
};

/**
 * Generates an Excel (.xlsx) Buffer from plain JSON rows (never includes passwords).
 */
export const buildExcelReportBuffer = (rows, sheetName = 'Report') => {
  const safeRows = rows.length ? rows : [{ Message: 'No records found for this report.' }];
  const worksheet = XLSX.utils.json_to_sheet(safeRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName.slice(0, 31));
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
};
