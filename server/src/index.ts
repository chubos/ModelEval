import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import cors from 'cors'
import express from 'express'
import {
  applyJudgmentToPair,
  db,
  mapPair,
  orientVote,
  rebuildAnalyticsFromPairs,
  visiblePairSql,
  type ArenaPairRow,
} from './db.ts'
import { models as catalogModels } from './data/mockData.ts'
import { isRubric } from './services/analytics.ts'
import { reportFilters, scopedResearch } from './services/researchMetrics.ts'
import {
  benchmarkManifest, benchmarkTasks, BenchmarkInputError, createTask, getTask, importTasks, updateTask,
} from './services/benchmark.ts'
import { beginRun, cancelRun, executeRun, makeRunPlan, previewRun, recoverExperimentRuns, runHistory } from './services/experimentRuns.ts'
import { experimentList, getExperiment, isPromptVariant, saveExperiment, snapshotTasks } from './services/experiments.ts'
import { judgePairwise } from './services/judge.ts'
import {
  callLlmChat,
  normalizeBaseUrl,
  resolveApiKey,
  resolveModelName,
} from './services/llm.ts'
import { generateArenaPair } from './services/pairFactory.ts'
import type {
  ExperimentConfig,
  PromptVariant,
  PromptVariantId,
  RubricScores,
  VoteResult,
} from './types/index.ts'

// Automatyczne ładowanie zmiennych środowiskowych z .env
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const envLocations = [
  path.resolve(__dirname, '../../.env'),
  path.resolve(__dirname, '../.env'),
  path.resolve(process.cwd(), '.env'),
]

for (const envPath of envLocations) {
  if (fs.existsSync(envPath)) {
    try {
      if (typeof process.loadEnvFile === 'function') {
        process.loadEnvFile(envPath)
      }
    } catch {
      // Ignoruj błędy parsowania
    }
  }
}

export const app = express()
const PORT = Number(process.env.PORT ?? 3001)

app.use((req, res, next) => {
  const origin = req.header('origin')
  if (origin && !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(origin)) {
    res.status(403).json({ error: 'API jest dostępne z lokalnego interfejsu.' })
    return
  }
  next()
})
app.use(cors())
app.use(express.json({ limit: '2mb' }))

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'modeleval-api', db: 'sqlite' })
})

/* ─── Config / Environment Info ─── */
app.get('/api/config', (_req, res) => {
  const apiKey = resolveApiKey()
  res.json({
    hasApiKey: Boolean(apiKey),
    maskedKey: apiKey ? apiKey.length > 8 ? `${apiKey.slice(0, 4)}...${apiKey.slice(-4)}` : '••••' : null,
    baseUrl: normalizeBaseUrl(),
    defaultModelA: process.env.DEFAULT_MODEL_A || 'google/gemini-2.5-flash',
    defaultModelB: process.env.DEFAULT_MODEL_B || 'openai/gpt-4o-mini',
    defaultJudgeModel:
      process.env.DEFAULT_JUDGE_MODEL ||
      process.env.DEFAULT_MODEL_A ||
      'google/gemini-2.5-flash',
  })
})

