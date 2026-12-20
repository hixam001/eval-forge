import { ZodError } from 'zod';
import type { ApiErrorResponse } from './api.js';

export type HttpErrorStatus = 400 | 401 | 403 | 404 | 409 | 422 | 500 | 503;

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNPROCESSABLE_ENTITY'
  | 'BUDGET_EXCEEDED'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface DomainErrorOptions {
  code?: ErrorCode;
  details?: unknown;
  cause?: unknown;
}

export class DomainError extends Error {
  public readonly statusCode: HttpErrorStatus;
  public readonly code: ErrorCode;
  public readonly details?: unknown;

  constructor(
    statusCode: HttpErrorStatus,
    code: ErrorCode,
    message: string,
    options?: Omit<DomainErrorOptions, 'code'>,
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = options?.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  public toJSON(): ApiErrorResponse {
    const payload: ApiErrorResponse = {
      error: {
        code: this.code,
        message: this.message,
      },
    };
    if (this.details !== undefined) {
      payload.error.details = this.details;
    }
    return payload;
  }
}

export class ValidationError extends DomainError {
  constructor(message = 'Invalid input', options?: Omit<DomainErrorOptions, 'code'>) {
    super(400, 'VALIDATION_ERROR', message, options);
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message = 'Authentication required', options?: Omit<DomainErrorOptions, 'code'>) {
    super(401, 'UNAUTHORIZED', message, options);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = 'Insufficient permissions', options?: Omit<DomainErrorOptions, 'code'>) {
    super(403, 'FORBIDDEN', message, options);
  }
}

export class NotFoundError extends DomainError {
  constructor(message = 'Resource not found', options?: Omit<DomainErrorOptions, 'code'>) {
    super(404, 'NOT_FOUND', message, options);
  }
}

export class ConflictError extends DomainError {
  constructor(message = 'Resource conflict', options?: Omit<DomainErrorOptions, 'code'>) {
    super(409, 'CONFLICT', message, options);
  }
}

export class UnprocessableEntityError extends DomainError {
  constructor(
    message = 'Unprocessable entity',
    options?: DomainErrorOptions,
  ) {
    super(422, options?.code ?? 'UNPROCESSABLE_ENTITY', message, options);
  }
}

export class BudgetExceededError extends UnprocessableEntityError {
  constructor(
    message = 'Workspace token budget exceeded',
    options?: Omit<DomainErrorOptions, 'code'>,
  ) {
    super(message, { ...options, code: 'BUDGET_EXCEEDED' });
  }
}

export class ServiceUnavailableError extends DomainError {
  constructor(
    message = 'Service temporarily unavailable',
    options?: Omit<DomainErrorOptions, 'code'>,
  ) {
    super(503, 'SERVICE_UNAVAILABLE', message, options);
  }
}

export interface SerializedError {
  statusCode: HttpErrorStatus;
  body: ApiErrorResponse;
}

export function serializeError(err: unknown): SerializedError {
  if (err instanceof DomainError) {
    return {
      statusCode: err.statusCode,
      body: err.toJSON(),
    };
  }

  if (err instanceof ZodError) {
    const issues = err.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));
    const validationErr = new ValidationError('Request validation failed', {
      details: { issues },
    });
    return {
      statusCode: validationErr.statusCode,
      body: validationErr.toJSON(),
    };
  }

  return {
    statusCode: 500,
    body: {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    },
  };
}
