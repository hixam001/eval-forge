import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { createApp, InMemoryApiStore } from '../../src/server/app.js';
import { signToken, verifyToken, resolveJwtSecret, JwtConfigError } from '../../src/server/auth/jwt.js';
import { hashPassword, verifyPassword } from '../../src/server/auth/password.js';
import type { UserRole } from '../../src/shared/roles.js';

// Mock secret for tests only; production reads process.env.JWT_SECRET.
const TEST_JWT_SECRET = 'test-only-mock-jwt-secret-0123456789abcdef';
const API = '/api/v1';

let store: InMemoryApiStore;
let app: Express;

async function seedUser(username: string, role: UserRole, password = 'correct-horse-battery'): Promise<{ userId: number; token: string }> {
  const user = await store.createUser({
    username,
    email: `${username}@example.test`,
    passwordHash: await hashPassword(password),
    role,
  });
  const res = await request(app).post(`${API}/auth/login`).send({ username, password });
  expect(res.status).toBe(200);
  return { userId: user.userId, token: res.body.token as string };
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

function expectErrorShape(body: unknown, code: string): void {
  expect(body).toMatchObject({ error: { code, message: expect.any(String) } });
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/stack|at \w+ \(|SELECT|INSERT|passwordHash|scrypt\$/i);
  expect(text).not.toContain(TEST_JWT_SECRET);
}

beforeEach(() => {
  store = new InMemoryApiStore();
  app = createApp({ store, jwtSecret: TEST_JWT_SECRET });
});

describe('auth primitives', () => {
  it('hashes passwords with a salt and verifies them', async () => {
    const a = await hashPassword('s3cret-password');
    const b = await hashPassword('s3cret-password');
    expect(a).not.toBe(b);
    expect(a).not.toContain('s3cret-password');
    expect(await verifyPassword('s3cret-password', a)).toBe(true);
    expect(await verifyPassword('wrong-password', a)).toBe(false);
    expect(await verifyPassword('s3cret-password', 'garbage')).toBe(false);
  });

  it('signs and verifies tokens, rejecting tampering, wrong secret and expiry', () => {
    const token = signToken(7, TEST_JWT_SECRET);
    expect(verifyToken(token, TEST_JWT_SECRET).sub).toBe(7);
    expect(() => verifyToken(token, `${TEST_JWT_SECRET}-other`)).toThrow();
    const [h, , s] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 1, iat: 0, exp: 9999999999 })).toString('base64url');
    expect(() => verifyToken(`${h}.${forged}.${s}`, TEST_JWT_SECRET)).toThrow();
    const expired = signToken(7, TEST_JWT_SECRET, { ttlSeconds: 10, now: () => Date.now() - 60_000 });
    expect(() => verifyToken(expired, TEST_JWT_SECRET)).toThrow(/expired/);
  });

  it('requires JWT_SECRET from env with minimum length', () => {
    expect(() => resolveJwtSecret({})).toThrow(JwtConfigError);
    expect(() => resolveJwtSecret({ JWT_SECRET: 'short' })).toThrow(JwtConfigError);
    expect(resolveJwtSecret({ JWT_SECRET: TEST_JWT_SECRET })).toBe(TEST_JWT_SECRET);
    expect(() => createApp({ store, jwtSecret: '' })).toThrow(JwtConfigError);
  });
});