/* ─── LLM Verification Probe ─── */
app.post('/api/llm/verify', async (req, res) => {
  const { apiKey, baseUrl, model } = req.body as {
    apiKey?: string
    baseUrl?: string
    model?: string
  }
  const testModel = model || 'google/gemini-2.5-flash'
  try {
    const result = await callLlmChat(
      [
        { role: 'system', content: 'You are a connection test probe. Reply with the single word PONG.' },
        { role: 'user', content: 'Ping' },
      ],
      {
        apiKey,
        baseUrl,
        model: testModel,
        maxTokens: 10,
        temperature: 0,
      },
    )
    res.json({
      ok: true,
      model: result.modelId,
      latencyMs: result.latencyMs,
      response: result.content,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(400).json({ ok: false, error: message })
  }
})

/* ─── Models ─── */
app.get('/api/models', (_req, res) => {
  const catalogIds = catalogModels.map(model => model.id)
  const rows = db.prepare(`SELECT m.id, m.name, m.provider, m.color FROM models m
    WHERE m.id IN (${catalogIds.map(() => '?').join(',')})
      OR EXISTS (SELECT 1 FROM arena_pairs p
        WHERE (p.model_a_id = m.id OR p.model_b_id = m.id) AND ${visiblePairSql})
    ORDER BY m.name`).all(...catalogIds)
  res.json(rows)
})

/* ─── Tasks ─── */
app.get('/api/tasks', (_req, res) => {
  res.json(benchmarkTasks())
})

app.get('/api/benchmark', (_req, res) => {
  res.json(benchmarkManifest())
})

app.post('/api/benchmark/import', (req, res) => {
  const { format, text } = (req.body ?? {}) as { format?: unknown; text?: unknown }
  res.json({ ...importTasks(format, text), ...benchmarkManifest() })
})

app.post('/api/tasks', (req, res) => {
  res.status(201).json(createTask(req.body))
})

app.put('/api/tasks/:id', (req, res) => {
  res.json(updateTask(req.params.id, req.body))
})

app.delete('/api/tasks/:id', (req, res) => {
  let info
  try {
    info = db.prepare('DELETE FROM tasks WHERE id=?').run(req.params.id)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      res.status(409).json({ error: 'Zadanie jest powiązane z zapisanym pojedynkiem.' })
      return
    }
    throw error
  }
  if (info.changes === 0) {
    res.status(404).json({ error: 'Task not found' })
    return
  }
  res.status(204).end()
})

/* ─── Prompts ─── */


function mapPrompt(row: {
  id: string
  name: string
  description: string
  template: string
  version: number
  updated_at: string
  changelog: string
}): PromptVariant {
  return {
    id: row.id as PromptVariantId,
    name: row.name,
    description: row.description,
    template: row.template,
    version: row.version,
    updatedAt: row.updated_at,
    changelog: row.changelog,
  }
}

app.get('/api/prompts', (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM prompt_variants ORDER BY id`)
    .all() as Parameters<typeof mapPrompt>[0][]
  res.json(rows.map(mapPrompt))
})

app.put('/api/prompts/:id', (req, res) => {
  const row = db.prepare(`SELECT * FROM prompt_variants WHERE id = ?`).get(req.params.id) as
    | Parameters<typeof mapPrompt>[0]
    | undefined
  if (!row) {
    res.status(404).json({ error: 'Prompt variant not found' })
    return
  }
  const body = (req.body ?? {}) as Partial<PromptVariant>
  if (body.template !== undefined && (typeof body.template !== 'string' ||
      !body.template.includes('{{task}}') || body.template.includes('{{criteria}}'))) {
    res.status(400).json({ error: 'Szablon musi zawierać {{task}}. Kryteria benchmarku są dostępne dla sędziego.' })
    return
  }
  const nextVersion = body.template && body.template !== row.template ? row.version + 1 : row.version
  const updated = {
    id: row.id,
    name: body.name ?? row.name,
    description: body.description ?? row.description,
    template: body.template ?? row.template,
    version: nextVersion,
    updated_at: new Date().toISOString(),
    changelog:
      body.changelog ??
      (nextVersion !== row.version
        ? `v${nextVersion}: ręczna edycja szablonu.`
        : row.changelog),
  }
  db.transaction(() => {
    db.prepare(`UPDATE prompt_variants SET name=@name, description=@description, template=@template,
      version=@version, updated_at=@updated_at, changelog=@changelog WHERE id=@id`).run(updated)
    db.prepare(`INSERT OR IGNORE INTO prompt_template_versions (variant_id,version,template,updated_at)
      VALUES (@id,@version,@template,@updated_at)`).run(updated)
  })()
  res.json(mapPrompt(updated))
})

/* ─── Experiments ─── */
app.get('/api/experiments', (_req, res) => {
  res.json(experimentList())
})

app.post('/api/experiments', (req, res) => {
  res.status(201).json(saveExperiment((req.body ?? {}) as Partial<ExperimentConfig>))
})

app.patch('/api/experiments/:id', (req, res) => {
  res.json(saveExperiment((req.body ?? {}) as Partial<ExperimentConfig>, req.params.id))
})

app.get('/api/experiments/:id/runs', (req, res) => {
  getExperiment(req.params.id)
  res.json(runHistory(req.params.id))
})

app.post('/api/experiments/:id/cancel', (req, res) => {
  res.json(cancelRun(req.params.id))
})

/* ─── Arena ─── */
app.get('/api/arena', (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM arena_pairs ORDER BY generated_at, rowid`)
    .all() as ArenaPairRow[]
  res.json(rows.map(mapPair))
})

