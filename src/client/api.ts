import { API_V1_BASE_PATH } from '../shared/api.js';
import type {
  ApiErrorResponse,
  AppendTraceRequest,
  AppendTraceResponse,
  CreateWorkspaceRequest,
  FinalizeRunRequest,
  FinalizeRunResponse,
  LeaderboardResponse,
  StartEvalRunRequest,
  StartEvalRunResponse,
  ToolFailuresResponse,
} from '../shared/api.js';
import type {
  BenchmarkSuite,
  BenchmarkSuiteCategory,
  EvalRun,
  EvalRunStatus,
  Model,
  PublicUser,
} from '../shared/domain.js';
import type { Trace } from '../shared/traces.js';

export const AUTH_TOKEN_STORAGE_KEY = 'evalforge.auth.token';

export interface TokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear?: () => void;
}

export function createMemoryTokenStorage(): TokenStorage & { clear(): void } {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

const fallbackTokenStorage = createMemoryTokenStorage();

export function getDefaultTokenStorage(): TokenStorage {
  try {
    const candidate = (globalThis as { localStorage?: TokenStorage }).localStorage;
    if (
      candidate &&
      typeof candidate.getItem === 'function' &&
      typeof candidate.setItem === 'function' &&
      typeof candidate.removeItem === 'function'
    ) {
      return candidate;
    }
  } catch {
    // Restricted or opaque origin contexts may throw on localStorage access.
  }
  return fallbackTokenStorage;
}

export interface RegisterInput {
  username: string;
  email: string;
  password: string;
}

export interface LoginInput {
  username: string;
  password: string;
}

export interface AuthSessionResponse {
  token: string;
  tokenType: 'Bearer';
  expiresIn: number;
  user: PublicUser;
}

export interface CurrentUserResponse {
  user: PublicUser;
}

export interface WorkspaceRunSummary {
  runId: number;
  workspaceId?: number;
  modelId?: number;
  modelName?: string;
  suiteId?: number;
  suiteName?: string;
  status: EvalRunStatus;
  finalScore?: number | null;
  tokensConsumed?: number;
  avgLatencyMs?: number | null;
  createdAt?: string;
}

export interface WorkspaceSummary {
  workspaceId: number;
  name: string;
  ownerId: number;
  monthlyTokenBudget: number;
  tokensUsed: number;
  createdAt?: string;
  recentRuns?: WorkspaceRunSummary[];
  runs?: WorkspaceRunSummary[];
}

export interface UpdateWorkspaceInput {
  name?: string;
  monthlyTokenBudget?: number;
}

export interface ModelInput {
  name: string;
  provider: string;
  quantization: string;
  costPer1kTokens: number;
}

export type UpdateModelInput = Partial<ModelInput>;

export interface SuiteInput {
  name: string;
  category: BenchmarkSuiteCategory;
  taskCount: number;
}

export type UpdateSuiteInput = Partial<SuiteInput>;

export interface RunTracesResponse {
  runId: number;
  traces: Trace[];
}

export interface WorkspaceRunsResponse {
  workspaceId: number;
  runs: EvalRun[];
}

export interface LatencyBucket {
  /** Lower bound (ms) of the $bucket, or the overflow label such as "2500+". */
  bucket: number | string;
  count: number;
}

export interface ToolFailureAnalyticsResponse extends ToolFailuresResponse {
  latencyBuckets?: LatencyBucket[];
}

export interface BudgetExceededDetails {
  workspaceId?: number;
  tokensUsed?: number;
  requestedTokens?: number;
  monthlyTokenBudget?: number;
}

/** Extracts the SQL budget trigger payload from a 422 error, if present. */
export function getBudgetExceededDetails(err: unknown): BudgetExceededDetails | null {
  if (!(err instanceof ApiClientError) || err.status !== 422) {
    return null;
  }
  const details = err.details;
  if (typeof details !== 'object' || details === null) {
    return {};
  }
  const raw = details as Record<string, unknown>;
  const pick = (key: string): number | undefined =>
    typeof raw[key] === 'number' ? (raw[key] as number) : undefined;
  const result: BudgetExceededDetails = {};
  const workspaceId = pick('workspaceId');
  const tokensUsed = pick('tokensUsed');
  const requestedTokens = pick('requestedTokens');
  const monthlyTokenBudget = pick('monthlyTokenBudget');
  if (workspaceId !== undefined) result.workspaceId = workspaceId;
  if (tokensUsed !== undefined) result.tokensUsed = tokensUsed;
  if (requestedTokens !== undefined) result.requestedTokens = requestedTokens;
  if (monthlyTokenBudget !== undefined) result.monthlyTokenBudget = monthlyTokenBudget;
  return result;
}

export function computeRemainingBudget(
  workspace: Pick<WorkspaceSummary, 'monthlyTokenBudget' | 'tokensUsed'>,
): number {
  return Math.max(0, workspace.monthlyTokenBudget - workspace.tokensUsed);
}

export function getWorkspaceRecentRuns(workspace: WorkspaceSummary): WorkspaceRunSummary[] {
  return workspace.recentRuns ?? workspace.runs ?? [];
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function isApiErrorPayload(value: unknown): value is ApiErrorResponse {
  if (typeof value !== 'object' || value === null || !('error' in value)) {
    return false;
  }
  const err = (value as { error?: unknown }).error;
  return (
    typeof err === 'object' &&
    err !== null &&
    typeof (err as { code?: unknown }).code === 'string' &&
    typeof (err as { message?: unknown }).message === 'string'
  );
}

function formatErrorMessage(payload: ApiErrorResponse): string {
  const details = payload.error.details;
  if (
    typeof details === 'object' &&
    details !== null &&
    Array.isArray((details as { issues?: unknown }).issues)
  ) {
    const issues = (details as { issues: Array<{ path?: unknown; message?: unknown }> }).issues;
    const summary = issues
      .map((issue) => {
        const path = typeof issue.path === 'string' && issue.path.length > 0 ? `${issue.path}: ` : '';
        const msg = typeof issue.message === 'string' ? issue.message : '';
        return `${path}${msg}`.trim();
      })
      .filter((text) => text.length > 0)
      .join('; ');
    if (summary.length > 0) {
      return `${payload.error.message} (${summary})`;
    }
  }
  return payload.error.message;
}

export interface EvalForgeApiClientOptions {
  basePath?: string;
  fetchImpl?: typeof fetch;
  getToken?: () => string | null;
  onUnauthorized?: () => void;
}

export class EvalForgeApiClient {
  private readonly basePath: string;
  private readonly fetchImpl?: typeof fetch;
  private getTokenFn: () => string | null;
  private onUnauthorizedFn?: () => void;

  constructor(options: EvalForgeApiClientOptions = {}) {
    this.basePath = options.basePath ?? API_V1_BASE_PATH;
    this.fetchImpl = options.fetchImpl;
    this.getTokenFn =
      options.getToken ??
      (() => getDefaultTokenStorage()?.getItem(AUTH_TOKEN_STORAGE_KEY) ?? null);
    this.onUnauthorizedFn = options.onUnauthorized;
  }

  public setTokenGetter(getter: () => string | null): void {
    this.getTokenFn = getter;
  }

  public setUnauthorizedHandler(handler: (() => void) | undefined): void {
    this.onUnauthorizedFn = handler;
  }

  private async request<T>(
    path: string,
    init: Omit<RequestInit, 'body'> & { body?: unknown; skipAuth?: boolean } = {},
  ): Promise<T> {
    const { body, skipAuth = false, headers: initHeaders, ...rest } = init;
    const headers = new Headers(initHeaders);
    headers.set('Accept', 'application/json');

    if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }

    if (!skipAuth) {
      const token = this.getTokenFn();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }

    const fetchFn = this.fetchImpl ?? globalThis.fetch;
    const response = await fetchFn(`${this.basePath}${path}`, {
      ...rest,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    if (response.status === 204) {
      return undefined as T;
    }

    const rawText = await response.text();
    let parsed: unknown = undefined;
    if (rawText.length > 0) {
      try {
        parsed = JSON.parse(rawText) as unknown;
      } catch {
        parsed = undefined;
      }
    }

    if (!response.ok) {
      if (response.status === 401 && !skipAuth) {
        this.onUnauthorizedFn?.();
      }
      if (isApiErrorPayload(parsed)) {
        throw new ApiClientError(
          response.status,
          parsed.error.code,
          formatErrorMessage(parsed),
          parsed.error.details,
        );
      }
      throw new ApiClientError(
        response.status,
        'HTTP_ERROR',
        `Request failed with status ${response.status}`,
      );
    }

    return parsed as T;
  }

  // --- Auth ---

  public async register(input: RegisterInput): Promise<AuthSessionResponse> {
    return this.request<AuthSessionResponse>('/auth/register', {
      method: 'POST',
      body: input,
      skipAuth: true,
    });
  }

  public async login(input: LoginInput): Promise<AuthSessionResponse> {
    return this.request<AuthSessionResponse>('/auth/login', {
      method: 'POST',
      body: input,
      skipAuth: true,
    });
  }

  public async getCurrentUser(): Promise<CurrentUserResponse> {
    return this.request<CurrentUserResponse>('/auth/me', { method: 'GET' });
  }

  // --- Workspaces ---

  public async listWorkspaces(): Promise<{ workspaces: WorkspaceSummary[] }> {
    return this.request<{ workspaces: WorkspaceSummary[] }>('/workspaces', { method: 'GET' });
  }

  public async getWorkspace(workspaceId: number): Promise<WorkspaceSummary> {
    return this.request<WorkspaceSummary>(`/workspaces/${workspaceId}`, { method: 'GET' });
  }

  public async createWorkspace(input: CreateWorkspaceRequest): Promise<WorkspaceSummary> {
    return this.request<WorkspaceSummary>('/workspaces', {
      method: 'POST',
      body: input,
    });
  }

  public async updateWorkspace(
    workspaceId: number,
    patch: UpdateWorkspaceInput,
  ): Promise<WorkspaceSummary> {
    return this.request<WorkspaceSummary>(`/workspaces/${workspaceId}`, {
      method: 'PATCH',
      body: patch,
    });
  }

  // --- Model Registry ---

  public async listModels(): Promise<{ models: Model[] }> {
    return this.request<{ models: Model[] }>('/models', { method: 'GET' });
  }

  public async getModel(modelId: number): Promise<Model> {
    return this.request<Model>(`/models/${modelId}`, { method: 'GET' });
  }

  public async createModel(input: ModelInput): Promise<Model> {
    return this.request<Model>('/models', {
      method: 'POST',
      body: input,
    });
  }

  public async updateModel(modelId: number, patch: UpdateModelInput): Promise<Model> {
    return this.request<Model>(`/models/${modelId}`, {
      method: 'PATCH',
      body: patch,
    });
  }

  public async deleteModel(modelId: number): Promise<void> {
    return this.request<void>(`/models/${modelId}`, {
      method: 'DELETE',
    });
  }

  // --- Benchmark Suites ---

  public async listSuites(): Promise<{ suites: BenchmarkSuite[] }> {
    return this.request<{ suites: BenchmarkSuite[] }>('/suites', { method: 'GET' });
  }

  public async getSuite(suiteId: number): Promise<BenchmarkSuite> {
    return this.request<BenchmarkSuite>(`/suites/${suiteId}`, { method: 'GET' });
  }

  public async createSuite(input: SuiteInput): Promise<BenchmarkSuite> {
    return this.request<BenchmarkSuite>('/suites', {
      method: 'POST',
      body: input,
    });
  }

  public async updateSuite(suiteId: number, patch: UpdateSuiteInput): Promise<BenchmarkSuite> {
    return this.request<BenchmarkSuite>(`/suites/${suiteId}`, {
      method: 'PATCH',
      body: patch,
    });
  }

  public async deleteSuite(suiteId: number): Promise<void> {
    return this.request<void>(`/suites/${suiteId}`, {
      method: 'DELETE',
    });
  }

  // --- Runs, Traces, Leaderboards & Analytics ---

  public async startEvalRun(
    workspaceId: number,
    input: StartEvalRunRequest,
  ): Promise<StartEvalRunResponse> {
    return this.request<StartEvalRunResponse>(`/workspaces/${workspaceId}/runs`, {
      method: 'POST',
      body: input,
    });
  }

  public async appendTrace(
    runId: number,
    input: AppendTraceRequest,
  ): Promise<AppendTraceResponse> {
    return this.request<AppendTraceResponse>(`/runs/${runId}/traces`, {
      method: 'POST',
      body: input,
    });
  }

  public async finalizeRun(
    runId: number,
    input: FinalizeRunRequest,
  ): Promise<FinalizeRunResponse> {
    return this.request<FinalizeRunResponse>(`/runs/${runId}/finalize`, {
      method: 'POST',
      body: input,
    });
  }

  public async getLeaderboard(suiteId: number): Promise<LeaderboardResponse> {
    const params = new URLSearchParams({ suiteId: String(suiteId) });
    return this.request<LeaderboardResponse>(`/leaderboards?${params.toString()}`, {
      method: 'GET',
    });
  }

  public async getRun(runId: number): Promise<EvalRun> {
    return this.request<EvalRun>(`/runs/${runId}`, { method: 'GET' });
  }

  public async listRunTraces(runId: number): Promise<RunTracesResponse> {
    return this.request<RunTracesResponse>(`/runs/${runId}/traces`, { method: 'GET' });
  }

  public async listWorkspaceRuns(workspaceId: number): Promise<WorkspaceRunsResponse> {
    return this.request<WorkspaceRunsResponse>(`/workspaces/${workspaceId}/runs`, {
      method: 'GET',
    });
  }

  public async getToolFailures(runId: number): Promise<ToolFailureAnalyticsResponse> {
    const params = new URLSearchParams({ runId: String(runId) });
    return this.request<ToolFailureAnalyticsResponse>(
      `/analytics/tool-failures?${params.toString()}`,
      { method: 'GET' },
    );
  }
}