describe('POST /auth/register, /auth/login, GET /auth/me', () => {
  it('registers an evaluator, ignoring client-supplied role and userId', async () => {
    const res = await request(app).post(`${API}/auth/register`).send({
      username: 'alice',
      email: 'alice@example.test',
      password: 'password-123',
      role: 'admin',
      userId: 999,
    });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ username: 'alice', role: 'evaluator', userId: 1 });
    expect(res.body.user).not.toHaveProperty('passwordHash');
    expect(typeof res.body.token).toBe('string');

    const stored = await store.findUserById(1);
    expect(stored?.passwordHash).toMatch(/^scrypt\$/);
    expect(stored?.passwordHash).not.toContain('password-123');
  });

  it('validates registration input (400) and rejects duplicates (409)', async () => {
    const bad = await request(app).post(`${API}/auth/register`).send({ username: 'bob', email: 'nope', password: 'short' });
    expect(bad.status).toBe(400);
    expectErrorShape(bad.body, 'VALIDATION_ERROR');

    const body = { username: 'bob', email: 'bob@example.test', password: 'password-123' };
    expect((await request(app).post(`${API}/auth/register`).send(body)).status).toBe(201);
    const dup = await request(app).post(`${API}/auth/register`).send(body);
    expect(dup.status).toBe(409);
    expectErrorShape(dup.body, 'CONFLICT');
  });

  it('logs in with username or email and rejects bad credentials with 401', async () => {
    await request(app).post(`${API}/auth/register`).send({ username: 'carol', email: 'carol@example.test', password: 'password-123' });

    const byName = await request(app).post(`${API}/auth/login`).send({ username: 'carol', password: 'password-123' });
    expect(byName.status).toBe(200);
    expect(byName.body.tokenType).toBe('Bearer');
    const byEmail = await request(app).post(`${API}/auth/login`).send({ username: 'carol@example.test', password: 'password-123' });
    expect(byEmail.status).toBe(200);

    const wrong = await request(app).post(`${API}/auth/login`).send({ username: 'carol', password: 'wrong-password' });
    expect(wrong.status).toBe(401);
    expectErrorShape(wrong.body, 'UNAUTHORIZED');
    const missing = await request(app).post(`${API}/auth/login`).send({ username: 'nobody', password: 'wrong-password' });
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual(wrong.body);
  });

  it('GET /auth/me returns the trusted identity and rejects missing/invalid tokens', async () => {
    const { token, userId } = await seedUser('dave', 'viewer');
    const me = await request(app).get(`${API}/auth/me`).set(bearer(token));
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ userId, username: 'dave', role: 'viewer' });

    const none = await request(app).get(`${API}/auth/me`);
    expect(none.status).toBe(401);
    expectErrorShape(none.body, 'UNAUTHORIZED');

    const badSig = await request(app).get(`${API}/auth/me`).set(bearer(signToken(userId, `${TEST_JWT_SECRET}-attacker`)));
    expect(badSig.status).toBe(401);

    const ghost = await request(app).get(`${API}/auth/me`).set(bearer(signToken(424242, TEST_JWT_SECRET)));
    expect(ghost.status).toBe(401);
  });

  it('derives role from the stored user, not from client headers or body', async () => {
    const viewer = await seedUser('eve', 'viewer');
    const res = await request(app)
      .post(`${API}/models`)
      .set({ ...bearer(viewer.token), 'X-User-Role': 'admin', 'X-User-Id': '1' })
      .send({ name: 'x', provider: 'ollama', quantization: 'q4', costPer1kTokens: 0, role: 'admin', userId: 1 });
    expect(res.status).toBe(403);
  });
});

describe('RBAC', () => {
  it('lets viewers GET but rejects POST/PUT/PATCH/DELETE with 403', async () => {
    const admin = await seedUser('root', 'admin');
    const viewer = await seedUser('watcher', 'viewer');
    const model = await request(app).post(`${API}/models`).set(bearer(admin.token))
      .send({ name: 'qwen2.5-7b-q4', provider: 'ollama', quantization: 'q4_K_M', costPer1kTokens: 0 });
    expect(model.status).toBe(201);
    const ws = await request(app).post(`${API}/workspaces`).set(bearer(admin.token)).send({ name: 'Arena', monthlyTokenBudget: 1000 });
    expect(ws.status).toBe(201);

    for (const path of ['/models', `/models/${model.body.modelId}`, '/suites', '/workspaces', `/workspaces/${ws.body.workspaceId}`]) {
      const res = await request(app).get(`${API}${path}`).set(bearer(viewer.token));
      expect(res.status, path).toBe(200);
    }

    const attempts = [
      request(app).post(`${API}/workspaces`).set(bearer(viewer.token)).send({ name: 'Mine', monthlyTokenBudget: 1 }),
      request(app).patch(`${API}/workspaces/${ws.body.workspaceId}`).set(bearer(viewer.token)).send({ name: 'Hacked' }),
      request(app).post(`${API}/models`).set(bearer(viewer.token)).send({ name: 'm', provider: 'p', quantization: 'q', costPer1kTokens: 1 }),
      request(app).put(`${API}/models/${model.body.modelId}`).set(bearer(viewer.token)).send({ name: 'm', provider: 'p', quantization: 'q', costPer1kTokens: 1 }),
      request(app).patch(`${API}/models/${model.body.modelId}`).set(bearer(viewer.token)).send({ provider: 'p' }),
      request(app).delete(`${API}/models/${model.body.modelId}`).set(bearer(viewer.token)),
      request(app).delete(`${API}/suites/1`).set(bearer(viewer.token)),
    ];
    for (const res of await Promise.all(attempts)) {
      expect(res.status).toBe(403);
      expectErrorShape(res.body, 'FORBIDDEN');
    }
    expect((await store.findModelById(model.body.modelId))?.provider).toBe('ollama');
  });

  it('restricts model and suite mutations to admins', async () => {
    const evaluator = await seedUser('eval1', 'evaluator');
    const m = await request(app).post(`${API}/models`).set(bearer(evaluator.token))
      .send({ name: 'm', provider: 'p', quantization: 'q', costPer1kTokens: 1 });
    expect(m.status).toBe(403);
    const s = await request(app).post(`${API}/suites`).set(bearer(evaluator.token))
      .send({ name: 's', category: 'coding', taskCount: 3 });
    expect(s.status).toBe(403);
    expect((await request(app).get(`${API}/models`).set(bearer(evaluator.token))).status).toBe(200);
  });

  it('requires authentication for protected routes (401)', async () => {
    for (const path of ['/workspaces', '/models', '/suites']) {
      const res = await request(app).get(`${API}${path}`);
      expect(res.status).toBe(401);
      expectErrorShape(res.body, 'UNAUTHORIZED');
    }
  });
});

