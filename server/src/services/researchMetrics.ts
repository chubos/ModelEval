import { db, mapPair, visiblePairSql } from '../db.ts'
import { RUBRIC_LABELS, type RubricScores, type VoteResult } from '../types/index.ts'
import { calculateAnalytics, isRubric, pairDay, type AnalyticsPair, type JudgeCost } from './analytics.ts'
import { BenchmarkInputError } from './benchmark.ts'
import type { JudgeResult } from './judge.ts'

type Assessment = 'human' | 'ai' | 'human_open' | 'historical'
const assessmentTypes = new Set(['human', 'ai', 'human_open', 'historical'])
const origins = new Set(['live', 'demo', 'legacy', 'all'])
const rubricKeys = Object.keys(RUBRIC_LABELS) as Array<keyof RubricScores>

type ReportFilters = { origin: string; assessment: Assessment; model: string; variant: string; category: string; experiment: string }

export function reportFilters(query: Record<string, unknown>): ReportFilters {
  const field = (key: string, defaultValue = '') => {
    const value = query[key] ?? defaultValue
    if (typeof value !== 'string' || value.length > 200) throw new BenchmarkInputError(`Nieprawidłowy filtr ${key}.`)
    return value
  }
  const origin = field('origin', 'live')
  const selected = field('assessment')
  const assessment = selected || (origin === 'demo' || origin === 'legacy' ? 'historical' : 'human')
  const variant = field('variant')
  if (!origins.has(origin) || !assessmentTypes.has(assessment) || (variant && !['A', 'B', 'C'].includes(variant))) {
    throw new BenchmarkInputError('Nieznane pochodzenie, rodzaj oceny lub wariant.')
  }
  return { origin, assessment: assessment as Assessment, variant,
    model: field('model'), category: field('category'), experiment: field('experiment') }
}

const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return !sorted.length ? null : sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function measuredResponse(data: AnalyticsPair, side: 'a' | 'b') {
  const raw = data[`model_${side}_meta`]
  const metadata = raw ? (JSON.parse(raw) as {
    costSource?: string; tokensIn?: number | null; tokensOut?: number | null; latencyMs?: number | null
  }) : null
  const cost = data[`model_${side}_cost_usd`]
  return {
    source: metadata?.costSource ?? 'legacy',
    costUsd: metadata?.costSource === 'api' || metadata?.costSource === 'estimated' ? cost : null,
    latencyMs: metadata ? metadata.latencyMs ?? null :
      data[`model_${side}_latency_ms`] > 0 ? data[`model_${side}_latency_ms`] : null,
    tokens: metadata?.tokensIn != null && metadata.tokensOut != null ? metadata.tokensIn + metadata.tokensOut : null,
  }
}

function sideWon(vote: VoteResult | null) {
  return vote === 'a_wins' ? 'a' : vote === 'b_wins' ? 'b' : null
}

function openRubric(raw: string | null) {
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    return isRubric(value) ? value : null
  } catch {
    return null
  }
}

