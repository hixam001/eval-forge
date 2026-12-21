// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/client/App.js';
import {
  AUTH_TOKEN_STORAGE_KEY,
  createMemoryTokenStorage,
} from '../../src/client/api.js';
import type { LatencyBucket, WorkspaceSummary } from '../../src/client/api.js';
import type { LeaderboardEntry, ToolFailureMetric } from '../../src/shared/api.js';
import type {
  BenchmarkSuite,
  EvalRun,
  Model,
  PublicUser,
} from '../../src/shared/domain.js';
import type { Trace } from '../../src/shared/traces.js';

const testLocalStorage = createMemoryTokenStorage();
Object.defineProperty(globalThis, 'localStorage', {
  value: testLocalStorage,
  configurable: true,
  writable: true,
});

interface MockCall {
  method: string;
  path: string;
  search: string;
  body: unknown;
}

function jsonResponse(status: number, payload?: unknown): Response {
  return new Response(JSON.stringify(payload ?? {}), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const EVALUATOR: PublicUser = {
  userId: 2,
  username: 'eval-user',
  email: 'eval@evalforge.test',
  role: 'evaluator',
  createdAt: '2026-12-20T10:05:00Z',
};

const WORKSPACE: WorkspaceSummary = {
  workspaceId: 1,
  name: 'Local LLM Arena',
  ownerId: 2,
  monthlyTokenBudget: 50000,
  tokensUsed: 45000,
};

const MODELS: Model[] = [
  { modelId: 1, name: 'qwen2.5-7b-q4', provider: 'ollama', quantization: 'Q4_K_M', costPer1kTokens: 0 },
  { modelId: 2, name: 'llama3.1-8b', provider: 'ollama', quantization: 'Q8_0', costPer1kTokens: 0 },
];

const SUITES: BenchmarkSuite[] = [
  { suiteId: 1, name: 'HumanEval-lite', category: 'coding', taskCount: 40 },
  { suiteId: 2, name: 'AgentToolBench', category: 'tool_use', taskCount: 25 },
];

function makeRun(overrides: Partial<EvalRun> = {}): EvalRun {
  return {
    runId: 42,
    workspaceId: 1,
    modelId: 1,
    suiteId: 1,
    initiatedBy: 2,
    status: 'running',
    finalScore: null,
    tokensConsumed: 0,
    avgLatencyMs: null,
    createdAt: '2026-12-21T09:00:00Z',
    ...overrides,
  };
}

const POPULATED_TRACES: Trace[] = [
  {
    traceId: 't-2',
    runId: 42,
    workspaceId: 1,
    modelName: 'qwen2.5-7b-q4',
    step: 2,
    status: 'failed',
    prompt: 'Run the unit tests',
    response: 'Tests timed out',
    tokensUsed: 300,
    latencyMs: 2900,
    toolCalls: [
      { name: 'run_tests', args: {}, status: 'timeout', latencyMs: 2800, outputPreview: 'timeout after 2.8s' },
    ],
    createdAt: '2026-12-21T09:02:00Z',
  },
  {
    traceId: 't-1',
    runId: 42,
    workspaceId: 1,
    modelName: 'qwen2.5-7b-q4',
    step: 1,
    status: 'completed',
    prompt: 'Read the repository files',
    response: 'Found 3 files',
    tokensUsed: 120,
    latencyMs: 480,
    toolCalls: [
      { name: 'read_file', args: { path: 'a.py' }, status: 'ok', latencyMs: 85 },
      { name: 'search_code', args: {}, status: 'error', latencyMs: 310 },
    ],
    createdAt: '2026-12-21T09:01:00Z',
  },
];

interface HarnessOptions {
  run?: EvalRun;
  traces?: Trace[];
  tracesUnavailable?: boolean;
  leaderboards?: Record<number, LeaderboardEntry[]>;
  tools?: ToolFailureMetric[];
  latencyBuckets?: LatencyBucket[];
}

function createHarness(options: HarnessOptions = {}) {
  let run = options.run ?? makeRun();
  let traces = [...(options.traces ?? [])];
  const calls: MockCall[] = [];

  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost');
      const path = url.pathname;
      const method = (init?.method ?? 'GET').toUpperCase();
      const body =
        typeof init?.body === 'string' && init.body.length > 0
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      calls.push({ method, path, search: url.search, body });

      const auth = new Headers(init?.headers).get('Authorization');
      if (auth !== 'Bearer token-evaluator') {
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid token' } });
      }

      if (method === 'GET' && path === '/api/v1/auth/me') {
        return jsonResponse(200, { user: EVALUATOR });
      }
      if (method === 'GET' && path === '/api/v1/workspaces') {
        return jsonResponse(200, { workspaces: [WORKSPACE] });
      }
      if (method === 'GET' && path === '/api/v1/models') {
        return jsonResponse(200, { models: MODELS });
      }
      if (method === 'GET' && path === '/api/v1/suites') {
        return jsonResponse(200, { suites: SUITES });
      }

      if (method === 'POST' && path === '/api/v1/workspaces/1/runs') {
        const req = body as { modelId: number; suiteId: number; estimatedTokens: number };
        if (WORKSPACE.tokensUsed + req.estimatedTokens > WORKSPACE.monthlyTokenBudget) {
          return jsonResponse(422, {
            error: {
              code: 'BUDGET_EXCEEDED',
              message: `BUDGET_EXCEEDED: workspace 1 tokens_used (45000) + requested_tokens (${req.estimatedTokens}) exceeds monthly_token_budget (50000)`,
              details: {
                workspaceId: 1,
                tokensUsed: WORKSPACE.tokensUsed,
                requestedTokens: req.estimatedTokens,
                monthlyTokenBudget: WORKSPACE.monthlyTokenBudget,
              },
            },
          });
        }
        run = makeRun({ modelId: req.modelId, suiteId: req.suiteId });
        return jsonResponse(201, {
          runId: run.runId,
          workspaceId: 1,
          modelId: req.modelId,
          suiteId: req.suiteId,
          status: 'running',
          createdAt: run.createdAt,
        });
      }

      if (method === 'GET' && path === `/api/v1/runs/${run.runId}`) {
        return jsonResponse(200, run);
      }

      if (path === `/api/v1/runs/${run.runId}/traces`) {
        if (options.tracesUnavailable) {
          return jsonResponse(503, {
            error: {
              code: 'SERVICE_UNAVAILABLE',
              message: 'MongoDB trace service is temporarily unavailable',
            },
          });
        }
        if (method === 'GET') {
          return jsonResponse(200, { runId: run.runId, traces });
        }
        if (method === 'POST') {
          if (run.status !== 'running') {
            return jsonResponse(409, {
              error: { code: 'CONFLICT', message: `Eval run ${run.runId} is already ${run.status}` },
            });
          }
          const req = body as Omit<Trace, 'runId' | 'workspaceId' | 'modelName' | 'createdAt'>;
          const trace: Trace = {
            ...req,
            traceId: `t-${req.step}`,
            runId: run.runId,
            workspaceId: run.workspaceId,
            modelName: 'qwen2.5-7b-q4',
            createdAt: '2026-12-21T09:05:00Z',
          };
          traces = [...traces, trace];
          return jsonResponse(201, {
            traceId: trace.traceId,
            runId: run.runId,
            step: trace.step,
            status: trace.status,
          });
        }
      }

      if (method === 'POST' && path === `/api/v1/runs/${run.runId}/finalize`) {
        const req = body as { finalScore: number; actualTokensUsed: number; avgLatencyMs: number };
        run = {
          ...run,
          status: 'completed',
          finalScore: req.finalScore,
          tokensConsumed: req.actualTokensUsed,
          avgLatencyMs: req.avgLatencyMs,
        };
        return jsonResponse(200, {
          runId: run.runId,
          status: 'completed',
          finalScore: req.finalScore,
          remainingBudget: 4200,
        });
      }

      if (method === 'GET' && path === '/api/v1/leaderboards') {
        const suiteId = Number(url.searchParams.get('suiteId'));
        return jsonResponse(200, {
          suiteId,
          rankings: options.leaderboards?.[suiteId] ?? [],
        });
      }

      if (method === 'GET' && path === '/api/v1/analytics/tool-failures') {
        const runId = Number(url.searchParams.get('runId'));
        return jsonResponse(200, {
          runId,
          tools: options.tools ?? [],
          latencyBuckets: options.latencyBuckets ?? [],
        });
      }

      return jsonResponse(404, {
        error: { code: 'NOT_FOUND', message: `Unhandled mock route: ${method} ${path}` },
      });
    },
  );

  vi.stubGlobal('fetch', fetchMock);
  return { calls, getRun: () => run };
}

