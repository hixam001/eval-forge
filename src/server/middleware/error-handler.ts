import type { ErrorRequestHandler, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { ApiErrorResponse } from '../../shared/api.js';
import { NotFoundError, ValidationError, serializeError } from '../../shared/errors.js';

const KNOWN_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 404, 409, 422, 503]);

interface DomainLikeError {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
}

/**
 * Duck-typed check so errors thrown by other layers (e.g. src/server/db/sql's
 * own DomainError hierarchy) map to the same JSON envelope.
 */
function isDomainLike(err: unknown): err is DomainLikeError {
  if (!(err instanceof Error)) return false;
  const candidate = err as unknown as Partial<DomainLikeError>;
  return (
    typeof candidate.statusCode === 'number' &&
    KNOWN_STATUSES.has(candidate.statusCode) &&
    typeof candidate.code === 'string'
  );
}

/** body-parser errors (malformed JSON, payload too large) expose `type` + `status`. */
function isBodyParserError(err: unknown): err is Error & { status: number; type: string } {
  return (
    err instanceof Error &&
    typeof (err as { type?: unknown }).type === 'string' &&
    typeof (err as { status?: unknown }).status === 'number'
  );
}

export function notFoundHandler(_req: Request, _res: Response): never {
  throw new NotFoundError('Route not found');
}

/**
 * Centralized JSON error handler. Never leaks stack traces, SQL text, driver
 * messages or secrets for unexpected errors: those become a generic 500.
 */
export function errorHandler(logError?: (err: unknown) => void): ErrorRequestHandler {
  return (err: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    let status: number;
    let body: ApiErrorResponse;

    if (err instanceof ZodError) {
      ({ statusCode: status, body } = serializeError(err));
    } else if (isDomainLike(err)) {
      status = err.statusCode;
      body = { error: { code: err.code, message: err.message } };
      if (err.details !== undefined) body.error.details = err.details;
    } else if (isBodyParserError(err) && err.status >= 400 && err.status < 500) {
      status = 400;
      body = new ValidationError(
        err.type === 'entity.parse.failed' ? 'Malformed JSON body' : 'Invalid request body',
      ).toJSON();
    } else {
      logError?.(err);
      ({ statusCode: status, body } = serializeError(err));
    }

    res.status(status).json(body);
  };
}