app.get('/api/arena/:id', (req, res) => {
  const row = db.prepare(`SELECT * FROM arena_pairs WHERE id = ?`).get(req.params.id) as
    | ArenaPairRow
    | undefined
  if (!row) {
    res.status(404).json({ error: 'Pair not found' })
    return
  }
  res.json(mapPair(row))
})

app.post('/api/arena/:id/vote', (req, res) => {
  const row = db.prepare(`SELECT * FROM arena_pairs WHERE id = ?`).get(req.params.id) as
    | ArenaPairRow
    | undefined
  if (!row) {
    res.status(404).json({ error: 'Pair not found' })
    return
  }

  const { vote: displayVote, rubricA, rubricB } = (req.body ?? {}) as {
    vote: VoteResult
    rubricA?: RubricScores | null
    rubricB?: RubricScores | null
  }

  if (!displayVote || !['a_wins', 'b_wins', 'tie', 'both_bad'].includes(displayVote)) {
    res.status(400).json({ error: 'Invalid vote' })
    return
  }

  if ((rubricA != null && !isRubric(rubricA)) || (rubricB != null && !isRubric(rubricB))) {
    res.status(400).json({error:'Oceny muszą być liczbami całkowitymi od 1 do 5.'})
    return
  }
  if (row.model_a_error || row.model_b_error || !row.model_a_content.trim() || !row.model_b_content.trim()) {
    res.status(400).json({ error: 'Nie można ocenić nieudanego pojedynku.' })
    return
  }
  const vote = orientVote(displayVote, row.left_is_a)
  const [scoresA, scoresB] = row.left_is_a ? [rubricA, rubricB] : [rubricB, rubricA]
  const a = scoresA ? JSON.stringify(scoresA) : row.rubric_a
  const b = scoresB ? JSON.stringify(scoresB) : row.rubric_b
  const changed = row.vote !== vote || row.rubric_a !== a || row.rubric_b !== b
  if (row.blind !== 0 && row.vote) {
    if (changed) {
      res.status(409).json({ error: 'Głos anonimowy jest zapisany. Tożsamość modeli została ujawniona.' })
      return
    }
    res.json(mapPair(row))
    return
  }
  if (changed || row.vote_source !== 'human_open') {
    const voteSource = row.blind === 0 ? 'human_open' : 'human'
    const saved = db.transaction(() => {
      const { changes } = db.prepare(`UPDATE arena_pairs SET vote=?,rubric_a=?,rubric_b=?,judged_at=?,vote_source=?
        WHERE id=? AND (blind=0 OR vote IS NULL)`)
        .run(vote, a, b, new Date().toISOString(), voteSource, row.id)
      if (changes) rebuildAnalyticsFromPairs()
      return changes > 0
    })()
    if (!saved) {
      res.status(409).json({ error: 'Pojedynek został zmieniony. Odśwież Arenę.' })
      return
    }
  }

  const updated = db.prepare(`SELECT * FROM arena_pairs WHERE id = ?`).get(req.params.id) as ArenaPairRow
  res.json(mapPair(updated))
})

async function judgeStoredPair(
  row: ArenaPairRow,
  config: { apiKey?: string; baseUrl?: string; judgeModel?: string; maxAttempts?: number; firstAnswer?: 'a' | 'b' },
) {
  if (row.model_a_error || row.model_b_error || !row.model_a_content.trim() || !row.model_b_content.trim()) {
    throw new Error('Sędzia może ocenić tylko parę z dwiema poprawnie wygenerowanymi odpowiedziami.')
  }
  const task = (row.task_snapshot ? JSON.parse(row.task_snapshot) as ReturnType<typeof getTask> : getTask(row.task_id))
    ?? {
        id: row.task_id,
        title: row.task_id,
        content: row.prompt_text,
        category: 'wiedza' as const,
        criteria: 'Ogólna jakość odpowiedzi',
        expectedElements: [] as string[],
        referenceAnswer: null,
        difficulty: 2 as const,
      }

  const judgment = await judgePairwise(
    {
      taskTitle: task.title,
      taskContent: row.task_text ?? task.content,
      criteria: task.criteria,
      expectedElements: task.expectedElements,
      referenceAnswer: task.referenceAnswer,
      category: task.category,
      promptText: row.prompt_variant_b ? row.task_text ?? task.content : row.prompt_text,
      responseA: row.model_a_content,
      responseB: row.model_b_content,
    },
    {
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      judgeModel: config.judgeModel,
      maxAttempts: config.maxAttempts,
      firstAnswer: config.firstAnswer,
    },
  )

  applyJudgmentToPair(row.id, judgment)

  const updated = db.prepare(`SELECT * FROM arena_pairs WHERE id = ?`).get(row.id) as ArenaPairRow
  return { pair: mapPair(updated) }
}

