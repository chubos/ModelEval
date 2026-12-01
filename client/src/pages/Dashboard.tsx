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
import type { CategoryStat, LeaderboardEntry, ModelInfo } from '../types'
import { Badge, Button, Card, CardHeader, Stat } from '../components/ui'
import { exportCSV, exportJSON } from '../utils/export'
import { formatMs, formatUsd, winRate } from '../utils/scoring'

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
  const [origin,setOrigin] = useState<'live'|'demo'|'legacy'|'all'>('live')
  const [snapshot,setSnapshot] = useState<unknown>(null)
  const [chartTheme, setChartTheme] = useState(readChartTheme)
  const [models, setModels] = useState<ModelInfo[]>([])
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([])
  const [categoryStats, setCategoryStats] = useState<CategoryStat[]>([])
  const [promptVariantPerformance, setPromptVariantPerformance] = useState<
    Array<{ variant: string; avgScore: number; winRate: number | null; hallucinations: number; avgLatency: number }>
  >([])
  const [costOverTime, setCostOverTime] = useState<
    Array<{ day: string; cost: number; comparisons: number }>
  >([])
  const [overview, setOverview] = useState<{
    totalComparisons: number
    totalCostUsd: number
    avgHallucinationRate: number
    hallucinationChecked: number
    topModelId: string | null
    topElo: number | null
    costSources: {api:number;estimated:number;unknown:number;legacy:number}
    generationCalls: number
    generationFailures: number
  } | null>(null)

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
        const [mods, result] = await Promise.all([api.models(),api.analytics.scoped(origin)])
        if (cancelled) return
        setModels(mods); setLeaderboard(result.leaderboard); setCategoryStats(result.categories)
        setPromptVariantPerformance(result.variants); setCostOverTime(result.daily); setOverview(result.overview); setSnapshot(result)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Błąd API')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [origin])

  const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? id
  const modelColor = (id: string) => models.find((m) => m.id === id)?.color ?? '#3b82f6'
  const shortName = (id: string) => {
    const raw = modelName(id)
    return raw.replace(' (alias)', '').trim()
  }

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center gap-2 text-arena-muted">
        <Loader2 className="h-5 w-5 animate-spin" /> Ładowanie analytics…
      </div>
    )
  }

  if (error || !overview) {
    return <div className="p-6 text-arena-danger">{error ?? 'Brak danych'}</div>
  }

  const top = leaderboard[0]
  const eloBars = leaderboard.map((e) => ({ name: shortName(e.modelId), elo: e.elo }))
  const categoryBars = categoryStats.map((c) => ({
    category: categoryLabels[c.category] ?? c.category,
    score: Number(c.avgScore.toFixed(2)),
    hallucinations: c.hallucinations,
  }))
  const top3 = leaderboard.slice(0, 3)
  const radarData = (
    ['programowanie', 'logika', 'streszczanie', 'instrukcje', 'wiedza'] as const
  ).map((cat) => {
    const row: Record<string, string | number> = { category: categoryLabels[cat] }
    for (const entry of top3) row[shortName(entry.modelId)] = entry.categoryScores[cat]
    return row
  })
  const radarComplete = top3.length > 0 && radarData.every(row=>top3.every(entry=>typeof row[shortName(entry.modelId)] === 'number' && Number(row[shortName(entry.modelId)]) >= 1))
  const qualityBars = leaderboard.map((e) => ({
    name: shortName(e.modelId),
    hallucinations: e.hallucinationChecked ? Number((e.hallucinationRate * 100).toFixed(1)) : null,
    errors: Number((e.errorRate * 100).toFixed(1)),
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
            <p className="text-sm text-arena-muted">Dane z API / SQLite · Elo aktualizowane przy głosach</p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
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
            onClick={() =>
              exportCSV(
                `modeleval-leaderboard-${origin}.csv`,
                leaderboard.map((e) => ({
                  origin,
                  model: modelName(e.modelId),
                  elo: e.elo,
                  wins: e.wins,
                  losses: e.losses,
                  ties: e.ties,
                  avgScore: e.avgScore,
                  avgLatencyMs: e.avgLatencyMs,
                  totalCostUsd: e.totalCostUsd,
                  hallucinationRate: e.hallucinationRate,
                  errorRate: e.errorRate,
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
        <label className="flex flex-wrap items-center gap-3">Pochodzenie danych
          <select className="rounded-md border border-arena-border bg-arena-elevated p-2 text-arena-text" value={origin} onChange={e=>setOrigin(e.target.value as typeof origin)}>
            <option value="live">Nowe badania (Live)</option><option value="demo">Snapshot demo</option><option value="legacy">Archiwalne</option><option value="all">Wszystkie (diagnostyka)</option>
          </select>
        </label>
        <p className="mt-2">Nowe badania: od instalacji etapu 3B. Starsze dane nie są automatycznie uznawane za potwierdzone.</p>
        <p className="mt-2">Źródło kosztów zapisanych odpowiedzi: API {overview.costSources.api}, szacunek {overview.costSources.estimated}, nieznane {overview.costSources.unknown}, historyczne {overview.costSources.legacy}.</p>
        <p className="mt-1">Zarejestrowane wywołania modeli: {overview.generationCalls}, nieudane: {overview.generationFailures} (od 3B; bez sędziego i testów połączenia).</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Porównania" value={overview.totalComparisons} hint="głosy w bazie" />
        <Stat label="Lider Elo" value={top ? shortName(top.modelId) : "Brak danych"} hint={top ? `Elo ${top.elo}` : "Brak ocenionych par"} />
        <Stat label="Koszt łącznie" value={formatUsd(overview.totalCostUsd)} hint="suma zapisanych kwot, nie rozliczenie API" />
        <Stat
          label="Flagi halucynacji"
          value={overview.hallucinationChecked ? `${(overview.avgHallucinationRate * 100).toFixed(1)}%` : "Brak danych"}
          hint={`${overview.hallucinationChecked} odpowiedzi ocenionych przez sędziego`}
        />
      </div>

      {!leaderboard.length && <p className="text-arena-muted text-sm">Brak ocenionych pojedynków w wybranym zbiorze.</p>}
      <Card className="overflow-hidden">
        <CardHeader
          title="Leaderboard"
          subtitle="Ranking Elo · udział punktów (remis = ½, bez obie złe) · W/L/T/B: wygrane, przegrane, remisy, obie złe"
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
                <th className="px-3 py-3 font-medium">Wynik%</th>
                <th className="px-3 py-3 font-medium">Ocena (n)</th>
                <th className="px-3 py-3 font-medium">Latency</th>
                <th className="px-3 py-3 font-medium">Koszt</th>
                <th className="px-5 py-3 font-medium">Halluc.</th>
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
                    {(winRate(e.wins, e.losses, e.ties) * 100).toFixed(0)}%
                  </td>
                  <td className="px-3 py-3 font-mono text-xs">{e.scoreCount ? `${e.avgScore.toFixed(2)} (${e.scoreCount})` : "—"}</td>
                  <td className="px-3 py-3 font-mono text-xs text-arena-muted">
                    {formatMs(e.avgLatencyMs)}
                  </td>
                  <td className="px-3 py-3 font-mono text-xs">{formatUsd(e.totalCostUsd)}</td>
                  <td className="px-5 py-3">
                    <Badge tone={e.hallucinationRate > 0.12 ? 'danger' : 'neutral'}>
                      {e.hallucinationChecked ? `${(e.hallucinationRate * 100).toFixed(0)}%` : "—"}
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
            </ResponsiveContainer> : <div className="flex h-full items-center justify-center p-4 text-center text-sm text-arena-muted">Brak ocen we wszystkich kategoriach dla czołowych modeli. Radar nie będzie zastępował braków zerami.</div>}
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
          <CardHeader title="Warianty promptów A/B/C" subtitle="Średnia ocen (nie jest to kontrolowane porównanie wariantów)" />
          <div className="h-72 p-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={promptVariantPerformance}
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
              <LineChart data={costOverTime}>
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
          <CardHeader title="Błędy i halucynacje" subtitle="Flagi sędziego i błędy zapisanych odpowiedzi (%) – nie obejmuje niezapisanych par" />
          <div className="h-72 p-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={qualityBars}>
                <CartesianGrid stroke={chartTheme.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" stroke={chartTheme.muted} fontSize={11} />
                <YAxis stroke={chartTheme.muted} fontSize={11} domain={[0,100]} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="hallucinations" name="Halluc. %" fill={chartTheme.danger} radius={[4, 4, 0, 0]} />
                <Bar dataKey="errors" name="Error %" fill={chartTheme.warning} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
    </div>
  )
}
