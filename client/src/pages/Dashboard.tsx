import { useEffect, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Download, LayoutDashboard, Loader2, Medal } from 'lucide-react'
import { api } from '../api/client'
import { categoryLabels } from '../data/labels'
import type { ExperimentConfig, ModelInfo, TaskCategory } from '../types'
import { Badge, Button, Card, CardHeader, Stat } from '../components/ui'
import { exportCSV, exportJSON } from '../utils/export'
import { formatMs, formatUsd } from '../utils/scoring'

function readChartTheme() {
  const s = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string) => s.getPropertyValue(name).trim() || fallback
  return {
    grid: v('--arena-border', '#2a3548'),
    muted: v('--arena-dim', '#5c6b82'),
    label: v('--arena-muted', '#8b9bb4'),
    card: v('--arena-card', '#161e2e'),
    text: v('--arena-text', '#e8edf5'),
    accent: v('--arena-accent', '#3b82f6'),
    danger: v('--arena-danger', '#ef4444'),
    success: v('--arena-success', '#22c55e'),
    warning: v('--arena-warning', '#f59e0b'),
    tie: v('--arena-tie', '#a78bfa'),
    modelA: v('--arena-model-a', '#38bdf8'),
  }
}

export function Dashboard() {
  const [origin, setOrigin] = useState<'live' | 'demo' | 'legacy' | 'all'>('live')
  const [filters, setFilters] = useState({ assessment: 'human', model: '', variant: '', category: '', experiment: '' })
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof api.analytics.scoped>> | null>(null)
  const [chartTheme, setChartTheme] = useState(readChartTheme)
  const [models, setModels] = useState<ModelInfo[]>([])
  const [experiments, setExperiments] = useState<ExperimentConfig[]>([])

  useEffect(() => {
    const sync = () => setChartTheme(readChartTheme())
    window.addEventListener('modeleval-theme-changed', sync)
    return () => window.removeEventListener('modeleval-theme-changed', sync)
  }, [])

  const tooltipStyle = {
    backgroundColor: chartTheme.card,
    border: `1px solid ${chartTheme.grid}`,
    borderRadius: 8,
    fontSize: 12,
    color: chartTheme.text,
  }
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        setLoading(true); setError(null)
        const [mods, exps, result] = await Promise.all([api.models(), api.experiments.list(), api.analytics.scoped(origin, filters)])
        if (cancelled) return
        setModels(mods)
        setExperiments(exps)
        setSnapshot(result)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Błąd API')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [origin, filters])

  const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? id
  const modelColor = (id: string) => models.find((m) => m.id === id)?.color ?? '#3b82f6'
  const shortName = (id: string) => {
    const raw = modelName(id)
    return raw.replace(' (alias)', '').trim()
  }

  if (loading && !snapshot) {
    return (
      <div className="flex h-64 items-center justify-center gap-2 text-arena-muted">
        <Loader2 className="h-5 w-5 animate-spin" /> Ładowanie analytics…
      </div>
    )
  }

  if (!snapshot) {
    return <div className="p-6 text-arena-danger">{error ?? 'Brak danych'}</div>
  }

  const { leaderboard, overview, agreement, judgeBias, operations } = snapshot
  const operationsByModel = new Map(operations.map(row => [row.modelId, row]))
  const formatMoney = (value: number | null | undefined) => value == null ? '—' : formatUsd(value)
  const percent = (numerator: number, denominator: number) => denominator ? `${(100 * numerator / denominator).toFixed(1)}%` : '—'
  const top = leaderboard[0]
  const eloBars = leaderboard.map((e) => ({ name: shortName(e.modelId), elo: e.elo }))
  const categoryBars = snapshot.categories.map((c) => ({
    category: categoryLabels[c.category] ?? c.category,
    score: Number(c.avgScore.toFixed(2)),
    hallucinations: c.hallucinations,
  }))
  const top3 = leaderboard.slice(0, 3)
  const radarData = (Object.keys(categoryLabels) as TaskCategory[])
    .filter(cat => top3.length && top3.every(entry => typeof entry.categoryScores[cat] === 'number'))
    .map((cat) => {
    const row: Record<string, string | number> = { category: categoryLabels[cat] }
    for (const entry of top3) row[shortName(entry.modelId)] = entry.categoryScores[cat]
    return row
  })
  const radarComplete = radarData.length >= 3
  const qualityBars = leaderboard.map((e) => ({
    name: shortName(e.modelId),
    hallucinations: e.hallucinationChecked ? Number((e.hallucinationRate * 100).toFixed(1)) : null,
  }))

  return (
    <div className="animate-fade-in space-y-6 p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-arena-warning-soft text-arena-warning">
            <LayoutDashboard className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-arena-text">Dashboard i ranking</h1>
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={loading || Boolean(error)}
            onClick={() =>
              exportJSON(`modeleval-${origin}.json`, snapshot)
            }
          >
            <Download className="h-3.5 w-3.5" />
            Eksportuj JSON
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={loading || Boolean(error)}
            onClick={() =>
              exportCSV(
                `modeleval-leaderboard-${origin}.csv`,
                leaderboard.map((e) => ({
                  origin,
                  assessment: filters.assessment,
                  model: modelName(e.modelId),
                  elo: e.elo,
                  wins: e.wins,
                  losses: e.losses,
                  ties: e.ties,
                  avgScore: e.scoreCount ? e.avgScore : null,
                  avgLatencyMs: operationsByModel.get(e.modelId)?.meanMs,
                  medianLatencyMs: operationsByModel.get(e.modelId)?.medianMs,
                  reportedCostUsd: operationsByModel.get(e.modelId)?.reportedCostUsd,
                  tokens: operationsByModel.get(e.modelId)?.tokens,
                  hallucinationRate: e.hallucinationChecked ? e.hallucinationRate : null,
                })),
              )
            }
          >
            <Download className="h-3.5 w-3.5" />
            Eksportuj CSV
          </Button>
        </div>
      </header>

      <div className="rounded-xl border border-arena-border bg-arena-card p-4 text-sm text-arena-muted">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="grid gap-1">Pochodzenie danych
            <select className="min-w-0 rounded-md border border-arena-border bg-arena-elevated p-2 text-arena-text" value={origin} onChange={e => {
              const next = e.target.value as typeof origin
              setOrigin(next)
              setFilters(previous => ({ ...previous, assessment: next === 'demo' || next === 'legacy' ? 'historical' : 'human' }))
            }}>
              <option value="live">Nowe badania</option><option value="demo">Snapshot demo</option>
              <option value="legacy">Archiwalne</option><option value="all">Wszystkie (diagnostyka)</option>
            </select>
          </label>
          {([
            ['assessment', 'Rodzaj oceny', [['human', 'Ludzka anonimowa'], ['ai', 'AI Judge'], ['human_open', 'Ludzka jawna'], ['historical', 'Historyczna']]],
            ['model', 'Model', [['', 'Wszystkie modele'], ...models.map(model => [model.id, model.name])]],
            ['variant', 'Wariant promptu', [['', 'Wszystkie warianty'], ['A', 'A'], ['B', 'B'], ['C', 'C']]],
            ['category', 'Kategoria', [['', 'Wszystkie kategorie'], ...Object.entries(categoryLabels)]],
            ['experiment', 'Eksperyment', [['', 'Wszystkie eksperymenty'], ...experiments.map(exp => [exp.id, exp.name])]],
          ] as const).map(([field, label, options]) => (
            <label key={field} className="grid gap-1">{label}
              <select value={filters[field]} onChange={e => setFilters({ ...filters, [field]: e.target.value })}
                className="min-w-0 rounded-md border border-arena-border bg-arena-elevated p-2 text-arena-text">
                {options.map(([value, name]) => <option value={value} key={value}>{name}</option>)}
              </select>
            </label>
          ))}
        </div>
        <p className="mt-3">Wywołania generujące {overview.generationCalls} · błędy API {overview.generationFailures}</p>
        <p className="mt-1">Pomiary kosztów generacji z API {overview.costSources.api} · szacowane {overview.costSources.estimated} · nieznane {overview.costSources.unknown} · archiwalne {overview.costSources.legacy}</p>
      </div>
      {loading && <p role="status" className="text-xs text-arena-muted">Aktualizuję wyniki dla wybranych filtrów…</p>}
      {error && <p role="alert" className="text-xs text-arena-danger">{error}</p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Porównania" value={overview.totalComparisons} hint="w wybranym zbiorze" />
        <Stat label="Lider Elo" value={top ? shortName(top.modelId) : "Brak danych"} hint={top ? `Elo ${top.elo}` : "Brak ocenionych par"} />
        <Stat label="Koszt generacji z API" value={formatMoney(overview.reportedCostUsd)}
          hint={`Sędzia ${formatMoney(overview.judgeReportedCostUsd)} · szacunek generacji ${formatMoney(overview.estimatedCostUsd)}`} />
        <Stat
          label="Flagi halucynacji"
          value={percent(overview.hallucinationFlagged, overview.hallucinationChecked)}
          hint={`${overview.hallucinationFlagged}/${overview.hallucinationChecked} oflagowanych przez AI · ${overview.hallucinationUnchecked} niesprawdzonych`}
        />
      </div>

      {!leaderboard.length && <p className="text-arena-muted text-sm">Brak ocenionych pojedynków w wybranym zbiorze.</p>}
      <Card className="overflow-hidden">
        <CardHeader
          title="Leaderboard"
          subtitle="Ranking Elo dla aktualnego filtra · W/L/T/B: wygrane, przegrane, remisy, obie złe"
          action={<Medal className="h-4 w-4 text-arena-warning" />}
        />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-arena-border text-[11px] uppercase tracking-wider text-arena-dim">
                <th className="px-5 py-3 font-medium">#</th>
                <th className="px-3 py-3 font-medium">Model</th>
                <th className="px-3 py-3 font-medium">Elo</th>
                <th className="px-3 py-3 font-medium">W-L-T-B</th>
                <th className="px-3 py-3 font-medium">Wygrane / remisy</th>
                <th className="px-3 py-3 font-medium">Ocena (n)</th>
                <th className="px-5 py-3 font-medium">Flagi AI (n)</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((e, i) => (
                <tr
                  key={e.modelId}
                  className="border-b border-arena-border/60 hover:bg-arena-elevated/40"
                >
                  <td className="px-5 py-3 font-mono text-xs text-arena-dim">{i + 1}</td>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ background: modelColor(e.modelId) }}
                      />
                      <div>
                        <div className="font-medium text-arena-text">{modelName(e.modelId)}</div>
                        <div className="text-[11px] text-arena-dim">
                          {models.find((m) => m.id === e.modelId)?.provider}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3 font-mono font-semibold text-arena-text">{e.elo}</td>
                  <td className="px-3 py-3 font-mono text-xs text-arena-muted">
                    {e.wins}-{e.losses}-{e.ties}-{e.bothBad}
                  </td>
                  <td className="px-3 py-3 font-mono text-xs">
                    {percent(e.wins, e.wins + e.losses + e.ties)} / {percent(e.ties, e.wins + e.losses + e.ties)}
                  </td>
                  <td className="px-3 py-3 font-mono text-xs">{e.scoreCount ? `${e.avgScore.toFixed(2)} (${e.scoreCount})` : "—"}</td>
                  <td className="px-5 py-3">
                    <Badge tone={e.hallucinationRate > 0.12 ? 'danger' : 'neutral'}>
                      {e.hallucinationChecked ? `${(e.hallucinationRate * 100).toFixed(0)}% (${e.hallucinationChecked})` : "—"}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Rubryka ocen" subtitle="Średnie kryteriów i liczba ocenionych odpowiedzi" />
          <dl className="space-y-2 p-4 text-sm">
            {snapshot.rubric.map(item => (
              <div className="flex justify-between gap-3" key={item.key}>
                <dt className="text-arena-muted">{item.label}</dt>
                <dd className="font-mono text-arena-text">{item.mean === null ? '—' : `${item.mean.toFixed(2)} (n=${item.n})`}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card>
          <CardHeader title="AI Judge" subtitle="Udziały i liczebności w obserwowanej próbie" />
          <dl className="space-y-2 p-4 text-sm">
            {[
              ['Zgodność z głosem anonimowym', agreement.matches, agreement.pairs],
              ['Wygrane odpowiedzi pokazanej sędziemu jako pierwsza', judgeBias.firstWins, judgeBias.decisive],
              ['Zmiana werdyktu po zamianie kolejności', judgeBias.orderChanges, judgeBias.orderTrials],
              ['Wygrane własnego modelu sędziego', judgeBias.selfWins, judgeBias.selfSamples],
              ['Wygrane dłuższej odpowiedzi (liczba znaków)', judgeBias.longerWins, judgeBias.longerSamples],
            ].map(([label, wins, samples]) => (
              <div className="flex justify-between gap-3" key={label}>
                <dt className="text-arena-muted">{label}</dt>
                <dd className="shrink-0 font-mono text-arena-text">{percent(Number(wins), Number(samples))} ({wins}/{samples})</dd>
              </div>
            ))}
          </dl>
          <p className="px-4 pb-4 text-xs text-arena-muted">Mała próba daje niestabilne udziały. Wpływ kolejności lub długości wymaga porównania kontrolowanego.</p>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <CardHeader title="Pomiary generacji" subtitle="Odpowiedzi z ujawnionych par i pomiary dostawcy" />
        <div className="overflow-auto p-4">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="text-xs text-arena-muted">
              <tr><th>Model</th><th>Czas średni</th><th>Mediana czasu</th><th>Tokeny</th><th>Koszt z API</th></tr>
            </thead>
            <tbody>
              {operations.map(row => (
                <tr key={row.modelId} className="border-t border-arena-border">
                  <td className="py-2">{modelName(row.modelId)}</td>
                  <td>{row.meanMs === null ? '—' : `${formatMs(row.meanMs)} (n=${row.latencySamples})`}</td>
                  <td>{row.medianMs === null ? '—' : formatMs(row.medianMs)}</td>
                  <td>{row.tokens === null ? '—' : `${row.tokens} (n=${row.tokenSamples})`}</td>
                  <td>{formatMoney(row.reportedCostUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!operations.length && <p className="mt-2 text-sm text-arena-muted">Brak pomiarów w tym zbiorze.</p>}
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Elo ranking" subtitle="Bar chart — siła modeli" />
          <div className="h-72 p-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={eloBars}>
                <CartesianGrid stroke={chartTheme.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" stroke={chartTheme.muted} fontSize={11} tickLine={false} />
                <YAxis stroke={chartTheme.muted} fontSize={11} domain={[0, 'auto']} />
                <Tooltip contentStyle={tooltipStyle} />
                <Bar dataKey="elo" fill={chartTheme.accent} radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card>
          <CardHeader title="Radar — top 3 × kategorie" subtitle="Średni wynik rubryki 1–5" />
          <div className="h-72 p-4">
            {radarComplete ? <ResponsiveContainer width="100%" height="100%">
              <RadarChart data={radarData}>
                <PolarGrid stroke={chartTheme.grid} />
                <PolarAngleAxis dataKey="category" tick={{ fill: chartTheme.label, fontSize: 11 }} />
                <PolarRadiusAxis angle={30} domain={[0, 5]} tick={{ fill: chartTheme.muted, fontSize: 10 }} />
                {top3.map((entry, i) => (
                  <Radar
                    key={entry.modelId}
                    name={shortName(entry.modelId)}
                    dataKey={shortName(entry.modelId)}
                    stroke={modelColor(entry.modelId)}
                    fill={modelColor(entry.modelId)}
                    fillOpacity={0.12 - i * 0.02}
                  />
                ))}
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Tooltip contentStyle={tooltipStyle} />
              </RadarChart>
            </ResponsiveContainer> : <div className="flex h-full items-center justify-center p-4 text-center text-sm text-arena-muted">Radar wymaga ocen w co najmniej trzech wspólnych kategoriach.</div>}
          </div>
        </Card>

        <Card>
          <CardHeader title="Wyniki per kategoria" subtitle="Średnia ocena rubryki (1–5)" />
          <div className="h-72 p-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={categoryBars}>
                <CartesianGrid stroke={chartTheme.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="category" stroke={chartTheme.muted} fontSize={10} tickLine={false} />
                <YAxis stroke={chartTheme.muted} fontSize={11} domain={[0,5]} ticks={[0,1,2,3,4,5]} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="score" name="Avg score" fill={chartTheme.modelA} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card>
          <CardHeader title="Warianty promptów A/B/C" subtitle="Średnia ocen odpowiedzi i wygrane kontrolowanego porównania" />
          {snapshot.controlledVariants.length > 0 && (
            <ul className="space-y-1 px-4 pt-3 text-xs text-arena-muted">
              {snapshot.controlledVariants.map(item => <li key={item.variant}>
                {item.variant} · wygrane {item.wins}/{item.wins + item.losses + item.ties + item.bothBad} · remisy {item.ties} · obie złe {item.bothBad}
              </li>)}
            </ul>
          )}
          <div className="h-72 p-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={snapshot.variants}
              >
                <CartesianGrid stroke={chartTheme.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="variant" stroke={chartTheme.muted} fontSize={12} />
                <YAxis stroke={chartTheme.muted} fontSize={11} domain={[0,5]} ticks={[0,1,2,3,4,5]} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="avgScore" name="Avg score" fill={chartTheme.tie} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card>
          <CardHeader title="Koszt w czasie" subtitle="USD zapisanych wyników i liczba ocenionych par (UTC)" />
          <div className="h-72 p-4">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={snapshot.daily}>
                <CartesianGrid stroke={chartTheme.grid} strokeDasharray="3 3" />
                <XAxis dataKey="day" stroke={chartTheme.muted} fontSize={11} />
                <YAxis yAxisId="cost" stroke={chartTheme.warning} fontSize={11} />
                <YAxis yAxisId="count" orientation="right" stroke={chartTheme.accent} fontSize={11} allowDecimals={false} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line yAxisId="cost" type="monotone" dataKey="cost" name="Koszt USD" stroke={chartTheme.warning} strokeWidth={2} />
                <Line yAxisId="count" type="monotone" dataKey="comparisons" name="Porównania" stroke={chartTheme.accent} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card>
          <CardHeader title="Podejrzenia halucynacji" subtitle="Udział odpowiedzi oflagowanych przez AI wśród sprawdzonych" />
          <div className="h-72 p-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={qualityBars}>
                <CartesianGrid stroke={chartTheme.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" stroke={chartTheme.muted} fontSize={11} />
                <YAxis stroke={chartTheme.muted} fontSize={11} domain={[0,100]} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="hallucinations" name="Flagi AI (%)" fill={chartTheme.danger} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
    </div>
  )
}
