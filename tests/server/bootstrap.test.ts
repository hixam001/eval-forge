import { describe, expect, it, vi } from 'vitest';
import { InMemoryApiStore } from '../../src/server/app.js';
import { verifyPassword } from '../../src/server/auth/password.js';
import {
  bootstrapFirstAdmin,
  bootstrapServer,
  createProbingAdminCheck,
  DEFAULT_MODELS,
  DEFAULT_SUITES,
  describeBackends,
  readAdminBootstrapConfig,
  redactSecrets,
  seedDefaultCatalog,
  type BootstrapLogger,
} from '../../src/server/bootstrap/index.js';
import { InMemoryTraceRepository } from '../../src/server/db/mongo/index.js';
import { PostgresSqlRepository, type PgPoolLike } from '../../src/server/db/sql/index.js';

// Placeholder test-only credentials; never real values.
const ADMIN_PASSWORD = 'test-only-admin-pw-9f3k2';
const ADMIN_ENV = {
  EVALFORGE_ADMIN_USERNAME: 'first_admin',
  EVALFORGE_ADMIN_EMAIL: 'First.Admin@example.test',
  EVALFORGE_ADMIN_PASSWORD: ADMIN_PASSWORD,
};

interface RecordingLogger extends BootstrapLogger {
  lines: string[];
}

function recordingLogger(): RecordingLogger {
  const lines: string[] = [];
  return {
    lines,
    info: (m) => lines.push(`info ${m}`),
    warn: (m) => lines.push(`warn ${m}`),
    error: (m) => lines.push(`error ${m}`),
  };
}

function seedSqlNames(): { models: string[]; suites: string[] } {
  // Names from db/sql/04_seed.sql sections 3 and 4.
  return {
    models: ['qwen2.5-7b-q4', 'llama3.1-8b-q4', 'deepseek-r1-14b-q5', 'mistral-nemo-12b'],
    suites: ['HumanEval-Local-Mini', 'AgentTool-Debug-v1', 'GSM8K-Reasoning-Subset', 'DocRAG-Faithfulness'],
  };
}

