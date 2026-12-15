import { randomInt, randomUUID } from 'node:crypto'
import { db, latestJudgment, type ArenaPairRow } from '../db.ts'
import type { BenchmarkTask, ExperimentConfig, PromptVariantId, RunStatus } from '../types/index.ts'
import { benchmarkManifest, BenchmarkInputError } from './benchmark.ts'
import { DEFAULT_JUDGE_MAX_TOKENS } from './judge.ts'
import { estimateLlmCostUsd } from './llm.ts'
import { generateArenaPair, getPromptTemplate, renderPrompt, type PromptTemplate } from './pairFactory.ts'

type PairingMode = 'full' | 'circle'
type Step = { taskIndex: number; modelA: string; modelB: string; variantA: PromptVariantId; variantB?: PromptVariantId }
type Plan = {
  tasks: BenchmarkTask[]
  steps: Step[]
  templates: Partial<Record<PromptVariantId, PromptTemplate>>
  benchmarkVersion: string
  temperature: number
  maxTokens: number
  maxRequests: number
  maxCostUsd: number | null
  autoJudge: boolean
  judgeModel: string
  baseUrl: string
  pairingMode: PairingMode
  estimatedCostUsd: number | null
}
type RunState = {
  cursor: number
  activePairId?: string
  activeJudge?: boolean
  calls: number
  knownCostUsd: number
  unknownCosts: number
  generated: number
  judged: number
  errors: Array<{ step: number; message: string }>
  stopReason?: string
}
type RunRow = {
  id: string
  experiment_id: string
  status: RunStatus
  plan: string
  state: string
  cancellation_requested: number
  created_at: string
  updated_at: string
}

function combinations<T>(values: T[]): Array<[T, T]> {
  return values.flatMap((first, index) => values.slice(index + 1).map(second => [first, second]))
}

function modelPairs(models: string[], mode: PairingMode): Array<[string, string]> {
  if (mode === 'full' || models.length < 3) return combinations(models)
  const shuffled = [...models]
  for (let index = shuffled.length - 1; index > 0; index--) {
    const other = randomInt(index + 1)
    ;[shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]]
  }
  return shuffled.map((model, index) => [model, shuffled[(index + 1) % shuffled.length]])
}

function stepEstimate(plan: Plan, step: Step): number | null {
  const task = plan.tasks[step.taskIndex]
  const bytesA = Buffer.byteLength(renderPrompt(plan.templates[step.variantA]!, task.content))
  const bytesB = step.variantB ? Buffer.byteLength(renderPrompt(plan.templates[step.variantB]!, task.content)) : bytesA
  const generationCosts = [
    estimateLlmCostUsd(step.modelA, bytesA, plan.maxTokens),
    estimateLlmCostUsd(step.modelB, bytesB, plan.maxTokens),
  ]
  const judgeBytes = Buffer.byteLength(JSON.stringify(task)) + bytesA + 2_500 + 16 * plan.maxTokens
  const judge = plan.autoJudge ? estimateLlmCostUsd(plan.judgeModel, judgeBytes, DEFAULT_JUDGE_MAX_TOKENS) : 0
  if (generationCosts[0] === null || generationCosts[1] === null || judge === null) return null
  return generationCosts[0] + generationCosts[1] + judge
}

