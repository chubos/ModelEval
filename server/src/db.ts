import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  arenaPairs,
  benchmarkTasks,
  categoryStats,
  costOverTime,
  experiments,
  leaderboard,
  models,
  promptVariantPerformance,
  promptVariants,
  supplementaryTasks,
  supersededPromptTemplates,
} from './data/mockData.ts'
import type { ArenaPair, ModelResponse, RubricScores, VoteResult } from './types/index.ts'
import { calculateAnalytics } from './services/analytics.ts'
import type { JudgeResult } from './services/judge.ts'
export { weightedRubric } from './services/analytics.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dataDir = path.join(__dirname, '..', 'data')
const dbPath = process.env.MODELEVAL_DB_PATH || path.join(dataDir, 'modeleval.sqlite')
const demoDbPath = path.join(dataDir, 'demo.sqlite')

if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })

/** Przy pierwszym starcie (brak lokalnej bazy) skopiuj snapshot demo z repo. */
if (!process.env.MODELEVAL_DB_PATH && !fs.existsSync(dbPath) && fs.existsSync(demoDbPath)) {
  fs.copyFileSync(demoDbPath, dbPath)
  console.log(`[db] Restored demo snapshot → ${dbPath}`)
}

export const db = new Database(dbPath)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS models (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      provider TEXT NOT NULL,
      color TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      category TEXT NOT NULL,
      criteria TEXT NOT NULL,
      expected_elements TEXT NOT NULL,
      difficulty INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS prompt_variants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      template TEXT NOT NULL,
      version INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      changelog TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS experiments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      model_ids TEXT NOT NULL,
      prompt_variant TEXT NOT NULL,
      temperature REAL NOT NULL,
      max_tokens INTEGER NOT NULL,
      trials INTEGER NOT NULL,
      task_ids TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS arena_pairs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      experiment_id TEXT NOT NULL,
      prompt_variant TEXT NOT NULL,
      prompt_text TEXT NOT NULL,
      model_a_id TEXT NOT NULL,
      model_a_content TEXT NOT NULL,
      model_a_latency_ms INTEGER NOT NULL,
      model_a_tokens_in INTEGER NOT NULL,
      model_a_tokens_out INTEGER NOT NULL,
      model_a_cost_usd REAL NOT NULL,
      model_a_hallucinated INTEGER NOT NULL DEFAULT 0,
      model_a_error TEXT,
      model_b_id TEXT NOT NULL,
      model_b_content TEXT NOT NULL,
      model_b_latency_ms INTEGER NOT NULL,
      model_b_tokens_in INTEGER NOT NULL,
      model_b_tokens_out INTEGER NOT NULL,
      model_b_cost_usd REAL NOT NULL,
      model_b_hallucinated INTEGER NOT NULL DEFAULT 0,
      model_b_error TEXT,
      left_is_a INTEGER NOT NULL,
      vote TEXT,
      rubric_a TEXT,
      rubric_b TEXT,
      judged_at TEXT,
      FOREIGN KEY (task_id) REFERENCES tasks(id),
      FOREIGN KEY (experiment_id) REFERENCES experiments(id)
    );

    CREATE TABLE IF NOT EXISTS leaderboard (
      model_id TEXT PRIMARY KEY,
      wins INTEGER NOT NULL,
      losses INTEGER NOT NULL,
      ties INTEGER NOT NULL,
      both_bad INTEGER NOT NULL,
      elo REAL NOT NULL,
      avg_score REAL NOT NULL,
      avg_latency_ms REAL NOT NULL,
      total_cost_usd REAL NOT NULL,
      hallucination_rate REAL NOT NULL,
      error_rate REAL NOT NULL,
      category_scores TEXT NOT NULL,
      FOREIGN KEY (model_id) REFERENCES models(id)
    );

    CREATE TABLE IF NOT EXISTS category_stats (
      category TEXT PRIMARY KEY,
      avg_score REAL NOT NULL,
      comparisons INTEGER NOT NULL,
      hallucinations INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS prompt_variant_stats (
      variant TEXT PRIMARY KEY,
      avg_score REAL NOT NULL,
      win_rate REAL NOT NULL,
      hallucinations REAL NOT NULL,
      avg_latency REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cost_daily (
      day TEXT PRIMARY KEY,
      cost REAL NOT NULL,
      comparisons INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
}

/** Upsert katalogu modeli z mockData (działa też po pierwszym seedzie). */
function syncCatalogModels() {
  const insertModel = db.prepare(
    `INSERT OR REPLACE INTO models (id, name, provider, color) VALUES (@id, @name, @provider, @color)`,
  )
  const tx = db.transaction(() => {
    for (const m of models) insertModel.run(m)
  })
  tx()
}

function seedIfEmpty() {
  const seeded = db.prepare(`SELECT value FROM meta WHERE key = 'seeded'`).get() as
    | { value: string }
    | undefined
  if (seeded?.value === '1') return

  const tx = db.transaction(() => {
    const insertModel = db.prepare(
      `INSERT OR REPLACE INTO models (id, name, provider, color) VALUES (@id, @name, @provider, @color)`,
    )
    for (const m of models) insertModel.run(m)

    const insertTask = db.prepare(
      `INSERT OR REPLACE INTO tasks (id, title, content, category, criteria, expected_elements, difficulty)
       VALUES (@id, @title, @content, @category, @criteria, @expected_elements, @difficulty)`,
    )
    for (const t of benchmarkTasks) {
      insertTask.run({
        id: t.id,
        title: t.title,
        content: t.content,
        category: t.category,
        criteria: t.criteria,
        expected_elements: JSON.stringify(t.expectedElements),
        difficulty: t.difficulty,
      })
    }

    const insertPrompt = db.prepare(
      `INSERT OR REPLACE INTO prompt_variants (id, name, description, template, version, updated_at, changelog)
       VALUES (@id, @name, @description, @template, @version, @updated_at, @changelog)`,
    )
    for (const p of promptVariants) {
      insertPrompt.run({
        id: p.id,
        name: p.name,
        description: p.description,
        template: p.template,
        version: p.version,
        updated_at: p.updatedAt,
        changelog: p.changelog,
      })
    }

    const insertExp = db.prepare(
      `INSERT OR REPLACE INTO experiments
       (id, name, model_ids, prompt_variant, temperature, max_tokens, trials, task_ids, status, created_at)
       VALUES (@id, @name, @model_ids, @prompt_variant, @temperature, @max_tokens, @trials, @task_ids, @status, @created_at)`,
    )
    for (const e of experiments) {
      insertExp.run({
        id: e.id,
        name: e.name,
        model_ids: JSON.stringify(e.modelIds),
        prompt_variant: e.promptVariant,
        temperature: e.temperature,
        max_tokens: e.maxTokens,
        trials: e.trials,
        task_ids: JSON.stringify(e.taskIds),
        status: e.status,
        created_at: e.createdAt,
      })
    }

    const insertPair = db.prepare(
      `INSERT OR REPLACE INTO arena_pairs (
        id, task_id, experiment_id, prompt_variant, prompt_text,
        model_a_id, model_a_content, model_a_latency_ms, model_a_tokens_in, model_a_tokens_out,
        model_a_cost_usd, model_a_hallucinated, model_a_error,
        model_b_id, model_b_content, model_b_latency_ms, model_b_tokens_in, model_b_tokens_out,
        model_b_cost_usd, model_b_hallucinated, model_b_error,
        left_is_a, vote, rubric_a, rubric_b, judged_at
      ) VALUES (
        @id, @task_id, @experiment_id, @prompt_variant, @prompt_text,
        @model_a_id, @model_a_content, @model_a_latency_ms, @model_a_tokens_in, @model_a_tokens_out,
        @model_a_cost_usd, @model_a_hallucinated, @model_a_error,
        @model_b_id, @model_b_content, @model_b_latency_ms, @model_b_tokens_in, @model_b_tokens_out,
        @model_b_cost_usd, @model_b_hallucinated, @model_b_error,
        @left_is_a, @vote, @rubric_a, @rubric_b, @judged_at
      )`,
    )
    for (const p of arenaPairs) {
      insertPair.run({
        id: p.id,
        task_id: p.taskId,
        experiment_id: p.experimentId,
        prompt_variant: p.promptVariant,
        prompt_text: p.promptText,
        model_a_id: p.modelA.modelId,
        model_a_content: p.modelA.content,
        model_a_latency_ms: p.modelA.latencyMs,
        model_a_tokens_in: p.modelA.tokensIn,
        model_a_tokens_out: p.modelA.tokensOut,
        model_a_cost_usd: p.modelA.costUsd,
        model_a_hallucinated: p.modelA.hallucinated ? 1 : 0,
        model_a_error: p.modelA.error ?? null,
        model_b_id: p.modelB.modelId,
        model_b_content: p.modelB.content,
        model_b_latency_ms: p.modelB.latencyMs,
        model_b_tokens_in: p.modelB.tokensIn,
        model_b_tokens_out: p.modelB.tokensOut,
        model_b_cost_usd: p.modelB.costUsd,
        model_b_hallucinated: p.modelB.hallucinated ? 1 : 0,
        model_b_error: p.modelB.error ?? null,
        left_is_a: p.leftIsA ? 1 : 0,
        vote: p.vote,
        rubric_a: p.rubricA ? JSON.stringify(p.rubricA) : null,
        rubric_b: p.rubricB ? JSON.stringify(p.rubricB) : null,
        judged_at: p.judgedAt,
      })
    }

    const insertLb = db.prepare(
      `INSERT OR REPLACE INTO leaderboard (
        model_id, wins, losses, ties, both_bad, elo, avg_score, avg_latency_ms,
        total_cost_usd, hallucination_rate, error_rate, category_scores
      ) VALUES (
        @model_id, @wins, @losses, @ties, @both_bad, @elo, @avg_score, @avg_latency_ms,
        @total_cost_usd, @hallucination_rate, @error_rate, @category_scores
      )`,
    )
    for (const e of leaderboard) {
      insertLb.run({
        model_id: e.modelId,
        wins: e.wins,
        losses: e.losses,
        ties: e.ties,
        both_bad: e.bothBad,
        elo: e.elo,
        avg_score: e.avgScore,
        avg_latency_ms: e.avgLatencyMs,
        total_cost_usd: e.totalCostUsd,
        hallucination_rate: e.hallucinationRate,
        error_rate: e.errorRate,
        category_scores: JSON.stringify(e.categoryScores),
      })
    }

    const insertCat = db.prepare(
      `INSERT OR REPLACE INTO category_stats (category, avg_score, comparisons, hallucinations)
       VALUES (@category, @avg_score, @comparisons, @hallucinations)`,
    )
    for (const c of categoryStats) {
      insertCat.run({
        category: c.category,
        avg_score: c.avgScore,
        comparisons: c.comparisons,
        hallucinations: c.hallucinations,
      })
    }

    const insertPv = db.prepare(
      `INSERT OR REPLACE INTO prompt_variant_stats (variant, avg_score, win_rate, hallucinations, avg_latency)
       VALUES (@variant, @avg_score, @win_rate, @hallucinations, @avg_latency)`,
    )
    for (const p of promptVariantPerformance) {
      insertPv.run({
        variant: p.variant,
        avg_score: p.avgScore,
        win_rate: p.winRate,
        hallucinations: p.hallucinations,
        avg_latency: p.avgLatency,
      })
    }

    const insertCost = db.prepare(
      `INSERT OR REPLACE INTO cost_daily (day, cost, comparisons) VALUES (@day, @cost, @comparisons)`,
    )
    for (const c of costOverTime) insertCost.run(c)

    db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('seeded', '1')`).run()
  })

  tx()
  console.log(`[db] Seeded SQLite at ${dbPath}`)
}


export type ArenaPairRow = {
  id: string
  task_id: string
  experiment_id: string
  prompt_variant: string
  prompt_text: string
  task_text?: string | null
  task_snapshot?: string | null
  prompt_variant_b?: string | null
  prompt_text_b?: string | null
  model_a_id: string
  model_a_content: string
  model_a_latency_ms: number
  model_a_tokens_in: number
  model_a_tokens_out: number
  model_a_cost_usd: number
  model_a_hallucinated: number
  model_a_error: string | null
  model_b_id: string
  model_b_content: string
  model_b_latency_ms: number
  model_b_tokens_in: number
  model_b_tokens_out: number
  model_b_cost_usd: number
  model_b_hallucinated: number
  model_b_error: string | null
  left_is_a: number
  vote: VoteResult | null
  vote_source?: 'human' | 'human_open' | null
  rubric_a: string | null
  rubric_b: string | null
  judged_at: string | null
  origin?: 'demo' | 'legacy' | 'live'
  generated_at?: string | null
  model_a_meta?: string | null
  model_b_meta?: string | null
  hallucination_checked?: number
  blind?: number
}

function mapStoredPair(row: ArenaPairRow): ArenaPair {
  return {
    id: row.id,
    origin: row.origin ?? 'legacy',
    generatedAt: row.generated_at ?? null,
    taskId: row.task_id,
    experimentId: row.experiment_id,
    promptVariant: row.prompt_variant as ArenaPair['promptVariant'],
    promptText: row.prompt_text,
    leftIsA: Boolean(row.left_is_a),
    modelA: {
      modelId: row.model_a_id,
      content: row.model_a_content,
      latencyMs: row.model_a_latency_ms,
      tokensIn: row.model_a_tokens_in,
      tokensOut: row.model_a_tokens_out,
      costUsd: row.model_a_cost_usd,
      metadata: row.model_a_meta ? JSON.parse(row.model_a_meta) : null,
      hallucinationStatus: row.hallucination_checked === 1 ? (row.model_a_hallucinated ? 'flagged' : 'not_flagged') : 'unchecked',
      hallucinated: Boolean(row.model_a_hallucinated),
      error: row.model_a_error,
    },
    modelB: {
      modelId: row.model_b_id,
      content: row.model_b_content,
      latencyMs: row.model_b_latency_ms,
      tokensIn: row.model_b_tokens_in,
      tokensOut: row.model_b_tokens_out,
      costUsd: row.model_b_cost_usd,
      metadata: row.model_b_meta ? JSON.parse(row.model_b_meta) : null,
      hallucinationStatus: row.hallucination_checked === 1 ? (row.model_b_hallucinated ? 'flagged' : 'not_flagged') : 'unchecked',
      hallucinated: Boolean(row.model_b_hallucinated),
      error: row.model_b_error,
    },
    vote: row.vote,
    voteSource: row.vote ? (row.vote_source ?? 'historical') : null,
    rubricA: row.rubric_a ? (JSON.parse(row.rubric_a) as RubricScores) : null,
    rubricB: row.rubric_b ? (JSON.parse(row.rubric_b) as RubricScores) : null,
    judgedAt: row.judged_at,
  }
}

export const visiblePairSql = `(p.blind = 0 OR p.vote IS NOT NULL)
  AND p.model_a_error IS NULL AND p.model_b_error IS NULL`

export function orientVote<T extends VoteResult | null>(vote: T, leftIsA: number): VoteResult | null {
  if (leftIsA || vote === 'tie' || vote === 'both_bad' || vote === null) return vote
  return vote === 'a_wins' ? 'b_wins' : 'a_wins'
}

type HiddenResponse = { content: string; error?: string; modelId?: never }
type PublicPair = Omit<ArenaPair, 'leftIsA' | 'modelA' | 'modelB' | 'experimentId'> & {
  visibility: 'blind' | 'revealed' | 'open' | 'failed'
  comparisonKind: 'models' | 'prompts'
  experimentId?: string
  modelA: ModelResponse | HiddenResponse
  modelB: ModelResponse | HiddenResponse
  judgedByAi: boolean
}

export function mapPair(row: ArenaPairRow): PublicPair {
  const leftIsA = row.left_is_a === 1
  const left = leftIsA ? 'a' : 'b'
  const right = leftIsA ? 'b' : 'a'
  const failed = Boolean(row.model_a_error || row.model_b_error)
  const visibility = failed ? 'failed' : row.blind === 0 ? 'open' : row.vote ? 'revealed' : 'blind'
  const comparisonKind = row.prompt_variant_b ? 'prompts' : 'models'
  const judgeResult = latestJudgment(row.id)
  const judgedByAi = judgeResult !== null
  if (visibility === 'blind' || visibility === 'failed') {
    const response = (side: 'a' | 'b'): HiddenResponse => row[`model_${side}_error`]
      ? { content: '', error: 'Generowanie odpowiedzi nie powiodło się.' }
      : { content: row[`model_${side}_content`] }
    return {
      id: row.id, taskId: row.task_id, promptVariant: row.prompt_variant as ArenaPair['promptVariant'],
      promptText: row.task_text ?? (db.prepare('SELECT content FROM tasks WHERE id=?').get(row.task_id) as
        { content: string } | undefined)?.content ?? '',
      comparisonKind, visibility, judgedByAi, modelA: response(left), modelB: response(right),
      vote: null, rubricA: null, rubricB: null, judgedAt: null,
    }
  }
  const { leftIsA: _, modelA, modelB, rubricA, rubricB, ...pair } = mapStoredPair(row)
  modelA.prompt = { variant: pair.promptVariant, version: modelA.metadata?.promptVersion ?? null, text: row.prompt_text }
  modelB.prompt = {
    variant: (row.prompt_variant_b ?? pair.promptVariant) as ArenaPair['promptVariant'],
    version: modelB.metadata?.promptVersion ?? null, text: row.prompt_text_b ?? row.prompt_text,
  }
  const judgment = judgeResult && !leftIsA ? {
    ...judgeResult,
    vote: orientVote(judgeResult.vote, row.left_is_a) as VoteResult,
    rubricA: judgeResult.rubricB,
    rubricB: judgeResult.rubricA,
    reasonsA: judgeResult.reasonsB,
    reasonsB: judgeResult.reasonsA,
    hallucinationA: judgeResult.hallucinationB,
    hallucinationB: judgeResult.hallucinationA,
    firstAnswer: judgeResult.firstAnswer === 'a' ? 'b' as const : 'a' as const,
  } : judgeResult
  return {
    ...pair, promptText: row.task_text ?? pair.promptText, comparisonKind, visibility, judgedByAi,
    judgeResult: judgment, vote: orientVote(row.vote, row.left_is_a),
    modelA: leftIsA ? modelA : modelB, modelB: leftIsA ? modelB : modelA,
    rubricA: leftIsA ? rubricA : rubricB, rubricB: leftIsA ? rubricB : rubricA,
  }
}

export function ensureModelExists(modelId: string, modelName?: string, provider?: string) {
  const existing = db.prepare(`SELECT id FROM models WHERE id = ?`).get(modelId)
  if (!existing) {
    const parts = modelId.split('/')
    const derivedProvider = provider || (parts.length > 1 ? parts[0] : 'AI')
    const derivedName = modelName || (parts.length > 1 ? parts[1] : modelId)
    const colors = ['#10a37f', '#d97706', '#4285f4', '#0668E1', '#f5471a', '#615ced', '#059669', '#8b5cf6']
    const color = colors[Math.abs(modelId.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0)) % colors.length]

    db.prepare(`INSERT OR IGNORE INTO models (id, name, provider, color) VALUES (?, ?, ?, ?)`).run(
      modelId,
      derivedName,
      derivedProvider,
      color,
    )
  }

  const existingLb = db.prepare(`SELECT model_id FROM leaderboard WHERE model_id = ?`).get(modelId)
  if (!existingLb) {
    db.prepare(`
      INSERT OR IGNORE INTO leaderboard (
        model_id, wins, losses, ties, both_bad, elo, avg_score, avg_latency_ms,
        total_cost_usd, hallucination_rate, error_rate, category_scores
      ) VALUES (
        ?, 0, 0, 0, 0, 1200, 0, 0, 0, 0, 0, ?
      )
    `).run(
      modelId,
      JSON.stringify({ programowanie: 0, logika: 0, streszczanie: 0, instrukcje: 0, wiedza: 0 }),
    )
  }
}

export function ensureExperimentExists(experimentId: string, name?: string) {
  const existing = db.prepare(`SELECT id FROM experiments WHERE id = ?`).get(experimentId)
  if (!existing) {
    db.prepare(`
      INSERT OR IGNORE INTO experiments (
        id, name, model_ids, prompt_variant, temperature, max_tokens, trials, task_ids, status, created_at
      ) VALUES (?, ?, '[]', 'A', 0.2, 1024, 1, '[]', 'completed', ?)
    `).run(experimentId, name || 'Pojedynki na żywo', new Date().toISOString())
  }
}

export function ensureTaskExists(taskId: string, title?: string, content?: string) {
  const existing = db.prepare(`SELECT id FROM tasks WHERE id = ?`).get(taskId)
  if (!existing) {
    db.prepare(`
      INSERT OR IGNORE INTO tasks (
        id, title, content, category, criteria, expected_elements, difficulty
      ) VALUES (?, ?, ?, 'inne', 'Ogólna jakość i poprawność', '[]', 2)
    `).run(taskId, title || 'Zadanie Areny', content || title || '')
  }
}

function migrateAnalytics() {
  const add = (table: string, column: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{name:string}>
    if (!columns.some(c => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`)
  }
  db.transaction(() => {
    add('arena_pairs', 'hallucination_checked')
    add('leaderboard', 'score_count')
    add('leaderboard', 'hallucination_checked')
    add('leaderboard', 'hallucination_count')
    db.exec(`CREATE TABLE IF NOT EXISTS judge_cost_events (
      id INTEGER PRIMARY KEY, pair_id TEXT NOT NULL, created_at TEXT NOT NULL, cost REAL NOT NULL,
      FOREIGN KEY(pair_id) REFERENCES arena_pairs(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS judge_results (
      id INTEGER PRIMARY KEY,
      pair_id TEXT NOT NULL REFERENCES arena_pairs(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      result TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_judge_result_pair ON judge_results(pair_id, id);`)
    const columns = db.prepare('PRAGMA table_info(arena_pairs)').all() as Array<{ name: string }>
    if (!columns.some(column => column.name === 'vote_source')) {
      db.exec('ALTER TABLE arena_pairs ADD COLUMN vote_source TEXT')
    }
    if (!columns.some(column => column.name === 'blind')) {
      db.exec('ALTER TABLE arena_pairs ADD COLUMN blind INTEGER NOT NULL DEFAULT 1')
    }
  })()
}

/** Derived tables only. Source pairs and judgment timestamps are never changed. */
export function rebuildAnalyticsFromPairs() {
  return db.transaction(() => {
    const pairs = db.prepare(`SELECT p.*, COALESCE(json_extract(p.task_snapshot,'$.category'),t.category) AS category
      FROM arena_pairs p JOIN tasks t ON t.id=p.task_id WHERE ${visiblePairSql}`).all() as import('./services/analytics.ts').AnalyticsPair[]
    const costs = db.prepare(`SELECT j.created_at,j.cost FROM judge_cost_events j
      JOIN arena_pairs p ON p.id=j.pair_id WHERE ${visiblePairSql}`).all() as import('./services/analytics.ts').JudgeCost[]
    const data = calculateAnalytics(pairs,costs)
    db.exec(`DELETE FROM leaderboard; DELETE FROM category_stats; DELETE FROM prompt_variant_stats; DELETE FROM cost_daily;`)
    const insert = (table: string, rows: Record<string, unknown>[]) => {
      if (!rows.length) return
      const fields = Object.keys(rows[0])
      const stmt = db.prepare(`INSERT INTO ${table} (${fields.join(',')}) VALUES (${fields.map(k=>'@'+k).join(',')})`)
      for (const row of rows) stmt.run(row)
    }
    for (const row of data.leaderboard) {
      // Historical pairs can reference model IDs missing from the catalog.
      ensureModelExists(row.model_id)
      db.prepare(`DELETE FROM leaderboard WHERE model_id=?`).run(row.model_id)
    }
    insert('leaderboard',data.leaderboard)
    insert('category_stats',data.categories)
    insert('prompt_variant_stats',data.variants)
    insert('cost_daily',data.daily)
    return data
  })()
}

export function latestJudgment(pairId: string): JudgeResult | null {
  const row = db.prepare('SELECT result FROM judge_results WHERE pair_id = ? ORDER BY id DESC LIMIT 1')
    .get(pairId) as { result: string } | undefined
  return row ? JSON.parse(row.result) as JudgeResult : null
}

export function applyJudgmentToPair(pairId: string, judgment: JudgeResult) {
  db.transaction(() => {
    const now = new Date().toISOString()
    db.prepare('INSERT INTO judge_results (pair_id, created_at, result) VALUES (?, ?, ?)')
      .run(pairId, now, JSON.stringify(judgment))
    db.prepare(`UPDATE arena_pairs SET model_a_hallucinated = ?, model_b_hallucinated = ?,
      hallucination_checked = 1 WHERE id = ?`)
      .run(Number(judgment.hallucinationA), Number(judgment.hallucinationB), pairId)
    if (judgment.costUsd !== null) {
      db.prepare('INSERT INTO judge_cost_events (pair_id, created_at, cost) VALUES (?, ?, ?)')
        .run(pairId, now, judgment.costUsd)
    }
    rebuildAnalyticsFromPairs()
  })()
}

function migrateProvenance() {
  db.transaction(() => {
    const columns = db.prepare('PRAGMA table_info(arena_pairs)').all() as Array<{name:string}>
    const first = !columns.some(c => c.name === 'origin')
    for (const [name, definition] of Object.entries({origin: "TEXT NOT NULL DEFAULT 'legacy'", generated_at: 'TEXT', model_a_meta: 'TEXT', model_b_meta: 'TEXT'})) {
      if (!columns.some(c => c.name === name)) db.exec(`ALTER TABLE arena_pairs ADD COLUMN ${name} ${definition}`)
    }
    if (first && fs.existsSync(demoDbPath)) {
      const snapshot = new Database(demoDbPath, { readonly: true, fileMustExist: true })
      try {
        const rows = snapshot.prepare('SELECT id FROM arena_pairs').all() as Array<{id:string}>
        const mark = db.prepare("UPDATE arena_pairs SET origin='demo' WHERE id=? AND origin='legacy'")
        for (const row of rows) mark.run(row.id)
      } finally { snapshot.close() }
    }
    db.exec(`CREATE TABLE IF NOT EXISTS generation_events (
      id INTEGER PRIMARY KEY, pair_id TEXT NOT NULL, side TEXT NOT NULL,
      experiment_id TEXT NOT NULL, task_id TEXT NOT NULL, created_at TEXT NOT NULL,
      requested_model TEXT NOT NULL, success INTEGER NOT NULL, metadata TEXT NOT NULL,
      cost_usd REAL, error TEXT
    ); CREATE INDEX IF NOT EXISTS idx_generation_pair ON generation_events(pair_id);`)
  })()
}

function migratePromptComparisons() {
  db.transaction(() => {
    const columns = db.prepare('PRAGMA table_info(arena_pairs)').all() as Array<{ name: string }>
    for (const column of ['task_text', 'task_snapshot', 'prompt_variant_b', 'prompt_text_b']) {
      if (!columns.some(existing => existing.name === column)) {
        db.exec(`ALTER TABLE arena_pairs ADD COLUMN ${column} TEXT`)
      }
    }
    db.exec(`CREATE TABLE IF NOT EXISTS prompt_template_versions (
      variant_id TEXT NOT NULL, version INTEGER NOT NULL, template TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (variant_id, version)
    );
    INSERT OR IGNORE INTO prompt_template_versions
      SELECT id, version, template, updated_at FROM prompt_variants;`)
    const read = db.prepare('SELECT template, version FROM prompt_variants WHERE id=?')
    const update = db.prepare(`UPDATE prompt_variants SET name=?, description=?, template=?,
      version=?, updated_at=?, changelog=? WHERE id=?`)
    for (const variant of promptVariants) {
      if (variant.id === 'A') continue
      const current = read.get(variant.id) as { template: string; version: number } | undefined
      if (current?.version === variant.version - 1 &&
          current.template.replaceAll('\r\n', '\n') === supersededPromptTemplates[variant.id].replaceAll('\r\n', '\n')) {
        update.run(variant.name, variant.description, variant.template, variant.version,
          variant.updatedAt, variant.changelog, variant.id)
      }
    }
    db.exec(`INSERT OR IGNORE INTO prompt_template_versions
      SELECT id, version, template, updated_at FROM prompt_variants;`)
  })()
}

function migrateBenchmark() {
  db.transaction(() => {
    const columns = db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>
    if (!columns.some(column => column.name === 'version')) {
      db.exec('ALTER TABLE tasks ADD COLUMN version INTEGER NOT NULL DEFAULT 1')
    }
    if (!columns.some(column => column.name === 'reference_answer')) {
      db.exec('ALTER TABLE tasks ADD COLUMN reference_answer TEXT')
    }
    db.exec(`CREATE TABLE IF NOT EXISTS task_versions (
      task_id TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL,
      PRIMARY KEY (task_id, version)
    );`)
    const seeded = db.prepare("SELECT 1 FROM meta WHERE key='benchmark-v2-seeded'").get()
    if (!seeded) {
      const insert = db.prepare(`INSERT OR IGNORE INTO tasks
        (id, title, content, category, criteria, expected_elements, difficulty, reference_answer)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      for (const task of supplementaryTasks) {
        insert.run(task.id, task.title, task.content, task.category, task.criteria,
          JSON.stringify(task.expectedElements), task.difficulty, task.referenceAnswer ?? null)
      }
      db.prepare("INSERT INTO meta (key,value) VALUES ('benchmark-v2-seeded','1')").run()
    }
    db.exec(`INSERT OR IGNORE INTO task_versions
      SELECT id, version, json_object('id',id,'title',title,'content',content,'category',category,
        'criteria',criteria,'expectedElements',json(expected_elements),'difficulty',difficulty,
        'referenceAnswer',reference_answer,'version',version)
      FROM tasks WHERE id NOT LIKE 'task-live-%' AND json_valid(expected_elements);`)
  })()
}

function migrateExperimentRuns() {
  db.transaction(() => {
    const columns = db.prepare('PRAGMA table_info(experiments)').all() as Array<{ name: string }>
    if (!columns.some(column => column.name === 'configuration')) {
      db.exec('ALTER TABLE experiments ADD COLUMN configuration TEXT')
    }
    db.exec(`CREATE TABLE IF NOT EXISTS experiment_runs (
      id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL REFERENCES experiments(id),
      status TEXT NOT NULL, plan TEXT NOT NULL, state TEXT NOT NULL,
      cancellation_requested INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_active_experiment_run ON experiment_runs(experiment_id) WHERE status = 'running';
    CREATE INDEX IF NOT EXISTS idx_experiment_runs_history ON experiment_runs(experiment_id, created_at);`)
  })()
}

initSchema()
seedIfEmpty()
syncCatalogModels()
migrateAnalytics()
migrateProvenance()
migratePromptComparisons()
migrateBenchmark()
migrateExperimentRuns()
rebuildAnalyticsFromPairs()
