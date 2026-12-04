import crypto from 'crypto';

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
const SPECIAL = '!@#$%^&*()-_=+[]{}?';
const ALL_CHARS = UPPER + LOWER + DIGITS + SPECIAL;

const pickRandom = (charset) => charset[crypto.randomInt(0, charset.length)];

/**
 * Generates a cryptographically secure random password (>= 12 chars)
 * containing uppercase, lowercase, numeric, and special characters.
 */
export const generateSecurePassword = (length = 14) => {
  const safeLength = Math.max(12, length);
  const chars = [
    pickRandom(UPPER),
    pickRandom(LOWER),
    pickRandom(DIGITS),
    pickRandom(SPECIAL),
  ];

  for (let i = chars.length; i < safeLength; i += 1) {
    chars.push(pickRandom(ALL_CHARS));
  }

  // Fisher-Yates shuffle using crypto.randomInt
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
};

/**
 * Validates password complexity rules (min 12 chars, upper, lower, number, special).
 */
export const validateStrongPassword = (password) => {
  if (typeof password !== 'string' || password.length < 12) {
    return 'Password must be at least 12 characters long.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter.';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include at least one lowercase letter.';
  }
  if (!/[0-9]/.test(password)) {
    return 'Password must include at least one number.';
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return 'Password must include at least one special character.';
  }
  return null;
};

/**
 * Generates a unique institutional Student ID (e.g., STU-2026-CSE-8A3F1C).
 */
export const generateCandidateStudentId = (deptCode = 'GEN') => {
  const year = new Date().getFullYear();
  const cleanCode = String(deptCode || 'GEN')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6) || 'GEN';
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `STU-${year}-${cleanCode}-${suffix}`;
};
