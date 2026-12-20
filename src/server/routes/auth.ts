import { Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { User } from '../../shared/domain.js';
import { UnauthorizedError } from '../../shared/errors.js';
import type { ApiStore } from '../app.js';
import { DEFAULT_TOKEN_TTL_SECONDS, signToken } from '../auth/jwt.js';
import { getDummyPasswordHash, hashPassword, verifyPassword } from '../auth/password.js';
import { requireAuth } from '../middleware/authenticate.js';

/**
 * Registration never accepts role/userId from the client: unknown keys are
 * stripped and every self-registered account is an `evaluator`. Admin and
 * viewer accounts are provisioned through the store (seed/ops tooling).
 */
const RegisterSchema = z.object({
  username: z.string().trim().min(3).max(50).regex(/^[A-Za-z0-9_.-]+$/, 'username may contain letters, digits, _ . -'),
  email: z.string().trim().toLowerCase().email().max(100),
  password: z.string().min(8).max(128),
});

const LoginSchema = z.object({
  username: z.string().trim().min(1).max(100),
  password: z.string().min(1).max(128),
});

export const SELF_REGISTER_ROLE = 'evaluator' as const;

export function toPublicUser(user: User) {
  return {
    userId: user.userId,
    username: user.username,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
  };
}

export interface AuthRouterOptions {
  store: ApiStore;
  jwtSecret: string;
  authenticate: RequestHandler;
  tokenTtlSeconds?: number;
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const { store, jwtSecret, authenticate } = options;
  const ttlSeconds = options.tokenTtlSeconds ?? DEFAULT_TOKEN_TTL_SECONDS;
  const router = Router();

  const issue = (user: User) => ({
    token: signToken(user.userId, jwtSecret, { ttlSeconds }),
    tokenType: 'Bearer' as const,
    expiresIn: ttlSeconds,
    user: toPublicUser(user),
  });

  router.post('/register', async (req, res) => {
    const input = RegisterSchema.parse(req.body);
    const passwordHash = await hashPassword(input.password);
    const user = await store.createUser({
      username: input.username,
      email: input.email,
      passwordHash,
      role: SELF_REGISTER_ROLE,
    });
    res.status(201).json(issue(user));
  });

  router.post('/login', async (req, res) => {
    const input = LoginSchema.parse(req.body);
    const user = await store.findUserByLogin(input.username);
    // Always run a hash comparison to avoid leaking which usernames exist.
    const hash = user?.passwordHash ?? (await getDummyPasswordHash());
    const valid = await verifyPassword(input.password, hash);
    if (!user || !valid) {
      throw new UnauthorizedError('Invalid username or password');
    }
    res.status(200).json(issue(user));
  });

  router.get('/me', authenticate, async (req, res) => {
    const auth = requireAuth(req);
    const user = await store.findUserById(auth.userId);
    if (!user) {
      throw new UnauthorizedError('Invalid or expired token');
    }
    res.status(200).json({ user: toPublicUser(user) });
  });

  return router;
}