app.post('/api/arena/:id/judge', async (req, res) => {
  const row = db.prepare(`SELECT * FROM arena_pairs WHERE id = ?`).get(req.params.id) as
    | ArenaPairRow
    | undefined
  if (!row) {
    res.status(404).json({ error: 'Pair not found' })
    return
  }

  const body = (req.body ?? {}) as {
    config?: { apiKey?: string; baseUrl?: string; judgeModel?: string }
    firstPanel?: 'A' | 'B'
  }
  if (body.firstPanel !== undefined && body.firstPanel !== 'A' && body.firstPanel !== 'B') {
    res.status(400).json({ error: 'Wybierz panel A lub B.' })
    return
  }
  const firstAnswer = body.firstPanel === undefined ? undefined :
    (body.firstPanel === 'A') === Boolean(row.left_is_a) ? 'a' : 'b'

  try {
    const result = await judgeStoredPair(row, { ...body.config, firstAnswer })
    res.json(result)
  } catch (err: unknown) {
    res.status(400).json({ error: judgeErrorMessage(row, err) })
  }
})

function judgeErrorMessage(row: ArenaPairRow, error: unknown): string {
  if (row.blind !== 0 && !row.vote) return 'Sędzia nie zwrócił prawidłowej oceny. Sprawdź ustawienia API i spróbuj ponownie.'
  return error instanceof Error ? error.message : 'Sędzia nie zwrócił prawidłowej oceny.'
}

app.post('/api/arena/judge-pending', async (req, res) => {
  const body = req.body as {
    experimentId?: string
    config?: { apiKey?: string; baseUrl?: string; judgeModel?: string }
  }
  const rows = db.prepare(`SELECT p.* FROM arena_pairs p
    WHERE p.model_a_error IS NULL AND p.model_b_error IS NULL
      AND (? IS NULL OR p.experiment_id = ?)
      AND NOT EXISTS (SELECT 1 FROM judge_results j WHERE j.pair_id = p.id)
    ORDER BY p.id`).all(body.experimentId ?? null, body.experimentId ?? null) as ArenaPairRow[]

  const judged = []
  const errors: Array<{ pairId: string; error: string }> = []

  for (const row of rows) {
    try {
      judged.push(await judgeStoredPair(row, body.config ?? {}))
    } catch (err: unknown) {
      errors.push({
        pairId: row.id,
        error: judgeErrorMessage(row, err),
      })
    }
  }

  res.json({
    judgedCount: judged.length,
    errorCount: errors.length,
    results: judged,
    errors,
  })
})

