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
const logoPath = path.resolve(__dirname, '../assets/iist-logo.png');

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
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    });

    const stream = fs.createWriteStream(outputPath);
    doc.pipe(stream);

    const width = doc.page.width;
    const height = doc.page.height;

    // Warm Ivory / Parchment Background + Maroon & Antique Gold Heritage Borders (Non-Blue)
    doc.rect(0, 0, width, height).fill('#fffdf7');
    doc.rect(18, 18, width - 36, height - 36).lineWidth(3).stroke('#7b1e24');
    doc.rect(26, 26, width - 52, height - 52).lineWidth(1.2).stroke('#c58b2a');

    // Top Institutional Header Banner (Deep Maroon with Gold Accent Strip)
    doc.rect(26, 26, width - 52, 88).fill('#7b1e24');
    doc.rect(26, 114, width - 52, 4).fill('#c58b2a');

    // Official IIST College Logo (or Fallback Crest)
    if (fs.existsSync(logoPath)) {
      doc.circle(78, 70, 28).fill('#ffffff');
      doc.image(logoPath, 52, 44, { width: 52, height: 52 });
    } else {
      doc.circle(78, 70, 26).fill('#ffffff');
      doc
        .fillColor('#7b1e24')
        .font('Helvetica-Bold')
        .fontSize(12)
        .text(env.collegeCode || 'IIST', 54, 64, { width: 48, align: 'center' });
    }

    // College Name & Address
    const displayCollegeName = 'INDORE INSTITUTE OF SCIENCE AND TECHNOLOGY, INDORE';
    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(18)
      .text(displayCollegeName, 120, 48, { width: width - 170 });

    doc
      .fillColor('#fde68a')
      .font('Helvetica')
      .fontSize(10)
      .text(
        `${env.collegeAddress || 'Rau - Pithampur Rd, Rau, Indore, Madhya Pradesh'}  |  College Code: ${env.collegeCode || '0818'}`,
        120,
        75,
        { width: width - 170 }
      );

    // Certificate Title
    doc
      .fillColor('#1e293b')
      .font('Helvetica-Bold')
      .fontSize(22)
      .text('OFFICIAL NO-DUES CLEARANCE CERTIFICATE', 40, 140, {
        width: width - 80,
        align: 'center',
      });

    doc
      .moveTo(210, 172)
      .lineTo(width - 210, 172)
      .lineWidth(1.8)
      .stroke('#c58b2a');

    // Certificate ID & Issue Date
    doc
      .fillColor('#475569')
      .font('Helvetica-Bold')
      .fontSize(10)
      .text(`Certificate ID: ${certificate.certificateId}`, 56, 186);

    doc
      .font('Helvetica')
      .text(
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
      .fillColor('#334155')
      .font('Helvetica')
      .fontSize(13)
      .text('This is to certify that', 60, 222, { width: width - 120, align: 'center' });

    doc
      .fillColor('#7b1e24')
      .font('Helvetica-Bold')
      .fontSize(23)
      .text(certificate.studentName, 60, 246, { width: width - 120, align: 'center' });

    doc
      .fillColor('#334155')
      .font('Helvetica')
      .fontSize(12)
      .text(
        `bearing Enrollment Number ${certificate.enrollmentNumber}, of the Department of ${certificate.departmentName}, Semester ${certificate.semester} (Academic Session ${certificate.academicYear}), has duly completed all academic, laboratory, library, departmental, and institutional fee clearances.`,
        84,
        284,
        {
          width: width - 168,
          align: 'center',
          lineGap: 5,
        }
      );

    // Detail Card Box (Warm Cream + Gold Border)
    const cardY = 350;
    doc.roundedRect(64, cardY, width - 270, 108, 8).fillAndStroke('#ffffff', '#d6cfc2');

    const col1X = 84;
    const col2X = 320;
    doc.fillColor('#64748b').font('Helvetica-Bold').fontSize(9);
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
    doc.roundedRect(width - 186, cardY, 122, 128, 8).fillAndStroke('#ffffff', '#c58b2a');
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
      .text(certificate.hodName, 64, 500);
    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(9.5)
      .text(
        `Head of Department (${certificate.departmentCode || certificate.departmentName})`,
        64,
        516
      );
    doc
      .fillColor('#7b1e24')
      .font('Helvetica-Bold')
      .fontSize(9)
      .text('DIGITALLY SIGNED & VERIFIED BY HOD', 64, 532);

    doc
      .fillColor('#64748b')
      .font('Helvetica')
      .fontSize(8.5)
      .text(`Verify online: ${certificate.verificationUrl}`, 64, height - 42, {
        width: width - 128,
        align: 'center',
        lineBreak: false,
      });

    doc.end();

    stream.on('finish', () => resolve(outputPath));
    stream.on('error', reject);
  });
};

export const createAndIssueCertificate = async ({ application, student, department, hod, session = null }) => {
  const existing = await Certificate.findOne({ application: application._id }).session(session);
  if (existing) return existing;

  const certId = generateCertificateId(department.code || 'GEN', application.semester);
  const verificationUrl = `${env.publicVerifyBaseUrl.replace(/\/$/, '')}/${certId}`;
  const qrCodeDataUrl = await QRCode.toDataURL(verificationUrl, {
    width: 240,
    margin: 1,
    color: { dark: '#1e293b', light: '#ffffff' },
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

/**
 * Ensures the PDF exists on disk (rebuilding if missing) and streams it to the HTTP response.
 */
export const streamCertificatePdf = async (cert, res) => {
  let pdfPath = getCertificatePdfPath(cert.pdfFilename);
  if (!pdfPath || !fs.existsSync(pdfPath)) {
    const filename = `${cert.certificateId}.pdf`;
    pdfPath = getCertificatePdfPath(filename);
    await buildCertificatePdf(cert.toObject ? cert.toObject() : cert, pdfPath);
    if (typeof cert.save === 'function') {
      cert.pdfFilename = filename;
      await cert.save();
    }
  }

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${cert.certificateId}.pdf"`);
  fs.createReadStream(pdfPath).pipe(res);
};