function renderAt(path: string) {
  window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'token-evaluator');
  return render(<App initialEntries={[path]} />);
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('/runs/new run launcher', () => {
  it('launches a run with selected workspace, model, suite, and estimated tokens then opens the trace viewer', async () => {
    const user = userEvent.setup();
    const { calls } = createHarness();
    renderAt('/runs/new');

    const modelSelect = await screen.findByLabelText('Model');
    await waitFor(() => {
      expect(within(modelSelect).getAllByRole('option')).toHaveLength(2);
    });
    expect(screen.getByLabelText('Workspace')).toHaveValue('1');
    expect(screen.getByTestId('workspace-remaining-budget')).toHaveTextContent('5,000');

    await user.selectOptions(modelSelect, '2');
    await user.selectOptions(screen.getByLabelText('Benchmark Suite'), '2');
    await user.type(screen.getByLabelText('Estimated Tokens'), '4000');
    await user.click(screen.getByRole('button', { name: 'Launch Run' }));

    expect(await screen.findByRole('heading', { name: 'Run #42 Trace Viewer' })).toBeInTheDocument();
    const launch = calls.find((c) => c.method === 'POST' && c.path === '/api/v1/workspaces/1/runs');
    expect(launch?.body).toEqual({ modelId: 2, suiteId: 2, estimatedTokens: 4000 });
    expect(await screen.findByTestId('run-status')).toHaveTextContent('running');
  });

  it('surfaces a 422 remaining-budget alert when the SQL budget trigger rejects the run', async () => {
    const user = userEvent.setup();
    createHarness();
    renderAt('/runs/new');

    const tokens = await screen.findByLabelText('Estimated Tokens');
    await waitFor(() => {
      expect(screen.getByLabelText('Workspace')).toHaveValue('1');
    });
    await user.type(tokens, '9000');
    await user.click(screen.getByRole('button', { name: 'Launch Run' }));

    const alert = await screen.findByTestId('budget-exceeded-alert');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(/Budget exceeded \(422\)/);
    expect(alert).toHaveTextContent('Remaining budget: 5,000 tokens');
    expect(alert).toHaveTextContent('requested: 9,000 tokens');
    expect(screen.getByRole('heading', { name: 'Launch Evaluation Run' })).toBeInTheDocument();
  });
});