describe('workspaces', () => {
  it('POST validates input and returns 201 with the contract shape, owner from token', async () => {
    const ev = await seedUser('owner', 'evaluator');
    const res = await request(app).post(`${API}/workspaces`).set(bearer(ev.token))
      .send({ name: 'Local LLM Arena', monthlyTokenBudget: 500000 });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      workspaceId: 1,
      name: 'Local LLM Arena',
      ownerId: ev.userId,
      monthlyTokenBudget: 500000,
      tokensUsed: 0,
    });

    for (const body of [
      {},
      { name: '', monthlyTokenBudget: 1 },
      { name: 'x', monthlyTokenBudget: -1 },
      { name: 'x', monthlyTokenBudget: 1.5 },
      { name: 'x', monthlyTokenBudget: '100' },
      { name: 'x', monthlyTokenBudget: 1, ownerId: 99 },
      { name: 'x', monthlyTokenBudget: 1, tokensUsed: 5 },
    ]) {
      const bad = await request(app).post(`${API}/workspaces`).set(bearer(ev.token)).send(body);
      expect(bad.status, JSON.stringify(body)).toBe(400);
      expectErrorShape(bad.body, 'VALIDATION_ERROR');
    }

    const unauth = await request(app).post(`${API}/workspaces`).send({ name: 'x', monthlyTokenBudget: 1 });
    expect(unauth.status).toBe(401);
  });

  it('lists, reads and patches workspaces with ownership checks', async () => {
    const a = await seedUser('ev-a', 'evaluator');
    const b = await seedUser('ev-b', 'evaluator');
    const admin = await seedUser('adm', 'admin');
    const wsA = (await request(app).post(`${API}/workspaces`).set(bearer(a.token)).send({ name: 'A', monthlyTokenBudget: 100 })).body;
    await request(app).post(`${API}/workspaces`).set(bearer(b.token)).send({ name: 'B', monthlyTokenBudget: 200 });

    const listA = await request(app).get(`${API}/workspaces`).set(bearer(a.token));
    expect(listA.status).toBe(200);
    expect(listA.body.workspaces.map((w: { name: string }) => w.name)).toEqual(['A']);
    const listAdmin = await request(app).get(`${API}/workspaces`).set(bearer(admin.token));
    expect(listAdmin.body.workspaces).toHaveLength(2);

    expect((await request(app).get(`${API}/workspaces/${wsA.workspaceId}`).set(bearer(a.token))).body).toEqual(wsA);
    const foreign = await request(app).get(`${API}/workspaces/${wsA.workspaceId}`).set(bearer(b.token));
    expect(foreign.status).toBe(403);
    const missing = await request(app).get(`${API}/workspaces/999`).set(bearer(a.token));
    expect(missing.status).toBe(404);
    expectErrorShape(missing.body, 'NOT_FOUND');
    const badId = await request(app).get(`${API}/workspaces/abc`).set(bearer(a.token));
    expect(badId.status).toBe(400);

    const patched = await request(app).patch(`${API}/workspaces/${wsA.workspaceId}`).set(bearer(a.token))
      .send({ name: 'A renamed', monthlyTokenBudget: 150 });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ name: 'A renamed', monthlyTokenBudget: 150, ownerId: a.userId });

    expect((await request(app).patch(`${API}/workspaces/${wsA.workspaceId}`).set(bearer(b.token)).send({ name: 'x' })).status).toBe(403);
    expect((await request(app).patch(`${API}/workspaces/${wsA.workspaceId}`).set(bearer(admin.token)).send({ monthlyTokenBudget: 300 })).status).toBe(200);
    expect((await request(app).patch(`${API}/workspaces/${wsA.workspaceId}`).set(bearer(a.token)).send({})).status).toBe(400);
    expect((await request(app).patch(`${API}/workspaces/${wsA.workspaceId}`).set(bearer(a.token)).send({ tokensUsed: 0 })).status).toBe(400);
    expect((await request(app).patch(`${API}/workspaces/${wsA.workspaceId}`).set(bearer(a.token)).send({ ownerId: b.userId })).status).toBe(400);
  });
});

