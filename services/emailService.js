import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { sendBrevoEmail } from '../config/brevo.js';

let transporter = null;

const getTransporter = () => {
  if (!env.emailEnabled || !env.smtpHost || !env.smtpUser) {
    return null;
  }
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.smtpHost,
      port: env.smtpPort,
      secure: env.smtpSecure,
      auth: {
        user: env.smtpUser,
        pass: env.smtpPass,
      },
    });
  }
  return transporter;
};

export const sendEmailNotification = async ({
  to,
  toName,
  subject,
  text,
  html,
  replyTo,
  cc,
  bcc,
  templateId,
  params,
  tags,
  attachments,
}) => {
  if (!env.emailEnabled || !to) {
    return { sent: false, skipped: true };
  }

  // Prefer Brevo when configured as provider or when BREVO_API_KEY is present without SMTP
  if (env.emailProvider === 'brevo' || (!env.smtpHost && env.brevoApiKey)) {
    return sendBrevoEmail({
      to,
      toName,
      subject,
      text,
      html,
      replyTo,
      cc,
      bcc,
      templateId,
      params,
      tags,
      attachments,
    });
  }

  // Fallback to Nodemailer SMTP
  const mailer = getTransporter();
  if (!mailer) {
    return { sent: false, skipped: true };
  }

  try {
    const info = await mailer.sendMail({
      from: env.emailFrom,
      to,
      subject,
      text,
      html,
    });
    return { sent: true, provider: 'smtp', messageId: info.messageId };
  } catch (error) {
    console.warn('Email notification failed (non-fatal):', error.message);
    return { sent: false, provider: 'smtp', error: error.message };
  }
};
