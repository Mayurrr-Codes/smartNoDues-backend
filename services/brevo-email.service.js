import { env } from '../config/env.js';

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i;
const RETRYABLE_HTTP_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const isValidEmailAddress = (email) =>
  typeof email === 'string' && EMAIL_REGEX.test(email.trim());

export const parseSenderFromEnv = () => {
  if (env.brevoSenderEmail && isValidEmailAddress(env.brevoSenderEmail)) {
    return {
      name: env.brevoSenderName || 'College Administration',
      email: env.brevoSenderEmail.trim(),
    };
  }

  const raw = String(env.emailFrom || '').trim();
  const match = raw.match(/^(?:"?([^"<]+)"?\s*)?<([^>]+)>$/);
  if (match && isValidEmailAddress(match[2])) {
    return {
      name: (match[1] || env.brevoSenderName || 'College Administration').trim(),
      email: match[2].trim(),
    };
  }

  return {
    name: env.brevoSenderName || 'College Administration',
    email: isValidEmailAddress(raw) ? raw : '',
  };
};

export const isBrevoConfigured = () => {
  const key = String(env.brevoApiKey || '').trim();
  const sender = parseSenderFromEnv();
  if (!key || key === 'your_brevo_api_key' || key.startsWith('xkeysib-demo-')) {
    return { configured: false, reason: 'BREVO_API_KEY is missing or still using a placeholder.' };
  }
  if (!sender.email) {
    return { configured: false, reason: 'BREVO_SENDER_EMAIL is missing or invalid.' };
  }
  return { configured: true, sender };
};

const normalizeRecipients = (recipients, fallbackName) => {
  if (!recipients) return [];
  const list = Array.isArray(recipients) ? recipients : [recipients];
  return list
    .filter(Boolean)
    .map((item) => {
      if (typeof item === 'string') {
        return {
          email: item.trim().toLowerCase(),
          ...(fallbackName ? { name: fallbackName } : {}),
        };
      }
      return {
        email: String(item.email || '').trim().toLowerCase(),
        ...(item.name ? { name: String(item.name).trim() } : {}),
      };
    })
    .filter((item) => isValidEmailAddress(item.email));
};

/**
 * Sends a transactional email via the official Brevo REST API (POST /v3/smtp/email)
 * with retry support for transient failures. Never logs sensitive credentials.
 */
