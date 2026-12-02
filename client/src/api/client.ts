import type {
  ArenaPair,
  BenchmarkTask,
  CategoryStat,
  ExperimentConfig,
  ExperimentRun,
  GeneratePairPayload,
  LeaderboardEntry,
  ModelInfo,
  PromptVariant,
  RubricScores,
  ServerConfig,
  UniversalJudgePayload,
  VoteResult,
} from '../types'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error((body as { error?: string }).error || `HTTP ${res.status}`)
  }
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}

export const api = {
  health: () => request<{ ok: boolean }>('/api/health'),
  config: () => request<ServerConfig>('/api/config'),
  models: () => request<ModelInfo[]>('/api/models'),
  tasks: {
    list: () => request<BenchmarkTask[]>('/api/tasks'),
    benchmark: () => request<{ version: string; tasks: BenchmarkTask[] }>('/api/benchmark'),
    import: (format: 'csv' | 'json', text: string) =>
      request<{ version: string; tasks: BenchmarkTask[]; imported: number; skipped: number }>('/api/benchmark/import', {
        method: 'POST', body: JSON.stringify({ format, text }),
      }),
    create: (task: Partial<BenchmarkTask>) =>
      request<BenchmarkTask>('/api/tasks', { method: 'POST', body: JSON.stringify(task) }),
    update: (id: string, task: Partial<BenchmarkTask>) =>
      request<BenchmarkTask>(`/api/tasks/${id}`, { method: 'PUT', body: JSON.stringify(task) }),
    remove: (id: string) => request<void>(`/api/tasks/${id}`, { method: 'DELETE' }),
  },
  prompts: {
    list: () => request<PromptVariant[]>('/api/prompts'),
    update: (id: string, data: Partial<PromptVariant>) =>
      request<PromptVariant>(`/api/prompts/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
  },
  experiments: {
    list: () => request<ExperimentConfig[]>('/api/experiments'),
    create: (data: Partial<ExperimentConfig>) =>
      request<ExperimentConfig>('/api/experiments', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    patch: (id: string, data: Partial<ExperimentConfig>) =>
      request<ExperimentConfig>(`/api/experiments/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    history: (id: string) => request<ExperimentRun[]>(`/api/experiments/${id}/runs`),
    cancel: (id: string) => request<ExperimentRun>(`/api/experiments/${id}/cancel`, {
      method: 'POST', body: '{}',
    }),
    preview: (id: string, payload: { autoJudge: boolean; judgeModel: string; config: { baseUrl?: string } }) =>
      request<{ pairs: number; requests: number; estimatedCostUsd: number | null; maxRequests: number; maxCostUsd: number | null }>(
        `/api/experiments/${id}/preview`, { method: 'POST', body: JSON.stringify(payload) },
      ),
    run: (
      id: string,
      payload?: {
        autoJudge?: boolean
        resumeRunId?: string
        judgeModel?: string
        config?: { apiKey?: string; baseUrl?: string; judgeModel?: string }
      },
    ) =>
      request<{
        experiment: ExperimentConfig
        run: ExperimentRun
        pairsCreated: ArenaPair[]
        judgedCount?: number
        pairingMode?: 'full' | 'circle'
        modelCount?: number
        errorCount?: number
      }>(`/api/experiments/${id}/run`, {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }),
  },
  arena: {
    list: () => request<ArenaPair[]>('/api/arena'),
    generate: (payload: GeneratePairPayload) =>
      request<ArenaPair>('/api/arena/generate', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    vote: (
      id: string,
      payload: { vote: VoteResult; rubricA?: RubricScores | null; rubricB?: RubricScores | null },
    ) =>
      request<ArenaPair>(`/api/arena/${id}/vote`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    judge: (
      id: string,
      payload?: { config?: { apiKey?: string; baseUrl?: string; judgeModel?: string } },
    ) =>
      request<{ pair: ArenaPair }>(`/api/arena/${id}/judge`, {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }),
    judgePending: (payload?: {
      experimentId?: string
      config?: { apiKey?: string; baseUrl?: string; judgeModel?: string }
    }) =>
      request<{
        judgedCount: number
        errorCount: number
        results: Array<{ pair: ArenaPair }>
        errors: Array<{ pairId: string; error: string }>
      }>('/api/arena/judge-pending', {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }),
    remove: (id: string) => request<void>(`/api/arena/${id}`, { method: 'DELETE' }),
  },
  judge: {
    universal: (payload: UniversalJudgePayload) =>
      request<{
        experiment: ExperimentConfig
        judgedCount: number
        errorCount: number
        results: Array<{ pair: ArenaPair }>
        errors: Array<{ step: number; message: string }>
      }>('/api/judge/universal', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  },
  llm: {
    verify: (payload: { apiKey?: string; baseUrl?: string; model?: string }) =>
      request<{ ok: boolean; model: string; latencyMs: number; response: string }>(
        '/api/llm/verify',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      ),
  },
  analytics: {
    scoped: (origin: 'live' | 'demo' | 'legacy' | 'all', filters: Record<string, string> = {}) => request<{
      leaderboard: LeaderboardEntry[]
      categories: CategoryStat[]
      variants: Array<{ variant: string; avgScore: number }>
      controlledVariants: Array<{ variant: string; wins: number; losses: number; ties: number; bothBad: number }>
      daily: Array<{ day: string; cost: number | null; comparisons: number }>
      overview: {
        totalComparisons: number; totalCostUsd: number | null; avgHallucinationRate: number | null
        reportedCostUsd: number | null; estimatedCostUsd: number | null
        judgeReportedCostUsd: number | null; judgeEstimatedCostUsd: number | null
        hallucinationChecked: number; hallucinationFlagged: number; hallucinationUnchecked: number
        costSources: { api: number; estimated: number; unknown: number; legacy: number }
        generationCalls: number; generationFailures: number
      }
      operations: Array<{
        modelId: string; meanMs: number | null; medianMs: number | null; latencySamples: number
        tokens: number | null; tokenSamples: number; reportedCostUsd: number | null
      }>
      rubric: Array<{ key: string; label: string; mean: number | null; n: number }>
      agreement: { matches: number; pairs: number }
      judgeBias: {
        firstWins: number; decisive: number; selfWins: number; selfSamples: number; longerWins: number; longerSamples: number
        orderTrials: number; orderChanges: number
      }
    }>(`/api/analytics/scoped?${new URLSearchParams({ origin, ...filters })}`),
    overview: () =>
      request<{
        pairs: number
        judged: number
        totalComparisons: number
        totalCostUsd: number
        avgHallucinationRate: number
        hallucinationChecked: number
        topModelId: string | null
        topElo: number | null
      }>('/api/analytics/overview'),
    leaderboard: () => request<LeaderboardEntry[]>('/api/analytics/leaderboard'),
    categories: () => request<CategoryStat[]>('/api/analytics/categories'),
    promptVariants: () =>
      request<
        Array<{
          variant: string
          avgScore: number
          winRate: number | null
          hallucinations: number
          avgLatency: number
        }>
      >('/api/analytics/prompt-variants'),
    costOverTime: () =>
      request<Array<{ day: string; cost: number; comparisons: number }>>(
        '/api/analytics/cost-over-time',
      ),
    export: () => request<unknown>('/api/analytics/export'),
  },
}
