export type TaskCategory =
  | 'programowanie'
  | 'logika'
  | 'streszczanie'
  | 'instrukcje'
  | 'wiedza'
  | 'matematyka'
  | 'analiza_danych'
  | 'tlumaczenia'
  | 'kreatywnosc'
  | 'inne'

export type PromptVariantId = 'A' | 'B' | 'C'

export type VoteResult = 'a_wins' | 'b_wins' | 'tie' | 'both_bad'

export interface RubricScores {
  correctness: number
  instructionFollow: number
  completeness: number
  clarity: number
  verifiability: number
}

export const RUBRIC_WEIGHTS = {
  correctness: 0.35,
  instructionFollow: 0.25,
  completeness: 0.2,
  clarity: 0.1,
  verifiability: 0.1,
} as const

export const RUBRIC_LABELS: Record<keyof RubricScores, string> = {
  correctness: 'Poprawność merytoryczna',
  instructionFollow: 'Zgodność z poleceniem',
  completeness: 'Kompletność',
  clarity: 'Jasność i struktura',
  verifiability: 'Uzasadnienie / weryfikowalność',
}

export interface ModelInfo {
  id: string
  name: string
  provider: string
  color: string
}

export interface BenchmarkTask {
  id: string
  title: string
  content: string
  category: TaskCategory
  criteria: string
  expectedElements: string[]
  referenceAnswer?: string | null
  version?: number
  difficulty: 1 | 2 | 3 | 4 | 5
}

export interface PromptVariant {
  id: PromptVariantId
  name: string
  description: string
  template: string
  version: number
  updatedAt: string
  changelog: string
}

export interface ExperimentConfig {
  id: string
  name: string
  modelIds: string[]
  promptVariant: PromptVariantId
  temperature: number
  maxTokens: number
  trials: number
  taskIds: string[]
  status: 'draft' | ExperimentRun['status']
  createdAt: string
  description?: string
  benchmarkVersion?: string
  promptVariants?: PromptVariantId[]
  maxRequests?: number
  maxCostUsd?: number | null
  judgeModel?: string
  run?: ExperimentRun | null
}

export interface ExperimentRun {
  id: string
  status: 'running' | 'completed' | 'cancelled' | 'interrupted' | 'limited' | 'failed'
  startedAt: string
  updatedAt: string
  cancelRequested: boolean
  benchmarkVersion: string
  promptVersions: Partial<Record<PromptVariantId, number>>
  totalSteps: number
  stepsFinished: number
  maxRequests: number
  maxCostUsd: number | null
  estimatedCostUsd: number | null
  calls: number
  knownCostUsd: number
  unknownCosts: number
  generated: number
  judged: number
  errors: Array<{ step: number; message: string }>
  stopReason?: string
}

export type DataOrigin = 'demo' | 'legacy' | 'live'
export interface GenerationMetadata {
  costSource: 'api' | 'estimated' | 'unknown'
  promptVersion?: number
  usageKnown: boolean
  requestedModelId: string
  actualModelId: string | null
  provider: string | null
  generationId: string | null
  finishReason: string | null
  attempts: number | null
  temperature: number
  maxTokens: number
  latencyMs: number | null
  tokensIn: number | null
  tokensOut: number | null
}
export interface ModelResponse {
  prompt?: { variant: PromptVariantId; version: number | null; text: string }
  metadata?: GenerationMetadata | null
  hallucinationStatus?: 'flagged' | 'not_flagged' | 'unchecked' 
  modelId: string
  content: string
  latencyMs: number
  tokensIn: number
  tokensOut: number
  costUsd: number
  hallucinated?: boolean
  error?: string | null
}

export interface ArenaPair {
  origin?: DataOrigin
  generatedAt?: string | null
  id: string
  taskId: string
  experimentId?: string
  promptVariant: PromptVariantId
  promptText: string
  comparisonKind: 'models' | 'prompts'
  modelA: ModelResponse | { content: string; error?: string; modelId?: never }
  modelB: ModelResponse | { content: string; error?: string; modelId?: never }
  visibility: 'blind' | 'revealed' | 'open' | 'failed'
  judgedByAi: boolean
  vote: VoteResult | null
  voteSource?: 'human' | 'human_open' | 'historical' | null
  judgeResult?: JudgeResultPayload | null
  rubricA: RubricScores | null
  rubricB: RubricScores | null
  judgedAt: string | null
}

export interface LeaderboardEntry {
  modelId: string
  wins: number
  losses: number
  ties: number
  bothBad: number
  elo: number
  avgScore: number
  scoreCount: number
  hallucinationChecked: number
  avgLatencyMs: number
  totalCostUsd: number
  hallucinationRate: number
  errorRate: number
  categoryScores: Record<TaskCategory, number>
}

export interface CategoryStat {
  category: TaskCategory
  avgScore: number
  comparisons: number
  hallucinations: number
}

/* ─── Ustawienia i konfiguracja LLM ─── */
export interface LlmSettings {
  apiKey: string
  baseUrl: string
  modelA: string
  modelB: string
}

export interface ServerConfig {
  hasApiKey: boolean
  maskedKey: string | null
  baseUrl: string
  defaultModelA: string
  defaultModelB: string
  defaultJudgeModel?: string
}

export interface JudgeResultPayload {
  vote: VoteResult
  rubricA: RubricScores
  rubricB: RubricScores
  reasonsA: Record<keyof RubricScores, string>
  reasonsB: Record<keyof RubricScores, string>
  hallucinationA: boolean
  hallucinationB: boolean
  rationale: string
  judgeModel: string
  judgePromptVersion: string
  firstAnswer: 'a' | 'b'
  latencyMs: number
  costUsd: number | null
  costSource: 'api' | 'estimated' | 'unknown'
}

export interface UniversalJudgePayload {
  modelAId?: string
  modelBId?: string
  promptVariant?: PromptVariantId
  taskIds?: string[]
  temperature?: number
  maxTokens?: number
  judgeModel?: string
  name?: string
  config?: { apiKey?: string; baseUrl?: string }
}

export interface GeneratePairPayload {
  promptText: string
  promptVariant?: PromptVariantId
  promptVariantB?: PromptVariantId
  modelAId?: string
  modelBId?: string
  taskId?: string
  experimentId?: string
  config?: {
    apiKey?: string
    baseUrl?: string
    temperature?: number
    maxTokens?: number
  }
}

export interface ExampleTask {
  id: string
  title: string
  category: string
  badge: string
  prompt: string
  iconName: 'FileText' | 'Code' | 'Lightbulb' | 'Languages' | 'FileSpreadsheet'
}
