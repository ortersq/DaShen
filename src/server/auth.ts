import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

const AUTH_FILE = path.resolve(process.cwd(), 'console_auth.json');
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

interface StoredAuth {
  salt: string;
  hash: string;
  claimedAt: number;
}

function readStoredAuth(): StoredAuth | null {
  try {
    if (!fs.existsSync(AUTH_FILE)) return null;
    const raw = fs.readFileSync(AUTH_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as StoredAuth;
    if (parsed && typeof parsed.salt === 'string' && typeof parsed.hash === 'string') {
      return parsed;
    }
  } catch {
    // ignore read errors
  }
  return null;
}

let inMemoryAuth: StoredAuth | null = readStoredAuth();

export function hasEnvPassword(): boolean {
  return Boolean(process.env.WEB_PASSWORD && process.env.WEB_PASSWORD.trim().length > 0);
}

export function isAuthConfigured(): boolean {
  return hasEnvPassword() || inMemoryAuth !== null;
}

export function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { salt: actualSalt, hash: derived };
}

export function verifyPassword(password: string): boolean {
  const envPwd = process.env.WEB_PASSWORD?.trim();
  if (envPwd && envPwd.length > 0) {
    const a = Buffer.from(password, 'utf-8');
    const b = Buffer.from(envPwd, 'utf-8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  const stored = inMemoryAuth ?? readStoredAuth();
  if (!stored) return false;
  const candidate = hashPassword(password, stored.salt).hash;
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(stored.hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function claimInitialPassword(password: string): boolean {
  if (isAuthConfigured()) return false;
  const trimmed = password.trim();
  if (trimmed.length < 6) {
    throw new Error('密码长度至少需要 6 位字符');
  }
  const { salt, hash } = hashPassword(trimmed);
  const record: StoredAuth = { salt, hash, claimedAt: Date.now() };
  inMemoryAuth = record;
  try {
    const tmp = `${AUTH_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, AUTH_FILE);
  } catch {
    // fallback to in-memory only if filesystem is read-only
  }
  return true;
}

export function issueSessionToken(): string {
  const payload = JSON.stringify({
    iat: Date.now(),
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    nonce: crypto.randomBytes(12).toString('hex'),
  });
  const encoded = Buffer.from(payload, 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const a = Buffer.from(sig, 'utf-8');
  const b = Buffer.from(expectedSig, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as { exp?: number };
    return typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const token = header.slice(7).trim();
  if (!verifySessionToken(token)) {
    res.status(401).json({ error: 'Invalid or expired session token' });
    return;
  }
  next();
}
