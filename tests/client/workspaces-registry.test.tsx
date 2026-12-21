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
import type { WorkspaceSummary } from '../../src/client/api.js';
import type {
  BenchmarkSuite,
  Model,
  PublicUser,
} from '../../src/shared/domain.js';

const testLocalStorage = createMemoryTokenStorage();
Object.defineProperty(globalThis, 'localStorage', {
  value: testLocalStorage,
  configurable: true,
  writable: true,
});

interface MockRouteCall {
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

function jsonResponse(status: number, payload?: unknown): Response {
  if (status === 204) {
    return new Response(null, { status: 204 });
  }
  return new Response(JSON.stringify(payload ?? {}), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const ADMIN_USER: PublicUser = {
  userId: 1,
  username: 'admin-dev',
  email: 'admin@evalforge.test',
  role: 'admin',
  createdAt: '2026-12-20T10:00:00Z',
};

const EVALUATOR_USER: PublicUser = {
  userId: 2,
  username: 'eval-user',
  email: 'eval@evalforge.test',
  role: 'evaluator',
  createdAt: '2026-12-20T10:05:00Z',
};

const VIEWER_USER: PublicUser = {
  userId: 3,
  username: 'course-viewer',
  email: 'viewer@evalforge.test',
  role: 'viewer',
  createdAt: '2026-12-20T10:10:00Z',
};

function createMockApiHarness(options?: {
  activeTokenUser?: Record<string, PublicUser>;
  workspaces?: WorkspaceSummary[];
  models?: Model[];
  suites?: BenchmarkSuite[];
}) {
  const tokenUsers: Record<string, PublicUser> = {
    'token-admin': ADMIN_USER,
    'token-evaluator': EVALUATOR_USER,
    'token-viewer': VIEWER_USER,
    ...(options?.activeTokenUser ?? {}),
  };

  let workspaces: WorkspaceSummary[] = [
    ...(options?.workspaces ?? [
      {
        workspaceId: 1,
        name: 'Local LLM Arena',
        ownerId: 1,
        monthlyTokenBudget: 500000,
        tokensUsed: 11400,
        recentRuns: [
          {
            runId: 101,
            workspaceId: 1,
            modelName: 'qwen2.5-7b-q4',
            suiteName: 'HumanEval-lite',
            status: 'completed',
            finalScore: 0.87,
            tokensConsumed: 11400,
          },
        ],
      },
    ]),
  ];

  let models: Model[] = [
    ...(options?.models ?? [
      {
        modelId: 1,
        name: 'qwen2.5-7b-q4',
        provider: 'ollama',
        quantization: 'Q4_K_M',
        costPer1kTokens: 0,
      },
    ]),
  ];

  let suites: BenchmarkSuite[] = [
    ...(options?.suites ?? [
      {
        suiteId: 1,
        name: 'HumanEval-lite',
        category: 'coding',
        taskCount: 40,
      },
    ]),
  ];

  const calls: MockRouteCall[] = [];

  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      const url = new URL(rawUrl, 'http://localhost');
      const path = url.pathname;
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = new Headers(init?.headers);
      const body =
        typeof init?.body === 'string' && init.body.length > 0
          ? (JSON.parse(init.body) as unknown)
          : undefined;

      calls.push({ method, path, headers, body });

      // Auth endpoints
      if (method === 'POST' && path === '/api/v1/auth/login') {
        const loginBody = body as { username: string; password: string };
        if (
          loginBody.username === 'admin-dev' &&
          loginBody.password === 'correct-password'
        ) {
          return jsonResponse(200, {
            token: 'token-admin',
            tokenType: 'Bearer',
            expiresIn: 3600,
            user: ADMIN_USER,
          });
        }
        return jsonResponse(401, {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid username or password',
          },
        });
      }

      if (method === 'POST' && path === '/api/v1/auth/register') {
        const regBody = body as {
          username: string;
          email: string;
          password: string;
        };
        const registered: PublicUser = {
          userId: 99,
          username: regBody.username,
          email: regBody.email,
          role: 'evaluator',
          createdAt: '2026-12-21T08:00:00Z',
        };
        tokenUsers['token-registered'] = registered;
        return jsonResponse(201, {
          token: 'token-registered',
          tokenType: 'Bearer',
          expiresIn: 3600,
          user: registered,
        });
      }

      // Require bearer token for protected routes
      const authHeader = headers.get('Authorization') ?? '';
      const tokenMatch = /^Bearer (.+)$/.exec(authHeader);
      const currentUser = tokenMatch?.[1] ? tokenUsers[tokenMatch[1]] : undefined;
      if (!currentUser) {
        return jsonResponse(401, {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid or expired token',
          },
        });
      }

      if (method === 'GET' && path === '/api/v1/auth/me') {
        return jsonResponse(200, { user: currentUser });
      }

      // Workspaces
      if (method === 'GET' && path === '/api/v1/workspaces') {
        return jsonResponse(200, { workspaces });
      }

      if (method === 'POST' && path === '/api/v1/workspaces') {
        if (currentUser.role === 'viewer') {
          return jsonResponse(403, {
            error: { code: 'FORBIDDEN', message: 'Viewer role is read-only' },
          });
        }
        const wsInput = body as { name: string; monthlyTokenBudget: number };
        const created: WorkspaceSummary = {
          workspaceId: workspaces.length + 1,
          name: wsInput.name,
          ownerId: currentUser.userId,
          monthlyTokenBudget: wsInput.monthlyTokenBudget,
          tokensUsed: 0,
        };
        workspaces = [...workspaces, created];
        return jsonResponse(201, created);
      }

      const wsDetailMatch = /^\/api\/v1\/workspaces\/(\d+)$/.exec(path);
      if (wsDetailMatch) {
        const wsId = Number(wsDetailMatch[1]);
        const found = workspaces.find((w) => w.workspaceId === wsId);
        if (!found) {
          return jsonResponse(404, {
            error: { code: 'NOT_FOUND', message: 'Workspace not found' },
          });
        }
        if (method === 'GET') {
          return jsonResponse(200, found);
        }
        if (method === 'PATCH') {
          const patch = body as {
            name?: string;
            monthlyTokenBudget?: number;
          };
          const updated: WorkspaceSummary = {
            ...found,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.monthlyTokenBudget !== undefined
              ? { monthlyTokenBudget: patch.monthlyTokenBudget }
              : {}),
          };
          workspaces = workspaces.map((w) =>
            w.workspaceId === wsId ? updated : w,
          );
          return jsonResponse(200, updated);
        }
      }

