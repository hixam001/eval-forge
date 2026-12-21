import type {
  LeaderboardEntry,
  ToolFailureMetric,
} from './api.js';
import type {
  BenchmarkSuite,
  BenchmarkSuiteCategory,
  BudgetAuditLog,
  EvalRun,
  Model,
  User,
  Workspace,
} from './domain.js';
import type { UserRole } from './roles.js';
import type {
  RawLog,
  RawLogLevel,
  RawLogStream,
  ToolCall,
  Trace,
  TraceStatus,
} from './traces.js';

// --- SQL Repository Inputs & Results ---

export interface CreateUserInput {
  username: string;
  email: string;
  passwordHash: string;
  role: UserRole;
}

export interface CreateWorkspaceInput {
  name: string;
  ownerId: number;
  monthlyTokenBudget: number;
}

export interface CreateModelInput {
  name: string;
  provider: string;
  quantization: string;
  costPer1kTokens: number;
}

export interface CreateBenchmarkSuiteInput {
  name: string;
  category: BenchmarkSuiteCategory;
  taskCount: number;
}

export interface StartEvalRunInput {
  workspaceId: number;
  modelId: number;
  suiteId: number;
  initiatedBy: number;
  estimatedTokens: number;
}

export interface FinalizeEvalRunInput {
  runId: number;
  finalScore: number;
  actualTokensUsed: number;
  avgLatencyMs: number;
}

export interface FinalizeEvalRunResult {
  runId: number;
  status: 'completed';
  finalScore: number;
  remainingBudget: number;
}

export interface SqlRepository {
  // Users
  createUser(input: CreateUserInput): Promise<User>;
  findUserById(userId: number): Promise<User | null>;
  findUserByUsername(username: string): Promise<User | null>;
  findUserByEmail(email: string): Promise<User | null>;

  // Workspaces
  createWorkspace(input: CreateWorkspaceInput): Promise<Workspace>;
  findWorkspaceById(workspaceId: number): Promise<Workspace | null>;
  listWorkspacesForUser(userId: number): Promise<Workspace[]>;

  // Models
  createModel(input: CreateModelInput): Promise<Model>;
  findModelById(modelId: number): Promise<Model | null>;
  listModels(): Promise<Model[]>;

  // Benchmark Suites
  createBenchmarkSuite(input: CreateBenchmarkSuiteInput): Promise<BenchmarkSuite>;
  findBenchmarkSuiteById(suiteId: number): Promise<BenchmarkSuite | null>;
  listBenchmarkSuites(): Promise<BenchmarkSuite[]>;

  // Eval Runs & Budget Enforcement
  startEvalRun(input: StartEvalRunInput): Promise<EvalRun>;
  findEvalRunById(runId: number): Promise<EvalRun | null>;
  finalizeEvalRun(input: FinalizeEvalRunInput): Promise<FinalizeEvalRunResult>;
  markEvalRunFailed(runId: number): Promise<EvalRun>;

  // Audit & Leaderboards
  listBudgetAuditLogs(workspaceId: number): Promise<BudgetAuditLog[]>;
  getSuiteLeaderboard(suiteId: number): Promise<LeaderboardEntry[]>;

  // Health
  ping(): Promise<boolean>;
}

// --- MongoDB Trace Repository Inputs & Interface ---

export interface AppendTraceInput {
  runId: number;
  workspaceId: number;
  modelName: string;
  step: number;
  status: TraceStatus;
  prompt: string;
  response?: string;
  tokensUsed: number;
  latencyMs?: number;
  toolCalls: ToolCall[];
  metadata?: Record<string, unknown>;
}

export interface AppendRawLogInput {
  runId: number;
  level: RawLogLevel;
  stream: RawLogStream;
  message: string;
}

export interface TraceRepository {
  // Traces
  appendTrace(input: AppendTraceInput): Promise<Trace>;
  listTracesByRunId(runId: number): Promise<Trace[]>;
  countTracesByRunId(runId: number): Promise<number>;

  // Raw Logs (TTL-enabled)
  appendRawLog(input: AppendRawLogInput): Promise<RawLog>;
  listRawLogsByRunId(runId: number): Promise<RawLog[]>;

  // Analytics ($unwind + $group + $facet)
  getToolFailureAnalytics(runId: number): Promise<ToolFailureMetric[]>;

  // Health
  ping(): Promise<boolean>;
}
