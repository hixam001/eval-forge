import type { ApiStore, ModelRecordInput, SuiteRecordInput } from '../app.js';
import type { BootstrapLogger } from './logger.js';

/** Same rows as section 3 of db/sql/04_seed.sql. */
export const DEFAULT_MODELS: readonly ModelRecordInput[] = [
  { name: 'qwen2.5-7b-q4', provider: 'ollama', quantization: 'Q4_K_M', costPer1kTokens: 0 },
  { name: 'llama3.1-8b-q4', provider: 'ollama', quantization: 'Q4_K_M', costPer1kTokens: 0 },
  { name: 'deepseek-r1-14b-q5', provider: 'llama.cpp', quantization: 'Q5_K_M', costPer1kTokens: 0 },
  { name: 'mistral-nemo-12b', provider: 'vllm', quantization: 'FP16', costPer1kTokens: 0.0002 },
];

/** Same rows as section 4 of db/sql/04_seed.sql. */
export const DEFAULT_SUITES: readonly SuiteRecordInput[] = [
  { name: 'HumanEval-Local-Mini', category: 'coding', taskCount: 40 },
  { name: 'AgentTool-Debug-v1', category: 'tool_use', taskCount: 25 },
  { name: 'GSM8K-Reasoning-Subset', category: 'reasoning', taskCount: 50 },
  { name: 'DocRAG-Faithfulness', category: 'rag', taskCount: 30 },
];

export function isCatalogSeedEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.EVALFORGE_SEED_CATALOG?.trim().toLowerCase() === 'true';
}

export interface CatalogSeedResult {
  modelsCreated: number;
  suitesCreated: number;
}

/**
 * Loads the default models and benchmark suites into an empty catalog.
 * Each table is seeded only when it has no rows, so restarts and databases
 * already loaded with 04_seed.sql are left untouched.
 */
export async function seedDefaultCatalog(
  store: Pick<ApiStore, 'listModels' | 'createModel' | 'listSuites' | 'createSuite'>,
  logger: BootstrapLogger,
): Promise<CatalogSeedResult> {
  const result: CatalogSeedResult = { modelsCreated: 0, suitesCreated: 0 };

  if ((await store.listModels()).length === 0) {
    for (const model of DEFAULT_MODELS) {
      await store.createModel({ ...model });
      result.modelsCreated += 1;
    }
  }
  if ((await store.listSuites()).length === 0) {
    for (const suite of DEFAULT_SUITES) {
      await store.createSuite({ ...suite });
      result.suitesCreated += 1;
    }
  }

  if (result.modelsCreated === 0 && result.suitesCreated === 0) {
    logger.info('Catalog seed skipped: models and benchmark suites already exist');
  } else {
    logger.info(
      `Catalog seed loaded ${result.modelsCreated} models and ${result.suitesCreated} benchmark suites`,
    );
  }
  return result;
}
