import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import {
  askQuestionStream,
  fetchExamples,
  fetchMeta,
  fetchSnapshot,
  fetchStatus,
  type AskResult,
  type CommoditySnapshot,
  type HistoryTurn,
  type MarketSnapshot,
  type Meta,
  type Status,
} from './api'
import ResultsTable from './components/ResultsTable'
import ChartView from './components/ChartView'
import LotCalculator, { extractRateOptions } from './components/LotCalculator'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CalculatorIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CompareIcon,
  CopyIcon,
  MicIcon,
  MoonIcon,
  SearchIcon,
  ShareIcon,
  StopIcon,
  SunIcon,
} from './components/Icons'
import { useSpeech } from './hooks/useSpeech'

interface Turn {
  id: number
  question: string
  result: AskResult | null
  statusMessage?: string
  isStreaming: boolean
  error?: string
}

type OpenTray = 'crops' | 'states' | 'compare' | 'recent' | null

const RECENT_STORAGE_KEY = 'data_guru_recent_queries_v1'
const THEME_STORAGE_KEY = 'data_guru_theme_v1'

type ThemeMode = 'dark' | 'light'

function loadTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Storage unavailable
  }
  return 'dark'
}

function loadRecentQueries(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 6) : []
  } catch {
    return []
  }
}

function saveRecentQueries(list: string[]) {
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(list.slice(0, 6)))
  } catch {
    // Storage unavailable
  }
}

let nextId = 1

function formatDateRange(range: [string, string] | null | undefined): string {
  if (!range) return ''
  const fmt = (iso: string) => {
    const d = new Date(`${iso}T00:00:00`)
    if (Number.isNaN(d.getTime())) return iso
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  }
  return `${fmt(range[0])} – ${fmt(range[1])}`
}

function isDateSeriesResult(result: AskResult): boolean {
  return (
    result.intent === 'trend' ||
    result.columns.some((c) => c.toLowerCase().includes('date'))
  )
}

function formatRecordMeta(result: AskResult): string {
  const parts: string[] = []
  if (result.source_date_label || result.source_date) {
    parts.push(`Updated ${result.source_date_label || result.source_date}`)
  }
  if (result.count > 0) {
    const firstCol = (result.columns[0] || '').toLowerCase()
    let unit: string
    if (isDateSeriesResult(result)) {
      unit = result.count === 1 ? 'day' : 'days'
    } else if (result.intent === 'compare' || firstCol === 'state') {
      unit = result.count === 1 ? 'state' : 'states'
    } else if (firstCol === 'commodity') {
      unit = result.count === 1 ? 'commodity' : 'commodities'
    } else {
      unit = result.count === 1 ? 'market' : 'markets'
    }
    parts.push(`${result.count} ${unit}`)
  }
  return parts.join(' · ')
}

function suggestionsFor(result: AskResult | null, currentQuestion: string): string[] {
  const normCurrent = currentQuestion.trim().toLowerCase()
  const parsed = result?.parsed ?? {}
  const commodity = String(parsed.commodity ?? '').toLowerCase()
  const states = Array.isArray(parsed.states) ? (parsed.states as string[]) : []
  const primaryState = states[0]

  const candidates: string[] = []
  if (!commodity) {
    candidates.push(
      'What is the tomato price in Chennai?',
      'Which market has the cheapest onion price?',
      'Compare potato prices in Tamil Nadu and Kerala.',
      'How have onion prices moved over the last two weeks?',
    )
  } else {
    if (result?.intent !== 'trend') {
      candidates.push(
        primaryState
          ? `How have ${commodity} prices moved in ${primaryState}?`
          : `How have ${commodity} prices moved over the last two weeks?`,
      )
    }
    if (result?.intent !== 'compare') {
      candidates.push(
        primaryState && primaryState !== 'Tamil Nadu'
          ? `Compare ${commodity} prices in ${primaryState} and Tamil Nadu.`
          : `Compare ${commodity} prices in Tamil Nadu and Kerala.`,
      )
    }
    if (result?.intent !== 'cheapest') {
      candidates.push(`Which market has the cheapest ${commodity} price?`)
    }
    candidates.push(`What is the ${commodity} price in Chennai?`)
  }

  return candidates
    .filter((q) => q.trim().toLowerCase() !== normCurrent)
    .slice(0, 3)
}

