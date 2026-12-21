import { z } from 'zod';
import {
  IsoTimestampSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
} from './domain.js';
import { ToolCallSchema, TraceStatusSchema } from './traces.js';

export const API_V1_BASE_PATH = '/api/v1' as const;

const CoercedPositiveIntSchema = z.coerce.number().int().positive();

// --- Path & Query Params ---

export const WorkspaceIdParamSchema = z.object({
  workspaceId: CoercedPositiveIntSchema,
});
export type WorkspaceIdParam = z.infer<typeof WorkspaceIdParamSchema>;

export const RunIdParamSchema = z.object({
  runId: CoercedPositiveIntSchema,
});
export type RunIdParam = z.infer<typeof RunIdParamSchema>;

// --- POST /api/v1/workspaces ---

export const CreateWorkspaceRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  monthlyTokenBudget: NonNegativeIntSchema,
});
export type CreateWorkspaceRequest = z.infer<typeof CreateWorkspaceRequestSchema>;

export const CreateWorkspaceResponseSchema = z.object({
  workspaceId: PositiveIntSchema,
  name: z.string().min(1).max(80),
  ownerId: PositiveIntSchema,
  monthlyTokenBudget: NonNegativeIntSchema,
  tokensUsed: NonNegativeIntSchema,
});
export type CreateWorkspaceResponse = z.infer<typeof CreateWorkspaceResponseSchema>;

// --- POST /api/v1/workspaces/:workspaceId/runs ---

export const StartEvalRunRequestSchema = z.object({
  modelId: PositiveIntSchema,
  suiteId: PositiveIntSchema,
  estimatedTokens: NonNegativeIntSchema,
});
export type StartEvalRunRequest = z.infer<typeof StartEvalRunRequestSchema>;

export const StartEvalRunResponseSchema = z.object({
  runId: PositiveIntSchema,
  workspaceId: PositiveIntSchema,
  modelId: PositiveIntSchema,
  suiteId: PositiveIntSchema,
  status: z.literal('running'),
  createdAt: IsoTimestampSchema,
});
export type StartEvalRunResponse = z.infer<typeof StartEvalRunResponseSchema>;

// --- POST /api/v1/runs/:runId/traces ---

export const AppendTraceRequestSchema = z.object({
  step: PositiveIntSchema,
  prompt: z.string().min(1),
  response: z.string().optional(),
  toolCalls: z.array(ToolCallSchema).default([]),
  tokensUsed: NonNegativeIntSchema,
  latencyMs: NonNegativeIntSchema.optional(),
  status: TraceStatusSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type AppendTraceRequest = z.infer<typeof AppendTraceRequestSchema>;

export const AppendTraceResponseSchema = z.object({
  traceId: z.string().min(1),
  runId: PositiveIntSchema,
  step: PositiveIntSchema,
  status: TraceStatusSchema,
});
export type AppendTraceResponse = z.infer<typeof AppendTraceResponseSchema>;

// --- POST /api/v1/runs/:runId/finalize ---

export const FinalizeRunRequestSchema = z.object({
  finalScore: z.number().min(0).max(1),
  actualTokensUsed: NonNegativeIntSchema,
  avgLatencyMs: NonNegativeIntSchema,
});
export type FinalizeRunRequest = z.infer<typeof FinalizeRunRequestSchema>;

export const FinalizeRunResponseSchema = z.object({
  runId: PositiveIntSchema,
  status: z.literal('completed'),
  finalScore: z.number().min(0).max(1),
  remainingBudget: NonNegativeIntSchema,
});
export type FinalizeRunResponse = z.infer<typeof FinalizeRunResponseSchema>;

// --- GET /api/v1/leaderboards?suiteId={id} ---

export const LeaderboardQuerySchema = z.object({
  suiteId: CoercedPositiveIntSchema,
});
export type LeaderboardQuery = z.infer<typeof LeaderboardQuerySchema>;

export const LeaderboardEntrySchema = z.object({
  modelName: z.string().min(1).max(100),
  avgScore: z.number().min(0).max(1),
  runs: NonNegativeIntSchema,
});
export type LeaderboardEntry = z.infer<typeof LeaderboardEntrySchema>;

export const LeaderboardResponseSchema = z.object({
  suiteId: PositiveIntSchema,
  rankings: z.array(LeaderboardEntrySchema),
});
export type LeaderboardResponse = z.infer<typeof LeaderboardResponseSchema>;

// --- GET /api/v1/analytics/tool-failures?runId={id} ---

export const ToolFailuresQuerySchema = z.object({
  runId: CoercedPositiveIntSchema,
});
export type ToolFailuresQuery = z.infer<typeof ToolFailuresQuerySchema>;

export const ToolFailureMetricSchema = z.object({
  name: z.string().min(1).max(120),
  calls: NonNegativeIntSchema,
  failures: NonNegativeIntSchema,
  avgLatencyMs: z.number().min(0),
});
export type ToolFailureMetric = z.infer<typeof ToolFailureMetricSchema>;

export const ToolFailuresResponseSchema = z.object({
  runId: PositiveIntSchema,
  tools: z.array(ToolFailureMetricSchema),
});
export type ToolFailuresResponse = z.infer<typeof ToolFailuresResponseSchema>;

// --- Standard Error Response ---

export const ApiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
