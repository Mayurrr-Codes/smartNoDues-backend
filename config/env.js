import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/smart_no_dues',
  jwtAccessSecret:
    process.env.JWT_ACCESS_SECRET || 'dev_smart_no_dues_access_secret_key_change_me_32',
  jwtRefreshSecret:
    process.env.JWT_REFRESH_SECRET || 'dev_smart_no_dues_refresh_secret_key_change_me_32',
  jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  frontendUrl: process.env.FRONTEND_URL || process.env.CLIENT_URL || 'http://localhost:5173',
  publicVerifyBaseUrl: process.env.PUBLIC_VERIFY_BASE_URL || 'http://localhost:5173/verify',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  cookieSameSite: process.env.COOKIE_SAME_SITE || 'lax',
  emailEnabled: process.env.EMAIL_ENABLED === 'true',
  emailProvider: process.env.EMAIL_PROVIDER || 'brevo',
  brevoApiKey: process.env.BREVO_API_KEY || '',
  brevoSenderName: process.env.BREVO_SENDER_NAME || 'College Administration',
  brevoSenderEmail: process.env.BREVO_SENDER_EMAIL || '',
  brevoWebhookSecret: process.env.BREVO_WEBHOOK_SECRET || '',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: Number(process.env.SMTP_PORT) || 587,
  smtpSecure: process.env.SMTP_SECURE === 'true',
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  emailFrom: process.env.EMAIL_FROM || 'Smart No-Dues Portal <no-reply@college.edu>',
  collegeName: process.env.COLLEGE_NAME || 'Apex Institute of Engineering & Technology',
  collegeAddress:
    process.env.COLLEGE_ADDRESS || '120 Academic Boulevard, Tech City - 400001',
  collegeCode: process.env.COLLEGE_CODE || 'AIET',
};
