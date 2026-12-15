import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { parseJudgment } from './services/judge.ts'

type PublicPair = ReturnType<typeof import('./db.ts').mapPair>
const rubric = { correctness: 4, instructionFollow: 3, completeness: 2, clarity: 4, verifiability: 5 }
const reasons = {
  correctness: 'Poprawne obliczenia.', instructionFollow: 'Właściwy format.',
  completeness: 'Brakuje jednego kroku.', clarity: 'Czytelna treść.', verifiability: 'Wynik można sprawdzić.',
}
const verdict = {
  vote: 'a_wins', rubricA: rubric, rubricB: rubric, reasonsA: reasons, reasonsB: reasons,
  hallucinationA: false, hallucinationB: true, rationale: 'Obliczenia przesądzają o wyniku.',
}

test('sędzia odrzuca zły JSON, głosy, rubryki i flagi bez tworzenia zastępczych ocen', () => {
  assert.deepEqual(parseJudgment(JSON.stringify(verdict)), verdict)
  assert.throws(() => parseJudgment('nie-JSON'), /JSON/)
  for (const invalid of [
    { vote: 'A' }, { rubricA: {} }, { rubricB: { ...rubric, clarity: 6 } },
    { reasonsA: { ...reasons, correctness: '' } }, { hallucinationB: 'false' }, { rationale: '' },
  ]) {
    assert.throws(() => parseJudgment(JSON.stringify({ ...verdict, ...invalid })), /rubryką/)
  }
})

