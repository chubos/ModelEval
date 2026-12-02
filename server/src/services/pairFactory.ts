import {
  db,
  rebuildAnalyticsFromPairs,
  ensureExperimentExists,
  ensureModelExists,
  ensureTaskExists,
  type ArenaPairRow,
} from '../db.ts'
import { randomInt, randomUUID } from 'node:crypto'
import { getTask } from './benchmark.ts'
import { callLlmChat, resolveModelName, type LlmCompletionResult } from './llm.ts'
import type { BenchmarkTask, GenerationMetadata, PromptVariantId } from '../types/index.ts'

export type PromptTemplate = { template: string; version: number }

export function getPromptTemplate(id: PromptVariantId): PromptTemplate {
  const row = db.prepare('SELECT template, version FROM prompt_variants WHERE id=?').get(id) as PromptTemplate | undefined
  if (!row) throw new Error('Nieznany wariant promptu.')
  return row
}

export function renderPrompt(variant: PromptTemplate, taskContent: string): string {
  const template = variant.template.includes('{{task}}') ? variant.template : `${variant.template}\n\n{{task}}`
  return template.replace(/{{(task|criteria)}}/g, (_match, field: string) => (
    field === 'task' ? taskContent : 'Zgodność z poleceniem i poprawność merytoryczna.'
  ))
}