export function scopedResearch(filters: ReportFilters) {
  const clauses = [visiblePairSql]
  const params: string[] = []
  const category = "COALESCE(json_extract(p.task_snapshot,'$.category'),t.category)"
  if (filters.origin !== 'all') { clauses.push('p.origin=?'); params.push(filters.origin) }
  if (filters.model) { clauses.push('(p.model_a_id=? OR p.model_b_id=?)'); params.push(filters.model, filters.model) }
  if (filters.variant) { clauses.push('(p.prompt_variant=? OR p.prompt_variant_b=?)'); params.push(filters.variant, filters.variant) }
  if (filters.category) { clauses.push(`${category}=?`); params.push(filters.category) }
  if (filters.experiment) { clauses.push('p.experiment_id=?'); params.push(filters.experiment) }
  const where = `FROM arena_pairs p JOIN tasks t ON t.id=p.task_id WHERE ${clauses.join(' AND ')}`
  const rows = db.prepare(`SELECT p.*, ${category} AS category ${where}`).all(...params) as AnalyticsPair[]
  const costs = db.prepare(`SELECT j.created_at,j.cost FROM judge_cost_events j
    WHERE j.pair_id IN (SELECT p.id ${where})`).all(...params) as JudgeCost[]
  const evaluations = db.prepare(`SELECT j.pair_id,j.result,j.created_at FROM judge_results j
    WHERE j.pair_id IN (SELECT p.id ${where}) ORDER BY j.id`).all(...params) as Array<{
      pair_id: string; result: string; created_at: string
    }>
  const latest = new Map<string, { judgment: JudgeResult; createdAt: string }>()
  for (const item of evaluations) latest.set(item.pair_id, { judgment: JSON.parse(item.result), createdAt: item.created_at })
  const projections = rows.map(row => {
    const evaluation = latest.get(row.id)
    if (filters.assessment === 'ai' && evaluation) {
      return { ...row, vote: evaluation.judgment.vote, judged_at: evaluation.createdAt,
        rubric_a: JSON.stringify(evaluation.judgment.rubricA), rubric_b: JSON.stringify(evaluation.judgment.rubricB) }
    }
    if (filters.assessment === 'historical' ? row.vote_source == null : row.vote_source === filters.assessment) return row
    return { ...row, vote: null, rubric_a: null, rubric_b: null, judged_at: null }
  })
  const projected = projections.map(row => filters.variant && row.prompt_variant_b ? {
    ...row,
    rubric_a: row.prompt_variant === filters.variant ? row.rubric_a : null,
    rubric_b: row.prompt_variant_b === filters.variant ? row.rubric_b : null,
  } : row)
  const original = new Map(rows.map(row => [row.id, row]))
  const data = calculateAnalytics(projected, costs, true)
  const byModel = data.leaderboard.filter(model => !filters.model || model.model_id === filters.model)
  const leaderboard = byModel.filter(model => model.wins + model.losses + model.ties + model.both_bad > 0)
    .sort((a, b) => b.elo - a.elo || a.model_id.localeCompare(b.model_id)).map(model => ({
      modelId: model.model_id, wins: model.wins, losses: model.losses, ties: model.ties, bothBad: model.both_bad,
      elo: Math.round(model.elo), avgScore: model.avg_score, scoreCount: model.score_count,
      hallucinationChecked: model.hallucination_checked, avgLatencyMs: model.avg_latency_ms,
      totalCostUsd: model.total_cost_usd, hallucinationRate: model.hallucination_rate,
      errorRate: model.error_rate, categoryScores: JSON.parse(model.category_scores),
    }))
  const operation = new Map<string, { latencies: number[]; tokens: number; tokenSamples: number; reportedCost: number; reported: number }>()
  const costSources = { api: 0, estimated: 0, unknown: 0, legacy: 0 }
  const dailyCosts = new Map<string, number>()
  const addCost = (day: string, cost: number) => dailyCosts.set(day, (dailyCosts.get(day) ?? 0) + cost)
  for (const item of costs) addCost(item.created_at.slice(0, 10), item.cost)
  const rubric: Record<keyof RubricScores, number[]> = {
    correctness: [], instructionFollow: [], completeness: [], clarity: [], verifiability: [],
  }
  const variantVotes = new Map<string, { wins: number; losses: number; ties: number; bothBad: number }>()
  let flagged = 0, checked = 0, unchecked = 0, reportedCost = 0, estimatedCost = 0
  let agreements = 0, paired = 0, firstWins = 0, decisive = 0
  let selfWins = 0, selfSamples = 0, longerWins = 0, longerSamples = 0
  for (const row of projected) {
    for (const side of ['a', 'b'] as const) {
      const modelId = row[`model_${side}_id`]
      if (filters.model && modelId !== filters.model) continue
      if (filters.variant && (side === 'b' ? row.prompt_variant_b ?? row.prompt_variant : row.prompt_variant) !== filters.variant) continue
      const result = measuredResponse(row, side)
      const op = operation.get(modelId) ?? { latencies: [], tokens: 0, tokenSamples: 0, reportedCost: 0, reported: 0 }
      operation.set(modelId, op)
      if (result.latencyMs !== null) op.latencies.push(result.latencyMs)
      if (result.tokens !== null) { op.tokens += result.tokens; op.tokenSamples++ }
      if (result.source === 'api' && result.costUsd !== null) {
        op.reportedCost += result.costUsd
        op.reported++
        reportedCost += result.costUsd
      } else if (result.source === 'estimated' && result.costUsd !== null) estimatedCost += result.costUsd
      if (result.source in costSources) costSources[result.source as keyof typeof costSources]++
      if (result.costUsd !== null) addCost(row.generated_at?.slice(0, 10) ?? pairDay(row.id), result.costUsd)
      if (row.hallucination_checked === 1) {
        checked++
        flagged += Number(row[`model_${side}_hallucinated`] === 1)
      } else unchecked++
      const scores = row.vote ? openRubric(row[`rubric_${side}`]) : null
      if (scores) for (const criterion of rubricKeys) rubric[criterion].push(scores[criterion])
      if (row.prompt_variant_b && row.model_a_id === row.model_b_id && row.vote) {
        const variant = side === 'a' ? row.prompt_variant : row.prompt_variant_b
        const tally = variantVotes.get(variant) ?? { wins: 0, losses: 0, ties: 0, bothBad: 0 }
        variantVotes.set(variant, tally)
        if (row.vote === 'tie') tally.ties++
        else if (row.vote === 'both_bad') tally.bothBad++
        else if (sideWon(row.vote) === side) tally.wins++
        else tally.losses++
      }
    }
    const evaluation = latest.get(row.id)?.judgment
    if (!evaluation) continue
    const actualVote = original.get(row.id)
    if (actualVote?.vote_source === 'human' && actualVote.vote) {
      paired++
      agreements += Number(evaluation.vote === actualVote.vote)
    }
    const winner = sideWon(evaluation.vote)
    if (!winner) continue
    decisive++
    firstWins += Number(winner === evaluation.firstAnswer)
    const lengthDifference = row.model_a_content.length - row.model_b_content.length
    if (lengthDifference !== 0) {
      longerSamples++
      longerWins += Number(winner === (lengthDifference > 0 ? 'a' : 'b'))
    }
    const ownA = row.model_a_id === evaluation.judgeModel
    const ownB = row.model_b_id === evaluation.judgeModel
    if (ownA !== ownB) {
      selfSamples++
      selfWins += Number(winner === (ownA ? 'a' : 'b'))
    }
  }
  let judgeReported = 0, judgeReportedCount = 0, judgeEstimated = 0, judgeEstimatedCount = 0
  const matchedOrders = new Map<string, Partial<Record<'a' | 'b', VoteResult>>>()
  for (const item of evaluations) {
    const result = JSON.parse(item.result) as JudgeResult
    const key = JSON.stringify([item.pair_id, result.judgeModel, result.judgePromptVersion])
    const orders = matchedOrders.get(key) ?? {}
    orders[result.firstAnswer] = result.vote
    matchedOrders.set(key, orders)
    if (result.costSource === 'api' && result.costUsd !== null) { judgeReported += result.costUsd; judgeReportedCount++ }
    if (result.costSource === 'estimated' && result.costUsd !== null) { judgeEstimated += result.costUsd; judgeEstimatedCount++ }
  }
  let orderTrials = 0, orderChanges = 0
  for (const orders of matchedOrders.values()) {
    if (orders.a && orders.b) {
      orderTrials++
      orderChanges += Number(orders.a !== orders.b)
    }
  }
  const generationEvents = db.prepare(`SELECT g.* FROM generation_events g
    JOIN arena_pairs p ON p.id=g.pair_id JOIN tasks t ON t.id=p.task_id
    WHERE ${clauses.join(' AND ')}
      AND (?='' OR (CASE g.side WHEN 'a' THEN p.model_a_id ELSE p.model_b_id END)=?)
      AND (?='' OR (CASE g.side WHEN 'a' THEN p.prompt_variant ELSE COALESCE(p.prompt_variant_b,p.prompt_variant) END)=?)
    ORDER BY g.id`).all(...params, filters.model, filters.model, filters.variant, filters.variant) as Array<{
      success: number; metadata: string; [key: string]: unknown
    }>
  let calls = generationEvents.length
  let failures = generationEvents.filter(event => !event.success).length
  if ((filters.origin === 'all' || filters.origin === 'live') && !filters.model && !filters.variant) {
    const count = db.prepare(`SELECT COUNT(*) AS calls, COUNT(*) FILTER (WHERE g.success=0) AS failures
      FROM generation_events g LEFT JOIN tasks t ON t.id=g.task_id
      WHERE (?='' OR g.experiment_id=?) AND (?='' OR t.category=?)`)
      .get(filters.experiment, filters.experiment, filters.category, filters.category) as { calls: number; failures: number }
    calls = count.calls
    failures = count.failures
  }
  const limitedReadings = [...operation.entries()].map(([modelId, item]) => ({
    modelId, meanMs: average(item.latencies), medianMs: median(item.latencies),
    latencySamples: item.latencies.length, tokens: item.tokenSamples ? item.tokens : null,
    tokenSamples: item.tokenSamples, reportedCostUsd: item.reported ? item.reportedCost : null,
  }))
  return {
    ...filters, leaderboard,
    categories: data.categories.map(row => ({ category: row.category, avgScore: row.avg_score,
      comparisons: row.comparisons, hallucinations: row.hallucinations })),
    variants: data.variants.filter(row => !filters.variant || row.variant === filters.variant).map(row => ({
      variant: row.variant, avgScore: row.avg_score, avgLatency: row.avg_latency,
      winRate: null, hallucinations: row.hallucinations, controlled: variantVotes.get(row.variant) ?? null,
    })),
    daily: data.daily.map(day => ({ ...day, cost: dailyCosts.get(day.day) ?? null })),
    overview: {
      totalComparisons: projected.filter(row => row.vote).length,
      totalCostUsd: dailyCosts.size ? [...dailyCosts.values()].reduce((sum, cost) => sum + cost, 0) : null,
      reportedCostUsd: costSources.api ? reportedCost : null, estimatedCostUsd: costSources.estimated ? estimatedCost : null,
      judgeReportedCostUsd: judgeReportedCount ? judgeReported : null,
      judgeEstimatedCostUsd: judgeEstimatedCount ? judgeEstimated : null,
      avgHallucinationRate: checked ? flagged / checked : null, hallucinationChecked: checked,
      hallucinationFlagged: flagged, hallucinationUnchecked: unchecked,
      topModelId: leaderboard[0]?.modelId ?? null, topElo: leaderboard[0]?.elo ?? null,
      costSources, generationCalls: calls, generationFailures: failures,
    },
    operations: limitedReadings,
    rubric: rubricKeys.map(key => ({ key, label: RUBRIC_LABELS[key], mean: average(rubric[key]), n: rubric[key].length })),
    controlledVariants: [...variantVotes.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([variant, stats]) => ({ variant, ...stats })),
    agreement: { matches: agreements, pairs: paired },
    judgeBias: { firstWins, decisive, selfWins, selfSamples, longerWins, longerSamples, orderTrials, orderChanges },
    pairs: rows.map(mapPair),
    generationEvents: generationEvents.map(event => ({ ...event, metadata: JSON.parse(event.metadata) })),
  }
}
