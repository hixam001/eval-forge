import { describe, expect, it } from 'vitest';
import {
  ApiErrorResponseSchema,
  BudgetExceededError,
  ConflictError,
  CreateWorkspaceRequestSchema,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
  UnprocessableEntityError,
  ValidationError,
  serializeError,
} from '../../src/shared/index.js';

describe('Domain errors and HTTP serialization', () => {
  it('maps each domain error class to its expected HTTP status without leaking stack traces', () => {
    const cases = [
      { err: new ValidationError('Invalid workspace name'), status: 400, code: 'VALIDATION_ERROR' },
      { err: new UnauthorizedError('Missing bearer token'), status: 401, code: 'UNAUTHORIZED' },
      { err: new ForbiddenError('No workspace access'), status: 403, code: 'FORBIDDEN' },
      { err: new NotFoundError('Run 101 not found'), status: 404, code: 'NOT_FOUND' },
      { err: new ConflictError('Run 101 already finalized'), status: 409, code: 'CONFLICT' },
      { err: new UnprocessableEntityError('Invalid state transition'), status: 422, code: 'UNPROCESSABLE_ENTITY' },
      { err: new BudgetExceededError('Workspace budget exceeded'), status: 422, code: 'BUDGET_EXCEEDED' },
      { err: new ServiceUnavailableError('MongoDB connection unavailable'), status: 503, code: 'SERVICE_UNAVAILABLE' },
    ];

    for (const { err, status, code } of cases) {
      const serialized = serializeError(err);
      expect(serialized.statusCode).toBe(status);
      expect(serialized.body.error.code).toBe(code);
      expect(serialized.body.error.message).toBe(err.message);
      expect(ApiErrorResponseSchema.safeParse(serialized.body).success).toBe(true);

      const jsonText = JSON.stringify(serialized.body);
      expect(jsonText).not.toContain('stack');
      expect(jsonText).not.toContain('.ts:');
    }
  });

  it('serializes ZodError to HTTP 400 with field issues and no stack trace', () => {
    const parsed = CreateWorkspaceRequestSchema.safeParse({
      name: '',
      monthlyTokenBudget: -50,
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;

    const serialized = serializeError(parsed.error);
    expect(serialized.statusCode).toBe(400);
    expect(serialized.body.error.code).toBe('VALIDATION_ERROR');
    expect(serialized.body.error.details).toBeDefined();

    const jsonText = JSON.stringify(serialized.body);
    expect(jsonText).not.toContain('stack');
  });

  it('sanitizes unexpected errors so SQL/Mongo internals and secrets never leak', () => {
    const rawDriverError = new Error(
      'ORA-20001: connection string postgresql://admin:supersecret@127.0.0.1:5432/evalforge failed',
    );

    const serialized = serializeError(rawDriverError);
    expect(serialized.statusCode).toBe(500);
    expect(serialized.body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    });

    const jsonText = JSON.stringify(serialized.body);
    expect(jsonText).not.toContain('supersecret');
    expect(jsonText).not.toContain('ORA-20001');
    expect(jsonText).not.toContain('stack');
  });
});