      // Models
      if (method === 'GET' && path === '/api/v1/models') {
        return jsonResponse(200, { models });
      }

      if (method === 'POST' && path === '/api/v1/models') {
        if (currentUser.role !== 'admin') {
          return jsonResponse(403, {
            error: { code: 'FORBIDDEN', message: 'Insufficient permissions' },
          });
        }
        const mInput = body as Omit<Model, 'modelId'>;
        const created: Model = {
          modelId: models.length + 1,
          ...mInput,
        };
        models = [...models, created];
        return jsonResponse(201, created);
      }

      const modelIdMatch = /^\/api\/v1\/models\/(\d+)$/.exec(path);
      if (modelIdMatch) {
        const modelId = Number(modelIdMatch[1]);
        const existing = models.find((m) => m.modelId === modelId);
        if (!existing) {
          return jsonResponse(404, {
            error: { code: 'NOT_FOUND', message: 'Model not found' },
          });
        }
        if (method === 'PATCH') {
          const patch = body as Partial<Omit<Model, 'modelId'>>;
          const updated: Model = { ...existing, ...patch };
          models = models.map((m) => (m.modelId === modelId ? updated : m));
          return jsonResponse(200, updated);
        }
        if (method === 'DELETE') {
          models = models.filter((m) => m.modelId !== modelId);
          return jsonResponse(204);
        }
      }

      // Benchmark Suites
      if (method === 'GET' && path === '/api/v1/suites') {
        return jsonResponse(200, { suites });
      }