export function makeRunPlan(
  experiment: ExperimentConfig,
  tasks: BenchmarkTask[],
  options: { autoJudge: boolean; judgeModel: string; pairingMode?: PairingMode; baseUrl: string; knownPricing: boolean },
): Plan {
  const models = experiment.modelIds
  const variants = experiment.promptVariants ?? [experiment.promptVariant]
  const pairingMode = options.pairingMode ?? (models.length <= 4 ? 'full' : 'circle')
  if (!tasks.length || !models.length || (models.length === 1 && variants.length < 2)) {
    throw new BenchmarkInputError('Brakuje zadań, modeli lub dwóch wariantów do porównania.')
  }
  const promptPairs = models.length === 1 ? combinations(variants) : []
  const pairsPerTrial = models.length === 1 ? promptPairs.length :
    (pairingMode === 'circle' && models.length > 2 ? models.length : combinations(models).length) * variants.length
  if (pairsPerTrial * tasks.length * experiment.trials > 500) {
    throw new BenchmarkInputError('Podziel eksperyment na przebiegi zawierające maksymalnie 500 par.')
  }
  const steps: Step[] = []
  for (let trial = 0; trial < experiment.trials; trial++) {
    for (const [taskIndex] of tasks.entries()) {
      if (models.length === 1) {
        for (const [variantA, variantB] of promptPairs) {
          steps.push({ taskIndex, modelA: models[0], modelB: models[0], variantA, variantB })
        }
      } else {
        for (const [modelA, modelB] of modelPairs(models, pairingMode)) {
          for (const variantA of variants) steps.push({ taskIndex, modelA, modelB, variantA })
        }
      }
    }
  }
  const result: Plan = {
    tasks, steps, pairingMode, benchmarkVersion: benchmarkManifest(tasks).version,
    templates: Object.fromEntries(variants.map(variant => [variant, getPromptTemplate(variant)])),
    temperature: experiment.temperature, maxTokens: experiment.maxTokens, maxRequests: experiment.maxRequests ?? 100,
    maxCostUsd: experiment.maxCostUsd ?? null, autoJudge: options.autoJudge, judgeModel: options.judgeModel,
    estimatedCostUsd: null, baseUrl: options.baseUrl,
  }
  if (options.knownPricing) {
    const estimates = steps.map(step => stepEstimate(result, step))
    if (estimates.every(value => value !== null)) result.estimatedCostUsd = estimates.reduce((total, cost) => total + cost, 0)
  }
  return result
}

export function previewRun(plan: Plan) {
  return {
    pairs: plan.steps.length, requests: plan.steps.length * (plan.autoJudge ? 3 : 2),
    estimatedCostUsd: plan.estimatedCostUsd, maxRequests: plan.maxRequests, maxCostUsd: plan.maxCostUsd,
  }
}

function readRun(id: string): RunRow | undefined {
  return db.prepare('SELECT * FROM experiment_runs WHERE id=?').get(id) as RunRow | undefined
}

function publicRun(row: RunRow) {
  const plan = JSON.parse(row.plan) as Plan
  const state = JSON.parse(row.state) as RunState
  return {
    id: row.id, status: row.status, startedAt: row.created_at, updatedAt: row.updated_at,
    cancelRequested: row.cancellation_requested === 1,
    benchmarkVersion: plan.benchmarkVersion, promptVersions: Object.fromEntries(
      Object.entries(plan.templates).map(([id, template]) => [id, template.version])),
    totalSteps: plan.steps.length, stepsFinished: state.cursor - Number(Boolean(state.activePairId)),
    maxRequests: plan.maxRequests, maxCostUsd: plan.maxCostUsd, estimatedCostUsd: plan.estimatedCostUsd,
    calls: state.calls, knownCostUsd: state.knownCostUsd, unknownCosts: state.unknownCosts,
    generated: state.generated, judged: state.judged, errors: state.errors, stopReason: state.stopReason,
  }
}

export function runHistory(experimentId: string) {
  const rows = db.prepare('SELECT * FROM experiment_runs WHERE experiment_id=? ORDER BY created_at DESC, rowid DESC')
    .all(experimentId) as RunRow[]
  return rows.map(publicRun)
}

export function latestRun(experimentId: string) {
  const row = db.prepare('SELECT * FROM experiment_runs WHERE experiment_id=? ORDER BY rowid DESC LIMIT 1')
    .get(experimentId) as RunRow | undefined
  return row ? publicRun(row) : null
}

function writeState(id: string, state: RunState) {
  db.prepare('UPDATE experiment_runs SET state=?, updated_at=? WHERE id=?')
    .run(JSON.stringify(state), new Date().toISOString(), id)
}

