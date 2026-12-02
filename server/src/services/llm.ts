export interface LlmRequestConfig {
  maxAttempts?: number
  apiKey?: string
  baseUrl?: string
  model: string
  temperature?: number
  maxTokens?: number
}

export interface LlmCompletionResult {
  content: string
  latencyMs: number
  tokensIn: number
  tokensOut: number
  costUsd: number
  modelId: string
  error?: string
  costSource?: 'api' | 'estimated' | 'unknown'
  usageKnown?: boolean
  requestedModelId?: string
  provider?: string
  generationId?: string
  finishReason?: string
  attempts?: number
}

// Ceny orientacyjne za 1M tokenów (prompt / completion w USD) dla popularnych modeli,
// do estymacji kosztu jeśli API OpenRouter nie zwróci dokładnego kosztu
const MODEL_PRICING: Record<string, { promptPer1M: number; completionPer1M: number }> = {
  'google/gemma-4-31b-it:free': { promptPer1M: 0, completionPer1M: 0 },
  'meta-llama/llama-3.1-8b-instruct': { promptPer1M: 0.02, completionPer1M: 0.04 },
  'openai/gpt-5-nano': { promptPer1M: 0.05, completionPer1M: 0.4 },
  'openai/gpt-4o-mini': { promptPer1M: 0.15, completionPer1M: 0.6 },
  'deepseek/deepseek-chat': { promptPer1M: 0.26, completionPer1M: 1.03 },
  'google/gemini-2.5-flash': { promptPer1M: 0.3, completionPer1M: 2.5 },
  'google/gemini-3.5-flash': { promptPer1M: 1.5, completionPer1M: 9.0 },
  'mistralai/mistral-large-2512': { promptPer1M: 0.5, completionPer1M: 1.5 },
  'meta-llama/llama-3.3-70b-instruct': { promptPer1M: 0.71, completionPer1M: 0.71 },
  'openai/gpt-4o': { promptPer1M: 2.5, completionPer1M: 10.0 },
  'anthropic/claude-sonnet-4.5': { promptPer1M: 3.0, completionPer1M: 15.0 },
  // legacy
  'mistralai/mistral-large-2411': { promptPer1M: 2.0, completionPer1M: 6.0 },
  'google/gemini-2.5-pro': { promptPer1M: 1.25, completionPer1M: 10.0 },
}

// Mapowanie starych/uproszczonych identyfikatorów na pełne nazwy OpenRouter
export const MODEL_ALIASES: Record<string, string> = {
  'gpt-4o': 'openai/gpt-4o',
  'gpt-4o-mini': 'openai/gpt-4o-mini',
  'claude-3.5': 'anthropic/claude-sonnet-4.5',
  'claude-3.5-sonnet': 'anthropic/claude-sonnet-4.5',
  'anthropic/claude-3.5-sonnet': 'anthropic/claude-sonnet-4.5',
  'gemini-1.5': 'google/gemini-3.5-flash',
  'gemini-2.5-flash': 'google/gemini-3.5-flash',
  'google/gemini-2.5-flash': 'google/gemini-3.5-flash',
  'gemini-3.5-flash': 'google/gemini-3.5-flash',
  'llama-3.1-70b': 'meta-llama/llama-3.3-70b-instruct',
  'mistral-large': 'mistralai/mistral-large-2512',
  'mistralai/mistral-large-2411': 'mistralai/mistral-large-2512',
  'qwen-2.5-72b': 'qwen/qwen-2.5-72b-instruct',
}

export function resolveModelName(model: string): string {
  if (typeof model !== 'string') return ''
  const trimmed = model.trim()
  return Object.hasOwn(MODEL_ALIASES, trimmed) ? MODEL_ALIASES[trimmed] : trimmed
}

export function estimateLlmCostUsd(model: string, inputBytes: number, maxOutputTokens: number): number | null {
  if (model.endsWith(':free')) return 0
  if (!Object.hasOwn(MODEL_PRICING, model)) return null
  const price = MODEL_PRICING[model]
  return ((inputBytes + 100) * price.promptPer1M + maxOutputTokens * price.completionPer1M) / 1_000_000
}

export function normalizeBaseUrl(inputUrl?: string): string {
  const defaultUrl = 'https://openrouter.ai/api/v1'
  let url = (inputUrl || process.env.OPENROUTER_BASE_URL || process.env.OPENAI_BASE_URL || defaultUrl).trim()
  
  // Usuń końcowe ukośniki
  url = url.replace(/\/+$/, '')
  
  // Jeśli użytkownik wpisał pełny endpoint kończący się na /chat/completions, usuń go aby zachować spójność
  if (url.endsWith('/chat/completions')) {
    url = url.substring(0, url.length - '/chat/completions'.length)
  }
  
  return url
}

