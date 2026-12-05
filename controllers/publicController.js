import fs from 'fs';
import { Certificate, StudentRegistrationLog, TeacherRegistrationLog } from '../models/index.js';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { buildCertificatePdf, getCertificatePdfPath } from '../services/certificateService.js';

export const verifyCertificatePublic = asyncHandler(async (req, res) => {
  const { certificateId } = req.params;
  const cert = await Certificate.findOne({
    certificateId: certificateId.trim().toUpperCase(),
  }).lean();

  if (!cert) {
    throw new ApiError(404, 'Certificate not found. Please check the Certificate ID.');
  }

  // Expose ONLY safe public verification details
  res.json({
    success: true,
    certificate: {
      certificateId: cert.certificateId,
      studentName: cert.studentName,
      enrollmentNumber: cert.enrollmentNumber,
      departmentName: cert.departmentName,
      departmentCode: cert.departmentCode,
      semester: cert.semester,
      academicYear: cert.academicYear,
      hodName: cert.hodName,
      approvalDate: cert.approvalDate,
      isValid: cert.isValid,
      revokedReason: cert.revokedReason || null,
      collegeName: env.collegeName,
    },
  });
});

const mapBrevoWebhookEventToStatus = (eventName) => {
  const evt = String(eventName || '').toLowerCase();
  if (evt === 'delivered') return 'DELIVERED';
  if (evt === 'hard_bounce' || evt === 'soft_bounce' || evt === 'blocked') return 'BOUNCED';
  if (evt === 'error' || evt === 'invalid_email' || evt === 'spam') return 'FAILED';
  if (evt === 'request' || evt === 'sent') return 'ACCEPTED_BY_BREVO';
  return null;
};

/**
 * Receives Brevo transactional webhook events to confirm true delivery, bounce, or failure.
 */
export const handleBrevoWebhook = asyncHandler(async (req, res) => {
  if (env.brevoWebhookSecret) {
    const provided =
      req.headers['x-brevo-secret'] ||
      req.query.secret ||
      (req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.split(' ')[1]
        : '');
    if (provided !== env.brevoWebhookSecret) {
      throw new ApiError(401, 'Invalid Brevo webhook secret.');
    }
  }

  const events = Array.isArray(req.body) ? req.body : [req.body];
  let updatedCount = 0;

  for (const evt of events) {
    if (!evt || typeof evt !== 'object') continue;
    const eventType = String(evt.event || '').toLowerCase();
    const messageId = String(evt['message-id'] || evt.messageId || '').trim();
    const email = String(evt.email || '').trim().toLowerCase();
    const mappedStatus = mapBrevoWebhookEventToStatus(eventType);

    let logDoc = null;
    if (messageId) {
      logDoc =
        (await StudentRegistrationLog.findOne({ brevoMessageId: messageId })) ||
        (await TeacherRegistrationLog.findOne({ brevoMessageId: messageId }));
    }
    if (!logDoc && email) {
      logDoc =
        (await StudentRegistrationLog.findOne({ email }).sort({ createdAt: -1 })) ||
        (await TeacherRegistrationLog.findOne({ email }).sort({ createdAt: -1 }));
    }
    if (!logDoc) continue;

    if (mappedStatus) {
      logDoc.emailStatus = mappedStatus;
    }
    if (evt.reason && (mappedStatus === 'FAILED' || mappedStatus === 'BOUNCED')) {
      logDoc.lastEmailError = String(evt.reason);
    }
    logDoc.webhookEvents.push({
      event: eventType || 'unknown',
      timestamp: evt.date ? new Date(evt.date) : new Date(),
      reason: String(evt.reason || ''),
    });
    await logDoc.save();
    updatedCount += 1;
  }

  res.json({ success: true, processed: updatedCount });
});

export const downloadPublicCertificatePdf = asyncHandler(async (req, res) => {
  const { certificateId } = req.params;
  const cert = await Certificate.findOne({
    certificateId: certificateId.trim().toUpperCase(),
  });

  if (!cert) {
    throw new ApiError(404, 'Certificate not found.');
  }
  if (!cert.isValid) {
    throw new ApiError(403, 'This certificate has been revoked.');
  }

  let pdfPath = getCertificatePdfPath(cert.pdfFilename);
  if (!pdfPath || !fs.existsSync(pdfPath)) {
    const filename = `${cert.certificateId}.pdf`;
    pdfPath = getCertificatePdfPath(filename);
    await buildCertificatePdf(cert.toObject(), pdfPath);
    cert.pdfFilename = filename;
    await cert.save();
  }

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${cert.certificateId}.pdf"`);
  fs.createReadStream(pdfPath).pipe(res);
});
