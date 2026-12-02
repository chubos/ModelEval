import type { ArenaPairRow } from '../db.ts'
import type { RubricScores } from '../types/index.ts'

const keys = ['correctness', 'instructionFollow', 'completeness', 'clarity', 'verifiability'] as const
const weights = [0.35, 0.25, 0.2, 0.1, 0.1]
export function isRubric(value: unknown): value is RubricScores {
  return !!value && typeof value === 'object' && keys.every(k => {
    const v = (value as Record<string, unknown>)[k]
    return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5
  })
}
export function weightedRubric(scores: RubricScores): number {
  return keys.reduce((s, k, i) => s + scores[k] * weights[i], 0)
}
function parseScore(raw: string | null): number | null {
  try { const v: unknown = JSON.parse(raw ?? 'null'); return isRubric(v) ? weightedRubric(v) : null } catch { return null }
}
const mean = (sum: number, n: number) => n ? sum / n : 0
const nonnegative = (v: number) => Number.isFinite(v) && v >= 0 ? v : 0
export function pairDay(id: string): string {
  const m = /^pair-(\d{13})-/.exec(id)
  if (!m) return 'nieznana'
  const d = new Date(Number(m[1])); return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : 'nieznana'
}
export type AnalyticsPair = ArenaPairRow & { category: string; hallucination_checked?: number }
export type JudgeCost = { created_at: string; cost: number }
function bucket() { return { scoreSum: 0, scoreCount: 0, latencySum: 0, latencyCount: 0, hall: 0, checked: 0, comparisons: 0 } }
function modelBucket() { return { ...bucket(), wins: 0, losses: 0, ties: 0, bothBad: 0, elo: 1200, cost: 0, attempts: 0, errors: 0, categories: new Map<string, ReturnType<typeof bucket>>() } }
function get<K, V>(map: Map<K, V>, key: K, create: () => V): V { let v = map.get(key); if (v === undefined) { v = create(); map.set(key, v) } return v }
const validVote = (v: unknown) => ['a_wins', 'b_wins', 'tie', 'both_bad'].includes(String(v))
const expected = (a: number, b: number) => 1 / (1 + 10 ** ((b - a) / 400))
export function calculateAnalytics(rows: AnalyticsPair[], judgeCosts: JudgeCost[] = [], useSelectedAssessment = false) {
  const models = new Map<string, ReturnType<typeof modelBucket>>()
  const categories = new Map<string, ReturnType<typeof bucket>>()
  const variants = new Map<string, ReturnType<typeof bucket>>()
  const daily = new Map<string, { cost: number; comparisons: number }>()
  // Chronologia ocen, bez zmiany zapisanych dat. Id rozstrzyga remis czasu.
  const ordered = [...rows].sort((a,b) => (a.judged_at ?? '').localeCompare(b.judged_at ?? '') || a.id.localeCompare(b.id))
  for (const row of ordered) {
    const a = get(models, row.model_a_id, modelBucket), b = get(models, row.model_b_id, modelBucket)
    const cat = get(categories, row.category, bucket)
    const firstVariant = get(variants, row.prompt_variant, bucket)
    const secondVariant = row.prompt_variant_b ? get(variants, row.prompt_variant_b, bucket) : firstVariant
    const day = get(daily, row.generated_at?.slice(0, 10) ?? pairDay(row.id), () => ({cost: 0, comparisons: 0}))
    const judged = validVote(row.vote) && !row.model_a_error && !row.model_b_error &&
      (useSelectedAssessment || row.origin !== 'live' || row.vote_source === 'human')
    if (judged) {
      cat.comparisons++
      firstVariant.comparisons++
      if (firstVariant !== secondVariant) secondVariant.comparisons++
      day.comparisons++
    }
    for (const side of ['a','b'] as const) {
      const m = side === 'a' ? a : b
      const err = row[`model_${side}_error`]
      const cost = nonnegative(row[`model_${side}_cost_usd`]); m.cost += cost; day.cost += cost
      m.attempts++; if (err) { m.errors++; continue }
      const cb = get(m.categories, row.category, bucket)
      for (const target of [m, cat, side === 'a' ? firstVariant : secondVariant, cb]) {
        target.latencySum += nonnegative(row[`model_${side}_latency_ms`]); target.latencyCount++
        if (judged) {
          const score = parseScore(row[`rubric_${side}`]); if (score !== null) { target.scoreSum += score; target.scoreCount++ }
        }
        // Legacy flags are not verified; only explicit successful judge checks count.
        if (row.hallucination_checked === 1) { target.checked++; target.hall += row[`model_${side}_hallucinated`] === 1 ? 1 : 0 }
      }
    }
    if (!judged || row.model_a_id === row.model_b_id) continue
    if (row.vote === 'both_bad') { a.bothBad++; b.bothBad++; continue }
    const result = row.vote === 'a_wins' ? 1 : row.vote === 'b_wins' ? 0 : 0.5
    if (result === 1) { a.wins++; b.losses++ } else if (result === 0) { a.losses++; b.wins++ } else { a.ties++; b.ties++ }
    const delta = 24 * (result - expected(a.elo, b.elo)); a.elo += delta; b.elo -= delta
  }
  for (const j of judgeCosts) get(daily, /^\d{4}-\d{2}-\d{2}/.test(j.created_at) ? j.created_at.slice(0,10) : 'nieznana', () => ({cost:0,comparisons:0})).cost += nonnegative(j.cost)
  return {
    leaderboard: [...models].map(([model_id,m]) => ({model_id,wins:m.wins,losses:m.losses,ties:m.ties,both_bad:m.bothBad,elo:m.elo,avg_score:mean(m.scoreSum,m.scoreCount),score_count:m.scoreCount,avg_latency_ms:mean(m.latencySum,m.latencyCount),total_cost_usd:m.cost,hallucination_rate:mean(m.hall,m.checked),hallucination_checked:m.checked,hallucination_count:m.hall,error_rate:mean(m.errors,m.attempts),category_scores:JSON.stringify(Object.fromEntries([...m.categories].filter(([,c])=>c.scoreCount>0).map(([k,c])=>[k,mean(c.scoreSum,c.scoreCount)])))})),
    categories: [...categories].filter(([,c])=>c.scoreCount>0).map(([category,c])=>({category,avg_score:mean(c.scoreSum,c.scoreCount),comparisons:c.comparisons,hallucinations:c.hall})),
    variants: [...variants].filter(([,v])=>v.scoreCount>0).map(([variant,v])=>({variant,avg_score:mean(v.scoreSum,v.scoreCount),win_rate:0,hallucinations:mean(v.hall,v.checked),avg_latency:mean(v.latencySum,v.latencyCount)})),
    daily: [...daily].sort(([a],[b])=>a.localeCompare(b)).map(([day,v])=>({day,...v})),
  }
}