describe('model registry CRUD', () => {
  it('creates, reads, updates and deletes models with constraints', async () => {
    const admin = await seedUser('admin', 'admin');
    const auth = bearer(admin.token);
    const created = await request(app).post(`${API}/models`).set(auth)
      .send({ name: 'llama3.1-8b', provider: 'ollama', quantization: 'q4_K_M', costPer1kTokens: 0.002 });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ modelId: 1, name: 'llama3.1-8b', provider: 'ollama', quantization: 'q4_K_M', costPer1kTokens: 0.002 });

    const dup = await request(app).post(`${API}/models`).set(auth)
      .send({ name: 'llama3.1-8b', provider: 'lmstudio', quantization: 'q8', costPer1kTokens: 0 });
    expect(dup.status).toBe(409);
    expectErrorShape(dup.body, 'CONFLICT');

    const negative = await request(app).post(`${API}/models`).set(auth)
      .send({ name: 'neg', provider: 'ollama', quantization: 'q4', costPer1kTokens: -0.01 });
    expect(negative.status).toBe(400);
    expectErrorShape(negative.body, 'VALIDATION_ERROR');
    expect((await request(app).patch(`${API}/models/1`).set(auth).send({ costPer1kTokens: -1 })).status).toBe(400);

    const zero = await request(app).post(`${API}/models`).set(auth)
      .send({ name: 'free', provider: 'ollama', quantization: 'q4', costPer1kTokens: 0 });
    expect(zero.status).toBe(201);
    const rename = await request(app).patch(`${API}/models/${zero.body.modelId}`).set(auth).send({ name: 'llama3.1-8b' });
    expect(rename.status).toBe(409);

    expect((await request(app).get(`${API}/models`).set(auth)).body.models).toHaveLength(2);
    expect((await request(app).get(`${API}/models/1`).set(auth)).body.name).toBe('llama3.1-8b');
    expect((await request(app).get(`${API}/models/99`).set(auth)).status).toBe(404);

    const patched = await request(app).patch(`${API}/models/1`).set(auth).send({ quantization: 'q8_0' });
    expect(patched.status).toBe(200);
    expect(patched.body.quantization).toBe('q8_0');
    const put = await request(app).put(`${API}/models/1`).set(auth)
      .send({ name: 'llama3.1-8b', provider: 'lmstudio', quantization: 'fp16', costPer1kTokens: 0.01 });
    expect(put.status).toBe(200);
    expect(put.body.provider).toBe('lmstudio');
    expect((await request(app).patch(`${API}/models/404`).set(auth).send({ provider: 'x' })).status).toBe(404);

    expect((await request(app).delete(`${API}/models/${zero.body.modelId}`).set(auth)).status).toBe(204);
    expect((await request(app).delete(`${API}/models/${zero.body.modelId}`).set(auth)).status).toBe(404);
  });
});

