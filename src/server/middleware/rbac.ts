import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ForbiddenError, UnauthorizedError } from '../../shared/errors.js';
import type { UserRole } from '../../shared/roles.js';

const READ_ONLY_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Viewers may read (GET/HEAD/OPTIONS) but every mutation (POST, PUT, PATCH,
 * DELETE, ...) is rejected with 403. Must run after authentication.
 */
export function enforceViewerReadOnly(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  if (req.auth.role === 'viewer' && !READ_ONLY_METHODS.has(req.method.toUpperCase())) {
    throw new ForbiddenError('Viewer role is read-only');
  }
  next();
}

/** Restrict a route to the given roles (403 otherwise). */
export function requireRole(...roles: UserRole[]): RequestHandler {
  const allowed = new Set<UserRole>(roles);
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      throw new UnauthorizedError('Authentication required');
    }
    if (!allowed.has(req.auth.role)) {
      throw new ForbiddenError('Insufficient permissions');
    }
    next();
  };
}
