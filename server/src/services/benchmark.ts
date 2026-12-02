import { createHash, randomUUID } from 'node:crypto'
import { parse } from 'csv-parse/sync'
import { db } from '../db.ts'
import type { BenchmarkTask, TaskCategory } from '../types/index.ts'

const categories = new Set<TaskCategory>([
  'programowanie', 'logika', 'streszczanie', 'instrukcje', 'wiedza', 'matematyka',
  'analiza_danych', 'tlumaczenia', 'kreatywnosc', 'inne',
])

type TaskRow = {
  id: string
  title: string
  content: string
  category: TaskCategory
  criteria: string
  expected_elements: string
  difficulty: BenchmarkTask['difficulty']
  reference_answer: string | null
  version: number
}

export class BenchmarkInputError extends Error {
  readonly status: number

  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

function mapTask(row: TaskRow): BenchmarkTask {
  let elements: unknown
  try { elements = JSON.parse(row.expected_elements) } catch { elements = [] }
  return {
    id: row.id, title: row.title, content: row.content, category: row.category, criteria: row.criteria,
    expectedElements: Array.isArray(elements) ? elements.filter((item): item is string => typeof item === 'string') : [],
    difficulty: row.difficulty, referenceAnswer: row.reference_answer, version: row.version,
  }
}

export function getTask(id: string): BenchmarkTask | undefined {
  const row = db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as TaskRow | undefined
  return row && mapTask(row)
}

export function benchmarkTasks() {
  return (db.prepare("SELECT * FROM tasks WHERE id NOT LIKE 'task-live-%' ORDER BY id").all() as TaskRow[])
    .map(mapTask)
}

export function benchmarkManifest(tasks = benchmarkTasks()) {
  const sorted = [...tasks].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const canonical = sorted.map(task => ({
    id: task.id, title: task.title, content: task.content, category: task.category,
    criteria: task.criteria, expectedElements: task.expectedElements, difficulty: task.difficulty,
    referenceAnswer: task.referenceAnswer ?? null, version: task.version ?? 1,
  }))
  const version = createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
  return { version, tasks: canonical }
}

function requiredText(value: unknown, label: string, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) {
    throw new BenchmarkInputError(`${label}: wymagany niepusty tekst (maks. ${limit} znaków).`)
  }
  return value
}

function validateTask(input: unknown, previous?: BenchmarkTask): BenchmarkTask {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BenchmarkInputError('Zadanie musi być obiektem.')
  }
  const fields: Record<string, unknown> = {
    id: `task-${randomUUID()}`, expectedElements: [], difficulty: 2, referenceAnswer: null,
    ...previous, ...input,
  }
  const id = previous?.id ?? requiredText(fields.id, 'Identyfikator', 100)
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(id) || id.startsWith('task-live-')) {
    throw new BenchmarkInputError('Nieprawidłowy identyfikator zadania.')
  }
  if (typeof fields.category !== 'string' || !categories.has(fields.category as TaskCategory)) {
    throw new BenchmarkInputError('Nieznana kategoria zadania.')
  }
  if (typeof fields.difficulty !== 'number' || !Number.isInteger(fields.difficulty) ||
      fields.difficulty < 1 || fields.difficulty > 5) {
    throw new BenchmarkInputError('Trudność musi być liczbą całkowitą od 1 do 5.')
  }
  if (!Array.isArray(fields.expectedElements) || fields.expectedElements.length > 100) {
    throw new BenchmarkInputError('Oczekiwane elementy muszą być listą z najwyżej 100 wpisami.')
  }
  const reference = fields.referenceAnswer
  return {
    id, title: requiredText(fields.title, 'Tytuł', 200),
    content: requiredText(fields.content, 'Treść', 30_000),
    category: fields.category as TaskCategory,
    criteria: requiredText(fields.criteria, 'Kryteria', 10_000),
    expectedElements: fields.expectedElements.map(item => requiredText(item, 'Oczekiwany element', 2_000)),
    difficulty: fields.difficulty as BenchmarkTask['difficulty'],
    referenceAnswer: reference == null || reference === '' ? null : requiredText(reference, 'Odpowiedź referencyjna', 30_000),
  }
}