describe('benchmark suite CRUD', () => {
  it('creates, reads, updates and deletes suites with constraints', async () => {
    const admin = await seedUser('admin', 'admin');
    const auth = bearer(admin.token);
    const created = await request(app).post(`${API}/suites`).set(auth).send({ name: 'HumanEval-lite', category: 'coding', taskCount: 40 });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ suiteId: 1, name: 'HumanEval-lite', category: 'coding', taskCount: 40 });

    expect((await request(app).post(`${API}/suites`).set(auth).send({ name: 'HumanEval-lite', category: 'rag', taskCount: 1 })).status).toBe(409);
    for (const taskCount of [0, -3, 1.5]) {
      const bad = await request(app).post(`${API}/suites`).set(auth).send({ name: `s${taskCount}`, category: 'rag', taskCount });
      expect(bad.status).toBe(400);
      expectErrorShape(bad.body, 'VALIDATION_ERROR');
    }
    expect((await request(app).post(`${API}/suites`).set(auth).send({ name: 'x', category: 'poetry', taskCount: 1 })).status).toBe(400);
    expect((await request(app).patch(`${API}/suites/1`).set(auth).send({ taskCount: 0 })).status).toBe(400);

    const patched = await request(app).patch(`${API}/suites/1`).set(auth).send({ taskCount: 50 });
    expect(patched.status).toBe(200);
    expect(patched.body.taskCount).toBe(50);
    const put = await request(app).put(`${API}/suites/1`).set(auth).send({ name: 'HumanEval', category: 'coding', taskCount: 164 });
    expect(put.body).toEqual({ suiteId: 1, name: 'HumanEval', category: 'coding', taskCount: 164 });

    expect((await request(app).get(`${API}/suites`).set(auth)).body.suites).toHaveLength(1);
    expect((await request(app).get(`${API}/suites/1`).set(auth)).status).toBe(200);
    expect((await request(app).get(`${API}/suites/2`).set(auth)).status).toBe(404);

    expect((await request(app).delete(`${API}/suites/1`).set(auth)).status).toBe(204);
    expect((await request(app).get(`${API}/suites/1`).set(auth)).status).toBe(404);
  });

  it('preserves foreign-key integrity: referenced models/suites cannot be deleted (409)', async () => {
    const admin = await seedUser('admin', 'admin');
    const auth = bearer(admin.token);
    const model = (await request(app).post(`${API}/models`).set(auth).send({ name: 'm', provider: 'p', quantization: 'q', costPer1kTokens: 0 })).body;
    const suite = (await request(app).post(`${API}/suites`).set(auth).send({ name: 's', category: 'reasoning', taskCount: 2 })).body;
    const ws = (await request(app).post(`${API}/workspaces`).set(auth).send({ name: 'w', monthlyTokenBudget: 10 })).body;

    await store.createEvalRunReference({ workspaceId: ws.workspaceId, modelId: model.modelId, suiteId: suite.suiteId, initiatedBy: admin.userId });
    await expect(store.createEvalRunReference({ workspaceId: ws.workspaceId, modelId: 999, suiteId: suite.suiteId, initiatedBy: admin.userId }))
      .rejects.toMatchObject({ statusCode: 409 });

    const delModel = await request(app).delete(`${API}/models/${model.modelId}`).set(auth);
    expect(delModel.status).toBe(409);
    expectErrorShape(delModel.body, 'CONFLICT');
    const delSuite = await request(app).delete(`${API}/suites/${suite.suiteId}`).set(auth);
    expect(delSuite.status).toBe(409);
    expect((await request(app).get(`${API}/models/${model.modelId}`).set(auth)).status).toBe(200);
  });
});

describe('centralized error handler', () => {
  it('returns JSON 400 for malformed JSON and 404 for unknown routes', async () => {
    const malformed = await request(app).post(`${API}/auth/login`).set('Content-Type', 'application/json').send('{"username":');
    expect(malformed.status).toBe(400);
    expectErrorShape(malformed.body, 'VALIDATION_ERROR');

    // Unknown API routes do not reveal themselves to anonymous callers.
    expect((await request(app).get(`${API}/does-not-exist`)).status).toBe(401);
    const { token } = await seedUser('someone', 'viewer');
    const unknown = await request(app).get(`${API}/does-not-exist`).set(bearer(token));
    expect(unknown.status).toBe(404);
    expectErrorShape(unknown.body, 'NOT_FOUND');
    const outside = await request(app).get('/not-api');
    expect(outside.status).toBe(404);
    expectErrorShape(outside.body, 'NOT_FOUND');
  });

  it('hides internals of unexpected errors behind a generic 500', async () => {
    const logged: unknown[] = [];
    const failing = new InMemoryApiStore();
    failing.listModels = async () => {
      throw new Error(`SELECT * FROM models failed: password=${TEST_JWT_SECRET}`);
    };
    const user = await failing.createUser({ username: 'u', email: 'u@example.test', passwordHash: await hashPassword('password-123'), role: 'admin' });
    const failingApp = createApp({ store: failing, jwtSecret: TEST_JWT_SECRET, logError: (e) => logged.push(e) });
    const res = await request(failingApp).get(`${API}/models`).set(bearer(signToken(user.userId, TEST_JWT_SECRET)));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
    expectErrorShape(res.body, 'INTERNAL_ERROR');
    expect(logged).toHaveLength(1);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
