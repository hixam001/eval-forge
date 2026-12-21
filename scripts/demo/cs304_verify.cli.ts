/**
 * CLI entrypoint for the CS304 verification runner.
 *
 *   npx vite-node scripts/demo/cs304_verify.cli.ts -- --mode=mock
 *   npx vite-node scripts/demo/cs304_verify.cli.ts -- --mode=live --traces=12000 --out=cs304-report.json
 *
 * vite-node removes the script path from process.argv, so the runner module
 * cannot detect a direct run by itself; this file always runs it.
 */
import { runCli } from './run_cs304_verification.js';

await runCli(process.argv.slice(2));