describe('backend selection and memory fallback', () => {
  it('uses in-memory repositories when DATABASE_URL and MONGODB_URI are unset', async () => {
    const logger = recordingLogger();
    const boot = await bootstrapServer({ env: {}, logger });

    expect(boot.backends).toEqual({ sql: 'memory', traces: 'memory' });
    expect(boot.store).toBeInstanceOf(InMemoryApiStore);
    expect(boot.traceRepository).toBeInstanceOf(InMemoryTraceRepository);
    expect(boot.admin).toEqual({ status: 'not_configured' });
    expect(boot.catalog).toBeNull();
    expect(logger.lines).toContain('info EvalForge storage: SQL backend=memory, trace backend=memory');
    await boot.close();
  });

  it('reports postgres / mongodb when the URLs are set', () => {
    expect(describeBackends({ DATABASE_URL: 'postgresql://x', MONGODB_URI: 'mongodb://y' })).toEqual({
      sql: 'postgres',
      traces: 'mongodb',
    });
    expect(describeBackends({ DATABASE_URL: '' })).toEqual({ sql: 'memory', traces: 'memory' });
  });

  it('connects MongoDB through the driver factory, closes it, and never logs the URI', async () => {
    const logger = recordingLogger();
    const close = vi.fn(async () => undefined);
    const createMongoRepository = vi.fn(async () => ({ repository: new InMemoryTraceRepository(), close }));
    const uri = 'mongodb://trace_user:test-only-mongo-pw@127.0.0.1:27017/evalforge';

    const boot = await bootstrapServer({
      env: { MONGODB_URI: uri },
      logger,
      connectOptions: { createMongoRepository },
    });

    expect(createMongoRepository).toHaveBeenCalledWith(uri);
    expect(boot.backends).toEqual({ sql: 'memory', traces: 'mongodb' });
    await boot.close();
    expect(close).toHaveBeenCalledTimes(1);
    const logged = logger.lines.join('\n');
    expect(logged).toContain('trace backend=mongodb');
    expect(logged).not.toContain('test-only-mongo-pw');
    expect(logged).not.toContain('mongodb://');
  });

  it('checks for an existing admin through PostgreSQL v_users_public and closes the pool', async () => {
    const logger = recordingLogger();
    const queries: string[] = [];
    const end = vi.fn(async () => undefined);
    const pool = {
      query: vi.fn(async (text: string) => {
        queries.push(text);
        if (text.includes('v_users_public')) {
          return {
            rows: [{ user_id: 1, username: 'admin_dev', email: 'admin@evalforge.local', role: 'admin', created_at: new Date(0) }],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }),
      connect: vi.fn(async () => {
        throw new Error('no transactions expected');
      }),
      end,
    } as unknown as PgPoolLike;
    const dbUrl = 'postgresql://evalforge_app:test-only-pg-pw@127.0.0.1:5432/evalforge';

    const boot = await bootstrapServer({
      env: { DATABASE_URL: dbUrl, ...ADMIN_ENV },
      logger,
      connectOptions: { createPostgresRepository: async () => new PostgresSqlRepository(pool) },
    });

    expect(boot.backends.sql).toBe('postgres');
    expect(boot.admin).toEqual({ status: 'admin_exists' });
    expect(queries.some((q) => q.includes('v_users_public'))).toBe(true);
    expect(queries.some((q) => /INSERT INTO users/i.test(q))).toBe(false);
    await boot.close();
    expect(end).toHaveBeenCalledTimes(1);
    const logged = logger.lines.join('\n');
    expect(logged).toContain('SQL backend=postgres');
    expect(logged).not.toContain('test-only-pg-pw');
    expect(logged).not.toContain('postgresql://');
    expect(logged).not.toContain(ADMIN_PASSWORD);
  });

  it('redacts connection URIs from error text', () => {
    expect(redactSecrets('connect ECONNREFUSED postgresql://u:pw@h:5432/db now')).toBe(
      'connect ECONNREFUSED <redacted-uri> now',
    );
  });
});

describe('first-admin bootstrap', () => {
  it('creates one admin with a hashed password and is idempotent', async () => {
    const logger = recordingLogger();
    const store = new InMemoryApiStore();
    const hasAdminUser = createProbingAdminCheck(store);

    const first = await bootstrapFirstAdmin({ store, env: ADMIN_ENV, hasAdminUser, logger });
    expect(first).toEqual({ status: 'created', userId: 1 });

    const admin = await store.findUserByLogin('first_admin');
    expect(admin).toMatchObject({ username: 'first_admin', email: 'first.admin@example.test', role: 'admin' });
    expect(admin?.passwordHash).not.toContain(ADMIN_PASSWORD);
    expect(admin?.passwordHash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword(ADMIN_PASSWORD, admin?.passwordHash ?? '')).toBe(true);

    const second = await bootstrapFirstAdmin({ store, env: ADMIN_ENV, hasAdminUser, logger });
    expect(second).toEqual({ status: 'admin_exists' });

    // A different configured admin is not created once any admin exists.
    const third = await bootstrapFirstAdmin({
      store,
      env: { ...ADMIN_ENV, EVALFORGE_ADMIN_USERNAME: 'other_admin', EVALFORGE_ADMIN_EMAIL: 'other@example.test' },
      hasAdminUser,
      logger,
    });
    expect(third).toEqual({ status: 'admin_exists' });
    expect(await store.findUserByLogin('other_admin')).toBeNull();
    expect(await store.findUserById(2)).toBeNull();

    expect(logger.lines.join('\n')).not.toContain(ADMIN_PASSWORD);
  });

  it('does nothing when an admin already exists in the store', async () => {
    const store = new InMemoryApiStore();
    await store.createUser({ username: 'eval1', email: 'e1@example.test', passwordHash: 'x', role: 'evaluator' });
    await store.createUser({ username: 'existing_admin', email: 'a@example.test', passwordHash: 'x', role: 'admin' });
    const createUser = vi.spyOn(store, 'createUser');

    const result = await bootstrapFirstAdmin({
      store,
      env: ADMIN_ENV,
      hasAdminUser: createProbingAdminCheck(store),
      logger: recordingLogger(),
    });
    expect(result).toEqual({ status: 'admin_exists' });
    expect(createUser).not.toHaveBeenCalled();
  });

  it('never promotes an existing non-admin account with the same username', async () => {
    const store = new InMemoryApiStore();
    await store.createUser({ username: 'first_admin', email: 'x@example.test', passwordHash: 'x', role: 'evaluator' });
    const logger = recordingLogger();

    const result = await bootstrapFirstAdmin({
      store,
      env: ADMIN_ENV,
      hasAdminUser: createProbingAdminCheck(store),
      logger,
    });
    expect(result).toEqual({ status: 'login_taken' });
    expect((await store.findUserByLogin('first_admin'))?.role).toBe('evaluator');
    expect(logger.lines.join('\n')).not.toContain(ADMIN_PASSWORD);
  });

  it('is skipped when the variables are unset and fails loudly when only some are set', () => {
    expect(readAdminBootstrapConfig({})).toBeNull();
    expect(() =>
      readAdminBootstrapConfig({ EVALFORGE_ADMIN_USERNAME: 'a_admin', EVALFORGE_ADMIN_PASSWORD: ADMIN_PASSWORD }),
    ).toThrow(/missing EVALFORGE_ADMIN_EMAIL/);
    try {
      readAdminBootstrapConfig({ ...ADMIN_ENV, EVALFORGE_ADMIN_PASSWORD: 'short' });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toMatch(/EVALFORGE_ADMIN_PASSWORD must be/);
      expect((err as Error).message).not.toContain('short');
    }
  });

  it('runs at server startup and logs the username but never the password', async () => {
    const logger = recordingLogger();
    const boot = await bootstrapServer({ env: ADMIN_ENV, logger });
    expect(boot.admin).toEqual({ status: 'created', userId: 1 });
    expect((await boot.store.findUserById(1))?.role).toBe('admin');
    const logged = logger.lines.join('\n');
    expect(logged).toContain("created admin user 'first_admin'");
    expect(logged).not.toContain(ADMIN_PASSWORD);
    await boot.close();
  });
});

describe('catalog seed', () => {
  it('loads the 04_seed.sql models and suites into an empty store only when EVALFORGE_SEED_CATALOG=true', async () => {
    const off = await bootstrapServer({ env: {}, logger: recordingLogger() });
    expect(await off.store.listModels()).toEqual([]);
    await off.close();

    const on = await bootstrapServer({ env: { EVALFORGE_SEED_CATALOG: 'true' }, logger: recordingLogger() });
    expect(on.catalog).toEqual({ modelsCreated: 4, suitesCreated: 4 });
    const names = seedSqlNames();
    expect((await on.store.listModels()).map((m) => m.name)).toEqual(names.models);
    expect((await on.store.listSuites()).map((s) => s.name)).toEqual(names.suites);
    expect(DEFAULT_MODELS.map((m) => m.name)).toEqual(names.models);
    expect(DEFAULT_SUITES.map((s) => s.name)).toEqual(names.suites);
    await on.close();
  });

  it('does not duplicate rows when the catalog already has entries', async () => {
    const store = new InMemoryApiStore();
    await store.createModel({ name: 'custom-model', provider: 'ollama', quantization: 'Q8', costPer1kTokens: 0 });
    const logger = recordingLogger();

    const first = await seedDefaultCatalog(store, logger);
    expect(first).toEqual({ modelsCreated: 0, suitesCreated: 4 });
    const second = await seedDefaultCatalog(store, logger);
    expect(second).toEqual({ modelsCreated: 0, suitesCreated: 0 });
    expect((await store.listModels()).map((m) => m.name)).toEqual(['custom-model']);
    expect(await store.listSuites()).toHaveLength(4);
  });

  it('lets a fresh in-memory install start a run against the seeded catalog', async () => {
    const boot = await bootstrapServer({
      env: { ...ADMIN_ENV, EVALFORGE_SEED_CATALOG: 'true' },
      logger: recordingLogger(),
    });
    const ws = await boot.store.createWorkspace({ name: 'Fresh', ownerId: 1, monthlyTokenBudget: 1000 });
    const [model] = await boot.store.listModels();
    const [suite] = await boot.store.listSuites();
    const run = await boot.store.startEvalRun({
      workspaceId: ws.workspaceId,
      modelId: model?.modelId ?? 0,
      suiteId: suite?.suiteId ?? 0,
      initiatedBy: 1,
      estimatedTokens: 100,
    });
    expect(run.status).toBe('running');
    await boot.close();
  });
});