app.post('/api/judge/universal', async (req, res) => {
  const body = (req.body ?? {}) as {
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
  const modelAId = resolveModelName(body.modelAId || process.env.DEFAULT_MODEL_A || 'google/gemini-2.5-flash')
  const modelBId = resolveModelName(body.modelBId || process.env.DEFAULT_MODEL_B || 'openai/gpt-4o-mini')
  if (!modelAId || !modelBId || modelAId === modelBId) {
    throw new BenchmarkInputError('Wybierz dwa różne modele do porównania.')
  }
  const taskIds = body.taskIds?.length ? body.taskIds : benchmarkTasks().map(task => task.id)
  if (taskIds.length > 33) {
    throw new BenchmarkInputError('Test uniwersalny obejmuje do 33 zadań. Większy zestaw uruchom jako eksperyment.')
  }
  const exp = saveExperiment({
    name: body.name || 'Test uniwersalny AI Judge', modelIds: [modelAId, modelBId],
    promptVariant: body.promptVariant ?? 'B', taskIds, temperature: body.temperature, maxTokens: body.maxTokens,
    judgeModel: body.judgeModel, trials: 1,
  })
  const { run, pairs } = await runExperiment(exp.id, { autoJudge: true, config: body.config })
  res.status(201).json({
    experiment: { ...getExperiment(exp.id).experiment, run }, judgedCount: run.judged,
    errorCount: run.errors.length + Number(run.status !== 'completed'),
    results: pairs.map(pair => ({ pair: mapPair(pair) })), errors: run.errors,
  })
})

app.delete('/api/arena/:id', (req, res) => {
  const info = db.transaction(() => {
    const result = db.prepare(`DELETE FROM arena_pairs WHERE id = ?`).run(req.params.id)
    if (result.changes) rebuildAnalyticsFromPairs()
    return result
  })()
  if (info.changes === 0) {
    res.status(404).json({ error: 'Pair not found' })
    return
  }
  res.status(204).end()
})

app.post('/api/arena/generate', async (req, res) => {
  const body = (req.body ?? {}) as {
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

  const promptText = typeof body.promptText === 'string' ? body.promptText.trim() : ''
  if (!promptText) {
    res.status(400).json({ error: 'Treść promptu (promptText) jest wymagana.' })
    return
  }

  const promptVariantId = body.promptVariant ?? 'A'
  if (!isPromptVariant(promptVariantId) ||
      (body.promptVariantB !== undefined && (!isPromptVariant(body.promptVariantB) || body.promptVariantB === promptVariantId))) {
    res.status(400).json({ error: 'Wybierz prawidłowy wariant lub dwa różne warianty promptu.' })
    return
  }
  if ([body.modelAId, body.modelBId, body.taskId, body.experimentId].some(value =>
    value !== undefined && (typeof value !== 'string' || !value.trim()))) {
    res.status(400).json({ error: 'Identyfikatory modeli, zadania i eksperymentu muszą być niepustym tekstem.' })
    return
  }
  const modelAId = resolveModelName(body.modelAId || process.env.DEFAULT_MODEL_A || 'google/gemini-2.5-flash')
  const modelBId = body.promptVariantB ? modelAId :
    resolveModelName(body.modelBId || process.env.DEFAULT_MODEL_B || 'openai/gpt-4o-mini')
  if (!body.promptVariantB && modelAId === modelBId) {
    res.status(400).json({ error: 'Wybierz dwa różne modele lub porównaj warianty promptu dla jednego modelu.' })
    return
  }
  const taskId = body.taskId || `task-live-${randomUUID()}`
  const experimentId = body.experimentId || 'exp-live'

  try {
    const pair = await generateArenaPair({
      taskId, taskContent: promptText, taskTitle: promptText.slice(0, 60),
      experimentId, experimentName: 'Pojedynki Areny na żywo',
      promptVariant: promptVariantId, promptVariantB: body.promptVariantB, modelAId, modelBId,
      apiKey: body.config?.apiKey, baseUrl: body.config?.baseUrl,
      temperature: body.config?.temperature, maxTokens: body.config?.maxTokens,
    })
    res.status(201).json(mapPair(pair))
  } catch {
    res.status(502).json({ error: 'Nie udało się wygenerować obu odpowiedzi. Sprawdź ustawienia API i spróbuj ponownie.' })
  }
})

type RunOptions = {
  autoJudge?: boolean
  judgeModel?: string
  resumeRunId?: string
  pairingMode?: 'auto' | 'full' | 'circle'
  config?: { apiKey?: string; baseUrl?: string; judgeModel?: string }
}

function prepareExperiment(id: string, options: RunOptions) {
  const { experiment, benchmark } = getExperiment(id)
  const { config = {}, resumeRunId } = options
  if ((options.autoJudge !== undefined && typeof options.autoJudge !== 'boolean') ||
      (resumeRunId !== undefined && typeof resumeRunId !== 'string') ||
      (options.pairingMode !== undefined && !['auto', 'full', 'circle'].includes(options.pairingMode)) ||
      !config || typeof config !== 'object' ||
      (config.apiKey !== undefined && typeof config.apiKey !== 'string') ||
      (config.baseUrl !== undefined && typeof config.baseUrl !== 'string')) {
    throw new BenchmarkInputError('Nieprawidłowe ustawienia przebiegu.')
  }
  const baseUrl = normalizeBaseUrl(config.baseUrl)
  let endpoint: URL
  try { endpoint = new URL(baseUrl) } catch { throw new BenchmarkInputError('Nieprawidłowy adres dostawcy.') }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new BenchmarkInputError('Adres dostawcy nie może zawierać danych logowania, parametrów lub fragmentu.')
  }
  const plan = resumeRunId ? undefined : makeRunPlan({
    ...experiment, modelIds: [...new Set(experiment.modelIds.map(resolveModelName))].filter(Boolean),
  }, (benchmark ?? snapshotTasks(experiment.taskIds.length ? experiment.taskIds : ['task-001'])).tasks, {
    autoJudge: options.autoJudge === true,
    judgeModel: resolveModelName(experiment.judgeModel || options.judgeModel || config.judgeModel ||
      process.env.DEFAULT_JUDGE_MODEL || 'google/gemini-2.5-flash'),
    pairingMode: options.pairingMode === 'auto' ? undefined : options.pairingMode,
    baseUrl,
    knownPricing: ['openrouter.ai', 'eu.openrouter.ai', 'us.openrouter.ai'].includes(endpoint.hostname),
  })
  return { config, baseUrl, plan, resumeRunId }
}

app.post('/api/experiments/:id/preview', (req, res) => {
  const { plan } = prepareExperiment(req.params.id, { ...(req.body ?? {}), resumeRunId: undefined })
  if (!plan) throw new Error('Brak planu eksperymentu.')
  res.json(previewRun(plan))
})

async function runExperiment(id: string, options: RunOptions) {
  const { config, baseUrl, plan, resumeRunId } = prepareExperiment(id, options)
  const runId = beginRun(id, baseUrl, plan, resumeRunId)
  return executeRun(runId, config, (pair, judgeConfig) => judgeStoredPair(pair, { ...config, ...judgeConfig }))
}

app.post('/api/experiments/:id/run', async (req, res) => {
  const id = req.params.id
  const { run, pairs, pairingMode } = await runExperiment(id, (req.body ?? {}) as RunOptions)
  const experiment = getExperiment(id).experiment
  res.json({
    experiment: { ...experiment, run }, run, pairingMode, pairsCreated: pairs.map(mapPair),
    judgedCount: run.judged, errorCount: run.errors.length, errors: run.errors, modelCount: experiment.modelIds.length,
  })
})
const TESTED_LEADERBOARD_SQL = `
  SELECT * FROM leaderboard
  WHERE (wins + losses + ties + both_bad) > 0
  ORDER BY elo DESC
`

app.get('/api/analytics/scoped', (req, res) => {
  res.json(scopedResearch(reportFilters(req.query)))
})

app.get('/api/analytics/overview', (_req, res) => {
  const pairs = (
    db.prepare(`SELECT COUNT(*) AS c FROM arena_pairs`).get() as { c: number }
  ).c
  const judged = (
    db.prepare(`SELECT COUNT(*) AS c FROM arena_pairs WHERE vote IS NOT NULL
      AND model_a_error IS NULL AND model_b_error IS NULL
      AND (origin != 'live' OR vote_source = 'human')`).get() as {
      c: number
    }
  ).c
  const cost = (
    db
      .prepare(
        `SELECT COALESCE(SUM(cost), 0) AS s FROM cost_daily`,
      )
      .get() as { s: number }
  ).s
  const avgHalluc = (
    db
      .prepare(
        `SELECT COALESCE(1.0*SUM(hallucination_count)/NULLIF(SUM(hallucination_checked),0),0) AS a FROM leaderboard`,
      )
      .get() as { a: number }
  ).a
  const top = db
    .prepare(
      `SELECT model_id, elo FROM leaderboard
       WHERE (wins + losses + ties + both_bad) > 0
       ORDER BY elo DESC LIMIT 1`,
    )
    .get() as { model_id: string; elo: number } | undefined

  res.json({
    pairs,
    judged,
    totalComparisons: judged,
    totalCostUsd: cost,
    avgHallucinationRate: avgHalluc,
    hallucinationChecked: (db.prepare(`SELECT COALESCE(SUM(hallucination_checked),0) AS n FROM leaderboard`).get() as {n:number}).n,
    topModelId: top?.model_id ?? null,
    topElo: top?.elo ?? null,
  })
})

app.get('/api/analytics/leaderboard', (_req, res) => {
  const rows = db.prepare(TESTED_LEADERBOARD_SQL).all() as Array<{
    model_id: string
    wins: number
    losses: number
    ties: number
    both_bad: number
    elo: number
    avg_score: number
    avg_latency_ms: number
    total_cost_usd: number
    hallucination_rate: number
    error_rate: number
    category_scores: string
    score_count: number
    hallucination_checked: number
  }>
  res.json(
    rows.map((r) => ({
      modelId: r.model_id,
      wins: r.wins,
      losses: r.losses,
      ties: r.ties,
      bothBad: r.both_bad,
      elo: Math.round(r.elo),
      avgScore: r.avg_score,
      scoreCount: r.score_count,
      hallucinationChecked: r.hallucination_checked,
      avgLatencyMs: r.avg_latency_ms,
      totalCostUsd: r.total_cost_usd,
      hallucinationRate: r.hallucination_rate,
      errorRate: r.error_rate,
      categoryScores: JSON.parse(r.category_scores),
    })),
  )
})

app.get('/api/analytics/categories', (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM category_stats WHERE comparisons > 0 ORDER BY category`)
    .all() as Array<{
    category: string
    avg_score: number
    comparisons: number
    hallucinations: number
  }>
  res.json(
    rows.map((r) => ({
      category: r.category,
      avgScore: r.avg_score,
      comparisons: r.comparisons,
      hallucinations: r.hallucinations,
    })),
  )
})

app.get('/api/analytics/prompt-variants', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT * FROM prompt_variant_stats WHERE avg_score > 0 OR win_rate > 0 ORDER BY variant`,
    )
    .all() as Array<{
    variant: string
    avg_score: number
    win_rate: number
    hallucinations: number
    avg_latency: number
  }>
  res.json(
    rows.map((r) => ({
      variant: r.variant,
      avgScore: r.avg_score,
      winRate: null, // Wspólny wariant obu odpowiedzi nie ma własnego win rate.
      hallucinations: r.hallucinations,
      avgLatency: r.avg_latency,
    })),
  )
})

