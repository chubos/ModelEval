import { useEffect, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  CircleDashed,
  Clock3,
  FlaskConical,
  GitBranch,
  Loader2,
  Play,
  Plus,
  Save,
  Scale,
  Swords,
} from 'lucide-react'
import { api } from '../api/client'
import type { ExperimentConfig, ExperimentRun, ModelInfo, PromptVariant, PromptVariantId, BenchmarkTask } from '../types'
import { Badge, Button, Card, CardHeader } from '../components/ui'
import { cn } from '../utils/cn'
import { getStoredSettings } from '../utils/settings'
import { useNavigate } from 'react-router-dom'

const statusMeta = {
  draft: { label: 'Szkic', tone: 'neutral' as const, icon: CircleDashed },
  running: { label: 'W toku', tone: 'warning' as const, icon: Clock3 },
  completed: { label: 'Ukończony', tone: 'success' as const, icon: CheckCircle2 },
  cancelled: { label: 'Anulowany', tone: 'warning' as const, icon: CircleDashed },
  interrupted: { label: 'Przerwany', tone: 'warning' as const, icon: AlertCircle },
  limited: { label: 'Zatrzymany przez limit', tone: 'warning' as const, icon: AlertCircle },
  failed: { label: 'Błąd', tone: 'danger' as const, icon: AlertCircle },
}

