import {
  connectPolyglotRepositories,
  type ApiStore,
  type ConnectPolyglotOptions,
} from '../app.js';
import type { TraceRepository } from '../db/mongo/index.js';
import {
  createPostgresSqlRepository,
  type PostgresSqlRepository,
} from '../db/sql/index.js';
import {
  bootstrapFirstAdmin,
  createListingAdminCheck,
  createProbingAdminCheck,
  type AdminBootstrapResult,
} from './admin.js';
import { isCatalogSeedEnabled, seedDefaultCatalog, type CatalogSeedResult } from './catalog.js';
import type { BootstrapLogger } from './logger.js';

export * from './admin.js';
export * from './catalog.js';
export * from './logger.js';

export interface BackendSelection {
  sql: 'postgres' | 'memory';
  traces: 'mongodb' | 'memory';
}

/** Which backends connectPolyglotRepositories will use for this environment. */
export function describeBackends(env: NodeJS.ProcessEnv): BackendSelection {
  return {
    sql: env.DATABASE_URL ? 'postgres' : 'memory',
    traces: env.MONGODB_URI ? 'mongodb' : 'memory',
  };
}

export interface BootstrapServerOptions {
  env: NodeJS.ProcessEnv;
  logger: BootstrapLogger;
  /** Driver factories, overridable in tests (no live databases needed). */
  connectOptions?: ConnectPolyglotOptions;
}

export interface BootstrappedServer {
  store: ApiStore;
  traceRepository: TraceRepository;
  backends: BackendSelection;
  admin: AdminBootstrapResult;
  catalog: CatalogSeedResult | null;
  close: () => Promise<void>;
}

/**
 * Connects the store and trace repository (PostgreSQL / MongoDB when
 * DATABASE_URL / MONGODB_URI are set, in-memory otherwise), then runs the
 * first-admin bootstrap and the optional catalog seed. Only backend names are
 * logged, never connection strings or passwords.
 */
export async function bootstrapServer(options: BootstrapServerOptions): Promise<BootstrappedServer> {
  const { env, logger } = options;
  const connectOptions = options.connectOptions ?? {};
  const backends = describeBackends(env);

  logger.info(`EvalForge storage: SQL backend=${backends.sql}, trace backend=${backends.traces}`);

  let pgRepository: PostgresSqlRepository | undefined;
  const createPg = connectOptions.createPostgresRepository ?? createPostgresSqlRepository;
  const connection = await connectPolyglotRepositories(env, {
    ...connectOptions,
    createPostgresRepository: async (connectionString) => {
      pgRepository = await createPg(connectionString);
      return pgRepository;
    },
  });

  try {
    const { store } = connection;
    const repo = pgRepository;
    const hasAdminUser = repo
      ? createListingAdminCheck(() => repo.withRole('admin').listPublicUsers())
      : createProbingAdminCheck(store);

    const admin = await bootstrapFirstAdmin({ store, env, hasAdminUser, logger });
    const catalog = isCatalogSeedEnabled(env) ? await seedDefaultCatalog(store, logger) : null;

    return {
      store,
      traceRepository: connection.traceRepository,
      backends,
      admin,
      catalog,
      close: connection.close,
    };
  } catch (err: unknown) {
    await connection.close().catch(() => undefined);
    throw err;
  }
}
