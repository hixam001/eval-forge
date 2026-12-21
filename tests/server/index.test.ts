import { EventEmitter } from 'node:events';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BootstrapLogger } from '../../src/server/bootstrap/index.js';
import { InMemoryTraceRepository } from '../../src/server/db/mongo/index.js';
import { main, type RunningServer, type SignalTarget } from '../../src/server/index.js';

// Test-only placeholders; production reads these from the environment.
const TEST_JWT_SECRET = 'test-only-mock-jwt-secret-0123456789abcdef';
const ADMIN_PASSWORD = 'test-only-admin-pw-9f3k2';
const API = '/api/v1';

function recordingLogger(): BootstrapLogger & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    info: (m) => lines.push(m),
    warn: (m) => lines.push(m),
    error: (m) => lines.push(m),
  };
}

const running: RunningServer[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((r) => r.shutdown()));
});

describe('server entrypoint', () => {
  it('starts on in-memory repositories, bootstraps the admin and seeds the catalog', async () => {
    const logger = recordingLogger();
    const server = await main({
      env: {
        JWT_SECRET: TEST_JWT_SECRET,
        PORT: '0',
        EVALFORGE_ADMIN_USERNAME: 'first_admin',
        EVALFORGE_ADMIN_EMAIL: 'admin@example.test',
        EVALFORGE_ADMIN_PASSWORD: ADMIN_PASSWORD,
        EVALFORGE_SEED_CATALOG: 'true',
      },
      logger,
      signals: new EventEmitter() as unknown as SignalTarget,
      exit: () => undefined,
    });
    running.push(server);
    expect(server.backends).toEqual({ sql: 'memory', traces: 'memory' });

    const login = await request(server.server)
      .post(`${API}/auth/login`)
      .send({ username: 'first_admin', password: ADMIN_PASSWORD });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ username: 'first_admin', role: 'admin' });
    const auth = { Authorization: `Bearer ${login.body.token as string}` };

    const models = await request(server.server).get(`${API}/models`).set(auth);
    expect(models.status).toBe(200);
    expect(JSON.stringify(models.body)).toContain('qwen2.5-7b-q4');

    const logged = logger.lines.join('\n');
    expect(logged).toContain('SQL backend=memory, trace backend=memory');
    expect(logged).not.toContain(ADMIN_PASSWORD);
    expect(logged).not.toContain(TEST_JWT_SECRET);
  });

  it('self-registration still creates evaluators only, even with an admin-requesting body', async () => {
    const server = await main({
      env: { JWT_SECRET: TEST_JWT_SECRET, PORT: '0' },
      logger: recordingLogger(),
      signals: new EventEmitter() as unknown as SignalTarget,
      exit: () => undefined,
    });
    running.push(server);

    const res = await request(server.server)
      .post(`${API}/auth/register`)
      .send({ username: 'mallory', email: 'mallory@example.test', password: 'password-123', role: 'admin', userId: 1 });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('evaluator');
  });

  it.each(['SIGINT', 'SIGTERM'] as const)('closes both connections on %s', async (signal) => {
    const signals = new EventEmitter();
    const mongoClose = vi.fn(async () => undefined);
    const exited = new Promise<number>((resolve) => {
      void main({
        env: { JWT_SECRET: TEST_JWT_SECRET, PORT: '0', MONGODB_URI: 'mongodb://127.0.0.1:27017/evalforge' },
        logger: recordingLogger(),
        connectOptions: {
          createMongoRepository: async () => ({ repository: new InMemoryTraceRepository(), close: mongoClose }),
        },
        signals: signals as unknown as SignalTarget,
        exit: resolve,
      }).then((server) => {
        expect(server.backends.traces).toBe('mongodb');
        signals.emit(signal);
      });
    });

    expect(await exited).toBe(0);
    expect(mongoClose).toHaveBeenCalledTimes(1);
    expect(signals.listenerCount('SIGINT')).toBe(0);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('refuses to start without JWT_SECRET', async () => {
    await expect(main({ env: { PORT: '0' }, logger: recordingLogger() })).rejects.toThrow();
  });
});
