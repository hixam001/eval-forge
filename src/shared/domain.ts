import { z } from 'zod';
import { UserRoleSchema } from './roles.js';

export const IsoTimestampSchema = z.string().datetime({ offset: true });
export type IsoTimestamp = z.infer<typeof IsoTimestampSchema>;

export const PositiveIntSchema = z.number().int().positive();
export const NonNegativeIntSchema = z.number().int().nonnegative();

// --- Users ---

export const UserSchema = z.object({
  userId: PositiveIntSchema,
  username: z.string().trim().min(1).max(50),
  email: z.string().trim().email().max(100),
  passwordHash: z.string().min(1).max(255),
  role: UserRoleSchema,
  createdAt: IsoTimestampSchema,
});
export type User = z.infer<typeof UserSchema>;

export const PublicUserSchema = UserSchema.omit({ passwordHash: true });
export type PublicUser = z.infer<typeof PublicUserSchema>;

// --- Workspaces ---

export const WorkspaceSchema = z.object({
  workspaceId: PositiveIntSchema,
  name: z.string().trim().min(1).max(80),
  ownerId: PositiveIntSchema,
  monthlyTokenBudget: NonNegativeIntSchema,
  tokensUsed: NonNegativeIntSchema,
  createdAt: IsoTimestampSchema,
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

// --- Models ---

export const ModelSchema = z.object({
  modelId: PositiveIntSchema,
  name: z.string().trim().min(1).max(100),
  provider: z.string().trim().min(1).max(50),
  quantization: z.string().trim().min(1).max(20),
  costPer1kTokens: z.number().min(0),
});
export type Model = z.infer<typeof ModelSchema>;

// --- Benchmark Suites ---

export const BENCHMARK_SUITE_CATEGORIES = [
  'coding',
  'reasoning',
  'rag',
  'tool_use',
] as const;

export const BenchmarkSuiteCategorySchema = z.enum(BENCHMARK_SUITE_CATEGORIES);
export type BenchmarkSuiteCategory = z.infer<typeof BenchmarkSuiteCategorySchema>;

export const BenchmarkSuiteSchema = z.object({
  suiteId: PositiveIntSchema,
  name: z.string().trim().min(1).max(100),
  category: BenchmarkSuiteCategorySchema,
  taskCount: PositiveIntSchema,
});
export type BenchmarkSuite = z.infer<typeof BenchmarkSuiteSchema>;

// --- Eval Runs ---

export const EVAL_RUN_STATUSES = ['running', 'completed', 'failed'] as const;

export const EvalRunStatusSchema = z.enum(EVAL_RUN_STATUSES);
export type EvalRunStatus = z.infer<typeof EvalRunStatusSchema>;

export const EvalRunSchema = z.object({
  runId: PositiveIntSchema,
  workspaceId: PositiveIntSchema,
  modelId: PositiveIntSchema,
  suiteId: PositiveIntSchema,
  initiatedBy: PositiveIntSchema,
  status: EvalRunStatusSchema,
  finalScore: z.number().min(0).max(1).nullable(),
  tokensConsumed: NonNegativeIntSchema,
  avgLatencyMs: NonNegativeIntSchema.nullable(),
  createdAt: IsoTimestampSchema,
});
export type EvalRun = z.infer<typeof EvalRunSchema>;

// --- Budget Audit Log ---

export const BudgetAuditLogSchema = z.object({
  auditId: PositiveIntSchema,
  workspaceId: PositiveIntSchema,
  runId: PositiveIntSchema,
  oldTokensUsed: NonNegativeIntSchema,
  newTokensUsed: NonNegativeIntSchema,
  changedAt: IsoTimestampSchema,
});
export type BudgetAuditLog = z.infer<typeof BudgetAuditLogSchema>;
