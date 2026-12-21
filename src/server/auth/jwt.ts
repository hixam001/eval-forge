import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Minimal HS256 JSON Web Token implementation on top of node:crypto.
 * Only the `sub` (userId) claim is trusted; the user's role is always
 * re-loaded from the store on every request.
 */

export const MIN_JWT_SECRET_LENGTH = 32;
export const DEFAULT_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour

export interface TokenClaims {
  sub: number;
  iat: number;
  exp: number;
}

export class JwtConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JwtConfigError';
  }
}

export class InvalidTokenError extends Error {
  constructor(message = 'Invalid token') {
    super(message);
    this.name = 'InvalidTokenError';
  }
}

/**
 * Resolve the signing secret from the environment. Throws when JWT_SECRET is
 * missing or too short; never falls back to a hard-coded secret.
 */
export function resolveJwtSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.JWT_SECRET;
  assertValidJwtSecret(secret);
  return secret;
}

export function assertValidJwtSecret(secret: string | undefined): asserts secret is string {
  if (typeof secret !== 'string' || secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new JwtConfigError(
      `JWT_SECRET must be set and at least ${MIN_JWT_SECRET_LENGTH} characters long`,
    );
  }
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function sign(data: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(data).digest();
}

const HEADER = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

export interface SignTokenOptions {
  ttlSeconds?: number;
  now?: () => number;
}

export function signToken(userId: number, secret: string, options: SignTokenOptions = {}): string {
  assertValidJwtSecret(secret);
  const nowSec = Math.floor((options.now?.() ?? Date.now()) / 1000);
  const claims: TokenClaims = {
    sub: userId,
    iat: nowSec,
    exp: nowSec + (options.ttlSeconds ?? DEFAULT_TOKEN_TTL_SECONDS),
  };
  const payload = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${HEADER}.${payload}`;
  return `${signingInput}.${base64UrlEncode(sign(signingInput, secret))}`;
}

export function verifyToken(
  token: string,
  secret: string,
  options: { now?: () => number } = {},
): TokenClaims {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new InvalidTokenError('Malformed token');
  }
  const [header, payload, signature] = parts as [string, string, string];
  if (header !== HEADER) {
    throw new InvalidTokenError('Unsupported token header');
  }
  const expected = sign(`${header}.${payload}`, secret);
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new InvalidTokenError('Invalid token signature');
  }

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new InvalidTokenError('Malformed token payload');
  }
  if (
    typeof claims !== 'object' || claims === null ||
    !Number.isInteger((claims as TokenClaims).sub) || (claims as TokenClaims).sub <= 0 ||
    typeof (claims as TokenClaims).exp !== 'number' ||
    typeof (claims as TokenClaims).iat !== 'number'
  ) {
    throw new InvalidTokenError('Malformed token claims');
  }
  const { sub, iat, exp } = claims as TokenClaims;
  const nowSec = Math.floor((options.now?.() ?? Date.now()) / 1000);
  if (exp <= nowSec) {
    throw new InvalidTokenError('Token expired');
  }
  return { sub, iat, exp };
}