      if (method === 'POST' && path === '/api/v1/suites') {
        if (currentUser.role !== 'admin') {
          return jsonResponse(403, {
            error: { code: 'FORBIDDEN', message: 'Insufficient permissions' },
          });
        }
        const sInput = body as Omit<BenchmarkSuite, 'suiteId'>;
        const created: BenchmarkSuite = {
          suiteId: suites.length + 1,
          ...sInput,
        };
        suites = [...suites, created];
        return jsonResponse(201, created);
      }

      const suiteIdMatch = /^\/api\/v1\/suites\/(\d+)$/.exec(path);
      if (suiteIdMatch) {
        const suiteId = Number(suiteIdMatch[1]);
        const existing = suites.find((s) => s.suiteId === suiteId);
        if (!existing) {
          return jsonResponse(404, {
            error: { code: 'NOT_FOUND', message: 'Benchmark suite not found' },
          });
        }
        if (method === 'PATCH') {
          const patch = body as Partial<Omit<BenchmarkSuite, 'suiteId'>>;
          const updated: BenchmarkSuite = { ...existing, ...patch };
          suites = suites.map((s) => (s.suiteId === suiteId ? updated : s));
          return jsonResponse(200, updated);
        }
        if (method === 'DELETE') {
          suites = suites.filter((s) => s.suiteId !== suiteId);
          return jsonResponse(204);
        }
      }

