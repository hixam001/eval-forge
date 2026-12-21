export type UserRole = 'admin' | 'evaluator' | 'viewer';

export type BenchmarkSuiteCategory = 'coding' | 'reasoning' | 'rag' | 'tool_use';

export type EvalRunStatus = 'running' | 'completed' | 'failed';

export type IsoTimestamp = string;

export interface User {
  userId: number;
  username: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  createdAt: IsoTimestamp;
}

export type PublicUser = Omit<User, 'passwordHash'>;

export interface Workspace {
  workspaceId: number;
  name: string;
  ownerId: number;
  monthlyTokenBudget: number;
  tokensUsed: number;
  createdAt: IsoTimestamp;
}

export interface Model {
  modelId: number;
  name: string;
  provider: string;
  quantization: string;
  costPer1kTokens: number;
}

export interface BenchmarkSuite {
  suiteId: number;
  name: string;
  category: BenchmarkSuiteCategory;
  taskCount: number;
}

export interface EvalRun {
  runId: number;
  workspaceId: number;
  modelId: number;
  suiteId: number;
  initiatedBy: number;
  status: EvalRunStatus;
  finalScore: number | null;
  tokensConsumed: number;
  avgLatencyMs: number | null;
  createdAt: IsoTimestamp;
}

export interface BudgetAuditLog {
  auditId: number;
  workspaceId: number;
  runId: number;
  oldTokensUsed: number;
  newTokensUsed: number;
  changedAt: IsoTimestamp;
}

export interface LeaderboardEntry {
  modelName: string;
  avgScore: number;
  runs: number;
}

export interface SqlActorContext {
  userId?: number;
  role: UserRole;
}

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
  listPublicUsers(): Promise<PublicUser[]>;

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

  // Role-scoped view for RBAC enforcement (admin | evaluator | viewer)
  withRole(role: UserRole): SqlRepository;

  // Health
  ping(): Promise<boolean>;
}
