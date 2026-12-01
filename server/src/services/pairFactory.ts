import {
  db,
  rebuildAnalyticsFromPairs,
  ensureExperimentExists,
  ensureModelExists,
  ensureTaskExists,
  type ArenaPairRow,
} from '../db.ts'
import { randomUUID } from 'node:crypto'
import { callLlmChat, resolveModelName, type LlmCompletionResult } from './llm.ts'
import type { GenerationMetadata, PromptVariantId } from '../types/index.ts'

export async function generateArenaPair(opts: {
  taskId: string
  taskContent: string
  taskTitle?: string
  criteria?: string
  experimentId: string
  experimentName?: string
  promptVariant: PromptVariantId
  modelAId: string
  modelBId: string
  temperature?: number
  maxTokens?: number
  apiKey?: string
  baseUrl?: string
}): Promise<ArenaPairRow> {
  const modelAId = resolveModelName(opts.modelAId)
  const modelBId = resolveModelName(opts.modelBId)
  ensureModelExists(modelAId)
  ensureModelExists(modelBId)
  ensureExperimentExists(opts.experimentId, opts.experimentName)
  ensureTaskExists(opts.taskId, opts.taskTitle, opts.taskContent)

  const variantRow = db
    .prepare(`SELECT template FROM prompt_variants WHERE id = ?`)
    .get(opts.promptVariant) as { template: string } | undefined
  const template = variantRow?.template ?? '{{task}}'

  let renderedPrompt = template.replace('{{task}}', opts.taskContent)
  if (renderedPrompt.includes('{{criteria}}')) {
    renderedPrompt = renderedPrompt.replace(
      '{{criteria}}',
      opts.criteria ?? 'Ogólna poprawność i precyzja',
    )
  }

  const messages: Array<{ role: 'user'; content: string }> = [
    { role: 'user', content: renderedPrompt },
  ]

  const pairId = `pair-${Date.now()}-${randomUUID()}`
  const generatedAt = new Date().toISOString()
  const [resA, resB] = await Promise.allSettled([
    callLlmChat(messages, { model: modelAId, apiKey: opts.apiKey, baseUrl: opts.baseUrl, temperature: opts.temperature, maxTokens: opts.maxTokens }),
    callLlmChat(messages, { model: modelBId, apiKey: opts.apiKey, baseUrl: opts.baseUrl, temperature: opts.temperature, maxTokens: opts.maxTokens }),
  ])
  function metadata(requested: string, result?: LlmCompletionResult): GenerationMetadata {
    return {costSource: result?.costSource ?? 'unknown', usageKnown: result?.usageKnown ?? false,
      requestedModelId: requested, actualModelId: result?.modelId ?? null, provider: result?.provider ?? null,
      generationId: result?.generationId ?? null, finishReason: result?.finishReason ?? null,
      attempts: result?.attempts ?? null, temperature: opts.temperature ?? 0.2, maxTokens: opts.maxTokens ?? 1024,
      latencyMs: result?.latencyMs ?? null, tokensIn: result?.usageKnown ? result.tokensIn : null,
      tokensOut: result?.usageKnown ? result.tokensOut : null}
  }
  const metaA = metadata(modelAId, resA.status === 'fulfilled' ? resA.value : undefined)
  const metaB = metadata(modelBId, resB.status === 'fulfilled' ? resB.value : undefined)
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
  ensureModelExists(outcomeA.modelId)
  ensureModelExists(outcomeB.modelId)
  const leftIsA = Math.random() < 0.5 ? 1 : 0

  const pairRow: ArenaPairRow = {
    id: pairId,
    origin: 'live', generated_at: generatedAt, model_a_meta: JSON.stringify(metaA), model_b_meta: JSON.stringify(metaB),
    task_id: opts.taskId,
    experiment_id: opts.experimentId,
    prompt_variant: opts.promptVariant,
    prompt_text: renderedPrompt,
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
      id, task_id, experiment_id, prompt_variant, prompt_text, origin, generated_at, model_a_meta, model_b_meta,
      model_a_id, model_a_content, model_a_latency_ms, model_a_tokens_in, model_a_tokens_out,
      model_a_cost_usd, model_a_hallucinated, model_a_error,
      model_b_id, model_b_content, model_b_latency_ms, model_b_tokens_in, model_b_tokens_out,
      model_b_cost_usd, model_b_hallucinated, model_b_error,
      left_is_a, vote, rubric_a, rubric_b, judged_at
    ) VALUES (
      @id, @task_id, @experiment_id, @prompt_variant, @prompt_text, @origin, @generated_at, @model_a_meta, @model_b_meta,
      @model_a_id, @model_a_content, @model_a_latency_ms, @model_a_tokens_in, @model_a_tokens_out,
      @model_a_cost_usd, @model_a_hallucinated, @model_a_error,
      @model_b_id, @model_b_content, @model_b_latency_ms, @model_b_tokens_in, @model_b_tokens_out,
      @model_b_cost_usd, @model_b_hallucinated, @model_b_error,
      @left_is_a, @vote, @rubric_a, @rubric_b, @judged_at
    )
  `).run(pairRow)

  rebuildAnalyticsFromPairs()
  return pairRow
}