export const beginRun = db.transaction((experimentId: string, baseUrl: string, plan?: Plan, resumeRunId?: string) => {
  if (db.prepare("SELECT 1 FROM experiment_runs WHERE experiment_id=? AND status='running'").get(experimentId)) {
    throw new BenchmarkInputError('Ten eksperyment jest już w toku.', 409)
  }
  const now = new Date().toISOString()
  const id = resumeRunId ?? randomUUID()
  if (resumeRunId) {
    const previous = readRun(resumeRunId)
    if (!previous || previous.experiment_id !== experimentId ||
        (previous.status !== 'cancelled' && previous.status !== 'interrupted') ||
        latestRun(experimentId)?.id !== resumeRunId) {
      throw new BenchmarkInputError('Wznowić można ostatni anulowany lub przerwany przebieg.', 409)
    }
    if ((JSON.parse(previous.plan) as Plan).baseUrl !== baseUrl) {
      throw new BenchmarkInputError('Wznawiany przebieg wymaga tego samego adresu dostawcy.', 409)
    }
    db.prepare(`UPDATE experiment_runs SET status='running', cancellation_requested=0, updated_at=? WHERE id=?`)
      .run(now, id)
  } else {
    if (!plan) throw new Error('Brak planu eksperymentu.')
    const state: RunState = { cursor: 0, calls: 0, knownCostUsd: 0, unknownCosts: 0, generated: 0, judged: 0, errors: [] }
    db.prepare(`INSERT INTO experiment_runs (id,experiment_id,status,plan,state,created_at,updated_at)
      VALUES (?,?,'running',?,?,?,?)`).run(id, experimentId, JSON.stringify(plan), JSON.stringify(state), now, now)
  }
  db.prepare("UPDATE experiments SET status='running' WHERE id=?").run(experimentId)
  return id
}).immediate

export function cancelRun(experimentId: string) {
  const result = db.prepare(`UPDATE experiment_runs SET cancellation_requested=1, updated_at=?
    WHERE experiment_id=? AND status='running'`).run(new Date().toISOString(), experimentId)
  if (!result.changes) throw new BenchmarkInputError('Eksperyment nie jest w toku.', 409)
  return latestRun(experimentId)
}

function finishRun(row: RunRow, state: RunState, status: RunStatus) {
  db.transaction(() => {
    writeState(row.id, state)
    db.prepare('UPDATE experiment_runs SET status=? WHERE id=?').run(status, row.id)
    db.prepare('UPDATE experiments SET status=? WHERE id=?').run(status, row.experiment_id)
  })()
}

export function recoverExperimentRuns() {
  const rows = db.prepare("SELECT * FROM experiment_runs WHERE status='running'").all() as RunRow[]
  for (const row of rows) {
    const state = JSON.parse(row.state) as RunState
    if (state.activePairId) {
      const costs = db.prepare('SELECT cost_usd FROM generation_events WHERE pair_id=?')
        .all(state.activePairId) as Array<{ cost_usd: number | null }>
      const pair = db.prepare('SELECT id FROM arena_pairs WHERE id=?').get(state.activePairId)
      const judgment = state.activeJudge ? latestJudgment(state.activePairId) : null
      // Generation may already have been accounted for before the judge reservation was saved.
      if (!state.activeJudge) {
        state.unknownCosts += 2 - costs.length
        for (const event of costs) {
          if (event.cost_usd === null) state.unknownCosts++
          else state.knownCostUsd += event.cost_usd
        }
        if (pair) state.generated++
      }
      if (state.activeJudge) {
        if (judgment?.costUsd == null) state.unknownCosts++
        else state.knownCostUsd += judgment.costUsd
        if (judgment) state.judged++
      }
      state.errors.push({ step: state.cursor, message: 'Przerwano proces w trakcie kroku. Przebieg nie ponowi tego kroku.' })
      delete state.activePairId
      delete state.activeJudge
    }
    state.stopReason = 'Przerwano działanie serwera.'
    finishRun(row, state, 'interrupted')
  }
}