export function Experiments() {
  const [experiments, setExperiments] = useState<ExperimentConfig[]>([])
  const [variants, setVariants] = useState<PromptVariant[]>([])
  const [models, setModels] = useState<ModelInfo[]>([])
  const [tasks, setTasks] = useState<BenchmarkTask[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedVariant, setSelectedVariant] = useState<PromptVariantId>('A')
  const [editingTemplate, setEditingTemplate] = useState('')
  const [form, setForm] = useState({
    name: '',
    description: '',
    modelIds: ['google/gemma-4-31b-it:free', 'openai/gpt-4o-mini'] as string[],
    promptVariants: ['B'] as PromptVariantId[],
    temperature: 0.2,
    maxTokens: 1024,
    trials: 1,
    taskIds: ['task-001', 'task-007'] as string[],
    judgeModel: '',
    maxRequests: 100,
    maxCostUsd: '',
  })
  const [runningExpId, setRunningExpId] = useState<string | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [runSuccess, setRunSuccess] = useState<string | null>(null)
  const [history, setHistory] = useState<Record<string, ExperimentRun[]>>({})
  const [autoJudge, setAutoJudge] = useState(false)
  const [universalRunning, setUniversalRunning] = useState(false)
  const [universalForm, setUniversalForm] = useState({
    modelAId: 'google/gemma-4-31b-it:free',
    modelBId: 'openai/gpt-4o-mini',
    promptVariant: 'B' as PromptVariantId,
    judgeModel: 'google/gemini-2.5-flash',
    allTasks: true,
  })
  const navigate = useNavigate()
  const hasRunningExperiment = runningExpId !== null || experiments.some(exp => exp.status === 'running')

  useEffect(() => {
    if (!hasRunningExperiment) return
    let active = true
    const timer = window.setInterval(() => {
      void api.experiments.list().then(list => {
        if (active) setExperiments(list)
      }).catch(() => undefined)
    }, 1000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [hasRunningExperiment])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const [exps, prompts, mods, tsks] = await Promise.all([
          api.experiments.list(),
          api.prompts.list(),
          api.models(),
          api.tasks.list(),
        ])
        if (cancelled) return
        setExperiments(exps)
        setVariants(prompts)
        setModels(mods)
        setTasks(tsks)
        const first = prompts.find((p) => p.id === 'A') ?? prompts[0]
        if (first) {
          setSelectedVariant(first.id)
          setEditingTemplate(first.template)
        }
        const stored = getStoredSettings()
        setUniversalForm((f) => ({
          ...f,
          modelAId: stored.modelA || f.modelAId,
          modelBId: stored.modelB || f.modelBId,
        }))
        setForm((f) => ({
          ...f,
          modelIds:
            stored.modelA && stored.modelB
              ? [stored.modelA, stored.modelB]
              : f.modelIds,
        }))
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Błąd API')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const syncFromSettings = () => {
      const stored = getStoredSettings()
      setUniversalForm((f) => ({
        ...f,
        modelAId: stored.modelA || f.modelAId,
        modelBId: stored.modelB || f.modelBId,
      }))
    }
    window.addEventListener('modeleval-settings-changed', syncFromSettings)
    return () => window.removeEventListener('modeleval-settings-changed', syncFromSettings)
  }, [])

  const activeVariant = variants.find((v) => v.id === selectedVariant)

  const modelOptions = (() => {
    const byId = new Map(models.map((m) => [m.id, m]))
    for (const id of [universalForm.modelAId, universalForm.modelBId, ...form.modelIds]) {
      if (id && !byId.has(id)) {
        byId.set(id, {
          id,
          name: id.split('/').pop() || id,
          provider: id.includes('/') ? id.split('/')[0] : 'custom',
          color: '#3b82f6',
        })
      }
    }
    return [...byId.values()]
  })()

  const selectVariant = (id: PromptVariantId) => {
    setSelectedVariant(id)
    const v = variants.find((x) => x.id === id)
    if (v) setEditingTemplate(v.template)
  }

  const saveVariant = async () => {
    setRunError(null)
    try {
      const updated = await api.prompts.update(selectedVariant, { template: editingTemplate })
      setVariants((prev) => prev.map((v) => (v.id === updated.id ? updated : v)))
    } catch (issue) {
      setRunError(issue instanceof Error ? issue.message : 'Błąd zapisu promptu.')
    }
  }

  const toggleModel = (id: string) => {
    setForm((f) => ({
      ...f,
      modelIds: f.modelIds.includes(id)
        ? f.modelIds.filter((m) => m !== id)
        : [...f.modelIds, id],
    }))
  }

  const toggleTask = (id: string) => {
    setForm((f) => ({
      ...f,
      taskIds: f.taskIds.includes(id)
        ? f.taskIds.filter((t) => t !== id)
        : [...f.taskIds, id],
    }))
  }

  const createExperiment = async () => {
    setRunError(null)
    try {
      const exp = await api.experiments.create({
        ...form, name: form.name.trim(), maxCostUsd: form.maxCostUsd === '' ? null : Number(form.maxCostUsd),
      })
      setExperiments((prev) => [exp, ...prev])
      setForm((f) => ({ ...f, name: '', description: '' }))
    } catch (issue) {
      setRunError(issue instanceof Error ? issue.message : 'Błąd tworzenia eksperymentu.')
    }
  }

  const handleRunExperiment = async (expId: string, resumeRunId?: string) => {
    const stored = getStoredSettings()
    setRunningExpId(expId)
    setRunError(null)
    setRunSuccess(null)
    try {
      const res = await api.experiments.run(expId, {
        autoJudge,
        resumeRunId,
        judgeModel: universalForm.judgeModel,
        config: {
          apiKey: stored.apiKey || undefined,
          baseUrl: stored.baseUrl || undefined,
          judgeModel: universalForm.judgeModel,
        },
      })
      setExperiments((prev) => prev.map((e) => (e.id === res.experiment.id ? res.experiment : e)))
      setRunSuccess(`${statusMeta[res.run.status].label}. Zapisano ${res.run.generated} par, ocen AI ${res.run.judged}, błędów ${res.run.errors.length}.`)
    } catch (err: unknown) {
      setRunError(err instanceof Error ? err.message : String(err))
    } finally {
      setRunningExpId(null)
    }
  }

  const requestCancel = async (id: string) => {
    try {
      const run = await api.experiments.cancel(id)
      setExperiments(prev => prev.map(exp => exp.id === id ? { ...exp, run } : exp))
    } catch (issue) {
      setRunError(issue instanceof Error ? issue.message : 'Błąd anulowania.')
    }
  }

  const showHistory = async (id: string) => {
    try {
      const runs = await api.experiments.history(id)
      setHistory(prev => ({ ...prev, [id]: runs }))
    } catch (issue) {
      setRunError(issue instanceof Error ? issue.message : 'Błąd odczytu historii.')
    }
  }

  const previewExperiment = async (id: string) => {
    setRunError(null)
    setRunSuccess(null)
    try {
      const plan = await api.experiments.preview(id, {
        autoJudge, judgeModel: universalForm.judgeModel, config: { baseUrl: getStoredSettings().baseUrl || undefined },
      })
      const cost = plan.estimatedCostUsd === null ? 'koszt nieznany' : `szacunkowo ${plan.estimatedCostUsd.toFixed(5)} USD`
      setRunSuccess(`Plan obejmuje ${plan.pairs} par i maksymalnie ${plan.requests} zapytań (limit ${plan.maxRequests}), ${cost}.`)
    } catch (issue) {
      setRunError(issue instanceof Error ? issue.message : 'Błąd szacowania.')
    }
  }

  const handleUniversalTest = async () => {
    const stored = getStoredSettings()
    setUniversalRunning(true)
    setRunError(null)
    setRunSuccess(null)
    try {
      const res = await api.judge.universal({
        modelAId: universalForm.modelAId,
        modelBId: universalForm.modelBId,
        promptVariant: universalForm.promptVariant,
        judgeModel: universalForm.judgeModel,
        taskIds: universalForm.allTasks ? undefined : form.taskIds,
        config: {
          apiKey: stored.apiKey || undefined,
          baseUrl: stored.baseUrl || undefined,
        },
      })
      setExperiments((prev) => [res.experiment, ...prev])
      setRunSuccess(
        `Test uniwersalny: oceniono ${res.judgedCount}/${res.judgedCount + res.errorCount} zadań. ` +
          (res.errorCount ? `Błędy: ${res.errorCount}.` : 'Oceny AI zapisano w eksperymencie.'),
      )
    } catch (err: unknown) {
      setRunError(err instanceof Error ? err.message : String(err))
    } finally {
      setUniversalRunning(false)
    }
  }

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center gap-2 text-arena-muted">
        <Loader2 className="h-5 w-5 animate-spin" /> Ładowanie…
      </div>
    )
  }

  if (error) {
    return <div className="p-6 text-arena-danger">{error}</div>
  }

  return (
    <div className="animate-fade-in space-y-6 p-6">
      <header className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-arena-tie-soft text-arena-tie">
            <FlaskConical className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-arena-text">Eksperymenty i prompty</h1>
            <p className="text-sm text-arena-muted">
              Prawdziwe generowanie przebiegów na modelach AI
            </p>
          </div>
        </div>
      </header>

      {runSuccess && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-arena-success/40 bg-arena-success-soft p-3.5 text-xs text-arena-success">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-arena-success shrink-0" />
            <span>{runSuccess}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => navigate('/')}>
            <Swords className="h-3.5 w-3.5" />
            Przejdź do Areny
          </Button>
        </div>
      )}

      {runError && (
        <div className="flex items-start gap-2.5 rounded-xl border border-arena-danger/40 bg-arena-danger-soft p-3.5 text-xs text-arena-danger">
          <AlertCircle className="h-4 w-4 text-arena-danger shrink-0" />
          <span>{runError}</span>
        </div>
      )}

      <Card className="border-arena-accent/30 bg-gradient-to-br from-arena-card to-arena-accent/5">
        <CardHeader
          title="Test uniwersalny — sędzia LLM"
          subtitle="Generuje odpowiedzi na wszystkie zadania benchmarku i od razu ocenia je wspólną rubryką (pairwise + 35/25/20/10/10)"
          action={<Badge tone="accent">LLM-as-a-judge</Badge>}
        />
        <div className="grid gap-4 p-5 md:grid-cols-2 xl:grid-cols-5">
          <div>
            <label className="mb-1.5 block text-xs text-arena-muted">Model A</label>
            <select
              value={universalForm.modelAId}
              onChange={(e) => setUniversalForm({ ...universalForm, modelAId: e.target.value })}
              className="w-full rounded-lg border border-arena-border bg-arena-elevated px-2 py-2 text-sm text-arena-text outline-none focus:border-arena-accent"
            >
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-arena-muted">Model B</label>
            <select
              value={universalForm.modelBId}
              onChange={(e) => setUniversalForm({ ...universalForm, modelBId: e.target.value })}
              className="w-full rounded-lg border border-arena-border bg-arena-elevated px-2 py-2 text-sm text-arena-text outline-none focus:border-arena-accent"
            >
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-arena-muted">Wariant promptu</label>
            <select
              value={universalForm.promptVariant}
              onChange={(e) =>
                setUniversalForm({
                  ...universalForm,
                  promptVariant: e.target.value as PromptVariantId,
                })
              }
              className="w-full rounded-lg border border-arena-border bg-arena-elevated px-2 py-2 text-sm text-arena-text outline-none focus:border-arena-accent"
            >
              <option value="A">A — podstawowy</option>
              <option value="B">B — kontekst</option>
              <option value="C">C — struktura</option>
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-arena-muted">Model sędziego</label>
            <select
              value={universalForm.judgeModel}
              onChange={(e) => setUniversalForm({ ...universalForm, judgeModel: e.target.value })}
              className="w-full rounded-lg border border-arena-border bg-arena-elevated px-2 py-2 text-sm text-arena-text outline-none focus:border-arena-accent"
            >
              {modelOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col justify-end gap-2">
            <label className="flex items-center gap-2 text-xs text-arena-muted">
              <input
                type="checkbox"
                checked={universalForm.allTasks}
                onChange={(e) =>
                  setUniversalForm({ ...universalForm, allTasks: e.target.checked })
                }
                className="accent-blue-500"
              />
              <textarea
                aria-label="Opis eksperymentu"
                placeholder="Opis eksperymentu"
                value={form.description}
                onChange={e => setForm({ ...form, description: e.target.value })}
                className="mt-2 w-full rounded-lg border border-arena-border bg-arena-elevated px-3 py-2 text-sm text-arena-text"
              />
              Wszystkie zadania ({tasks.length})
            </label>
            <Button
              className="w-full"
              disabled={universalRunning || universalForm.modelAId === universalForm.modelBId}
              onClick={() => void handleUniversalTest()}
            >
              {universalRunning ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Scale className="h-4 w-4" />
              )}
              {universalRunning ? 'Trwa ocena…' : 'Uruchom test uniwersalny'}
            </Button>
          </div>
        </div>
        <p className="border-t border-arena-border px-5 py-3 text-[11px] text-arena-dim">
          Sędzia dostaje zadanie, kryteria i obie odpowiedzi jako Model A/B (bez nazw modeli). Zwraca
          głos pairwise, rubrykę 1–5 i flagi halucynacji. To może zająć kilka minut przy pełnym
          benchmarku (3 wywołania LLM na zadanie).
        </p>
      </Card>

      <div className="grid gap-6 xl:grid-cols-5">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Nowy eksperyment"
            subtitle="Wybierz modele, wariant promptu i zadania"
          />
          <div className="space-y-4 p-5">
            <div>
              <label className="mb-1.5 block text-xs text-arena-muted">Nazwa</label>
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="np. Ablation temperatura 0.0"
                className="w-full rounded-lg border border-arena-border bg-arena-elevated px-3 py-2 text-sm text-arena-text outline-none placeholder:text-arena-dim focus:border-arena-accent"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-arena-muted">Modele (jeden do porównania wariantów)</label>
              <div className="flex flex-wrap gap-2">
                {modelOptions.map((m) => {
                  const on = form.modelIds.includes(m.id)
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => toggleModel(m.id)}
                      className={cn(
                        'rounded-lg border px-2.5 py-1.5 text-xs transition',
                        on
                          ? 'border-arena-accent/50 bg-arena-accent/15 text-arena-accent'
                          : 'border-arena-border text-arena-muted hover:border-arena-border-hover',
                      )}
                    >
                      {m.name}
                    </button>
                  )
                })}
              </div>
              {form.modelIds.length >= 2 && (
                <p className="mt-2 text-[11px] text-arena-dim">
                  {form.modelIds.length <= 4
                    ? `Pełny round-robin: ~${
                        (form.modelIds.length * (form.modelIds.length - 1)) / 2
                      } par × ${form.taskIds.length || 0} zadań × ${form.trials} prób`
                    : `Tryb okrężny (N>4): ~${form.modelIds.length} par × ${form.taskIds.length || 0} zadań × ${form.trials} prób — każdy model trafia do rankingu`}
                </p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <span className="mb-1.5 block text-xs text-arena-muted">Warianty</span>
                <div className="flex flex-wrap gap-1">
                  {(['A', 'B', 'C'] as const).map(variant => (
                    <label className="flex gap-0.5 text-xs text-arena-muted" key={variant}>
                      <input type="checkbox" checked={form.promptVariants.includes(variant)} onChange={e => {
                        const checked = e.target.checked
                        setForm(previous => ({ ...previous, promptVariants: checked
                          ? [...previous.promptVariants, variant] : previous.promptVariants.filter(item => item !== variant) }))
                      }} />
                      {variant}
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-arena-muted">Temperature</label>
                <input
                  type="number"
                  min={0}
                  max={2}
                  step={0.1}
                  value={form.temperature}
                  onChange={(e) => setForm({ ...form, temperature: Number(e.target.value) })}
                  className="w-full rounded-lg border border-arena-border bg-arena-elevated px-2 py-2 font-mono text-sm text-arena-text outline-none focus:border-arena-accent"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-arena-muted">Próby</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={form.trials}
                  onChange={(e) => setForm({ ...form, trials: Number(e.target.value) })}
                  className="w-full rounded-lg border border-arena-border bg-arena-elevated px-2 py-2 font-mono text-sm text-arena-text outline-none focus:border-arena-accent"
                />
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <label className="block text-xs text-arena-muted">
                Limit zapytań
                <input type="number" min={1} max={1500} value={form.maxRequests}
                  onChange={e => setForm({ ...form, maxRequests: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-arena-border bg-arena-elevated p-2 text-arena-text" />
              </label>
              <label className="block text-xs text-arena-muted">
                Budżet USD (opcjonalny)
                <input type="number" min={0} step="any" value={form.maxCostUsd}
                  onChange={e => setForm({ ...form, maxCostUsd: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-arena-border bg-arena-elevated p-2 text-arena-text" />
              </label>
              <label className="block text-xs text-arena-muted sm:col-span-2">
                Model sędziego
                <input value={form.judgeModel} onChange={e => setForm({ ...form, judgeModel: e.target.value })}
                  placeholder={universalForm.judgeModel}
                  className="mt-1 w-full rounded-lg border border-arena-border bg-arena-elevated p-2 text-arena-text" />
              </label>
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-arena-muted">
                Max tokens: <span className="font-mono text-arena-text">{form.maxTokens}</span>
              </label>
              <input
                type="range"
                min={256}
                max={4096}
                step={128}
                value={form.maxTokens}
                onChange={(e) => setForm({ ...form, maxTokens: Number(e.target.value) })}
                className="w-full accent-blue-500"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-arena-muted">Zadania</label>
              <div className="max-h-40 space-y-1 overflow-auto rounded-lg border border-arena-border bg-arena-bg/50 p-2">
                {tasks.map((t) => (
                  <label
                    key={t.id}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-arena-elevated"
                  >
                    <input
                      type="checkbox"
                      checked={form.taskIds.includes(t.id)}
                      onChange={() => toggleTask(t.id)}
                      className="accent-blue-500"
                    />
                    <span className="text-arena-text">{t.title}</span>
                    <span className="ml-auto text-arena-dim">{t.category}</span>
                  </label>
                ))}
              </div>
            </div>

            <Button className="w-full"
              disabled={!form.name.trim() || !form.taskIds.length || !form.promptVariants.length ||
                !form.modelIds.length || (form.modelIds.length === 1 && form.promptVariants.length < 2)}
              onClick={() => void createExperiment()}>
              <Plus className="h-4 w-4" />
              Utwórz eksperyment
            </Button>
          </div>
        </Card>

        <Card className="xl:col-span-3">
          <CardHeader
            title="Lista eksperymentów"
            subtitle="Persistowane w SQLite"
            action={
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px] text-arena-muted">
                  <input
                    type="checkbox"
                    checked={autoJudge}
                    onChange={(e) => setAutoJudge(e.target.checked)}
                    className="accent-blue-500"
                  />
                  Automatyczna ocena AI (tryb jawny)
                </label>
                <Badge tone="accent">{experiments.length} zapisanych</Badge>
              </div>
            }
          />
          <div className="divide-y divide-arena-border">
            {experiments.map((exp) => {
              const meta = statusMeta[exp.status]
              const Icon = meta.icon
              return (
                <div
                  key={exp.id}
                  className="flex items-start gap-4 px-5 py-4 hover:bg-arena-elevated/40"
                >
                  <div className="mt-0.5 text-arena-muted">
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-arena-text">{exp.name}</span>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                      <Badge>Prompt {(exp.promptVariants ?? [exp.promptVariant]).join(' / ')}</Badge>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-arena-muted">
                      <span className="font-mono">{exp.id}</span>
                      <span>T={exp.temperature}</span>
                      <span>{exp.maxTokens} tok</span>
                      <span>{exp.trials} prób</span>
                      <span>{exp.taskIds.length} zadań</span>
                      {exp.benchmarkVersion && <span title={exp.benchmarkVersion}>Benchmark {exp.benchmarkVersion.slice(0, 10)}</span>}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {exp.modelIds.map((id) => (
                        <span
                          key={id}
                          className="rounded-md bg-arena-bg px-2 py-0.5 text-[11px] text-arena-muted"
                        >
                          {models.find((m) => m.id === id)?.name ?? id}
                        </span>
                      ))}
                    </div>
                    {exp.description && <p className="mt-2 text-xs text-arena-muted">{exp.description}</p>}
                    {exp.run && (
                      <div className="mt-2 space-y-1 text-xs text-arena-muted">
                        <progress value={exp.run.stepsFinished} max={exp.run.totalSteps}
                          aria-label="Postęp eksperymentu" className="w-full accent-arena-accent" />
                        <p>{exp.run.stepsFinished}/{exp.run.totalSteps} par · {exp.run.calls}/{exp.run.maxRequests} zapytań · {exp.run.knownCostUsd.toFixed(5)} USD
                          {exp.run.unknownCosts > 0 && ` · ${exp.run.unknownCosts} bez pomiaru kosztu`}
                        </p>
                        <p>Szacowany koszt pełnego planu {exp.run.estimatedCostUsd === null ? '—' : `${exp.run.estimatedCostUsd.toFixed(5)} USD`}</p>
                        {exp.run.stopReason && <p>{exp.run.stopReason}</p>}
                        <details onToggle={e => { if (e.currentTarget.open) void showHistory(exp.id) }}>
                          <summary className="cursor-pointer">Historia i błędy</summary>
                          {(history[exp.id] ?? []).map(run => (
                            <div key={run.id} className="mt-2 border-t border-arena-border pt-1">
                              <p>{new Date(run.startedAt).toLocaleString('pl-PL')} · {statusMeta[run.status].label} · {run.calls} zapytań</p>
                              {run.errors.map(({ step, message }, index) => <p key={index}>Krok {step}. {message}</p>)}
                            </div>
                          ))}
                        </details>
                      </div>
                    )}
                  </div>
                  {exp.status === 'running' ? (
                    <Button size="sm" variant="outline" disabled={exp.run?.cancelRequested}
                      onClick={() => void requestCancel(exp.id)}>Anuluj</Button>
                  ) : (
                    <div className="flex flex-col gap-1">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={runningExpId !== null}
                      onClick={() => void handleRunExperiment(exp.id,
                        exp.run && (exp.status === 'interrupted' || exp.status === 'cancelled') ? exp.run.id : undefined)}
                    >
                      {runningExpId === exp.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      {runningExpId === exp.id ? 'Generowanie…' :
                        exp.status === 'cancelled' || exp.status === 'interrupted' ? 'Wznów' :
                        exp.status === 'draft' ? 'Start' : 'Nowy przebieg'}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void previewExperiment(exp.id)}>Oszacuj</Button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </Card>
      </div>

      {activeVariant && (
        <Card>
          <CardHeader
            title="Wersjonowanie promptów"
            subtitle="Warianty A/B/C — zapis do SQLite inkrementuje wersję"
            action={
              <div className="flex items-center gap-2 text-xs text-arena-muted">
                <GitBranch className="h-3.5 w-3.5" />
                v{activeVariant.version}
              </div>
            }
          />
          <div className="grid gap-0 lg:grid-cols-3">
            {variants.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => selectVariant(v.id)}
                className={cn(
                  'border-b border-arena-border p-4 text-left transition lg:border-b-0 lg:border-r lg:last:border-r-0',
                  selectedVariant === v.id ? 'bg-arena-accent/10' : 'hover:bg-arena-elevated/50',
                )}
              >
                <div className="mb-1 flex items-center gap-2">
                  <Badge tone={selectedVariant === v.id ? 'accent' : 'neutral'}>
                    Wariant {v.id}
                  </Badge>
                  <span className="font-mono text-[10px] text-arena-dim">v{v.version}</span>
                </div>
                <div className="text-sm font-medium text-arena-text">{v.name}</div>
                <p className="mt-1 text-xs text-arena-muted">{v.description}</p>
              </button>
            ))}
          </div>
          <div className="space-y-3 border-t border-arena-border p-5">
            <div className="flex items-center justify-between">
              <p className="text-xs text-arena-muted">{activeVariant.changelog}</p>
              <Button size="sm" variant="secondary" onClick={() => void saveVariant()}>
                <Save className="h-3.5 w-3.5" />
                Zapisz wersję
              </Button>
            </div>
            <textarea
              value={editingTemplate}
              onChange={(e) => setEditingTemplate(e.target.value)}
              rows={12}
              className="w-full rounded-xl border border-arena-border bg-arena-bg p-4 font-mono text-xs leading-relaxed text-arena-text outline-none focus:border-arena-accent"
            />
          </div>
        </Card>
      )}
    </div>
  )
}