test('Arena i AI Judge z kopią bazy demonstracyjnej oraz symulowanym dostawcą', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'modeleval-test-'))
  const dbPath = path.join(dir, 'test.sqlite')
  copyFileSync(new URL('../data/demo.sqlite', import.meta.url), dbPath)
  const oldDb = new Database(dbPath)
  const oldPairCount = (oldDb.prepare('SELECT COUNT(*) AS n FROM arena_pairs').get() as { n: number }).n
  const customTemplate = 'Mój szablon: {{task}}'
  oldDb.prepare('UPDATE prompt_variants SET template=? WHERE id=?').run(customTemplate, 'B')
  oldDb.close()
  const previousDbPath = process.env.MODELEVAL_DB_PATH
  process.env.MODELEVAL_DB_PATH = dbPath
  t.after(() => {
    if (previousDbPath === undefined) delete process.env.MODELEVAL_DB_PATH
    else process.env.MODELEVAL_DB_PATH = previousDbPath
  })

  const { db } = await import('./db.ts')
  const { app } = await import('./index.ts')
  const listener = app.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  t.after(async () => {
    await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
    db.close()
    unlinkSync(dbPath)
    rmdirSync(dir)
  })
  const address = listener.address()
  assert(address && typeof address !== 'string')
  const apiUrl = `http://127.0.0.1:${address.port}`
  const fetchApi = globalThis.fetch
  async function send<T>(route: string, body?: unknown, expectedStatus = 200): Promise<T> {
    const response = await fetchApi(`${apiUrl}${route}`, body === undefined ? undefined : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const data: unknown = await response.json()
    assert.equal(response.status, expectedStatus, JSON.stringify(data))
    return data as T
  }

  const baseUrl = 'http://localhost:19191/v1'
  const modelAId = 'example/hidden-model-1'
  const modelBId = 'example/hidden-model-2'
  const judgeModel = 'example/mock-judge'
  const failureModels = new Set<string>()
  const requests: Array<{ model: string; temperature: number; max_tokens: number; messages: Array<{ content: string }> }> = []
  let judgeText = JSON.stringify(verdict)
  let holdGeneration: (() => Promise<void>) | undefined
  t.mock.method(globalThis, 'fetch', async (url: string, config: RequestInit) => {
    assert.equal(url, `${baseUrl}/chat/completions`)
    const body = JSON.parse(String(config.body)) as (typeof requests)[number]
    requests.push(body)
    if (holdGeneration && body.model !== judgeModel) await holdGeneration()
    if (failureModels.has(body.model)) {
      return Response.json({ error: { message: 'Błąd testowego dostawcy' } }, { status: 401 })
    }
    return Response.json({
      id: 'hidden-generation', model: body.model, provider: 'TestProvider',
      choices: [{ finish_reason: 'stop', message: { content: body.model === judgeModel ? judgeText : 'Treść odpowiedzi testowej' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 },
    })
  })
  const generate = (extra: object = {}, status = 201) => send<PublicPair>('/api/arena/generate', {
    promptText: 'Treść zadania', modelAId, modelBId, config: { baseUrl }, ...extra,
  }, status)

  await t.test('migracja zachowuje pary i własny szablon, aktualizuje domyślny C', async () => {
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM arena_pairs').get() as { n: number }).n, oldPairCount)
    const variants = await send<Array<{ id: string; version: number; template: string }>>('/api/prompts')
    assert.equal(variants.find(v => v.id === 'B')?.template, customTemplate)
    assert.equal(variants.find(v => v.id === 'C')?.version, 5)
    assert(!variants.find(v => v.id === 'C')?.template.includes('{{criteria}}'))
  })

  await t.test('anonimowa para w API katalogu, listy, eksportu i statystyk', async () => {
    const pair = await generate()
    assert.equal(pair.visibility, 'blind')
    assert.deepEqual(pair.modelA, { content: 'Treść odpowiedzi testowej' })
    assert.deepEqual(pair.modelB, pair.modelA)
    assert(!('leftIsA' in pair))
    assert(!('generatedAt' in pair))
    assert.deepEqual(await send(`/api/arena/${pair.id}`), pair)
    const list = await send<PublicPair[]>('/api/arena')
    assert.deepEqual(list.find(item => item.id === pair.id), pair)
    for (const route of ['/api/analytics/scoped?origin=live', '/api/analytics/export', '/api/models']) {
      const payload = JSON.stringify(await send(route))
      for (const secret of [pair.id, modelAId, modelBId, 'hidden-generation', 'TestProvider']) {
        assert(!payload.includes(secret), `${route} ujawnił ${secret}`)
      }
    }
    await send(`/api/arena/${pair.id}/vote`, { vote: 'tie', rubricA: { ...rubric, clarity: 0 } }, 400)
    assert.equal((await send<PublicPair>(`/api/arena/${pair.id}`)).visibility, 'blind')
  })

  await t.test('cztery głosy i rubryki trafiają do właściwej strony bazy', async () => {
    for (const [vote, leftIsA, expected] of [
      ['a_wins', 0, 'b_wins'], ['b_wins', 1, 'b_wins'], ['tie', 0, 'tie'], ['both_bad', 0, 'both_bad'],
    ] as const) {
      const pair = await generate()
      db.prepare('UPDATE arena_pairs SET left_is_a=? WHERE id=?').run(leftIsA, pair.id)
      const votePath = `/api/arena/${pair.id}/vote`
      const result = await send<PublicPair>(votePath, { vote, rubricA: rubric })
      assert.equal(result.visibility, 'revealed')
      assert.equal(result.vote, vote)
      assert.equal(result.voteSource, 'human')
      assert.deepEqual(result.rubricA, rubric)
      assert.equal(result.modelA.modelId, leftIsA ? modelAId : modelBId)
      const stored = db.prepare('SELECT vote, rubric_a, rubric_b FROM arena_pairs WHERE id=?').get(pair.id)
      assert.deepEqual(stored, {
        vote: expected, rubric_a: leftIsA ? JSON.stringify(rubric) : null,
        rubric_b: leftIsA ? null : JSON.stringify(rubric),
      })
      await send(votePath, { vote, rubricA: rubric })
      await send(votePath, { vote: vote === 'tie' ? 'both_bad' : 'tie' }, 409)
    }
  })

  await t.test('jedna i dwie awarie generowania nie zapisują pary do oceny', async () => {
    const before = (await send<PublicPair[]>('/api/arena')).length
    failureModels.add(modelAId)
    const first = await generate({}, 502)
    failureModels.add(modelBId)
    const second = await generate({}, 502)
    failureModels.clear()
    assert.deepEqual(first, second)
    assert(!JSON.stringify(second).includes(modelAId))
    assert.equal((await send<PublicPair[]>('/api/arena')).length, before)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM generation_events WHERE success=0').get() as { n: number }).n, 3)
  })

  await t.test('sędzia zachowuje głos człowieka i odrzuca uszkodzony werdykt', async () => {
    const pair = await generate()
    const judgePath = `/api/arena/${pair.id}/judge`
    const input = { config: { baseUrl, judgeModel } }
    const unseen = await send<{ pair: PublicPair }>(judgePath, { ...input, firstPanel: 'A' })
    assert.equal(unseen.pair.judgedByAi, true)
    assert.equal(unseen.pair.vote, null)
    assert.equal(unseen.pair.judgeResult, undefined)
    await send(`/api/arena/${pair.id}/vote`, { vote: 'both_bad', rubricA: rubric })
    const judged = await send<{ pair: PublicPair }>(judgePath, { ...input, firstPanel: 'B' })
    assert.equal(judged.pair.vote, 'both_bad')
    assert.deepEqual(judged.pair.rubricA, rubric)
    assert.equal(judged.pair.judgeResult?.judgePromptVersion, '2')
    assert.equal(judged.pair.judgeResult?.costUsd, 0.001)
    assert.equal(requests.at(-1)?.max_tokens, 2500)
    assert.equal(judged.pair.judgeResult?.firstAnswer, 'b')
    assert.equal(judged.pair.judgeResult?.vote, 'b_wins')
    const report = await send<{ judgeBias: { orderTrials: number; orderChanges: number } }>('/api/analytics/scoped?experiment=exp-live')
    assert.equal(report.judgeBias.orderTrials, 1)
    assert.equal(report.judgeBias.orderChanges, 1)
    judgeText = '{}'
    await send(judgePath, input, 400)
    judgeText = JSON.stringify(verdict)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM judge_results WHERE pair_id=?').get(pair.id) as { n: number }).n, 2)
    assert.deepEqual((await send<PublicPair>(`/api/arena/${pair.id}`)).judgeResult, judged.pair.judgeResult)
  })

  await t.test('porównanie wariantów utrzymuje model i ustawienia oraz separuje dane referencyjne', async () => {
    const task = 'Oblicz wartość $& i zachowaj tekst {{criteria}}.'
    db.prepare("UPDATE prompt_variants SET template='{{task}}\n{{criteria}}' WHERE id='C'").run()
    const pair = await generate({
      taskId: 'task-004', promptText: task, promptVariant: 'A', promptVariantB: 'C',
      config: { baseUrl, temperature: 0.4, maxTokens: 321 },
    })
    assert.equal(pair.comparisonKind, 'prompts')
    assert.equal(pair.promptText, task)
    const [first, second] = requests.slice(-2)
    assert.notEqual(first.messages[0].content, second.messages[0].content)
    for (const request of [first, second]) {
      assert.equal(request.model, modelAId)
      assert.equal(request.temperature, 0.4)
      assert.equal(request.max_tokens, 321)
      assert(request.messages[0].content.includes(task))
      assert(!request.messages[0].content.includes('kontrprzykład'))
    }
    const revealed = await send<PublicPair>(`/api/arena/${pair.id}/vote`, { vote: 'a_wins' })
    assert.equal(revealed.modelA.modelId, revealed.modelB.modelId)
    assert.deepEqual([revealed.modelA, revealed.modelB].map(model => model.modelId && model.prompt?.variant).sort(), ['A', 'C'])
    await generate({ promptVariant: 'B', promptVariantB: 'B' }, 400)
  })

  await t.test('benchmark zachowuje wersje, importuje CSV z nową linią i odrzuca błędny pakiet bez zmian', async () => {
    const before = await send<{ version: string; tasks: Array<{ category: string }> }>('/api/benchmark')
    assert.equal(new Set(before.tasks.map(task => task.category)).size, 9)
    const csv = [
      'id,title,content,category,criteria,difficulty,expectedElements,referenceAnswer',
      'test-import,Ułamek,"Wiersz pierwszy\nWiersz drugi",matematyka,Weryfikacja,3,"[""Wynik""]",Wynik testowy',
    ].join('\r\n')
    const imported = await send<{ imported: number; version: string; tasks: Array<{ id: string; content: string; version: number }> }>(
      '/api/benchmark/import', { format: 'csv', text: csv },
    )
    assert.equal(imported.imported, 1)
    assert.notEqual(imported.version, before.version)
    const task = imported.tasks.find(item => item.id === 'test-import')
    assert.equal(task?.content, 'Wiersz pierwszy\nWiersz drugi')
    assert.equal(task?.version, 1)
    const duplicate = await send<{ skipped: number; version: string }>('/api/benchmark/import', { format: 'csv', text: csv })
    assert.equal(duplicate.skipped, 1)
    assert.equal(duplicate.version, imported.version)
    const valid = {
      id: 'test-never-created', title: 'Tytuł', content: 'Treść', category: 'wiedza',
      difficulty: 2, criteria: 'Kryteria',
    }
    await send('/api/benchmark/import', { format: 'json', text: JSON.stringify([valid, { ...valid, difficulty: 9 }]) }, 400)
    assert.equal((await send<{ version: string }>('/api/benchmark')).version, imported.version)
    const update = await fetchApi(`${apiUrl}/api/tasks/test-import`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ referenceAnswer: 'Wersja B' }),
    })
    assert.equal(update.status, 200)
    assert.equal((await update.json() as { version: number }).version, 2)
    assert.notEqual((await send<{ version: string }>('/api/benchmark')).version, imported.version)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM task_versions WHERE task_id=?').get('test-import') as { n: number }).n, 2)
    const escaped = [
      'id,title,content,category,criteria,difficulty,expectedElements,version,csvEscape',
      "revision-import,'=zadanie,''Treść,wiedza,Kryteria,2,[],7,apostrophe-v1",
    ].join('\n')
    const importedRevision = await send<{ tasks: Array<{ id: string; title: string; content: string; version: number }> }>(
      '/api/benchmark/import', { format: 'csv', text: escaped },
    )
    const versioned = importedRevision.tasks.find(item => item.id === 'revision-import')
    assert.equal(versioned?.title, '=zadanie')
    assert.equal(versioned?.content, "'Treść")
    assert.equal(versioned?.version, 7)
  })

  await t.test('plan i limit zapytań obejmują rzeczywiste kroki i zachowują wersje danych', async () => {
    const exp = await send<{ id: string; benchmarkVersion: string }>('/api/experiments', {
      name: 'Kontrolowany test', modelIds: [modelAId], promptVariants: ['A', 'B', 'C'],
      taskIds: ['task-math-01'], trials: 1, maxRequests: 2,
    }, 201)
    const options = { config: { baseUrl } }
    const before = requests.length
    const preview = await send<{ pairs: number; requests: number; estimatedCostUsd: number | null }>(
      `/api/experiments/${exp.id}/preview`, options,
    )
    assert.equal(preview.pairs, 3)
    assert.equal(preview.requests, 6)
    assert.equal(preview.estimatedCostUsd, null)
    assert.equal(requests.length, before)
    const { run } = await send<{ run: { status: string; stepsFinished: number; calls: number; benchmarkVersion: string } }>(
      `/api/experiments/${exp.id}/run`, options,
    )
    assert.equal(run.status, 'limited')
    assert.equal(run.calls, 2)
    assert.equal(run.stepsFinished, 1)
    assert.equal(run.benchmarkVersion, exp.benchmarkVersion)
    assert.equal(requests.length - before, 2)
    assert.deepEqual(await send(`/api/experiments/${exp.id}/runs`), [run])
  })

  await t.test('budżet wstrzymuje przebieg bez wywołań o nieznanym koszcie', async () => {
    const exp = await send<{ id: string }>('/api/experiments', {
      name: 'Kontrola kosztu', modelIds: [modelAId, modelBId], taskIds: ['task-math-01'],
      trials: 1, maxCostUsd: 0.01,
    }, 201)
    const before = requests.length
    const { run } = await send<{ run: { status: string; calls: number; stopReason: string } }>(
      `/api/experiments/${exp.id}/run`, { config: { baseUrl } },
    )
    assert.equal(run.status, 'limited')
    assert.match(run.stopReason, /nie można go oszacować/)
    assert.equal(run.calls, 0)
    assert.equal(requests.length, before)
  })

  await t.test('estymacja oceny AI uwzględnia pełne 2500 tokenów odpowiedzi sędziego', async () => {
    const task = await send<{ id: string }>('/api/tasks', {
      title: 'Próba', content: 'Odpowiedz.', category: 'wiedza', criteria: 'Zwięźle.',
    }, 201)
    const exp = await send<{ id: string }>('/api/experiments', {
      name: 'Estymacja kosztu sędziego', modelIds: ['openai/gpt-4o-mini'], taskIds: [task.id],
      promptVariants: ['A', 'B'], trials: 1, maxTokens: 1, judgeModel: 'google/gemini-3.5-flash',
    }, 201)
    const route = `/api/experiments/${exp.id}/preview`
    const config = { baseUrl: 'https://openrouter.ai/api/v1' }
    const before = requests.length
    type Preview = { requests: number; estimatedCostUsd: number | null }
    const generation = await send<Preview>(route, { config })
    const withJudge = await send<Preview>(route, { config, autoJudge: true })
    assert.equal(generation.requests, 2)
    assert.equal(withJudge.requests, 3)
    assert(generation.estimatedCostUsd !== null && withJudge.estimatedCostUsd !== null)
    // The listed output price is $9 per million tokens, before including judge input.
    assert(withJudge.estimatedCostUsd - generation.estimatedCostUsd > (2500 * 9) / 1_000_000)
    assert.equal(requests.length, before)
  })

  await t.test('anulowanie odcina kolejne wywołania, wznowienie nie powtarza pierwszej pary', async () => {
    const exp = await send<{ id: string }>('/api/experiments', {
      name: 'Test anulowania', modelIds: [modelAId, modelBId], promptVariants: ['A'],
      taskIds: ['task-math-01'], trials: 2, maxRequests: 4,
    }, 201)
    let markStarted!: () => void
    let release!: () => void
    const started = new Promise<void>(resolve => { markStarted = resolve })
    const unblock = new Promise<void>(resolve => { release = resolve })
    holdGeneration = () => {
      markStarted()
      return unblock
    }
    type Run = { id: string; status: string; cancelled: boolean; calls: number; stepsFinished: number }
    const route = `/api/experiments/${exp.id}/run`
    const before = requests.length
    const first = send<{ run: Run }>(route, { config: { baseUrl } })
    try {
      await started
      await send(route, { config: { baseUrl } }, 409)
      await send(`/api/experiments/${exp.id}/cancel`, {})
    } finally {
      holdGeneration = undefined
      release()
    }
    const { run: cancelled } = await first
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(cancelled.stepsFinished, 1)
    assert.equal(requests.length - before, 2)
    await send(route, { resumeRunId: cancelled.id, config: { baseUrl: `${baseUrl}/another` } }, 409)
    const { run: resumed } = await send<{ run: Run }>(route, { resumeRunId: cancelled.id, config: { baseUrl } })
    assert.equal(resumed.id, cancelled.id)
    assert.equal(resumed.status, 'completed')
    assert.equal(resumed.calls, 4)
    assert.equal(resumed.stepsFinished, 2)
    assert.equal(requests.length - before, 4)
  })

  await t.test('dashboard oddziela źródła ocen, zachowuje mianowniki i wskazuje brak pomiaru', async () => {
    const experimentId = 'exp-test-report'
    const pair = await generate({ experimentId, taskId: 'task-math-01', promptVariant: 'A', promptVariantB: 'B' })
    await send(`/api/arena/${pair.id}/vote`, { vote: 'tie', rubricA: rubric, rubricB: rubric })
    await send(`/api/arena/${pair.id}/judge`, { config: { baseUrl, judgeModel } })
    const route = `/api/analytics/scoped?origin=live&experiment=${experimentId}&category=matematyka`
    type Report = {
      overview: { totalComparisons: number; hallucinationChecked: number; hallucinationFlagged: number
        avgHallucinationRate: number | null; reportedCostUsd: number | null; judgeReportedCostUsd: number | null }
      operations: Array<{ tokens: number; latencySamples: number; medianMs: number | null }>
      controlledVariants: Array<{ variant: string; wins: number; ties: number }>
      agreement: { matches: number; pairs: number }
    }
    const human = await send<Report>(route + '&assessment=human')
    assert.equal(human.overview.totalComparisons, 1)
    assert.equal(human.overview.hallucinationChecked, 2)
    assert.equal(human.overview.hallucinationFlagged, 1)
    assert.equal(human.overview.reportedCostUsd, 0.002)
    assert.equal(human.overview.judgeReportedCostUsd, 0.001)
    assert.deepEqual(human.controlledVariants.map(({ ties }) => ties), [1, 1])
    assert.deepEqual(human.agreement, { matches: 0, pairs: 1 })
    const ai = await send<Report>(route + '&assessment=ai')
    assert.equal(ai.overview.totalComparisons, 1)
    assert.equal(ai.controlledVariants.reduce((sum, item) => sum + item.wins, 0), 1)
    const controlled = await send<Report>(route + '&variant=B')
    assert.deepEqual(controlled.controlledVariants.map(item => item.variant), ['B'])
    assert.equal(controlled.operations[0]?.tokens, 15)
    assert.equal(controlled.operations[0]?.latencySamples, 1)
    assert.notEqual(controlled.operations[0]?.medianMs, null)
    const empty = await send<Report>(route + '&model=no-such-model')
    assert.equal(empty.overview.reportedCostUsd, null)
    assert.equal(empty.overview.avgHallucinationRate, null)
    assert.deepEqual(empty.operations, [])
  })

  await t.test('przeglądarka z obcego originu nie może uruchomić zapytania LLM', async () => {
    const before = requests.length
    const response = await fetchApi(`${apiUrl}/api/llm/verify`, {
      method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json' },
      body: JSON.stringify({ model: judgeModel, baseUrl }),
    })
    assert.equal(response.status, 403)
    assert.equal(requests.length, before)
  })
})