describe('/runs/:id trace viewer', () => {
  it('shows an actionable empty state, appends a trace, finalizes, then disables trace submission', async () => {
    const user = userEvent.setup();
    const { calls, getRun } = createHarness({ traces: [] });
    renderAt('/runs/42');

    const empty = await screen.findByTestId('trace-empty-state');
    expect(empty).toHaveTextContent(/No trace steps have been logged/);
    expect(empty).toHaveTextContent(/Append the first step/);

    await user.type(screen.getByLabelText('Prompt'), 'Plan the solution');
    await user.clear(screen.getByLabelText('Tokens Used'));
    await user.type(screen.getByLabelText('Tokens Used'), '150');
    await user.type(screen.getByLabelText('Tool Call Name (optional)'), 'web_search');
    await user.selectOptions(screen.getByLabelText('Tool Call Status'), 'error');
    await user.clear(screen.getByLabelText('Tool Call Latency (ms)'));
    await user.type(screen.getByLabelText('Tool Call Latency (ms)'), '640');
    await user.click(screen.getByRole('button', { name: 'Append Trace' }));

    const step1 = await screen.findByTestId('trace-step-1');
    expect(step1).toHaveTextContent('Plan the solution');
    expect(within(step1).getByTestId('tool-call-1-0')).toHaveTextContent('web_search');
    expect(within(step1).getByTestId('tool-call-1-0')).toHaveTextContent('error');
    expect(within(step1).getByTestId('tool-call-1-0')).toHaveTextContent('640');
    const appendCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v1/runs/42/traces');
    expect(appendCall?.body).toMatchObject({
      step: 1,
      prompt: 'Plan the solution',
      tokensUsed: 150,
      status: 'completed',
      toolCalls: [{ name: 'web_search', args: {}, status: 'error', latencyMs: 640 }],
    });

    await user.type(screen.getByLabelText('Final Score (0–1)'), '0.82');
    await user.type(screen.getByLabelText('Actual Tokens Used'), '800');
    await user.type(screen.getByLabelText('Average Latency (ms)'), '450');
    await user.click(screen.getByRole('button', { name: 'Finalize Run' }));

    expect(await screen.findByTestId('finalize-success')).toHaveTextContent(
      'Remaining workspace budget: 4,200 tokens',
    );
    expect(getRun().status).toBe('completed');
    expect(screen.getByTestId('run-status')).toHaveTextContent('completed');
    expect(screen.getByTestId('trace-submission-closed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Append Trace' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Finalize Run' })).not.toBeInTheDocument();
    const finalizeCall = calls.find((c) => c.path === '/api/v1/runs/42/finalize');
    expect(finalizeCall?.body).toEqual({ finalScore: 0.82, actualTokensUsed: 800, avgLatencyMs: 450 });
  });

  it('renders populated traces in step order with nested tool_calls status and latency', async () => {
    createHarness({ traces: POPULATED_TRACES });
    renderAt('/runs/42');

    const step1 = await screen.findByTestId('trace-step-1');
    const step2 = screen.getByTestId('trace-step-2');
    expect(step1.compareDocumentPosition(step2) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('trace-empty-state')).not.toBeInTheDocument();

    expect(within(step1).getByTestId('tool-call-1-0')).toHaveTextContent(/read_file\s*ok\s*85/);
    expect(within(step1).getByTestId('tool-call-1-1')).toHaveTextContent(/search_code\s*error\s*310/);
    expect(within(step2).getByTestId('tool-call-2-0')).toHaveTextContent(/run_tests\s*timeout\s*2800/);
    expect(step2).toHaveTextContent('Latency: 2900 ms');
  });

  it('keeps trace submission disabled for completed runs', async () => {
    createHarness({
      run: makeRun({ status: 'completed', finalScore: 0.9, tokensConsumed: 500, avgLatencyMs: 200 }),
      traces: POPULATED_TRACES,
    });
    renderAt('/runs/42');

    expect(await screen.findByTestId('trace-submission-closed')).toHaveTextContent('completed');
    expect(screen.getByRole('button', { name: 'Append Trace' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Finalize Run' })).not.toBeInTheDocument();
  });

  it('surfaces a 503 alert when MongoDB is unavailable', async () => {
    createHarness({ tracesUnavailable: true });
    renderAt('/runs/42');

    const alert = await screen.findByTestId('trace-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(/MongoDB trace service unavailable \(503\)/);
    expect(screen.getByTestId('run-status')).toHaveTextContent('running');
    expect(screen.queryByTestId('trace-empty-state')).not.toBeInTheDocument();
  });
});

describe('/leaderboards', () => {
  it('filters by benchmark suite and renders ranked models', async () => {
    const user = userEvent.setup();
    const { calls } = createHarness({
      leaderboards: {
        1: [
          { modelName: 'llama3.1-8b', avgScore: 0.71, runs: 3 },
          { modelName: 'qwen2.5-7b-q4', avgScore: 0.87, runs: 5 },
        ],
        2: [{ modelName: 'mistral-7b', avgScore: 0.64, runs: 2 }],
      },
    });
    renderAt('/leaderboards');

    const row1 = await screen.findByTestId('leaderboard-row-1');
    expect(row1).toHaveTextContent(/1\s*qwen2.5-7b-q4\s*0.870\s*5/);
    expect(screen.getByTestId('leaderboard-row-2')).toHaveTextContent(/2\s*llama3.1-8b\s*0.710\s*3/);

    await user.selectOptions(screen.getByLabelText('Benchmark Suite'), '2');
    await waitFor(() => {
      expect(screen.getByTestId('leaderboard-row-1')).toHaveTextContent('mistral-7b');
    });
    expect(screen.queryByTestId('leaderboard-row-2')).not.toBeInTheDocument();
    expect(
      calls.filter((c) => c.path === '/api/v1/leaderboards').map((c) => c.search),
    ).toEqual(['?suiteId=1', '?suiteId=2']);
  });
});

describe('/analytics', () => {
  it('filters by run and renders per-tool failure metrics and latency buckets', async () => {
    const user = userEvent.setup();
    const { calls } = createHarness({
      tools: [
        { name: 'run_tests', calls: 10, failures: 4, avgLatencyMs: 1234.6 },
        { name: 'read_file', calls: 20, failures: 1, avgLatencyMs: 80 },
      ],
      latencyBuckets: [
        { bucket: 0, count: 18 },
        { bucket: 1000, count: 8 },
        { bucket: '2500+', count: 4 },
      ],
    });
    renderAt('/analytics');

    expect(await screen.findByTestId('analytics-prompt')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Run ID'), '42');
    await user.click(screen.getByRole('button', { name: 'Load Analytics' }));

    const runTests = await screen.findByTestId('tool-metric-run_tests');
    expect(runTests).toHaveTextContent(/run_tests\s*10\s*4\s*40.0%\s*1235/);
    expect(screen.getByTestId('tool-metric-read_file')).toHaveTextContent(/read_file\s*20\s*1\s*5.0%\s*80/);
    expect(screen.getByText('30 calls · 5 failures')).toBeInTheDocument();

    expect(screen.getByTestId('latency-bucket-0')).toHaveTextContent(/0–100 ms\s*18/);
    expect(screen.getByTestId('latency-bucket-1000')).toHaveTextContent(/1000–2500 ms\s*8/);
    expect(screen.getByTestId('latency-bucket-2500+')).toHaveTextContent(/2500\+ ms\s*4/);

    const analyticsCall = calls.find((c) => c.path === '/api/v1/analytics/tool-failures');
    expect(analyticsCall?.search).toBe('?runId=42');
  });
});
