import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { fileURLToPath } from 'url';
import { env } from '../config/env.js';
import { Certificate, NoDuesApplication } from '../models/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const certsDir = path.resolve(__dirname, '../uploads/certificates');

if (!fs.existsSync(certsDir)) {
  fs.mkdirSync(certsDir, { recursive: true });
}

export const generateCertificateId = (departmentCode = 'DEPT', semester = 1) => {
  const year = new Date().getFullYear();
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `${env.collegeCode}-ND-${year}-S${semester}-${departmentCode}-${rand}`;
};

export const buildCertificatePdf = async (certificate, outputPath) => {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 40,
    });

    const stream = fs.createWriteStream(outputPath);
    doc.pipe(stream);

    const width = doc.page.width;
    const height = doc.page.height;

    // Subtle background & double decorative border
    doc.rect(0, 0, width, height).fill('#f8fafc');
    doc.rect(20, 20, width - 40, height - 40).lineWidth(2.5).stroke('#1e3a8a');
    doc.rect(28, 28, width - 56, height - 56).lineWidth(0.8).stroke('#6366f1');

    // Top Header Banner
    doc.rect(28, 28, width - 56, 86).fill('#1e3a8a');

    // College Emblem Placeholder Circle
    doc.circle(78, 71, 24).fill('#ffffff');
    doc
      .fillColor('#1e3a8a')
      .font('Helvetica-Bold')
      .fontSize(12)
      .text(env.collegeCode, 54, 65, { width: 48, align: 'center' });

    // College Name & Address
    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(20)
      .text(env.collegeName.toUpperCase(), 118, 48, { width: width - 170 });

    doc
      .fillColor('#dbeafe')
      .font('Helvetica')
      .fontSize(10)
      .text(env.collegeAddress, 118, 75, { width: width - 170 });

    // Certificate Title
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(24)
      .text('OFFICIAL NO-DUES CLEARANCE CERTIFICATE', 40, 138, {
        width: width - 80,
        align: 'center',
      });

    doc
      .moveTo(220, 172)
      .lineTo(width - 220, 172)
      .lineWidth(1.5)
      .stroke('#4f46e5');

    // Certificate ID & Date Pill
    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(10)
      .text(`Certificate ID: ${certificate.certificateId}`, 56, 186);

    doc.text(
      `Issued On: ${new Date(certificate.approvalDate).toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'long',
        year: 'numeric',
      })}`,
      width - 280,
      186,
      { width: 224, align: 'right' }
    );

    // Body Statement
    doc
      .fillColor('#1e293b')
      .font('Helvetica')
      .fontSize(13)
      .text('This is to certify that', 60, 224, { width: width - 120, align: 'center' });

    doc
      .fillColor('#1e3a8a')
      .font('Helvetica-Bold')
      .fontSize(22)
      .text(certificate.studentName, 60, 248, { width: width - 120, align: 'center' });

    doc
      .fillColor('#334155')
      .font('Helvetica')
      .fontSize(12)
      .text(
        `bearing Enrollment Number ${certificate.enrollmentNumber}, of the Department of ${certificate.departmentName}, Semester ${certificate.semester} (Academic Session ${certificate.academicYear}), has duly completed all academic, laboratory, library, departmental, and institutional fee clearances.`,
        84,
        286,
        {
          width: width - 168,
          align: 'center',
          lineGap: 5,
        }
      );

    // Detail Card Box
    const cardY = 352;
    doc.roundedRect(64, cardY, width - 270, 108, 8).fillAndStroke('#ffffff', '#cbd5e1');

    const col1X = 84;
    const col2X = 320;
    doc.fillColor('#64748b').font('Helvetica').fontSize(9.5);
    doc.text('STUDENT NAME', col1X, cardY + 14);
    doc.text('ENROLLMENT NO.', col2X, cardY + 14);
    doc.text('DEPARTMENT', col1X, cardY + 58);
    doc.text('SEMESTER / ACADEMIC YEAR', col2X, cardY + 58);

    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11);
    doc.text(certificate.studentName, col1X, cardY + 28, { width: 220 });
    doc.text(certificate.enrollmentNumber, col2X, cardY + 28, { width: 220 });
    doc.text(certificate.departmentName, col1X, cardY + 72, { width: 220 });
    doc.text(
      `Semester ${certificate.semester} • ${certificate.academicYear}`,
      col2X,
      cardY + 72,
      { width: 220 }
    );

    // QR Code Block on Right
    const qrBase64 = certificate.qrCodeDataUrl.replace(/^data:image\/png;base64,/, '');
    const qrBuffer = Buffer.from(qrBase64, 'base64');
    doc.roundedRect(width - 186, cardY, 122, 128, 8).fillAndStroke('#ffffff', '#cbd5e1');
    doc.image(qrBuffer, width - 170, cardY + 10, { width: 90, height: 90 });
    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(8)
      .text('Scan to Verify Authenticity', width - 184, cardY + 105, {
        width: 118,
        align: 'center',
      });

    // Signatures & Footer
    doc
      .fillColor('#0f172a')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(certificate.hodName, 64, 502);
    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(9.5)
      .text(`Head of Department (${certificate.departmentCode || certificate.departmentName})`, 64, 518);
    doc
      .fillColor('#16a34a')
      .font('Helvetica-Bold')
      .fontSize(9)
      .text('DIGITALLY SIGNED & VERIFIED', 64, 534);

    doc
      .fillColor('#64748b')
      .font('Helvetica')
      .fontSize(8.5)
      .text(`Verify online: ${certificate.verificationUrl}`, 64, height - 48, {
        width: width - 128,
        align: 'center',
      });

    doc.end();

    stream.on('finish', () => resolve(outputPath));
    stream.on('error', reject);
  });
};

export const createAndIssueCertificate = async ({ application, student, department, hod, session = null }) => {
  // Check if already issued
  const existing = await Certificate.findOne({ application: application._id }).session(session);
  if (existing) return existing;

  const certId = generateCertificateId(department.code || 'GEN', application.semester);
  const verificationUrl = `${env.publicVerifyBaseUrl.replace(/\/$/, '')}/${certId}`;
  const qrCodeDataUrl = await QRCode.toDataURL(verificationUrl, {
    width: 240,
    margin: 1,
    color: { dark: '#0f172a', light: '#ffffff' },
  });

  const pdfFilename = `${certId}.pdf`;
  const pdfPath = path.join(certsDir, pdfFilename);

  const certPayload = {
    certificateId: certId,
    application: application._id,
    student: student._id,
    studentName: student.name,
    enrollmentNumber: student.enrollmentNumber || 'N/A',
    departmentName: department.name,
    departmentCode: department.code,
    semester: application.semester,
    academicYear: application.academicYear,
    hod: hod._id,
    hodName: hod.name,
    approvalDate: new Date(),
    verificationUrl,
    qrCodeDataUrl,
    pdfFilename,
    isValid: true,
  };

  await buildCertificatePdf(certPayload, pdfPath);

  const [certificate] = await Certificate.create([certPayload], { session });

  await NoDuesApplication.findByIdAndUpdate(
    application._id,
    { certificate: certificate._id },
    { session }
  );

  return certificate;
};

export const getCertificatePdfPath = (pdfFilename) => {
  if (!pdfFilename) return null;
  const safeName = path.basename(pdfFilename);
  return path.join(certsDir, safeName);
};