export function resolveApiKey(providedKey?: string): string {
  const key = (
    providedKey ||
    process.env.OPENROUTER_API_KEY ||
    process.env.OPENAI_API_KEY ||
    ''
  ).trim()
  return key
}

const REQUEST_TIMEOUT_MS = 60_000
const MAX_ATTEMPTS = 3
const MAX_RETRY_WAIT_MS = 15_000

type JsonRecord = Record<string, unknown>

function record(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : {}
}

function nonnegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value : undefined
}

function tokenCount(value: unknown): number | undefined {
  const count = nonnegative(value)
  return count !== undefined && Number.isSafeInteger(count) ? count : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function safeDetail(value: unknown, apiKey: string): string {
  const text = stringValue(value) ?? 'Brak szczegółów od dostawcy'
  return (apiKey ? text.split(apiKey).join('[UKRYTO]') : text)
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, '[UKRYTO]')
    .slice(0, 600)
}

function parseJson(text: string): JsonRecord | undefined {
  try { return record(JSON.parse(text)) } catch { return undefined }
}

function retryDelay(response: Response, attempt: number, data: JsonRecord): number | undefined {
  const source = stringValue(record(record(data.error).metadata).limit_source) ?? ''
  if (/daily|day|credit|key_limit|quota/i.test(source)) return undefined
  const raw = response.headers.get('retry-after')
  let wait = 1000 * 2 ** (attempt - 1)
  if (raw !== null) {
    const seconds = Number(raw)
    const parsed = raw.trim() !== '' && Number.isFinite(seconds)
      ? seconds * 1000 : Date.parse(raw) - Date.now()
    if (Number.isFinite(parsed)) wait = Math.max(wait, parsed)
  } else {
    const reset = response.headers.get('x-ratelimit-reset')
    if (reset) {
      const n = Number(reset)
      if (Number.isFinite(n) && n > 0) {
        const epochMs = n >= 1e12 ? n : n >= 1e9 ? n * 1000 : undefined
        if (epochMs !== undefined) wait = Math.max(wait, epochMs - Date.now())
      }
    }
  }
  return wait <= MAX_RETRY_WAIT_MS ? wait : undefined
}

function apiError(status: number, model: string, detail: string): Error {
  const labels: Record<number, string> = {
    400: 'Nieprawidłowe parametry zapytania',
    401: 'Błąd autoryzacji: sprawdź klucz API',
    402: 'Brak środków lub osiągnięto limit wydatków',
    403: 'Brak uprawnień do wykonania zapytania',
    404: 'Nie znaleziono modelu lub endpointu',
    429: 'Przekroczono limit zapytań lub dostawca jest przeciążony',
    500: 'Błąd wewnętrzny dostawcy',
    502: 'Błąd bramy dostawcy',
    503: 'Dostawca chwilowo niedostępny',
    504: 'Przekroczono czas oczekiwania u dostawcy',
  }
  return new Error(`${labels[status] ?? 'Błąd API'} (${status}, model: ${model}). Szczegóły: ${detail}`)
}