function persistTask(task: BenchmarkTask, previous?: BenchmarkTask, importedVersion = 1): BenchmarkTask {
  const latest = db.prepare('SELECT MAX(version) AS version FROM task_versions WHERE task_id=?')
    .get(task.id) as { version: number | null }
  const version = Math.max(importedVersion, (latest.version ?? 0) + 1, (previous?.version ?? 0) + 1)
  const stored = { ...task, version }
  db.prepare(`INSERT INTO tasks (id,title,content,category,criteria,expected_elements,difficulty,reference_answer,version)
    VALUES (@id,@title,@content,@category,@criteria,@expected,@difficulty,@referenceAnswer,@version)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title,content=excluded.content,category=excluded.category,
    criteria=excluded.criteria,expected_elements=excluded.expected_elements,difficulty=excluded.difficulty,
    reference_answer=excluded.reference_answer,version=excluded.version`)
    .run({ ...stored, expected: JSON.stringify(task.expectedElements) })
  db.prepare('INSERT INTO task_versions (task_id,version,snapshot) VALUES (?,?,?)')
    .run(task.id, version, JSON.stringify(stored))
  return stored
}

export const createTask = db.transaction((input: unknown) => {
  const task = validateTask(input)
  if (getTask(task.id)) throw new BenchmarkInputError('Identyfikator zadania już istnieje.', 409)
  return persistTask(task)
}).immediate

export const updateTask = db.transaction((id: string, input: unknown) => {
  const previous = getTask(id)
  if (!previous) throw new BenchmarkInputError('Nie znaleziono zadania.', 404)
  const task = validateTask(input, previous)
  return benchmarkManifest([previous]).version === benchmarkManifest([{ ...task, version: previous.version }]).version
    ? previous : persistTask(task, previous)
}).immediate

export const importTasks = db.transaction((format: unknown, text: unknown) => {
  if ((format !== 'csv' && format !== 'json') || typeof text !== 'string' || text.length > 500_000) {
    throw new BenchmarkInputError('Użyj pliku CSV lub JSON o długości do 500 000 znaków.')
  }
  let rows: unknown
  try {
    if (format === 'json') {
      const source = JSON.parse(text.replace(/^\uFEFF/, ''))
      rows = Array.isArray(source) ? source : source?.tasks
    } else {
      const cells = parse(text, { bom: true, skip_empty_lines: true, columns: (header: string[]) => {
        const required = ['id', 'title', 'content', 'category', 'criteria', 'difficulty', 'expectedElements']
        if (new Set(header).size !== header.length || required.some(key => !header.includes(key))) {
          throw new BenchmarkInputError('CSV musi zawierać nagłówki zgodne z eksportem benchmarku, w tym content.')
        }
        return header
      } }) as Array<Record<string, string>>
      rows = cells.map((row, i) => {
        try {
          const decoded = row.csvEscape === 'apostrophe-v1' ? Object.fromEntries(
            Object.entries(row).map(([field, value]) => [field, value.startsWith("'") ? value.slice(1) : value]),
          ) : row
          return {
            ...decoded,
            difficulty: Number(decoded.difficulty),
            expectedElements: JSON.parse(decoded.expectedElements),
            version: decoded.version ? Number(decoded.version) : undefined,
          }
        } catch { throw new BenchmarkInputError(`Wiersz ${i + 2}: expectedElements musi być tablicą JSON.`) }
      })
    }
  } catch (error) {
    if (error instanceof BenchmarkInputError) throw error
    throw new BenchmarkInputError('Plik ma niepoprawną składnię CSV lub JSON.')
  }
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 500) {
    throw new BenchmarkInputError('Plik musi zawierać od 1 do 500 zadań.')
  }
  const used = new Set<string>()
  const validated = rows.map((row, i) => {
    try {
      const task = validateTask(row)
      const version: unknown = row.version
      if (version !== undefined && (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 || version > 1_000_000)) {
        throw new BenchmarkInputError('Wersja zadania musi być dodatnią liczbą całkowitą.')
      }
      if (used.has(task.id)) throw new BenchmarkInputError(`Powtórzony identyfikator ${task.id}.`)
      used.add(task.id)
      const existing = getTask(task.id)
      if (existing && benchmarkManifest([existing]).version !==
          benchmarkManifest([{ ...task, version: existing.version }]).version) {
        throw new BenchmarkInputError(`Identyfikator ${task.id} jest już używany przez inną treść.`, 409)
      }
      return { task, existing, version }
    } catch (error) {
      if (error instanceof BenchmarkInputError) {
        throw new BenchmarkInputError(`Zadanie ${i + 1}: ${error.message}`, error.status)
      }
      throw error
    }
  })
  const inserted = validated.filter(({ existing }) => !existing)
    .map(({ task, version }) => persistTask(task, undefined, version))
  return { imported: inserted.length, skipped: validated.length - inserted.length }
}).immediate