app.get('/api/analytics/cost-over-time', (_req, res) => {
  const rows = db.prepare(`SELECT day, cost, comparisons FROM cost_daily ORDER BY day`).all()
  res.json(rows)
})

app.get('/api/analytics/export', (_req, res) => {
  const leaderboard = (
    db.prepare(TESTED_LEADERBOARD_SQL).all() as Array<Record<string, unknown>>
  ).map((r) => ({
    modelId: r.model_id,
    wins: r.wins,
    losses: r.losses,
    ties: r.ties,
    bothBad: r.both_bad,
    elo: r.elo,
    avgScore: r.avg_score,
    scoreCount: r.score_count,
    hallucinationChecked: r.hallucination_checked,
    avgLatencyMs: r.avg_latency_ms,
    totalCostUsd: r.total_cost_usd,
    hallucinationRate: r.hallucination_rate,
    errorRate: r.error_rate,
    categoryScores: JSON.parse(String(r.category_scores)),
  }))
  const pairs = (db.prepare(`SELECT p.* FROM arena_pairs p WHERE ${visiblePairSql}`).all() as ArenaPairRow[]).map(mapPair)
  res.json({
    exportedAt: new Date().toISOString(),
    leaderboard,
    pairs,
    categoryStats: db.prepare(`SELECT * FROM category_stats`).all(),
    promptVariantStats: (db.prepare(`SELECT * FROM prompt_variant_stats`).all() as Array<Record<string,unknown>>).map(r => ({...r,win_rate:null})),
    costOverTime: db.prepare(`SELECT * FROM cost_daily`).all(),
  })
})

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof BenchmarkInputError) {
    res.status(err.status).json({ error: err.message })
    return
  }
  console.error(err)
  res.status(500).json({ error: err.message || 'Internal error' })
})

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  recoverExperimentRuns()
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`[api] ModelEval backend listening on http://localhost:${PORT}`)
  })
}
