import { randomUUID } from 'node:crypto'
import { db } from '../db.ts'
import type { BenchmarkTask, ExperimentConfig, PromptVariantId } from '../types/index.ts'
import { benchmarkManifest, BenchmarkInputError, getTask } from './benchmark.ts'
import { latestRun } from './experimentRuns.ts'
import { resolveModelName } from './llm.ts'

type Settings = Pick<ExperimentConfig, 'description' | 'promptVariants' | 'maxRequests' | 'maxCostUsd' | 'judgeModel'> & {
  benchmark?: ReturnType<typeof benchmarkManifest>
}
type ExperimentRow = {
  id: string; name: string; model_ids: string; prompt_variant: PromptVariantId; temperature: number
  max_tokens: number; trials: number; task_ids: string; status: ExperimentConfig['status']
  created_at: string; configuration: string | null
}

export function isPromptVariant(value: unknown): value is PromptVariantId {
  return value === 'A' || value === 'B' || value === 'C'
}

function mapExperiment(row: ExperimentRow) {
  const { benchmark, ...settings } = row.configuration ? JSON.parse(row.configuration) as Settings : {}
  const experiment: ExperimentConfig = {
    ...settings, id: row.id, name: row.name, modelIds: JSON.parse(row.model_ids) as string[],
    promptVariant: row.prompt_variant, temperature: row.temperature, maxTokens: row.max_tokens,
    trials: row.trials, taskIds: JSON.parse(row.task_ids) as string[], status: row.status,
    createdAt: row.created_at, benchmarkVersion: benchmark?.version,
  }
  return { experiment, benchmark }
}

export function getExperiment(id: string) {
  const row = db.prepare('SELECT * FROM experiments WHERE id=?').get(id) as ExperimentRow | undefined
  if (!row) throw new BenchmarkInputError('Nie znaleziono eksperymentu.', 404)
  return mapExperiment(row)
}

export function experimentList() {
  const rows = db.prepare('SELECT * FROM experiments ORDER BY created_at DESC, rowid DESC').all() as ExperimentRow[]
  return rows.map(row => ({ ...mapExperiment(row).experiment, run: latestRun(row.id) }))
}

function validateExperiment(input: Partial<ExperimentConfig>) {
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 200 ||
      !Array.isArray(input.modelIds) || input.modelIds.length > 12 ||
      input.modelIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 200)) {
    throw new BenchmarkInputError('Podaj nazwę eksperymentu oraz od 1 do 12 poprawnych identyfikatorów modeli.')
  }
  const modelIds = [...new Set(input.modelIds.map(resolveModelName))]
  const selected = input.promptVariants ?? [input.promptVariant ?? 'A']
  if (!Array.isArray(selected) || selected.length > 3 || !selected.length || selected.some(id => !isPromptVariant(id))) {
    throw new BenchmarkInputError('Wybierz od jednego do trzech wariantów A, B lub C.')
  }
  const promptVariants = [...new Set(selected)]
  if (!modelIds.length || (modelIds.length === 1 && promptVariants.length < 2)) {
    throw new BenchmarkInputError('Wybierz co najmniej dwa modele lub jeden model i dwa warianty.')
  }
  const { temperature = 0.2, maxTokens = 1024, trials = 3, maxRequests = 100, maxCostUsd = null } = input
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2 ||
      !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 32_768 ||
      !Number.isInteger(trials) || trials < 1 || trials > 20 ||
      !Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 1500 ||
      (maxCostUsd !== null && (!Number.isFinite(maxCostUsd) || maxCostUsd < 0))) {
    throw new BenchmarkInputError('Nieprawidłowa temperatura, liczba prób, tokenów, zapytań lub budżet.')
  }
  if ((input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 2000)) ||
      (input.judgeModel !== undefined && (typeof input.judgeModel !== 'string' || input.judgeModel.length > 200))) {
    throw new BenchmarkInputError('Sprawdź opis eksperymentu i identyfikator sędziego.')
  }
  const taskIds = input.taskIds ?? []
  if (!Array.isArray(taskIds) || taskIds.length > 200 ||
      taskIds.some(id => typeof id !== 'string' || !id.trim() || id.startsWith('task-live-'))) {
    throw new BenchmarkInputError('Wybierz do 200 zadań z benchmarku.')
  }
  const settings: Settings = {
    description: input.description ?? '', promptVariants, maxRequests, maxCostUsd,
    judgeModel: input.judgeModel?.trim() || undefined,
  }
  return { name: input.name.trim(), modelIds, promptVariant: promptVariants[0], temperature, maxTokens, trials,
    taskIds: [...new Set(taskIds.length ? taskIds : ['task-001'])], settings }
}

export function snapshotTasks(taskIds: string[]) {
  const tasks = taskIds.map(id => getTask(id))
  if (tasks.some(task => task === undefined)) {
    throw new BenchmarkInputError('Co najmniej jedno wybrane zadanie nie istnieje.')
  }
  return benchmarkManifest(tasks as BenchmarkTask[])
}

export const saveExperiment = db.transaction((input: Partial<ExperimentConfig>, id?: string) => {
  const current = id ? getExperiment(id) : undefined
  if (current?.experiment.status === 'running') throw new BenchmarkInputError('Eksperyment jest w toku.', 409)
  const next = validateExperiment({
    ...current?.experiment, ...input,
    ...(input.promptVariant !== undefined && input.promptVariants === undefined ? { promptVariants: [input.promptVariant] } : {}),
  })
  next.settings.benchmark = input.taskIds === undefined && current?.benchmark
    ? current.benchmark : snapshotTasks(next.taskIds)
  const key = id ?? `exp-${randomUUID()}`
  db.prepare(`INSERT INTO experiments
    (id,name,model_ids,prompt_variant,temperature,max_tokens,trials,task_ids,status,created_at,configuration)
    VALUES (@id,@name,@modelIds,@promptVariant,@temperature,@maxTokens,@trials,@taskIds,'draft',@createdAt,@configuration)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, model_ids=excluded.model_ids,
    prompt_variant=excluded.prompt_variant, temperature=excluded.temperature, max_tokens=excluded.max_tokens,
    trials=excluded.trials, task_ids=excluded.task_ids, configuration=excluded.configuration`)
    .run({ ...next, id: key, modelIds: JSON.stringify(next.modelIds), taskIds: JSON.stringify(next.taskIds),
      createdAt: new Date().toISOString(), configuration: JSON.stringify(next.settings) })
  return getExperiment(key).experiment
}).immediate
