import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

export const SESSION_COOKIE_NAME = 'sq_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function normalizeEmail(email = '') {
  return String(email).trim().toLowerCase();
}

export function validateCredentials({ email, password, name } = {}, { isRegister = false } = {}) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw httpError(400, 'Enter a valid email address');
  }

  const rawPassword = typeof password === 'string' ? password : '';
  if (!rawPassword) {
    throw httpError(400, 'Enter your password');
  }
  if (isRegister && rawPassword.length < 8) {
    throw httpError(400, 'Password must be at least 8 characters');
  }
  if (rawPassword.length > 200) {
    throw httpError(400, 'Password is too long');
  }

  const cleanName = typeof name === 'string' ? name.trim().slice(0, 80) : '';
  return { email: normalizedEmail, password: rawPassword, name: cleanName };
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password, stored = '') {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;

  const expected = Buffer.from(keyHex, 'hex');
  if (expected.length === 0) return false;
  const actual = await scryptAsync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}

export function createSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token = '') {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function parseCookies(header = '') {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function isCookieSecure() {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

export function setSessionCookie(res, token) {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isCookieSecure(),
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isCookieSecure(),
    path: '/',
  });
}

export function parseAllowedOrigins(raw = '') {
  const list = String(raw)
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (list.length) return list;
  return ['http://localhost:5173', 'http://127.0.0.1:5173'];
}

export function createRateLimiter({ windowMs, max, keyFn, message = 'Too many requests, try again shortly' }) {
  const buckets = new Map();
  let ops = 0;

  return function rateLimit(req, res, next) {
    const now = Date.now();
    if (++ops % 200 === 0) {
      for (const [k, entry] of buckets) {
        if (entry.resetAt <= now) buckets.delete(k);
      }
    }

    const key = keyFn ? keyFn(req) : req.ip || req.socket?.remoteAddress || 'anon';
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    if (entry.count > max) {
      const retrySec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      return res.status(429).json({ error: message });
    }
    return next();
  };
}
