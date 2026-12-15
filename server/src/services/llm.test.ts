import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callLlmChat, resolveModelName } from './llm.ts'

const messages = [{ role: 'user' as const, content: 'Ile wynosi 15 × 12?' }]
const config = { apiKey: 'test-key', baseUrl: 'https://openrouter.ai/api/v1', model: 'example/model:free' }
const success = (usage: Record<string, unknown> = {}) => ({
  id: 'gen-test', model: config.model, provider: 'Test',
  choices: [{ message: { content: '180' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 5, ...usage },
})
const json = (data: unknown, status = 200, headers?: HeadersInit) => new Response(JSON.stringify(data), { status, headers })

test('identyfikatory i skróty Gemini 2.5 oraz 3.5 wybierają odpowiednie wersje', () => {
  for (const shortId of ['gemini-2.5-flash', 'gemini-3.5-flash']) {
    const fullId = `google/${shortId}`
    assert.equal(resolveModelName(shortId), fullId)
    assert.equal(resolveModelName(fullId), fullId)
  }
})

test('koszt 0 z API i metadane', async t => {
  t.mock.method(globalThis, 'fetch', async () => json(success({ cost: 0 })))
  const r = await callLlmChat(messages, config)
  assert.equal(r.costUsd, 0)
  assert.equal(r.costSource, 'api')
  assert.equal(r.tokensIn, 10)
  assert.equal(r.tokensOut, 5)
  assert.equal(r.provider, 'Test')
  assert.equal(r.generationId, 'gen-test')
  assert.equal(r.finishReason, 'stop')
})
test('dodatni koszt API ma pierwszeństwo przed estymacją', async t => {
  t.mock.method(globalThis, 'fetch', async () => json(success({ cost: 0.00000123, total_cost: 9 })))
  const r = await callLlmChat(messages, config)
  assert.equal(r.costUsd, 0.00000123)
  assert.equal(r.costSource, 'api')
})
test('darmowy model bez pola kosztu', async t => {
  t.mock.method(globalThis, 'fetch', async () => json(success()))
  const r = await callLlmChat(messages, config)
  assert.equal(r.costUsd, 0)
  assert.equal(r.costSource, 'estimated')
})
test('nieznany koszt nie otrzymuje wymyślonej stawki', async t => {
  t.mock.method(globalThis, 'fetch', async () => json({ ...success(), model: 'example/paid' }))
  const r = await callLlmChat(messages, { ...config, model: 'example/paid' })
  assert.equal(r.costSource, 'unknown')
  assert.equal(r.costUsd, 0)
})
test('pusta odpowiedź jest odrzucana', async t => {
  t.mock.method(globalThis, 'fetch', async () => json({ choices: [{ message: { content: '  ' } }] }))
  await assert.rejects(callLlmChat(messages, config), /pustą odpowiedź/)
})
test('błąd API wewnątrz HTTP 200 jest odrzucany', async t => {
  t.mock.method(globalThis, 'fetch', async () => json({ error: { message: 'provider error' } }))
  await assert.rejects(callLlmChat(messages, config), /provider error/)
})
test('429 jest ponawiany, a liczba prób zapisywana', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => ++calls === 1 ? json({ error: { message: 'busy' } }, 429) : json(success({ cost: 0 })))
  const r = await callLlmChat(messages, config)
  assert.equal(r.attempts, 2)
  assert.equal(calls, 2)
})
test('długi Retry-After nie powoduje przedwczesnego ponowienia', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return json({ error: { message: 'busy' } }, 429, { 'Retry-After': '60' }) })
  await assert.rejects(callLlmChat(messages, config), /429/)
  assert.equal(calls, 1)
})
test('401 nie jest ponawiany, klucz jest maskowany', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return json({ error: { message: 'invalid test-key' } }, 401) })
  await assert.rejects(callLlmChat(messages, config), (e: Error) => e.message.includes('401') && !e.message.includes('test-key'))
  assert.equal(calls, 1)
})
test('błędne parametry nie wywołują API', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => json(success()))
  await assert.rejects(callLlmChat(messages, { ...config, maxTokens: 0 }), /Limit tokenów/)
  assert.equal(mock.mock.callCount(), 0)
})
test('niepoprawny JSON jest odrzucany', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('not-json'))
  await assert.rejects(callLlmChat(messages, config), /nieprawidłowy JSON/)
})

test('klucz serwera jest ograniczony do skonfigurowanego adresu', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer server-key')
    return json(success())
  })
  const { OPENROUTER_BASE_URL, OPENROUTER_API_KEY } = process.env
  t.after(() => {
    if (OPENROUTER_BASE_URL === undefined) delete process.env.OPENROUTER_BASE_URL
    else process.env.OPENROUTER_BASE_URL = OPENROUTER_BASE_URL
    if (OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY
    else process.env.OPENROUTER_API_KEY = OPENROUTER_API_KEY
  })
  process.env.OPENROUTER_BASE_URL = 'https://provider.example/v1'
  process.env.OPENROUTER_API_KEY = 'server-key'
  await assert.rejects(callLlmChat(messages, { model: config.model, baseUrl: 'https://other.example/v1' }), /Brak klucza/)
  assert.equal(mock.mock.callCount(), 0)
  await callLlmChat(messages, { model: config.model, baseUrl: 'https://provider.example/v1/' })
  assert.equal(mock.mock.callCount(), 1)
})