export const sendBrevoTransactionalEmail = async ({
  to,
  toName,
  subject,
  htmlContent,
  textContent,
  sender,
  replyTo,
  cc,
  bcc,
  tags,
  maxRetries = 2,
  timeoutMs = 15000,
}) => {
  if (!env.emailEnabled) {
    return {
      sent: false,
      status: 'FAILED',
      skipped: true,
      error: 'Email delivery is disabled (EMAIL_ENABLED=false).',
      messageId: '',
    };
  }

  const configCheck = isBrevoConfigured();
  if (!configCheck.configured) {
    console.warn(`[Brevo] Not configured: ${configCheck.reason}`);
    return {
      sent: false,
      status: 'FAILED',
      skipped: true,
      error: configCheck.reason,
      messageId: '',
    };
  }

  const normalizedTo = normalizeRecipients(to, toName);
  if (!normalizedTo.length) {
    return {
      sent: false,
      status: 'FAILED',
      error: 'Invalid or missing recipient email address.',
      messageId: '',
    };
  }

  const resolvedSender = sender?.email ? sender : configCheck.sender;
  if (!isValidEmailAddress(resolvedSender.email)) {
    return {
      sent: false,
      status: 'FAILED',
      error: 'Invalid Brevo sender email address.',
      messageId: '',
    };
  }

  const payload = {
    sender: {
      name: resolvedSender.name || 'College Administration',
      email: resolvedSender.email,
    },
    to: normalizedTo,
    subject: String(subject || '').trim(),
    ...(htmlContent ? { htmlContent } : {}),
    ...(textContent ? { textContent } : {}),
    ...(replyTo?.email && isValidEmailAddress(replyTo.email) ? { replyTo } : {}),
    ...(cc?.length ? { cc: normalizeRecipients(cc) } : {}),
    ...(bcc?.length ? { bcc: normalizeRecipients(bcc) } : {}),
    ...(tags?.length ? { tags } : {}),
  };

  let lastError = 'Unknown Brevo delivery error';
  let lastHttpStatus = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(BREVO_ENDPOINT, {
        method: 'POST',
        headers: {
          'api-key': env.brevoApiKey.trim(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      clearTimeout(timer);
      lastHttpStatus = response.status;

      const rawText = await response.text();
      let data = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = { message: rawText };
      }

      if (response.ok) {
        const messageId = data.messageId || (Array.isArray(data.messageIds) ? data.messageIds[0] : '') || '';
        console.info(
          `[Brevo] Accepted email for ${normalizedTo.map((r) => r.email).join(', ')} (messageId: ${messageId || 'n/a'})`
        );
        return {
          sent: true,
          status: 'ACCEPTED_BY_BREVO',
          httpStatus: response.status,
          messageId,
          error: '',
        };
      }

      lastError = data?.message || data?.code || `Brevo API returned HTTP ${response.status}`;

      if (RETRYABLE_HTTP_CODES.has(response.status) && attempt < maxRetries) {
        const retryAfterHeader = Number(response.headers.get('retry-after'));
        const delayMs = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
          ? retryAfterHeader * 1000
          : 700 * (attempt + 1);
        await sleep(delayMs);
        continue;
      }

      break;
    } catch (err) {
      clearTimeout(timer);
      lastError = err.name === 'AbortError' ? 'Brevo API request timed out' : err.message;
      if (attempt < maxRetries) {
        await sleep(700 * (attempt + 1));
        continue;
      }
    }
  }

  console.warn(
    `[Brevo] Delivery failed for ${normalizedTo.map((r) => r.email).join(', ')}: ${lastError}`
  );

  return {
    sent: false,
    status: 'FAILED',
    httpStatus: lastHttpStatus,
    messageId: '',
    error: lastError,
  };
};

/**
 * Shared responsive HTML + plain-text credential email builder for Student & Teacher onboarding.
 * Never logs or exposes temporaryPassword.
 */
const sendAccountCredentialsEmail = async ({
  recipientName,
  roleLabel,
  headline,
  introLine,
  credentialRows,
  email,
  temporaryPassword,
  departmentName,
  subject,
  tags,
}) => {
  const frontendUrl = env.frontendUrl || env.clientUrl || 'http://localhost:5173';
  const loginUrl = `${frontendUrl.replace(/\/+$/, '')}/login`;
  const collegeName = env.collegeName || 'College Administration';
  const collegeCode = env.collegeCode ? ` (${env.collegeCode})` : '';
  const collegeAddress = env.collegeAddress || '';

  const textContent = [
    `Dear ${recipientName},`,
    '',
    introLine,
    `Your ${roleLabel.toLowerCase()} account has been successfully created by your college administration.`,
    '',
    'YOUR LOGIN CREDENTIALS:',
    ...credentialRows.map((r) => `${r.label}: ${r.value}`),
    `Registered Email: ${email}`,
    `Temporary Password: ${temporaryPassword}`,
    `Login Portal: ${loginUrl}`,
    '',
    'IMPORTANT:',
    'Please log in using the credentials provided above and change your password immediately.',
    'Keep your credentials confidential.',
    '',
    'Regards,',
    'College Administration',
    `${collegeName}${collegeCode}`,
  ].join('\n');

  const safeName = escapeHtml(recipientName);
  const safeEmail = escapeHtml(email);
  const safePassword = escapeHtml(temporaryPassword);
  const safeLoginUrl = escapeHtml(loginUrl);
  const safeCollegeName = escapeHtml(`${collegeName}${collegeCode}`);
  const safeCollegeAddress = escapeHtml(collegeAddress);
  const safeDept = escapeHtml(departmentName || '');

  const rowsHtml = credentialRows
    .map(
      (r) => `
                      <tr>
                        <td style="padding:6px 0;color:#64748b;width:155px;">${escapeHtml(r.label)}:</td>
                        <td style="padding:6px 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;color:#0f172a;">${escapeHtml(r.value)}</td>
                      </tr>`
    )
    .join('');

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f1f5f9;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 16px rgba(15,23,42,0.06);">
          <tr>
            <td style="background:linear-gradient(135deg,#1e1b4b 0%,#312e81 55%,#1d4ed8 100%);padding:28px 28px 24px;color:#ffffff;">
              <p style="margin:0;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#c7d2fe;font-weight:700;">
                ${safeCollegeName}
              </p>
              <h1 style="margin:8px 0 0;font-size:21px;line-height:1.3;font-weight:700;color:#ffffff;">
                ${escapeHtml(headline)}
              </h1>
              ${safeDept ? `<p style="margin:6px 0 0;font-size:13px;color:#e0e7ff;">Department: ${safeDept}</p>` : ''}
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#0f172a;">
                Dear <strong>${safeName}</strong>,
              </p>
              <p style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#334155;">
                ${escapeHtml(introLine)} Your ${escapeHtml(roleLabel.toLowerCase())} account has been successfully created by your college administration.
              </p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;margin:20px 0;">
                <tr>
                  <td style="padding:18px 20px;">
                    <p style="margin:0 0 12px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#4f46e5;">
                      Your Login Credentials
                    </p>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;">
                      ${rowsHtml}
                      <tr>
                        <td style="padding:6px 0;color:#64748b;">Registered Email:</td>
                        <td style="padding:6px 0;font-weight:600;color:#0f172a;">${safeEmail}</td>
                      </tr>
                      <tr>
                        <td style="padding:8px 0 4px;color:#64748b;">Temporary Password:</td>
                        <td style="padding:8px 0 4px;">
                          <span style="display:inline-block;background-color:#eef2ff;border:1px solid #c7d2fe;color:#312e81;padding:5px 10px;border-radius:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;font-size:14px;">
                            ${safePassword}
                          </span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <div style="text-align:center;margin:24px 0;">
                <a href="${safeLoginUrl}" target="_blank" rel="noopener noreferrer"
                   style="display:inline-block;background-color:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 26px;border-radius:10px;">
                  Open Login Portal
                </a>
                <p style="margin:10px 0 0;font-size:12px;color:#64748b;word-break:break-all;">
                  Portal URL: <a href="${safeLoginUrl}" style="color:#4f46e5;text-decoration:underline;">${safeLoginUrl}</a>
                </p>
              </div>

              <div style="background-color:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:14px 16px;margin:20px 0;">
                <p style="margin:0 0 4px;font-size:12px;font-weight:700;text-transform:uppercase;color:#92400e;">
                  Important Security Notice
                </p>
                <p style="margin:0;font-size:13px;line-height:1.55;color:#78350f;">
                  Please log in using the credentials provided above and change your password immediately. Keep your credentials confidential.
                </p>
              </div>

              <p style="margin:20px 0 0;font-size:14px;line-height:1.6;color:#334155;">
                Regards,<br />
                <strong>College Administration</strong><br />
                <span style="font-size:12px;color:#64748b;">${safeCollegeName}</span>
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#f8fafc;border-top:1px solid #e2e8f0;padding:14px 28px;text-align:center;font-size:11px;color:#64748b;">
              ${safeCollegeAddress ? `${safeCollegeAddress} • ` : ''}Automated notification from Smart No-Dues Portal
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return sendBrevoTransactionalEmail({
    to: email,
    toName: recipientName,
    subject,
    htmlContent,
    textContent,
    tags,
  });
};

export const sendStudentRegistrationCredentialsEmail = async ({
  studentName,
  studentId,
  enrollmentNumber,
  email,
  temporaryPassword,
  departmentName,
}) =>
  sendAccountCredentialsEmail({
    recipientName: studentName,
    roleLabel: 'Student',
    headline: 'College No-Dues Portal — Student Account Created',
    introLine: 'Welcome to the College No-Dues Management System!',
    credentialRows: [
      { label: 'Student ID', value: studentId },
      { label: 'Enrollment Number', value: enrollmentNumber },
    ],
    email,
    temporaryPassword,
    departmentName,
    subject: 'Your College No-Dues Portal Student Account Has Been Created',
    tags: ['student-registration', 'credentials'],
  });

export const sendTeacherRegistrationCredentialsEmail = async ({
  teacherName,
  employeeId,
  designation,
  email,
  temporaryPassword,
  departmentName,
}) =>
  sendAccountCredentialsEmail({
    recipientName: teacherName,
    roleLabel: 'Faculty / Teacher',
    headline: 'College No-Dues Portal — Faculty Account Created',
    introLine: 'Welcome to the College No-Dues Management System!',
    credentialRows: [
      { label: 'Employee ID', value: employeeId },
      ...(designation ? [{ label: 'Designation', value: designation }] : []),
    ],
    email,
    temporaryPassword,
    departmentName,
    subject: 'Your College No-Dues Portal Faculty Account Has Been Created',
    tags: ['teacher-registration', 'credentials'],
  });

/**
 * Builds a responsive, modern HTML email for portal notifications (approvals, releases, certificates)
 * matching the clean card design of the registration credential emails.
 */
export const buildInstitutionalNotificationEmailHtml = ({
  recipientName = '',
  title,
  message,
  ctaLabel = 'Open No-Dues Portal',
  ctaUrl = '',
  secondaryLabel = '',
  secondaryUrl = '',
  badgeText = 'PORTAL NOTIFICATION',
}) => {
  const frontendUrl = (env.frontendUrl || env.clientUrl || 'http://localhost:5173').replace(/\/+$/, '');
  const resolvedCta = ctaUrl || frontendUrl;
  const collegeName = env.collegeName || 'INDORE INSTITUTE OF SCIENCE AND TECHNOLOGY, INDORE';
  const collegeCode = env.collegeCode ? ` (${env.collegeCode})` : '';
  const collegeAddress = env.collegeAddress || 'Rau - Pithampur Rd, Rau, Indore, Madhya Pradesh';

  const safeCollegeName = escapeHtml(`${collegeName}${collegeCode}`);
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeCtaUrl = escapeHtml(resolvedCta);
  const safeCtaLabel = escapeHtml(ctaLabel);
  const safeCollegeAddress = escapeHtml(collegeAddress);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f1f5f9;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 16px rgba(15,23,42,0.06);">
          <tr>
            <td style="background:linear-gradient(135deg,#1e1b4b 0%,#312e81 55%,#1d4ed8 100%);padding:26px 28px 22px;color:#ffffff;">
              <p style="margin:0;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#c7d2fe;font-weight:700;">
                ${escapeHtml(badgeText)} • ${safeCollegeName}
              </p>
              <h1 style="margin:8px 0 0;font-size:20px;line-height:1.35;font-weight:700;color:#ffffff;">
                ${safeTitle}
              </h1>
              <p style="margin:5px 0 0;font-size:13px;color:#e0e7ff;">
                Smart No-Dues &amp; Clearance Management Portal
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              ${
                recipientName
                  ? `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#0f172a;">Dear <strong>${escapeHtml(recipientName)}</strong>,</p>`
                  : ''
              }
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-left:4px solid #4f46e5;border-radius:12px;margin:14px 0 22px;">
                <tr>
                  <td style="padding:18px 20px;">
                    <p style="margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#4f46e5;">
                      Update Details
                    </p>
                    <p style="margin:0;font-size:14px;line-height:1.65;color:#334155;">
                      ${safeMessage}
                    </p>
                  </td>
                </tr>
              </table>

              <div style="text-align:center;margin:24px 0 14px;">
                <a href="${safeCtaUrl}" target="_blank" rel="noopener noreferrer"
                   style="display:inline-block;background-color:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 26px;border-radius:10px;">
                  ${safeCtaLabel}
                </a>
                <p style="margin:10px 0 0;font-size:12px;color:#64748b;word-break:break-all;">
                  Portal URL: <a href="${safeCtaUrl}" style="color:#4f46e5;text-decoration:underline;">${safeCtaUrl}</a>
                </p>
              </div>

              ${
                secondaryUrl && secondaryLabel
                  ? `<div style="text-align:center;margin:12px 0 0;padding-top:12px;border-top:1px solid #f1f5f9;">
                      <a href="${escapeHtml(secondaryUrl)}" target="_blank" rel="noopener noreferrer"
                         style="display:inline-block;color:#4f46e5;text-decoration:underline;font-weight:600;font-size:13px;">
                        ${escapeHtml(secondaryLabel)}
                      </a>
                    </div>`
                  : ''
              }

              <p style="margin:22px 0 0;font-size:14px;line-height:1.6;color:#334155;">
                Regards,<br />
                <strong>College Administration</strong><br />
                <span style="font-size:12px;color:#64748b;">${safeCollegeName}</span>
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#f8fafc;border-top:1px solid #e2e8f0;padding:14px 28px;text-align:center;font-size:11px;color:#64748b;">
              ${safeCollegeAddress ? `${safeCollegeAddress} • ` : ''}Automated notification from Smart No-Dues Portal
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

/**
 * Builds a responsive HTML + plain-text OTP email matching the registration mail theme.
 */
export const buildOtpEmailContent = ({
  recipientName = '',
  otp,
  purpose = 'FORGOT_PASSWORD',
  expiryMinutes = 10,
}) => {
  const collegeName = env.collegeName || 'INDORE INSTITUTE OF SCIENCE AND TECHNOLOGY, INDORE';
  const collegeCode = env.collegeCode ? ` (${env.collegeCode})` : '';
  const collegeAddress = env.collegeAddress || 'Rau - Pithampur Rd, Rau, Indore, Madhya Pradesh';
  const isHodReg = purpose === 'HOD_REGISTER';

  const headline = isHodReg
    ? 'Verify Your Email for HOD Registration'
    : 'Password Reset Verification Code';
  const intro = isHodReg
    ? 'Use the one-time verification code below to verify your institutional email and complete your Head of Department (HOD) registration.'
    : 'We received a request to reset the password for your Smart No-Dues Portal account. Enter the one-time verification code below to continue.';
  const subject = isHodReg
    ? 'Smart No-Dues Portal — HOD Registration Email OTP'
    : 'Smart No-Dues Portal — Password Reset OTP';

  const safeCollegeName = escapeHtml(`${collegeName}${collegeCode}`);
  const safeCollegeAddress = escapeHtml(collegeAddress);
  const safeOtp = escapeHtml(otp);

  const textContent = [
    recipientName ? `Dear ${recipientName},` : 'Hello,',
    '',
    intro,
    '',
    `Your One-Time Password (OTP): ${otp}`,
    `Valid for: ${expiryMinutes} minutes`,
    '',
    'If you did not request this, please ignore this email.',
    '',
    'Regards,',
    'College Administration',
    `${collegeName}${collegeCode}`,
  ].join('\n');

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f1f5f9;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 16px rgba(15,23,42,0.06);">
          <tr>
            <td style="background:linear-gradient(135deg,#1e1b4b 0%,#312e81 55%,#1d4ed8 100%);padding:26px 28px 22px;color:#ffffff;">
              <p style="margin:0;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#c7d2fe;font-weight:700;">
                EMAIL VERIFICATION • ${safeCollegeName}
              </p>
              <h1 style="margin:8px 0 0;font-size:21px;line-height:1.3;font-weight:700;color:#ffffff;">
                ${escapeHtml(headline)}
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#0f172a;">
                ${recipientName ? `Dear <strong>${escapeHtml(recipientName)}</strong>,` : 'Hello,'}
              </p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.65;color:#334155;">
                ${escapeHtml(intro)}
              </p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;margin:18px 0;">
                <tr>
                  <td align="center" style="padding:22px 20px;">
                    <p style="margin:0 0 10px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#4f46e5;">
                      One-Time Verification Code
                    </p>
                    <div style="display:inline-block;background-color:#eef2ff;border:1px solid #c7d2fe;color:#1e1b4b;padding:12px 28px;border-radius:10px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:800;font-size:28px;letter-spacing:0.22em;">
                      ${safeOtp}
                    </div>
                    <p style="margin:12px 0 0;font-size:12px;color:#64748b;">
                      This code expires in <strong>${expiryMinutes} minutes</strong>.
                    </p>
                  </td>
                </tr>
              </table>

              <div style="background-color:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:14px 16px;margin:20px 0;">
                <p style="margin:0 0 4px;font-size:12px;font-weight:700;text-transform:uppercase;color:#92400e;">
                  Security Notice
                </p>
                <p style="margin:0;font-size:13px;line-height:1.55;color:#78350f;">
                  Never share this OTP with anyone. If you did not initiate this request, you can safely ignore this email.
                </p>
              </div>

              <p style="margin:20px 0 0;font-size:14px;line-height:1.6;color:#334155;">
                Regards,<br />
                <strong>College Administration</strong><br />
                <span style="font-size:12px;color:#64748b;">${safeCollegeName}</span>
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#f8fafc;border-top:1px solid #e2e8f0;padding:14px 28px;text-align:center;font-size:11px;color:#64748b;">
              ${safeCollegeAddress ? `${safeCollegeAddress} • ` : ''}Automated notification from Smart No-Dues Portal
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, textContent, htmlContent };
};