export default function App() {
  const [question, setQuestion] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [examples, setExamples] = useState<string[]>([])
  const [meta, setMeta] = useState<Meta | null>(null)
  const [snapshot, setSnapshot] = useState<MarketSnapshot | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [chartModes, setChartModes] = useState<Record<number, 'bar' | 'line'>>({})
  const [calcOpen, setCalcOpen] = useState<Record<number, boolean>>({})
  const [copiedId, setCopiedId] = useState<number | null>(null)
  const [sharedId, setSharedId] = useState<number | null>(null)
  const [openTray, setOpenTray] = useState<OpenTray>(null)
  const [recentQueries, setRecentQueries] = useState<string[]>(() => loadRecentQueries())
  const [cmpCrop, setCmpCrop] = useState('Potato')
  const [cmpStateA, setCmpStateA] = useState('Tamil Nadu')
  const [cmpStateB, setCmpStateB] = useState('Kerala')
  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme())
  const started = useRef(false)
  const threadRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<number | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const clearCloseTimer = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])

  const openMenu = useCallback(
    (tray: OpenTray) => {
      clearCloseTimer()
      setOpenTray(tray)
    },
    [clearCloseTimer],
  )

  const scheduleCloseMenu = useCallback(() => {
    clearCloseTimer()
    closeTimer.current = window.setTimeout(() => {
      setOpenTray(null)
    }, 150)
  }, [clearCloseTimer])

  const stopActive = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
    setLoading(false)
    setTurns((prev) =>
      prev.map((t) =>
        t.isStreaming
          ? {
              ...t,
              isStreaming: false,
              statusMessage: undefined,
              result: t.result ? { ...t.result, streaming: false } : t.result,
            }
          : t,
      ),
    )
  }, [])

  const run = useCallback(
    async (text: string) => {
      const q = text.trim()
      if (!q) return

      setOpenTray(null)

      if (abortRef.current) {
        abortRef.current.abort()
        abortRef.current = null
      }

      const history: HistoryTurn[] = turns
        .filter((t) => t.result !== null)
        .slice(0, 6)
        .reverse()
        .map((t) => ({ question: t.question, parsed: t.result?.parsed ?? null }))

      const turnId = nextId++
      const controller = new AbortController()
      abortRef.current = controller

      setQuestion('')
      setLoading(true)
      setError('')
      setTurns((prev) => [
        {
          id: turnId,
          question: q,
          result: null,
          statusMessage: 'Understanding your question…',
          isStreaming: true,
        },
        ...prev.map((t) => (t.isStreaming ? { ...t, isStreaming: false } : t)),
      ])

      const url = new URL(window.location.href)
      url.searchParams.set('q', q)
      window.history.replaceState({}, '', url)

      setRecentQueries((prev) => {
        const next = [q, ...prev.filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(0, 6)
        saveRecentQueries(next)
        return next
      })
      requestAnimationFrame(() => {
        if (window.scrollY > 120) {
          threadRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
        } else {
          window.scrollTo({ top: 0, behavior: 'smooth' })
        }
      })

      try {
        await askQuestionStream(
          q,
          history,
          {
            onStatus: (_stage, message) => {
              setTurns((prev) =>
                prev.map((t) => (t.id === turnId ? { ...t, statusMessage: message } : t)),
              )
            },
            onData: (partial) => {
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === turnId
                    ? {
                        ...t,
                        result: partial,
                        statusMessage: partial.streaming ? 'Writing summary…' : undefined,
                      }
                    : t,
                ),
              )
            },
            onDelta: (chunk) => {
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === turnId && t.result
                    ? {
                        ...t,
                        statusMessage: undefined,
                        result: {
                          ...t.result,
                          answer: (t.result.answer || '') + chunk,
                          streaming: true,
                        },
                      }
                    : t,
                ),
              )
            },
            onDone: (finalAnswer, elapsedMs) => {
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === turnId
                    ? {
                        ...t,
                        isStreaming: false,
                        statusMessage: undefined,
                        result: t.result
                          ? {
                              ...t.result,
                              answer: finalAnswer || t.result.answer,
                              elapsed_ms: elapsedMs ?? t.result.elapsed_ms,
                              streaming: false,
                            }
                          : t.result,
                      }
                    : t,
                ),
              )
            },
          },
          controller.signal,
        )
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return
        }
        let hadPartialData = false
        setTurns((prev) =>
          prev
            .map((t) => {
              if (t.id !== turnId) return t
              if (t.result !== null) {
                hadPartialData = true
                return {
                  ...t,
                  isStreaming: false,
                  statusMessage: undefined,
                  result: { ...t.result, streaming: false },
                }
              }
              return t
            })
            .filter((t) => !(t.id === turnId && t.result === null)),
        )
        if (!hadPartialData) {
          setError(
            'Could not reach the backend server. Start it with: cd backend && python -m uvicorn main:app --port 8000 --reload',
          )
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null
        }
        setLoading(false)
      }
    },
    [turns],
  )

  const speech = useSpeech((text) => {
    void run(text)
  }, Boolean(status?.stt_available))

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const metaTheme = document.querySelector('meta[name="theme-color"]')
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0c0b0a' : '#ece9e2')
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // Storage unavailable
    }
  }, [theme])

  useEffect(() => {
    fetchExamples().then(setExamples)
    fetchMeta().then(setMeta)
    fetchSnapshot().then(setSnapshot)
    fetchStatus().then(setStatus)
    if (started.current) return
    started.current = true
    const q = new URLSearchParams(window.location.search).get('q')
    if (q) void run(q)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenTray(null)
        return
      }
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault()
        inputRef.current?.focus()
      }
    }
    const onPointerDown = (e: MouseEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setOpenTray(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mousedown', onPointerDown)
      clearCloseTimer()
    }
  }, [clearCloseTimer])

  const hasResult = turns.length > 0
  const latest = turns[0]
  const activeCommodity = String(latest?.result?.parsed?.commodity ?? '')
  const snapshotByCrop = useMemo(() => {
    const map: Record<string, CommoditySnapshot> = {}
    for (const item of snapshot?.commodities ?? []) {
      map[item.commodity.toLowerCase()] = item
    }
    return map
  }, [snapshot])
  const followUps = useMemo(
    () => (latest?.result && !latest.isStreaming ? suggestionsFor(latest.result, latest.question) : []),
    [latest],
  )

  function reset() {
    stopActive()
    setOpenTray(null)
    window.history.replaceState({}, '', '/')
    setTurns([])
    setQuestion('')
    setError('')
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  function toggleMic() {
    speech.clearError()
    if (speech.status === 'listening') speech.stop()
    else speech.start()
  }

  async function copyAnswer(turnId: number, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(turnId)
      window.setTimeout(() => setCopiedId((prev) => (prev === turnId ? null : prev)), 1800)
    } catch {
      // Clipboard unavailable
    }
  }

  async function shareTurn(turnId: number, turnQuestion: string) {
    try {
      const shareUrl = new URL(window.location.href)
      shareUrl.searchParams.set('q', turnQuestion)
      await navigator.clipboard.writeText(shareUrl.toString())
      setSharedId(turnId)
      window.setTimeout(() => setSharedId((prev) => (prev === turnId ? null : prev)), 1800)
    } catch {
      // Clipboard unavailable
    }
  }

  function submitCompare(e: React.FormEvent) {
    e.preventDefault()
    if (!cmpCrop || !cmpStateA || !cmpStateB) return
    if (cmpStateA === cmpStateB) {
      void run(`What is the ${cmpCrop.toLowerCase()} price in ${cmpStateA}?`)
      return
    }
    void run(`Compare ${cmpCrop.toLowerCase()} prices in ${cmpStateA} and ${cmpStateB}.`)
  }

  function clearRecent() {
    setRecentQueries([])
    saveRecentQueries([])
    setOpenTray(null)
  }

  const engineLabel = status?.llm_available ? 'Live AI · Groq' : 'Instant rules'
  const engineTitle = status?.llm_available
    ? `Powered by Groq (${status.llm_model ?? 'LLM'}) with read-only database guard and ${status.stt_available ? `Groq ${status.stt_model ?? 'Whisper'} voice` : 'browser voice'}.`
    : 'Running locally with instant rule-based mandi lookup.'

  const isVoiceBusy = speech.status === 'listening' || speech.status === 'transcribing'

  return (
    <>
      <a className="skip-link" href="#mandi-search">Skip to search</a>

      <header className="topbar">
        <div className="topbar-inner">
          <a
            className="logo-mini"
            href="/"
            onClick={(e) => {
              e.preventDefault()
              reset()
            }}
          >
            <span className="logo-mark" aria-hidden="true">D</span>
            <strong>DATA GURU</strong>
          </a>
          <div className="topbar-right">
            {hasResult && (
              <button type="button" className="home-back-btn" onClick={reset}>
                <ArrowLeftIcon />
                <span>Home</span>
              </button>
            )}
            <span className="badge" title={engineTitle}>
              <span className={`dot ${status?.llm_available ? 'dot-live' : ''}`} />
              {engineLabel}
            </span>
            <button
              type="button"
              className="theme-toggle-btn"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>
          </div>
        </div>
      </header>

      <main className={`page ${hasResult ? 'page-result' : 'page-home'}`}>
        <div className={`workbench-center hero ${hasResult ? 'hero-compact' : ''}`}>
          <section className="hero-head">
            <h1>
              Indian <em>Mandi Price</em> Portal
            </h1>
            {!hasResult ? (
              <p className="hero-lead">
                Search daily wholesale vegetable rates (₹/quintal), compare states, and track 21-day price trends across India.
              </p>
            ) : (
              <p className="hero-lead hero-lead-compact">
                Wholesale AGMARKNET rates (₹/quintal) across {meta?.commodities.length ?? 6} commodities and {meta?.states.length ?? 12} states.
              </p>
            )}
          </section>

          <div className="hero-search-block">
            <div className="search-card">
              <form
                className={`search-wrap ${isVoiceBusy ? 'is-listening' : ''}`}
                onSubmit={(e) => {
                  e.preventDefault()
                  void run(question)
                }}
              >
                <div className="search-field">
                  <span className="search-lead-icon" aria-hidden="true">
                    <SearchIcon />
                  </span>
                  <input
                    ref={inputRef}
                    id="mandi-search"
                    autoFocus
                    placeholder={
                      speech.status === 'listening'
                        ? 'Listening… speak your question'
                        : speech.status === 'transcribing'
                          ? 'Transcribing with Groq Whisper…'
                          : 'Ask anything… e.g. Which market has the cheapest tomato?'
                    }
                    value={isVoiceBusy && speech.interim ? speech.interim : question}
                    onChange={(e) => setQuestion(e.target.value)}
                    aria-label="Ask a question"
                  />
                  <button
                    type="button"
                    className={`mic ${isVoiceBusy ? 'mic-active' : ''}`}
                    title={
                      speech.status === 'unsupported'
                        ? 'Voice needs Chrome or Edge'
                        : status?.stt_available
                          ? `Ask by voice (Groq ${status.stt_model ?? 'Whisper'})`
                          : 'Ask by voice'
                    }
                    aria-label={speech.status === 'listening' ? 'Stop listening' : 'Ask by voice'}
                    aria-pressed={speech.status === 'listening'}
                    disabled={speech.status === 'transcribing'}
                    onClick={toggleMic}
                  >
                    <MicIcon />
                  </button>
                </div>

                {loading && !question.trim() ? (
                  <button type="button" className="btn btn-stop" onClick={stopActive}>
                    <StopIcon />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button type="submit" className="btn">
                    Search
                  </button>
                )}
              </form>

              {meta && (
                <div className="search-card-meta">
                  <div
                    ref={dockRef}
                    className="browse-dock"
                    role="region"
                    aria-label="Tracked commodities and states"
                  >
                    <div
                      className={`browse-group ${openTray === 'crops' ? 'is-open' : ''}`}
                      onMouseEnter={() => openMenu('crops')}
                      onMouseLeave={scheduleCloseMenu}
                    >
                      <button
                        type="button"
                        className="browse-trigger"
                        aria-expanded={openTray === 'crops'}
                        aria-controls="tray-crops"
                        onClick={() => openMenu(openTray === 'crops' ? null : 'crops')}
                      >
                        <span>Tracked Crops</span>
                        {hasResult && activeCommodity ? (
                          <span className="browse-active-pill">{activeCommodity}</span>
                        ) : (
                          <span className="browse-count">{meta.commodities.length}</span>
                        )}
                        <span className="browse-chevron" aria-hidden="true">
                          <ChevronDownIcon />
                        </span>
                      </button>

                      <div id="tray-crops" className="browse-popover browse-popover-crops">
                        <div className="browse-popover-head">
                          <h2>Tracked Vegetables &amp; Crops</h2>
                          <span>
                            {snapshot?.latest_date_label
                              ? `Avg modal · ${snapshot.latest_date_label}`
                              : `${meta.commodities.length} wholesale commodities`}
                          </span>
                        </div>
                        <div className="result-dir-pills-crops">
                          {meta.commodities.map((c) => {
                            const isActive = hasResult && activeCommodity.toLowerCase() === c.toLowerCase()
                            const snapItem = snapshotByCrop[c.toLowerCase()]
                            const pctSign = snapItem && snapItem.pct > 0 ? '+' : ''
                            return (
                              <button
                                key={c}
                                type="button"
                                className={`scope-pill scope-pill-action scope-pill-crop ${isActive ? 'scope-pill-active' : ''}`}
                                onClick={() => void run(c)}
                                title={
                                  snapItem
                                    ? `${c}: avg ₹${snapItem.avg_modal.toLocaleString('en-IN')}/qtl · lowest ₹${snapItem.min_modal.toLocaleString('en-IN')} at ${snapItem.lowest_market}`
                                    : `Check ${c} wholesale prices`
                                }
                              >
                                <span className="crop-pill-top">
                                  <span className="crop-pill-name">{c}</span>
                                  {snapItem && (
                                    <span className={`crop-pill-delta tone-${snapItem.tone}`}>
                                      {snapItem.pct === 0 ? '0%' : `${pctSign}${snapItem.pct.toFixed(1)}%`}
                                    </span>
                                  )}
                                </span>
                                {snapItem && (
                                  <span className="crop-pill-price">
                                    ₹{snapItem.avg_modal.toLocaleString('en-IN')}/qtl
                                  </span>
                                )}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    </div>

                    <div
                      className={`browse-group ${openTray === 'states' ? 'is-open' : ''}`}
                      onMouseEnter={() => openMenu('states')}
                      onMouseLeave={scheduleCloseMenu}
                    >
                      <button
                        type="button"
                        className="browse-trigger"
                        aria-expanded={openTray === 'states'}
                        aria-controls="tray-states"
                        onClick={() => openMenu(openTray === 'states' ? null : 'states')}
                      >
                        <span>Covered States</span>
                        <span className="browse-count">{meta.states.length}</span>
                        <span className="browse-chevron" aria-hidden="true">
                          <ChevronDownIcon />
                        </span>
                      </button>

                      <div id="tray-states" className="browse-popover browse-popover-states">
                        <div className="browse-popover-head">
                          <h2>Covered States</h2>
                          <span>{meta.states.length} AGMARKNET regions</span>
                        </div>
                        <div className="result-dir-pills-states">
                          {meta.states.map((s) => {
                            const crop = (activeCommodity || 'tomato').toLowerCase()
                            return (
                              <button
                                key={s}
                                type="button"
                                className="scope-pill"
                                onClick={() => void run(`Which market has the lowest ${crop} price in ${s}?`)}
                              >
                                {s}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    </div>

                    <div
                      className={`browse-group ${openTray === 'compare' ? 'is-open' : ''}`}
                      onMouseEnter={() => openMenu('compare')}
                      onMouseLeave={scheduleCloseMenu}
                    >
                      <button
                        type="button"
                        className="browse-trigger"
                        aria-expanded={openTray === 'compare'}
                        aria-controls="tray-compare"
                        onClick={() => openMenu(openTray === 'compare' ? null : 'compare')}
                      >
                        <CompareIcon />
                        <span>Compare</span>
                        <span className="browse-chevron" aria-hidden="true">
                          <ChevronDownIcon />
                        </span>
                      </button>

                      <div id="tray-compare" className="browse-popover browse-popover-compare">
                        <div className="browse-popover-head">
                          <h2>Quick State Comparison</h2>
                          <span>Side-by-side average ₹/qtl</span>
                        </div>
                        <form className="compare-form" onSubmit={submitCompare}>
                          <label className="compare-field">
                            <span>Commodity</span>
                            <select value={cmpCrop} onChange={(e) => setCmpCrop(e.target.value)}>
                              {meta.commodities.map((c) => (
                                <option key={c} value={c}>{c}</option>
                              ))}
                            </select>
                          </label>
                          <div className="compare-pair">
                            <label className="compare-field">
                              <span>State A</span>
                              <select value={cmpStateA} onChange={(e) => setCmpStateA(e.target.value)}>
                                {meta.states.map((s) => (
                                  <option key={s} value={s}>{s}</option>
                                ))}
                              </select>
                            </label>
                            <span className="compare-vs" aria-hidden="true">vs</span>
                            <label className="compare-field">
                              <span>State B</span>
                              <select value={cmpStateB} onChange={(e) => setCmpStateB(e.target.value)}>
                                {meta.states.map((s) => (
                                  <option key={s} value={s}>{s}</option>
                                ))}
                              </select>
                            </label>
                          </div>
                          <button type="submit" className="compare-submit">
                            Compare wholesale rates
                          </button>
                        </form>
                      </div>
                    </div>

                    {recentQueries.length > 0 && (
                      <div
                        className={`browse-group ${openTray === 'recent' ? 'is-open' : ''}`}
                        onMouseEnter={() => openMenu('recent')}
                        onMouseLeave={scheduleCloseMenu}
                      >
                        <button
                          type="button"
                          className="browse-trigger"
                          aria-expanded={openTray === 'recent'}
                          aria-controls="tray-recent"
                          onClick={() => openMenu(openTray === 'recent' ? null : 'recent')}
                        >
                          <ClockIcon />
                          <span>Recent</span>
                          <span className="browse-count">{recentQueries.length}</span>
                        </button>

                        <div id="tray-recent" className="browse-popover browse-popover-recent">
                          <div className="browse-popover-head">
                            <h2>Recent Searches</h2>
                            <button type="button" className="recent-clear-btn" onClick={clearRecent}>
                              Clear
                            </button>
                          </div>
                          <div className="recent-list">
                            {recentQueries.map((rq) => (
                              <button
                                key={rq}
                                type="button"
                                className="recent-item"
                                onClick={() => void run(rq)}
                              >
                                <span>{rq}</span>
                                <ArrowRightIcon />
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <span className="search-meta-hint">
                    Wholesale ₹/quintal
                  </span>
                </div>
              )}
            </div>

            {isVoiceBusy && (
              <div className="voice-note" aria-live="polite">
                <span className="pulse" />
                <span>
                  {speech.status === 'transcribing'
                    ? 'Transcribing your voice with Groq Whisper…'
                    : speech.interim || `Listening${status?.stt_available ? ' with Groq Whisper' : ''} — speak your question, then pause.`}
                </span>
                {speech.status === 'listening' && (
                  <button type="button" className="voice-stop-pill" onClick={speech.stop}>
                    Done
                  </button>
                )}
              </div>
            )}
            {speech.error && (
              <div className="voice-note voice-error" role="status">
                {speech.error}
              </div>
            )}

            {!hasResult && (
              <div className="chips">
                {examples.slice(0, 3).map((ex) => (
                  <button key={ex} type="button" className="chip" onClick={() => void run(ex)}>
                    <span>{ex}</span>
                    <span className="chip-arrow" aria-hidden="true">
                      <ArrowRightIcon />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {meta && !hasResult && (
          <section className="coverage" aria-label="Dataset coverage">
            <div>
              <strong>{meta.total_records.toLocaleString('en-IN')}</strong>
              <span>records loaded</span>
            </div>
            <div>
              <strong>{meta.commodities.length}</strong>
              <span>commodities</span>
            </div>
            <div>
              <strong>{meta.states.length}</strong>
              <span>states covered</span>
            </div>
            <div>
              <strong>{meta.days}</strong>
              <span>days of history</span>
            </div>
          </section>
        )}

        {error && (
          <div className="empty" role="alert">
            {error}
          </div>
        )}

        <div ref={threadRef} />

        {hasResult && (
          <section className="thread" aria-label="Search answers">
            {turns.map((turn, index) => {
              const r = turn.result
              const isLatest = index === 0

              const renderBody = () => {
                if (!r) {
                  return (
                    <div className="skeleton-wrap" aria-live="polite">
                      <div className="stream-status">
                        <span className="stream-dot" />
                        <span>{turn.statusMessage ?? 'Checking latest mandi rates…'}</span>
                      </div>
                      <div className="skel skel-line" />
                      <div className="skel skel-line-short" />
                      <div className="skel skel-band" />
                      <div className="skel skel-chart" />
                    </div>
                  )
                }

                const activeChartType = chartModes[turn.id] ?? r.chart_type ?? 'bar'
                const hasChart = Boolean(r.chart && r.chart.length >= 2 && r.chart_type)

                return (
                  <>
                    <div className="answer-block">
                      {turn.statusMessage && !r.answer && (
                        <div className="stream-status" aria-live="polite">
                          <span className="stream-dot" />
                          <span>{turn.statusMessage}</span>
                        </div>
                      )}
                      {(r.answer || !turn.isStreaming) && (
                        <div className="answer-text" aria-live="polite">
                          {r.answer}
                          {turn.isStreaming && <span className="stream-caret" aria-hidden="true" />}
                        </div>
                      )}
                    </div>

                    {r.unit_note && (
                      <div className="unit-banner" role="note">
                        <strong>Wholesale unit policy (₹/quintal only):</strong> {r.unit_note}
                      </div>
                    )}

                    {r.highlights && r.highlights.length > 0 && (
                      <div className="highlights-band" aria-label="Key price takeaways">
                        {r.highlights.map((h) => (
                          <div key={h.label} className={`highlight-cell tone-${h.tone ?? 'neutral'}`}>
                            <span className="highlight-label">{h.label}</span>
                            <strong className="highlight-value">{h.value}</strong>
                            {h.detail && <span className="highlight-detail">{h.detail}</span>}
                          </div>
                        ))}
                      </div>
                    )}

                    {calcOpen[turn.id] && r.count > 0 && (
                      <LotCalculator columns={r.columns} rows={r.rows} />
                    )}

                    {hasChart && r.chart && (
                      <div className="chart-band">
                        <div className="section-bar">
                          <span className="section-label">
                            {activeChartType === 'line'
                              ? 'Price trend over time (₹ per quintal)'
                              : 'Wholesale modal rates (₹ per quintal)'}
                          </span>
                          <div className="chart-toggle" role="group" aria-label="Chart visualization type">
                            <button
                              type="button"
                              className={`chart-toggle-btn ${activeChartType === 'bar' ? 'is-active' : ''}`}
                              onClick={() => setChartModes((prev) => ({ ...prev, [turn.id]: 'bar' }))}
                            >
                              Bar
                            </button>
                            <button
                              type="button"
                              className={`chart-toggle-btn ${activeChartType === 'line' ? 'is-active' : ''}`}
                              onClick={() => setChartModes((prev) => ({ ...prev, [turn.id]: 'line' }))}
                            >
                              Line
                            </button>
                          </div>
                        </div>
                        <ChartView type={activeChartType} data={r.chart} theme={theme} />
                      </div>
                    )}

                    {r.count === 0 ? (
                      <div className="scope-callout" role="status">
                        <div className="scope-callout-title">
                          {r.intent === 'invalid'
                            ? 'Unrecognized query format — search by commodity, market, or state'
                            : 'Not in tracked mandi crops — pick an available commodity below'}
                        </div>
                        <p className="scope-callout-desc">
                          This portal tracks wholesale AGMARKNET rates for{' '}
                          <b>{(r.supported_commodities ?? meta?.commodities ?? []).join(', ')}</b>{' '}
                          across <b>{(r.supported_states ?? meta?.states ?? []).length || 12} Indian states</b>.
                        </p>
                        <div className="scope-pills">
                          {(r.supported_commodities ?? meta?.commodities ?? []).map((c) => (
                            <button
                              key={c}
                              type="button"
                              className="scope-pill scope-pill-action"
                              onClick={() => void run(c)}
                            >
                              {c}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : isDateSeriesResult(r) && r.rows.length > 8 ? (
                      <details className="table-details">
                        <summary>Show all {r.rows.length} daily rates</summary>
                        <div className="table-details-body">
                          <ResultsTable
                            columns={r.columns}
                            rows={r.rows}
                            caption="Daily wholesale prices"
                          />
                        </div>
                      </details>
                    ) : (
                      <ResultsTable
                        columns={r.columns}
                        rows={r.rows}
                        caption={r.intent === 'compare' ? 'State-by-state average rates' : 'Market rate breakdown'}
                      />
                    )}

                    {(r.sql_used || r.rationale) && (
                      <div className="turn-footer">
                        <details className="trace">
                          <summary>Query details</summary>
                          <div className="trace-panel">
                            <div className="trace-meta">
                              {r.engine === 'llm' ? 'AI-assisted lookup (read-only SQL)' : 'Direct rule lookup'}
                              {r.cached ? ' · cached SQL' : ''}
                              {typeof r.elapsed_ms === 'number' ? ` · ${(r.elapsed_ms / 1000).toFixed(1)}s` : ''}
                              {r.source_date_label ? ` · Data as of ${r.source_date_label}` : ''}
                            </div>
                            {r.rationale && <p className="trace-note">{r.rationale}</p>}
                            {r.sql_used && <pre>{r.sql_used}</pre>}
                          </div>
                        </details>
                      </div>
                    )}
                  </>
                )
              }

              if (isLatest) {
                const canCalc = Boolean(r && r.count > 0 && extractRateOptions(r.columns, r.rows).length > 0)
                return (
                  <article key={turn.id} className="turn" data-streaming={turn.isStreaming ? 'true' : 'false'}>
                    <div className="turn-actionbar">
                      <div className="turn-actionbar-meta">
                        <h2 className="turn-q">{turn.question}</h2>
                        {r && <span className="freshness-meta">{formatRecordMeta(r)}</span>}
                      </div>
                      {r && !turn.isStreaming && (
                        <div className="turn-actionbar-actions">
                          {canCalc && (
                            <button
                              type="button"
                              className={`quiet-action ${calcOpen[turn.id] ? 'is-active' : ''}`}
                              aria-expanded={Boolean(calcOpen[turn.id])}
                              onClick={() =>
                                setCalcOpen((prev) => ({ ...prev, [turn.id]: !prev[turn.id] }))
                              }
                              title="Estimate wholesale lot value in quintals"
                            >
                              <CalculatorIcon />
                              <span>Calculator</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className={`quiet-action ${sharedId === turn.id ? 'is-copied' : ''}`}
                            onClick={() => void shareTurn(turn.id, turn.question)}
                            title="Copy shareable link to this mandi report"
                          >
                            {sharedId === turn.id ? <CheckIcon /> : <ShareIcon />}
                            <span>{sharedId === turn.id ? 'Link copied' : 'Share'}</span>
                          </button>
                          {r.answer && (
                            <button
                              type="button"
                              className={`quiet-action ${copiedId === turn.id ? 'is-copied' : ''}`}
                              onClick={() => void copyAnswer(turn.id, r.answer)}
                              title="Copy summary text"
                            >
                              {copiedId === turn.id ? <CheckIcon /> : <CopyIcon />}
                              <span>{copiedId === turn.id ? 'Copied' : 'Copy'}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="turn-sheet">{renderBody()}</div>
                  </article>
                )
              }

              return (
                <details key={turn.id} className="turn turn-collapsed">
                  <summary>
                    <span>{turn.question}</span>
                    <em>{r ? formatRecordMeta(r) : 'Previous query'}</em>
                  </summary>
                  <div className="turn-body">{renderBody()}</div>
                </details>
              )
            })}

            {followUps.length > 0 && !loading && (
              <div className="followups">
                <span className="followups-label">Ask next</span>
                <div className="chips-left">
                  {followUps.map((f) => (
                    <button key={f} type="button" className="chip" onClick={() => void run(f)}>
                      <span>{f}</span>
                      <span className="chip-arrow" aria-hidden="true">
                        <ArrowRightIcon />
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        <footer className="footer">
          <span>
            Source: AGMARKNET / data.gov.in
            {meta?.date_range && <> · {formatDateRange(meta.date_range)}</>}
          </span>
          <span>
            {status?.llm_available ? 'Live AI lookup' : 'Instant rules'} ·{' '}
            {status?.stt_available ? 'Groq Whisper voice' : 'Browser voice'}
          </span>
        </footer>
      </main>
    </>
  )
}