      return jsonResponse(404, {
        error: { code: 'NOT_FOUND', message: `Unhandled mock route: ${method} ${path}` },
      });
    },
  );

  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, calls };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('authentication redirects and primary navigation', () => {
  it('redirects unauthenticated visitors from protected routes to / Sign In', async () => {
    createMockApiHarness();
    render(<App initialEntries={['/workspaces']} />);

    expect(
      await screen.findByRole('tab', { name: 'Sign In' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Username or Email')).toBeInTheDocument();
    expect(
      screen.queryByRole('navigation', { name: 'Primary navigation' }),
    ).not.toBeInTheDocument();
  });

  it('signs in on /, redirects to /workspaces, and renders all documented navigation links', async () => {
    const user = userEvent.setup();
    const { calls } = createMockApiHarness();

    render(<App initialEntries={['/']} />);

    await user.type(screen.getByLabelText('Username or Email'), 'admin-dev');
    await user.type(screen.getByLabelText('Password'), 'correct-password');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));

    expect(
      await screen.findByRole('heading', { name: /Workspaces & Token Budgets/i }),
    ).toBeInTheDocument();
    expect(window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe(
      'token-admin',
    );

    const nav = screen.getByRole('navigation', { name: 'Primary navigation' });
    const hrefs = within(nav)
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'));
    expect(hrefs).toEqual([
      '/workspaces',
      '/models',
      '/suites',
      '/runs/new',
      '/leaderboards',
      '/analytics',
    ]);

    // The heading can render before WorkspacesPage issues its fetch, so wait
    // for API data to land and for the request to be recorded.
    expect(await screen.findByTestId('workspace-card-1')).toBeInTheDocument();
    await waitFor(() => {
      const wsFetch = calls.find(
        (c) => c.method === 'GET' && c.path === '/api/v1/workspaces',
      );
      expect(wsFetch?.headers.get('Authorization')).toBe('Bearer token-admin');
    });
  });

  it('supports account registration on / and redirects authenticated users away from / to /workspaces', async () => {
    const user = userEvent.setup();
    createMockApiHarness();

    render(<App initialEntries={['/']} />);

    await user.click(screen.getByRole('tab', { name: 'Create Account' }));
    await user.type(screen.getByLabelText('Username'), 'new_researcher');
    await user.type(screen.getByLabelText('Email'), 'new@evalforge.test');
    await user.type(screen.getByLabelText('Password'), 'strong-password-123');
    await user.click(screen.getByRole('button', { name: 'Register Account' }));

    expect(
      await screen.findByRole('heading', { name: /Workspaces & Token Budgets/i }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('current-username')).toHaveTextContent(
      'new_researcher',
    );
    expect(screen.getByTestId('current-user-role')).toHaveTextContent('evaluator');

    cleanup();

    // Visiting / while already authenticated redirects directly to /workspaces
    render(<App initialEntries={['/']} />);
    expect(
      await screen.findByRole('heading', { name: /Workspaces & Token Budgets/i }),
    ).toBeInTheDocument();
  });
});

describe('workspaces and token budget screens (/workspaces and /workspaces/:id)', () => {
  it('displays remaining vs monthly budgets, recent runs summary, and creates a workspace', async () => {
    const user = userEvent.setup();
    const { calls } = createMockApiHarness();
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'token-evaluator');

    render(<App initialEntries={['/workspaces']} />);

    const card = await screen.findByTestId('workspace-card-1');
    expect(within(card).getByText('Local LLM Arena')).toBeInTheDocument();
    // 500,000 monthly - 11,400 used = 488,600 remaining
    expect(screen.getByTestId('workspace-remaining-1')).toHaveTextContent(
      '488,600',
    );
    expect(screen.getByTestId('workspace-used-1')).toHaveTextContent('11,400');
    expect(screen.getByTestId('workspace-budget-1')).toHaveTextContent('500,000');

    // Recent runs summary displays run #101
    const runsSection = screen.getByRole('region', {
      name: 'Recent Runs Summary',
    });
    expect(within(runsSection).getByText('Run #101')).toBeInTheDocument();
    expect(within(runsSection).getByText('0.87')).toBeInTheDocument();

    // Create a new workspace via the budget form
    await user.type(screen.getByLabelText('Workspace Name'), 'RAG Agent Lab');
    const budgetInput = screen.getByLabelText('Monthly Token Budget');
    await user.clear(budgetInput);
    await user.type(budgetInput, '250000');
    await user.click(screen.getByRole('button', { name: 'Create Workspace' }));

    const newCard = await screen.findByTestId('workspace-card-2');
    expect(within(newCard).getByText('RAG Agent Lab')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-remaining-2')).toHaveTextContent(
      '250,000',
    );
    expect(screen.getByTestId('workspace-budget-2')).toHaveTextContent(
      '250,000',
    );

    const postCall = calls.find(
      (c) => c.method === 'POST' && c.path === '/api/v1/workspaces',
    );
    expect(postCall?.body).toEqual({
      name: 'RAG Agent Lab',
      monthlyTokenBudget: 250000,
    });
  });

  it('renders /workspaces/:id overview with remaining budget, recent runs, and read-only viewer enforcement', async () => {
    createMockApiHarness();
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'token-viewer');

    render(<App initialEntries={['/workspaces/1']} />);

    expect(
      await screen.findByRole('heading', { name: 'Local LLM Arena', level: 1 }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('workspace-remaining-1')).toHaveTextContent(
      '488,600',
    );
    expect(screen.getByTestId('workspace-budget-1')).toHaveTextContent(
      '500,000',
    );
    expect(screen.getByText('Run #101')).toBeInTheDocument();

    // Viewer cannot create or update workspaces
    expect(
      screen.queryByRole('button', { name: 'Create Workspace' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Update Budget' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Read-only access/i)).toBeInTheDocument();
  });

  it('allows workspace owners/admins to adjust monthly token budgets on /workspaces/:id and surfaces auth errors on /', async () => {
    const user = userEvent.setup();
    createMockApiHarness();

    // First verify invalid credentials display an accessible alert on /
    render(<App initialEntries={['/']} />);
    await user.type(screen.getByLabelText('Username or Email'), 'admin-dev');
    await user.type(screen.getByLabelText('Password'), 'wrong-password');
    await user.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid username or password',
    );

    cleanup();

    // Now visit /workspaces/1 as admin and update the monthly budget
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'token-admin');
    render(<App initialEntries={['/workspaces/1']} />);

    expect(
      await screen.findByRole('heading', { name: 'Local LLM Arena', level: 1 }),
    ).toBeInTheDocument();

    const updateInput = screen.getByLabelText('Updated Monthly Budget');
    await user.clear(updateInput);
    await user.type(updateInput, '600000');
    await user.click(screen.getByRole('button', { name: 'Update Budget' }));

    await waitFor(() => {
      expect(screen.getByTestId('workspace-budget-1')).toHaveTextContent(
        '600,000',
      );
      expect(screen.getByTestId('workspace-remaining-1')).toHaveTextContent(
        '588,600',
      );
    });
  });
});

describe('role-aware model registry (/models) and benchmark suite catalog (/suites)', () => {
  it('enables create, edit, and delete forms on /models and /suites for admin users', async () => {
    const user = userEvent.setup();
    createMockApiHarness();
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'token-admin');

    render(<App initialEntries={['/models']} />);

    // Initial model row
    expect(await screen.findByText('qwen2.5-7b-q4')).toBeInTheDocument();

    // Create model
    await user.type(screen.getByLabelText('Model Name'), 'llama3.1-8b');
    const providerInput = screen.getByLabelText('Provider');
    await user.clear(providerInput);
    await user.type(providerInput, 'vllm');
    const quantInput = screen.getByLabelText('Quantization');
    await user.clear(quantInput);
    await user.type(quantInput, 'FP16');
    const costInput = screen.getByLabelText('Cost per 1K Tokens');
    await user.clear(costInput);
    await user.type(costInput, '0.0025');
    await user.click(screen.getByRole('button', { name: 'Register Model' }));

    expect(await screen.findByText('llama3.1-8b')).toBeInTheDocument();
    expect(screen.getByText('$0.0025')).toBeInTheDocument();

    // Edit model
    await user.click(screen.getByRole('button', { name: 'Edit llama3.1-8b' }));
    const editQuant = screen.getByLabelText('Edit Quantization');
    await user.clear(editQuant);
    await user.type(editQuant, 'Q8_0');
    await user.click(screen.getByRole('button', { name: 'Save Model' }));

    await waitFor(() => {
      expect(screen.getByTestId('model-row-2')).toHaveTextContent('Q8_0');
    });

    // Delete model
    await user.click(
      screen.getByRole('button', { name: 'Delete llama3.1-8b' }),
    );
    await waitFor(() => {
      expect(screen.queryByText('llama3.1-8b')).not.toBeInTheDocument();
    });

    // Navigate to /suites via primary navigation
    await user.click(screen.getByRole('link', { name: 'Suites' }));
    expect(await screen.findByText('HumanEval-lite')).toBeInTheDocument();

    // Create suite
    await user.type(screen.getByLabelText('Suite Name'), 'AgentToolBench');
    await user.selectOptions(screen.getByLabelText('Category'), 'tool_use');
    const tasksInput = screen.getByLabelText('Task Count');
    await user.clear(tasksInput);
    await user.type(tasksInput, '75');
    await user.click(screen.getByRole('button', { name: 'Create Suite' }));

    expect(await screen.findByText('AgentToolBench')).toBeInTheDocument();
    expect(screen.getByTestId('suite-row-2')).toHaveTextContent('75 tasks');

    // Edit suite
    await user.click(
      screen.getByRole('button', { name: 'Edit AgentToolBench' }),
    );
    const editTasks = screen.getByLabelText('Edit Task Count');
    await user.clear(editTasks);
    await user.type(editTasks, '100');
    await user.click(screen.getByRole('button', { name: 'Save Suite' }));

    await waitFor(() => {
      expect(screen.getByTestId('suite-row-2')).toHaveTextContent('100 tasks');
    });

    // Delete suite
    await user.click(
      screen.getByRole('button', { name: 'Delete AgentToolBench' }),
    );
    await waitFor(() => {
      expect(screen.queryByText('AgentToolBench')).not.toBeInTheDocument();
    });
  });

  it('enforces read-only views on /models and /suites for viewer users', async () => {
    const user = userEvent.setup();
    createMockApiHarness();
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'token-viewer');

    render(<App initialEntries={['/models']} />);

    expect(await screen.findByText('qwen2.5-7b-q4')).toBeInTheDocument();
    expect(screen.getByText(/Read-only view/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Register Model' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Edit /i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Delete /i }),
    ).not.toBeInTheDocument();

    // Navigate to /suites and confirm read-only enforcement there as well
    await user.click(screen.getByRole('link', { name: 'Suites' }));
    expect(await screen.findByText('HumanEval-lite')).toBeInTheDocument();
    expect(screen.getByText(/Read-only view/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Create Suite' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Edit /i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Delete /i }),
    ).not.toBeInTheDocument();
  });
});