export async function callLlmChat(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  config: LlmRequestConfig,
): Promise<LlmCompletionResult> {
  if ((config.apiKey != null && typeof config.apiKey !== 'string') ||
      (config.baseUrl != null && typeof config.baseUrl !== 'string')) {
    throw new Error('Klucz API i Base URL muszą być tekstem.')
  }
  const baseUrl = normalizeBaseUrl(config.baseUrl)
  const apiKey = config.apiKey?.trim() || (baseUrl === normalizeBaseUrl() ? resolveApiKey() : '')
  let url: URL
  try { url = new URL(baseUrl) } catch { throw new Error('Nieprawidłowy adres Base URL.') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Base URL musi być adresem HTTP(S) bez danych logowania, parametrów i fragmentu.')
  }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol === 'http:' && !isLocal) {
    throw new Error('Nieszyfrowane HTTP jest dozwolone tylko dla lokalnego API.')
  }
  if (!apiKey && !isLocal) {
    throw new Error('Brak klucza API dla wybranego adresu. Podaj klucz dostawcy w Ustawieniach.')
  }
  const endpoint = `${baseUrl}/chat/completions`
  const isOpenRouter = ['openrouter.ai', 'eu.openrouter.ai', 'us.openrouter.ai'].includes(url.hostname)
  const model = resolveModelName(config.model)
  if (!model) throw new Error('Nie określono nazwy modelu.')
  const temperature = config.temperature ?? 0.2
  const maxTokens = config.maxTokens ?? 1024
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw new Error('Temperatura musi należeć do zakresu 0–2.')
  }
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) {
    throw new Error('Limit tokenów musi być dodatnią liczbą całkowitą.')
  }
  if (!Array.isArray(messages) || !messages.length || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim())) {
    throw new Error('Zapytanie zawiera nieprawidłowe lub puste wiadomości.')
  }
  const payload = {
    model, messages, temperature, max_tokens: maxTokens,
    ...(isOpenRouter ? { usage: { include: true } } : {}),
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  if (isOpenRouter) {
    headers['HTTP-Referer'] = 'http://localhost:5173'
    headers['X-Title'] = 'ModelEval Arena'
  }
  const start = performance.now()
  const maxAttempts = config.maxAttempts ?? MAX_ATTEMPTS
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    let response: Response
    let raw: string
    try {
      response = await fetch(endpoint, {
        method: 'POST', headers, body: JSON.stringify(payload),
        signal: controller.signal, redirect: 'error',
      })
      raw = await response.text()
    } catch (err: unknown) {
      if (controller.signal.aborted) throw new Error(`Timeout (60 s) dla modelu ${model}.`)
      throw new Error(`Błąd połączenia z API (${model}): ${safeDetail(err instanceof Error ? err.message : err, apiKey)}`)
    } finally {
      clearTimeout(timer)
    }
    const data = parseJson(raw)
    if (!response.ok) {
      const errorBody = data ?? {}
      const error = record(errorBody.error)
      const detail = safeDetail(error.message ?? errorBody.message ?? raw, apiKey)
      const delay = retryDelay(response, attempt, errorBody)
      if ([429, 503].includes(response.status) && attempt < maxAttempts && delay !== undefined) {
        await new Promise<void>(resolve => setTimeout(resolve, delay))
        continue
      }
      throw apiError(response.status, model, detail)
    }
    if (!data) throw new Error(`API zwróciło nieprawidłowy JSON (${model}).`)
    if (data.error != null) {
      throw new Error(`Błąd w odpowiedzi API (${model}): ${safeDetail(record(data.error).message ?? data.error, apiKey)}`)
    }
    const choice = record(Array.isArray(data.choices) ? data.choices[0] : undefined)
    if (choice.error != null || choice.finish_reason === 'error') {
      throw new Error(`Generowanie zakończone błędem (${model}): ${safeDetail(record(choice.error).message, apiKey)}`)
    }
    const content = stringValue(record(choice.message).content)
    if (!content) {
      const finish = safeDetail(choice.finish_reason, apiKey)
      if (choice.finish_reason === 'length') {
        throw new Error(`Model ${model} wyczerpał limit tokenów wyjściowych (finish_reason: length). Zwiększ maxTokens lub wybierz inny model.`)
      }
      throw new Error(`Model ${model} zwrócił pustą odpowiedź (finish_reason: ${finish}).`)
    }
    const usage = record(data.usage)
    const input = tokenCount(usage.prompt_tokens)
    const output = tokenCount(usage.completion_tokens)
    const tokensIn = input ?? 0
    const tokensOut = output ?? 0
    const usageKnown = input !== undefined && output !== undefined
    const actualModel = stringValue(data.model) ?? model
    let costUsd = 0
    let costSource: NonNullable<LlmCompletionResult['costSource']> = 'unknown'
    const reportedCost = nonnegative(usage.cost) ?? nonnegative(usage.total_cost)
    if (reportedCost !== undefined) {
      costUsd = reportedCost
      costSource = 'api'
    } else if (isOpenRouter && (model.endsWith(':free') || model === 'openrouter/free')) {
      costSource = 'estimated'
    } else if (isOpenRouter && usageKnown && Object.hasOwn(MODEL_PRICING, actualModel)) {
      const price = MODEL_PRICING[actualModel]
      costUsd = (tokensIn * price.promptPer1M + tokensOut * price.completionPer1M) / 1_000_000
      costSource = 'estimated'
    }
    return {
      content,
      latencyMs: Math.round(performance.now() - start),
      tokensIn, tokensOut, costUsd, costSource, usageKnown,
      modelId: actualModel, requestedModelId: model,
      provider: stringValue(data.provider), generationId: stringValue(data.id),
      finishReason: stringValue(choice.finish_reason), attempts: attempt,
    }
  }
  throw new Error(`Nie udało się uzyskać odpowiedzi modelu ${model}.`)
}
