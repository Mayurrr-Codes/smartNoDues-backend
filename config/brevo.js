import {
  sendBrevoTransactionalEmail,
  isBrevoConfigured,
  parseSenderFromEnv,
} from '../services/brevo-email.service.js';

export const initBrevo = () => isBrevoConfigured();
export const isBrevoDemoKey = () => !isBrevoConfigured().configured;
export const parseSender = parseSenderFromEnv;

export const sendBrevoEmail = async ({
  to,
  toName,
  subject,
  html,
  htmlContent,
  text,
  textContent,
  sender,
  replyTo,
  cc,
  bcc,
  tags,
}) =>
  sendBrevoTransactionalEmail({
    to,
    toName,
    subject,
    htmlContent: htmlContent || html,
    textContent: textContent || text,
    sender,
    replyTo,
    cc,
    bcc,
    tags,
  });