export async function executeRun(
  id: string,
  config: { apiKey?: string; baseUrl?: string },
  judgePair: (pair: ArenaPairRow, config: { judgeModel: string; maxAttempts: number }) => Promise<unknown>,
) {
  const row = readRun(id)!
  const plan = JSON.parse(row.plan) as Plan
  const state = JSON.parse(row.state) as RunState
  delete state.stopReason
  let status: RunStatus = 'completed'
  const pairs: ArenaPairRow[] = []
  try {
    while (state.cursor < plan.steps.length) {
      if (readRun(id)?.cancellation_requested) {
        status = 'cancelled'
        state.stopReason = 'Anulowano kolejne wywołania.'
        break
      }
      const step = plan.steps[state.cursor]
      if (state.calls + (plan.autoJudge ? 3 : 2) > plan.maxRequests) {
        status = 'limited'
        state.stopReason = 'Limit zapytań nie mieści kolejnego kroku.'
        break
      }
      if (plan.maxCostUsd !== null) {
        const estimate = plan.estimatedCostUsd === null ? null : stepEstimate(plan, step)
        if (state.unknownCosts || estimate === null || state.knownCostUsd + estimate > plan.maxCostUsd) {
          status = 'limited'
          state.stopReason = 'Koszt kolejnego kroku przekracza budżet lub nie można go oszacować.'
          break
        }
      }
      const pairId = `pair-${randomUUID()}`
      const task = plan.tasks[step.taskIndex]
      state.cursor++
      state.activePairId = pairId
      state.calls += 2
      writeState(id, state)
      let pair: ArenaPairRow | undefined
      try {
        pair = await generateArenaPair({
          ...config, pairId, maxAttempts: 1, experimentId: row.experiment_id, blind: !plan.autoJudge,
          modelAId: step.modelA, modelBId: step.modelB, temperature: plan.temperature, maxTokens: plan.maxTokens,
          taskId: task.id, taskTitle: task.title, taskContent: task.content, taskSnapshot: task,
          promptVariant: step.variantA, promptVariantB: step.variantB, templateA: plan.templates[step.variantA],
          templateB: step.variantB ? plan.templates[step.variantB] : undefined,
        })
        pairs.push(pair)
        state.generated++
      } catch {
        state.errors.push({ step: state.cursor, message: 'Generowanie pary nie powiodło się.' })
      }
      const events = db.prepare('SELECT cost_usd FROM generation_events WHERE pair_id=?').all(pairId) as Array<{ cost_usd: number | null }>
      state.unknownCosts += 2 - events.length
      for (const event of events) {
        if (event.cost_usd === null) state.unknownCosts++
        else state.knownCostUsd += event.cost_usd
      }
      const canJudge = plan.maxCostUsd === null || (!state.unknownCosts && state.knownCostUsd < plan.maxCostUsd)
      if (pair && plan.autoJudge && canJudge && !readRun(id)?.cancellation_requested) {
        state.calls++
        state.activeJudge = true
        writeState(id, state)
        try {
          await judgePair(pair, { judgeModel: plan.judgeModel, maxAttempts: 1 })
          const judgment = latestJudgment(pair.id)
          if (judgment?.costUsd == null) state.unknownCosts++
          else state.knownCostUsd += judgment.costUsd
          state.judged++
        } catch {
          state.unknownCosts++
          state.errors.push({ step: state.cursor, message: 'Ocena sędziego nie powiodła się.' })
        }
      } else if (pair && plan.autoJudge && !canJudge) {
        state.errors.push({ step: state.cursor, message: 'Pominięto sędziego z powodu rozliczenia kosztu.' })
      }
      delete state.activePairId
      delete state.activeJudge
      writeState(id, state)
    }
    if (status === 'completed' && readRun(id)?.cancellation_requested) {
      status = 'cancelled'
      state.stopReason = 'Przyjęto anulowanie w trakcie ostatniego kroku.'
    }
    if (status === 'completed' && state.generated === 0 && state.errors.length > 0) {
      status = 'failed'
      state.stopReason = 'Żaden krok nie zakończył się zapisem pary.'
    }
  } catch {
    status = 'failed'
    state.stopReason = 'Błąd zapisu przebiegu.'
    state.errors.push({ step: state.cursor, message: state.stopReason })
  }
  finishRun(row, state, status)
  return { run: publicRun(readRun(id)!), pairs, pairingMode: plan.pairingMode }
}
