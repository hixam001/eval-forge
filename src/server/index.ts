import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type ConnectPolyglotOptions } from './app.js';
import { resolveJwtSecret } from './auth/jwt.js';
import {
  bootstrapServer,
  consoleLogger,
  describeError,
  type BackendSelection,
  type BootstrapLogger,
} from './bootstrap/index.js';

export type ShutdownSignal = 'SIGINT' | 'SIGTERM';

export interface SignalTarget {
  once(event: ShutdownSignal, listener: () => void): unknown;
  removeListener(event: ShutdownSignal, listener: () => void): unknown;
}

export interface MainOptions {
  env?: NodeJS.ProcessEnv;
  logger?: BootstrapLogger;
  connectOptions?: ConnectPolyglotOptions;
  /** Where SIGINT/SIGTERM handlers are registered (defaults to `process`). */
  signals?: SignalTarget;
  /** Called after a signal-triggered shutdown (defaults to `process.exit`). */
  exit?: (code: number) => void;
}

export interface RunningServer {
  server: Server;
  port: number;
  backends: BackendSelection;
  /** Stops accepting requests and closes the PostgreSQL and MongoDB connections. */
  shutdown: () => Promise<void>;
}

const SHUTDOWN_SIGNALS: readonly ShutdownSignal[] = ['SIGINT', 'SIGTERM'];

/**
 * Process entrypoint. JWT_SECRET must be provided via the environment (.env);
 * the server refuses to start without it. DATABASE_URL / MONGODB_URI select
 * PostgreSQL / MongoDB; without them the in-memory repositories are used.
 */
export async function main(options: MainOptions = {}): Promise<RunningServer> {
  const env = options.env ?? process.env;
  const logger = options.logger ?? consoleLogger;
  const signals: SignalTarget = options.signals ?? process;
  const exit = options.exit ?? ((code: number) => process.exit(code));

  const jwtSecret = resolveJwtSecret(env);
  const requestedPort = Number(env.PORT ?? 3000);

  const boot = await bootstrapServer({
    env,
    logger,
    ...(options.connectOptions !== undefined ? { connectOptions: options.connectOptions } : {}),
  });

  const app = createApp({
    store: boot.store,
    traceRepository: boot.traceRepository,
    jwtSecret,
    logError: (err) => {
      logger.error(`Unhandled request error: ${err instanceof Error ? err.name : 'unknown'}`);
    },
  });

  let server: Server;
  try {
    server = await new Promise<Server>((resolve, reject) => {
      const s = app.listen(requestedPort, () => resolve(s));
      s.once('error', reject);
    });
  } catch (err: unknown) {
    await boot.close();
    throw err;
  }
  const port = (server.address() as AddressInfo).port;
  logger.info(`EvalForge API listening on port ${port}`);

  let shutdownPromise: Promise<void> | undefined;
  const shutdown = (): Promise<void> => {
    shutdownPromise ??= (async () => {
      for (const signal of SHUTDOWN_SIGNALS) {
        signals.removeListener(signal, handlers[signal]);
      }
      const serverClosed = new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      server.closeIdleConnections();
      await boot.close();
      await serverClosed;
    })();
    return shutdownPromise;
  };

  const onSignal = (signal: ShutdownSignal) => () => {
    logger.info(`Received ${signal}; closing database connections`);
    shutdown().then(
      () => exit(0),
      (err: unknown) => {
        logger.error(`Shutdown failed: ${describeError(err)}`);
        exit(1);
      },
    );
  };
  const handlers: Record<ShutdownSignal, () => void> = {
    SIGINT: onSignal('SIGINT'),
    SIGTERM: onSignal('SIGTERM'),
  };
  for (const signal of SHUTDOWN_SIGNALS) {
    signals.once(signal, handlers[signal]);
  }

  return { server, port, backends: boot.backends, shutdown };
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isDirectRun) {
  main().catch((err: unknown) => {
    consoleLogger.error(`EvalForge API failed to start: ${describeError(err)}`);
    process.exit(1);
  });
}
