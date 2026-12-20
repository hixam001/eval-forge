import { describe, expect, it } from 'vitest';
import {
  InMemorySqlRepository,
  NotFoundError,
  PostgresSqlRepository,
  ValidationError,
} from '../../src/server/db/sql/index.js';
import type {
  PgClientLike,
  PgPoolLike,
  PgQueryResult,
  SqlRepository,
  UserRole,
} from '../../src/server/db/sql/index.js';

/** Pool that fails the test if validation lets a bad input reach the database. */
function unreachablePool(): PgPoolLike {
  const fail = (): never => {
    throw new Error('database must not be reached for invalid input');
  };
  return {
    query: async () => fail(),
    connect: async () => fail(),
  };
}

type InvalidCase = [label: string, call: (repo: SqlRepository) => Promise<unknown>];

const INVALID_CASES: InvalidCase[] = [
  ['empty username', (r) => r.createUser({ username: '  ', email: 'a@b.io', passwordHash: 'h', role: 'admin' })],
  ['username > 50', (r) => r.createUser({ username: 'u'.repeat(51), email: 'a@b.io', passwordHash: 'h', role: 'admin' })],
  ['email without @', (r) => r.createUser({ username: 'u', email: 'nope', passwordHash: 'h', role: 'admin' })],
  ['empty passwordHash', (r) => r.createUser({ username: 'u', email: 'a@b.io', passwordHash: '', role: 'admin' })],
  ['invalid user role', (r) => r.createUser({ username: 'u', email: 'a@b.io', passwordHash: 'h', role: 'root' as UserRole })],
  ['empty workspace name', (r) => r.createWorkspace({ name: '', ownerId: 1, monthlyTokenBudget: 10 })],
  ['workspace name > 80', (r) => r.createWorkspace({ name: 'w'.repeat(81), ownerId: 1, monthlyTokenBudget: 10 })],
  ['negative budget', (r) => r.createWorkspace({ name: 'w', ownerId: 1, monthlyTokenBudget: -1 })],
  ['empty model name', (r) => r.createModel({ name: '', provider: 'ollama', quantization: 'Q4_K_M', costPer1kTokens: 0 })],
  ['quantization > 20', (r) => r.createModel({ name: 'm', provider: 'ollama', quantization: 'q'.repeat(21), costPer1kTokens: 0 })],
  ['negative cost', (r) => r.createModel({ name: 'm', provider: 'ollama', quantization: 'Q4', costPer1kTokens: -0.1 })],
  ['invalid suite category', (r) => r.createBenchmarkSuite({ name: 's', category: 'chess' as 'coding', taskCount: 1 })],
  ['zero task_count', (r) => r.createBenchmarkSuite({ name: 's', category: 'coding', taskCount: 0 })],
  ['negative estimatedTokens', (r) => r.startEvalRun({ workspaceId: 1, modelId: 1, suiteId: 1, initiatedBy: 1, estimatedTokens: -5 })],
  ['finalScore > 1', (r) => r.finalizeEvalRun({ runId: 1, finalScore: 1.5, actualTokensUsed: 1, avgLatencyMs: 1 })],
  ['non-integer tokens', (r) => r.finalizeEvalRun({ runId: 1, finalScore: 0.5, actualTokensUsed: 1.5, avgLatencyMs: 1 })],
];

describe('SqlRepository validation parity (InMemory vs PostgreSQL)', () => {
  it.each(INVALID_CASES)('both implementations reject %s with ValidationError', async (_label, call) => {
    const memory = new InMemorySqlRepository();
    const pg = new PostgresSqlRepository(unreachablePool());

    await expect(call(memory)).rejects.toBeInstanceOf(ValidationError);
    await expect(call(pg)).rejects.toBeInstanceOf(ValidationError);
  });

  it('both implementations reject an unknown role in withRole()', () => {
    const memory = new InMemorySqlRepository();
    const pg = new PostgresSqlRepository(unreachablePool());

    expect(() => memory.withRole('superuser' as UserRole)).toThrow(ValidationError);
    expect(() => pg.withRole('superuser' as UserRole)).toThrow(ValidationError);
  });

  it('PostgreSQL startEvalRun reports a missing model as 404 before any budget check', async () => {
    const executedSql: string[] = [];
    const client: PgClientLike = {
      async query<TRow extends Record<string, unknown> = Record<string, unknown>>(
        text: string,
      ): Promise<PgQueryResult<TRow>> {
        executedSql.push(text.trim());
        return { rows: [], rowCount: 0 };
      },
      release() {
        // noop
      },
    };
    const pool: PgPoolLike = {
      query: async () => ({ rows: [], rowCount: 0 }),
      connect: async () => client,
    };

    const pg = new PostgresSqlRepository(pool);
    await expect(
      pg.startEvalRun({ workspaceId: 1, modelId: 999, suiteId: 1, initiatedBy: 1, estimatedTokens: 10 }),
    ).rejects.toBeInstanceOf(NotFoundError);

    expect(executedSql.some((q) => q.includes('FROM models'))).toBe(true);
    expect(executedSql.some((q) => q.includes('FROM workspaces'))).toBe(false);
    expect(executedSql.some((q) => q.startsWith('INSERT INTO eval_runs'))).toBe(false);
    expect(executedSql).toContain('ROLLBACK');
  });
});
