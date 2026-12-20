import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { UnauthorizedError } from '../../shared/errors.js';
import type { AuthContext } from '../../shared/roles.js';
import type { ApiStore } from '../app.js';
import { InvalidTokenError, verifyToken } from '../auth/jwt.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Trusted auth context derived from the verified token + stored user row. */
    auth?: AuthContext;
  }
}

export interface AuthenticateOptions {
  store: Pick<ApiStore, 'findUserById'>;
  jwtSecret: string;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Verifies the bearer token and populates req.auth. userId comes only from the
 * signed token's `sub` claim; role and username are loaded from the store, so
 * client-supplied userId/role fields (body, query, headers) are never trusted.
 */
export function createAuthenticate(options: AuthenticateOptions): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const token = extractBearerToken(req);
    if (!token) {
      throw new UnauthorizedError('Authentication required');
    }
    let userId: number;
    try {
      userId = verifyToken(token, options.jwtSecret).sub;
    } catch (err) {
      if (err instanceof InvalidTokenError) {
        throw new UnauthorizedError('Invalid or expired token');
      }
      throw err;
    }
    const user = await options.store.findUserById(userId);
    if (!user) {
      throw new UnauthorizedError('Invalid or expired token');
    }
    req.auth = { userId: user.userId, username: user.username, role: user.role };
    next();
  };
}

export function requireAuth(req: Request): AuthContext {
  if (!req.auth) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.auth;
}
