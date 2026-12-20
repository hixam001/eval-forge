import { ValidationError } from './errors.js';
import type {
  BenchmarkSuiteCategory,
  CreateBenchmarkSuiteInput,
  CreateModelInput,
  CreateUserInput,
  CreateWorkspaceInput,
  FinalizeEvalRunInput,
  StartEvalRunInput,
  UserRole,
} from './types.js';

/**
 * Shared input validation used by both InMemorySqlRepository and
 * PostgresSqlRepository so that both implementations reject the same inputs
 * with the same ValidationError (mirrors the column widths and CHECK
 * constraints in db/sql/01_schema.sql).
 */

export const VALID_ROLES: ReadonlySet<UserRole> = new Set(['admin', 'evaluator', 'viewer']);
export const VALID_CATEGORIES: ReadonlySet<BenchmarkSuiteCategory> = new Set([
  'coding',
  'reasoning',
  'rag',
  'tool_use',
]);

export function assertValidRole(role: UserRole): void {
  if (!VALID_ROLES.has(role)) {
    throw new ValidationError(`Invalid role: ${String(role)}`);
  }
}

export function normalizeCreateUserInput(input: CreateUserInput): CreateUserInput {
  const username = input.username.trim();
  const email = input.email.trim();

  if (username.length === 0 || username.length > 50) {
    throw new ValidationError('Username must be between 1 and 50 characters');
  }
  if (email.length === 0 || email.length > 100 || !email.includes('@')) {
    throw new ValidationError('Valid email up to 100 characters is required');
  }
  if (input.passwordHash.length === 0 || input.passwordHash.length > 255) {
    throw new ValidationError('passwordHash must be between 1 and 255 characters');
  }
  if (!VALID_ROLES.has(input.role)) {
    throw new ValidationError(`Invalid user role: ${String(input.role)}`);
  }
  return { username, email, passwordHash: input.passwordHash, role: input.role };
}

export function normalizeCreateWorkspaceInput(input: CreateWorkspaceInput): CreateWorkspaceInput {
  const name = input.name.trim();
  if (name.length === 0 || name.length > 80) {
    throw new ValidationError('Workspace name must be between 1 and 80 characters');
  }
  if (!Number.isInteger(input.monthlyTokenBudget) || input.monthlyTokenBudget < 0) {
    throw new ValidationError('monthlyTokenBudget must be a non-negative integer');
  }
  return { name, ownerId: input.ownerId, monthlyTokenBudget: input.monthlyTokenBudget };
}

export function normalizeCreateModelInput(input: CreateModelInput): CreateModelInput {
  const name = input.name.trim();
  const provider = input.provider.trim();
  const quantization = input.quantization.trim();

  if (name.length === 0 || name.length > 100) {
    throw new ValidationError('Model name must be between 1 and 100 characters');
  }
  if (provider.length === 0 || provider.length > 50) {
    throw new ValidationError('Model provider must be between 1 and 50 characters');
  }
  if (quantization.length === 0 || quantization.length > 20) {
    throw new ValidationError('Model quantization must be between 1 and 20 characters');
  }
  if (!Number.isFinite(input.costPer1kTokens) || input.costPer1kTokens < 0) {
    throw new ValidationError('costPer1kTokens must be a non-negative number');
  }
  return { name, provider, quantization, costPer1kTokens: input.costPer1kTokens };
}

export function normalizeCreateBenchmarkSuiteInput(
  input: CreateBenchmarkSuiteInput,
): CreateBenchmarkSuiteInput {
  const name = input.name.trim();
  if (name.length === 0 || name.length > 100) {
    throw new ValidationError('Benchmark suite name must be between 1 and 100 characters');
  }
  if (!VALID_CATEGORIES.has(input.category)) {
    throw new ValidationError(`Invalid benchmark suite category: ${String(input.category)}`);
  }
  if (!Number.isInteger(input.taskCount) || input.taskCount <= 0) {
    throw new ValidationError('taskCount must be an integer greater than 0');
  }
  return { name, category: input.category, taskCount: input.taskCount };
}

export function assertValidStartEvalRunInput(input: StartEvalRunInput): void {
  if (!Number.isInteger(input.estimatedTokens) || input.estimatedTokens < 0) {
    throw new ValidationError('estimatedTokens must be a non-negative integer');
  }
}

export function assertValidFinalizeEvalRunInput(input: FinalizeEvalRunInput): void {
  if (!Number.isFinite(input.finalScore) || input.finalScore < 0 || input.finalScore > 1) {
    throw new ValidationError('finalScore must be between 0 and 1');
  }
  if (!Number.isInteger(input.actualTokensUsed) || input.actualTokensUsed < 0) {
    throw new ValidationError('actualTokensUsed must be a non-negative integer');
  }
  if (!Number.isInteger(input.avgLatencyMs) || input.avgLatencyMs < 0) {
    throw new ValidationError('avgLatencyMs must be a non-negative integer');
  }
}
