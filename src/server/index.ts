import { createApp, InMemoryApiStore } from './app.js';
import { resolveJwtSecret } from './auth/jwt.js';

/**
 * Process entrypoint. JWT_SECRET must be provided via the environment (.env);
 * the server refuses to start without it.
 */
export function main(env: NodeJS.ProcessEnv = process.env): void {
  const jwtSecret = resolveJwtSecret(env);
  const port = Number(env.PORT ?? 3000);
  const app = createApp({
    store: new InMemoryApiStore(),
    jwtSecret,
    logError: (err) => {
      console.error('Unhandled request error:', err instanceof Error ? err.name : 'unknown');
    },
  });
  app.listen(port, () => {
    console.log(`EvalForge API listening on port ${port}`);
  });
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isDirectRun) {
  main();
}