export async function generateArenaPair(opts: {
  taskId: string
  taskContent: string
  taskTitle?: string
  experimentId: string
  experimentName?: string
  promptVariant: PromptVariantId
  promptVariantB?: PromptVariantId
  modelAId: string
  modelBId: string
  temperature?: number
  maxTokens?: number
  apiKey?: string
  baseUrl?: string
  blind?: boolean
  pairId?: string
  maxAttempts?: number
  taskSnapshot?: BenchmarkTask
  templateA?: PromptTemplate
  templateB?: PromptTemplate
}): Promise<ArenaPairRow> {
  const modelAId = resolveModelName(opts.modelAId)
  const modelBId = opts.promptVariantB ? modelAId : resolveModelName(opts.modelBId)
  ensureModelExists(modelAId)
  ensureModelExists(modelBId)
  ensureExperimentExists(opts.experimentId, opts.experimentName)
  ensureTaskExists(opts.taskId, opts.taskTitle, opts.taskContent)
  const task = opts.taskSnapshot ?? getTask(opts.taskId)
  const taskSnapshot = task
    ? JSON.stringify({ ...task, content: opts.taskContent })
    : null

  const templateA = opts.templateA ?? getPromptTemplate(opts.promptVariant)
  const templateB = opts.promptVariantB ? opts.templateB ?? getPromptTemplate(opts.promptVariantB) : templateA
  const promptA = renderPrompt(templateA, opts.taskContent)
  const promptB = templateB === templateA ? promptA : renderPrompt(templateB, opts.taskContent)
  const config = { apiKey: opts.apiKey, baseUrl: opts.baseUrl, temperature: opts.temperature,
    maxTokens: opts.maxTokens, maxAttempts: opts.maxAttempts }

  const pairId = opts.pairId ?? `pair-${randomUUID()}`
  const generatedAt = new Date().toISOString()
  const [resA, resB] = await Promise.allSettled([
    callLlmChat([{ role: 'user', content: promptA }], { ...config, model: modelAId }),
    callLlmChat([{ role: 'user', content: promptB }], { ...config, model: modelBId }),
  ])
  function metadata(requested: string, promptVersion: number, result?: LlmCompletionResult): GenerationMetadata {
    return {costSource: result?.costSource ?? 'unknown', usageKnown: result?.usageKnown ?? false,
      promptVersion,
      requestedModelId: requested, actualModelId: result?.modelId ?? null, provider: result?.provider ?? null,
      generationId: result?.generationId ?? null, finishReason: result?.finishReason ?? null,
      attempts: result?.attempts ?? null, temperature: opts.temperature ?? 0.2, maxTokens: opts.maxTokens ?? 1024,
      latencyMs: result?.latencyMs ?? null, tokensIn: result?.usageKnown ? result.tokensIn : null,
      tokensOut: result?.usageKnown ? result.tokensOut : null}
  }
  const metaA = metadata(modelAId, templateA.version, resA.status === 'fulfilled' ? resA.value : undefined)
  const metaB = metadata(modelBId, templateB.version, resB.status === 'fulfilled' ? resB.value : undefined)
  const log = db.prepare(`INSERT INTO generation_events(pair_id,side,experiment_id,task_id,created_at,requested_model,success,metadata,cost_usd,error) VALUES (?,?,?,?,?,?,?,?,?,?)`)
  db.transaction(() => {
    for (const [side, model, result, meta] of [['a',modelAId,resA,metaA],['b',modelBId,resB,metaB]] as const) {
      const success = result.status === 'fulfilled' && !result.value.error
      // Store a generic failure label rather than arbitrary provider text containing private data.
      log.run(pairId,side,opts.experimentId,opts.taskId,generatedAt,model,success?1:0,JSON.stringify(meta),success && meta.costSource !== 'unknown' && result.status === 'fulfilled' ? result.value.costUsd : null,success?null:'Generowanie nieudane')
    }
  })()
  if (resA.status === 'rejected' || resB.status === 'rejected' || resA.value.error || resB.value.error) {
    const details = [resA,resB].map((r,i) => r.status === 'rejected' ? `${i===0?'A':'B'}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}` : r.value.error).filter(Boolean)
    throw new Error(`Błąd API modelu — para nie została zapisana: ${details.join(' | ')}`)
  }
  const outcomeA = resA.value, outcomeB = resB.value
  if (opts.promptVariantB && outcomeA.modelId !== outcomeB.modelId) {
    throw new Error('Dostawca zwrócił różne modele. Porównanie wariantów wymaga tego samego modelu.')
  }
  ensureModelExists(outcomeA.modelId)
  ensureModelExists(outcomeB.modelId)
  const leftIsA = randomInt(2)

  const pairRow: ArenaPairRow = {
    id: pairId,
    blind: opts.blind === false ? 0 : 1,
    origin: 'live', generated_at: generatedAt, model_a_meta: JSON.stringify(metaA), model_b_meta: JSON.stringify(metaB),
    task_id: opts.taskId,
    experiment_id: opts.experimentId,
    prompt_variant: opts.promptVariant,
    prompt_variant_b: opts.promptVariantB ?? null,
    prompt_text: promptA,
    prompt_text_b: opts.promptVariantB ? promptB : null,
    task_text: opts.taskContent,
    task_snapshot: taskSnapshot,
    model_a_id: outcomeA.modelId,
    model_a_content: outcomeA.content,
    model_a_latency_ms: outcomeA.latencyMs,
    model_a_tokens_in: outcomeA.tokensIn,
    model_a_tokens_out: outcomeA.tokensOut,
    model_a_cost_usd: outcomeA.costUsd,
    model_a_hallucinated: 0,
    model_a_error: outcomeA.error ?? null,
    model_b_id: outcomeB.modelId,
    model_b_content: outcomeB.content,
    model_b_latency_ms: outcomeB.latencyMs,
    model_b_tokens_in: outcomeB.tokensIn,
    model_b_tokens_out: outcomeB.tokensOut,
    model_b_cost_usd: outcomeB.costUsd,
    model_b_hallucinated: 0,
    model_b_error: outcomeB.error ?? null,
    left_is_a: leftIsA,
    vote: null,
    rubric_a: null,
    rubric_b: null,
    judged_at: null,
  }

  db.prepare(`
    INSERT INTO arena_pairs (
      id, task_id, experiment_id, prompt_variant, prompt_text, prompt_variant_b, prompt_text_b, task_text, task_snapshot,
      origin, generated_at, model_a_meta, model_b_meta,
      model_a_id, model_a_content, model_a_latency_ms, model_a_tokens_in, model_a_tokens_out,
      model_a_cost_usd, model_a_hallucinated, model_a_error,
      model_b_id, model_b_content, model_b_latency_ms, model_b_tokens_in, model_b_tokens_out,
      model_b_cost_usd, model_b_hallucinated, model_b_error,
      left_is_a, vote, rubric_a, rubric_b, judged_at, blind
    ) VALUES (
      @id, @task_id, @experiment_id, @prompt_variant, @prompt_text, @prompt_variant_b, @prompt_text_b, @task_text, @task_snapshot,
      @origin, @generated_at, @model_a_meta, @model_b_meta,
      @model_a_id, @model_a_content, @model_a_latency_ms, @model_a_tokens_in, @model_a_tokens_out,
      @model_a_cost_usd, @model_a_hallucinated, @model_a_error,
      @model_b_id, @model_b_content, @model_b_latency_ms, @model_b_tokens_in, @model_b_tokens_out,
      @model_b_cost_usd, @model_b_hallucinated, @model_b_error,
      @left_is_a, @vote, @rubric_a, @rubric_b, @judged_at, @blind
    )
  `).run(pairRow)

  rebuildAnalyticsFromPairs()
  return pairRow
}
