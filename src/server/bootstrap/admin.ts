import type { ApiStore } from '../app.js';
import { hashPassword } from '../auth/password.js';
import type { BootstrapLogger } from './logger.js';

export const ADMIN_ENV_KEYS = [
  'EVALFORGE_ADMIN_USERNAME',
  'EVALFORGE_ADMIN_EMAIL',
  'EVALFORGE_ADMIN_PASSWORD',
] as const;

export interface AdminBootstrapConfig {
  username: string;
  email: string;
  password: string;
}

/** Returns true when at least one user with role `admin` exists. */
export type AdminUserCheck = () => Promise<boolean>;

export type AdminBootstrapResult =
  | { status: 'not_configured' }
  | { status: 'admin_exists' }
  | { status: 'login_taken' }
  | { status: 'created'; userId: number };

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,50}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

/**
 * Reads the first-admin variables. Returns null when none are set; throws when
 * only some are set or a value is invalid, so a misconfigured install fails
 * loudly at startup. Error messages never include the password.
 */
export function readAdminBootstrapConfig(env: NodeJS.ProcessEnv): AdminBootstrapConfig | null {
  const values = ADMIN_ENV_KEYS.map((key) => env[key]?.trim() ?? '');
  const present = values.filter((v) => v.length > 0).length;
  if (present === 0) {
    return null;
  }
  if (present !== ADMIN_ENV_KEYS.length) {
    const missing = ADMIN_ENV_KEYS.filter((_, i) => (values[i] ?? '').length === 0);
    throw new Error(`First-admin bootstrap is partially configured; missing ${missing.join(', ')}`);
  }

  const username = values[0] ?? '';
  const email = (values[1] ?? '').toLowerCase();
  // The password is used verbatim (not trimmed) once we know it is non-blank.
  const password = env.EVALFORGE_ADMIN_PASSWORD ?? '';

  if (!USERNAME_PATTERN.test(username)) {
    throw new Error('EVALFORGE_ADMIN_USERNAME must be 3-50 characters of letters, digits, _ . -');
  }
  if (email.length > 100 || !EMAIL_PATTERN.test(email)) {
    throw new Error('EVALFORGE_ADMIN_EMAIL must be a valid email address');
  }
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error(
      `EVALFORGE_ADMIN_PASSWORD must be ${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} characters long`,
    );
  }
  return { username, email, password };
}

/** Admin check backed by a user listing (e.g. PostgreSQL `v_users_public`). */
export function createListingAdminCheck(
  listUsers: () => Promise<ReadonlyArray<{ role: string }>>,
): AdminUserCheck {
  return async () => (await listUsers()).some((user) => user.role === 'admin');
}

/**
 * Admin check for stores without a user listing (the in-memory ApiStore):
 * walks user ids from 1 and stops after `maxConsecutiveMisses` missing ids.
 */
export function createProbingAdminCheck(
  store: Pick<ApiStore, 'findUserById'>,
  maxConsecutiveMisses = 25,
): AdminUserCheck {
  return async () => {
    let misses = 0;
    for (let userId = 1; misses < maxConsecutiveMisses; userId += 1) {
      const user = await store.findUserById(userId);
      if (!user) {
        misses += 1;
        continue;
      }
      misses = 0;
      if (user.role === 'admin') {
        return true;
      }
    }
    return false;
  };
}

export interface BootstrapFirstAdminOptions {
  store: Pick<ApiStore, 'createUser' | 'findUserByLogin'>;
  env: NodeJS.ProcessEnv;
  hasAdminUser: AdminUserCheck;
  logger: BootstrapLogger;
  hash?: (password: string) => Promise<string>;
}

/**
 * Creates the first admin account from EVALFORGE_ADMIN_* when no admin exists.
 * Idempotent: does nothing once any admin exists. Never promotes an existing
 * account and never logs the password.
 */
export async function bootstrapFirstAdmin(
  options: BootstrapFirstAdminOptions,
): Promise<AdminBootstrapResult> {
  const { store, env, hasAdminUser, logger } = options;
  const config = readAdminBootstrapConfig(env);
  if (!config) {
    return { status: 'not_configured' };
  }

  if (await hasAdminUser()) {
    logger.info('First-admin bootstrap skipped: an admin user already exists');
    return { status: 'admin_exists' };
  }

  const existing =
    (await store.findUserByLogin(config.username)) ?? (await store.findUserByLogin(config.email));
  if (existing) {
    logger.warn(
      `First-admin bootstrap skipped: username or email of '${config.username}' is already used by a non-admin account`,
    );
    return { status: 'login_taken' };
  }

  const passwordHash = await (options.hash ?? hashPassword)(config.password);
  const user = await store.createUser({
    username: config.username,
    email: config.email,
    passwordHash,
    role: 'admin',
  });
  logger.info(`First-admin bootstrap created admin user '${user.username}' (id ${user.userId})`);
  return { status: 'created', userId: user.userId };
}
