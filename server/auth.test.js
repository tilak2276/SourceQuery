import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRateLimiter,
  createSessionToken,
  hashPassword,
  hashSessionToken,
  parseAllowedOrigins,
  parseCookies,
  validateCredentials,
  verifyPassword,
} from './auth.js';

test('hashPassword and verifyPassword validate matching passwords with unique salts', async () => {
  const hash1 = await hashPassword('correct-horse-battery');
  const hash2 = await hashPassword('correct-horse-battery');
  assert.notEqual(hash1, hash2);
  assert.equal(await verifyPassword('correct-horse-battery', hash1), true);
  assert.equal(await verifyPassword('wrong-password', hash1), false);
  assert.equal(await verifyPassword('correct-horse-battery', 'malformed'), false);
});

test('validateCredentials normalizes email and enforces register password length', () => {
  const ok = validateCredentials({ email: '  User@Example.COM ', password: 'strongpassword', name: '  Ada  ' }, { isRegister: true });
  assert.equal(ok.email, 'user@example.com');
  assert.equal(ok.name, 'Ada');

  assert.throws(() => validateCredentials({ email: 'bad', password: 'strongpassword' }, { isRegister: true }), err => err.status === 400);
  assert.throws(() => validateCredentials({ email: 'a@b.com', password: 'short' }, { isRegister: true }), err => err.status === 400);
  assert.equal(validateCredentials({ email: 'a@b.com', password: 'short' }, { isRegister: false }).password, 'short');
});

test('session tokens are random and hashed deterministically', () => {
  const t1 = createSessionToken();
  const t2 = createSessionToken();
  assert.notEqual(t1, t2);
  assert.ok(t1.length >= 40);
  assert.equal(hashSessionToken(t1), hashSessionToken(t1));
  assert.notEqual(hashSessionToken(t1), t1);
});

test('parseCookies decodes cookie headers safely', () => {
  const parsed = parseCookies('foo=bar; sq_session=abc%3D123; empty=');
  assert.equal(parsed.foo, 'bar');
  assert.equal(parsed.sq_session, 'abc=123');
  assert.equal(parsed.empty, '');
});

test('parseAllowedOrigins splits comma-separated env origins and defaults cleanly', () => {
  assert.deepEqual(parseAllowedOrigins('https://app.example.com, https://www.example.com/'), [
    'https://app.example.com',
    'https://www.example.com/',
  ]);
  assert.ok(parseAllowedOrigins('').includes('http://localhost:5173'));
});

test('createRateLimiter blocks requests over max and sets Retry-After', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2 });
  const makeRes = () => ({
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  });

  let passed = 0;
  const req = { ip: '127.0.0.1' };
  limiter(req, makeRes(), () => { passed += 1; });
  limiter(req, makeRes(), () => { passed += 1; });
  const blockedRes = makeRes();
  limiter(req, blockedRes, () => { passed += 1; });

  assert.equal(passed, 2);
  assert.equal(blockedRes.statusCode, 429);
  assert.ok(Number(blockedRes.headers['Retry-After']) >= 1);
});
