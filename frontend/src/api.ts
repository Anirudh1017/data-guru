export interface HighlightItem {
  label: string
  value: string
  detail: string
  tone?: 'primary' | 'neutral' | 'up' | 'down' | 'flat'
}

export interface AskResult {
  intent: string
  answer: string
  columns: string[]
  rows: (string | number)[][]
  count: number
  source_date: string | null
  source_date_label?: string
  sql_used: string | null
  chart_type?: 'bar' | 'line' | null
  chart?: { name: string; value: number; [key: string]: string | number }[]
  highlights?: HighlightItem[]
  engine?: 'llm' | 'rules'
  rationale?: string
  question?: string
  parsed?: Record<string, unknown>
  supported_commodities?: string[]
  supported_states?: string[]
  unit_note?: string
  streaming?: boolean
  cached?: boolean
  data_ms?: number
  elapsed_ms?: number
}

export interface HistoryTurn {
  question: string
  parsed?: Record<string, unknown> | null
}

export interface StreamHandlers {
  onStatus?: (stage: string, message: string) => void
  onData?: (partial: AskResult) => void
  onDelta?: (text: string) => void
  onDone?: (finalAnswer: string, elapsedMs?: number) => void
}

export async function askQuestion(question: string, history: HistoryTurn[] = []): Promise<AskResult> {
  const res = await fetch('/api/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history: history.slice(-6) }),
  })
  if (!res.ok) throw new Error(`Backend ${res.status}`)
  return res.json()
}

export async function askQuestionStream(
  question: string,
  history: HistoryTurn[] = [],
  handlers: StreamHandlers = {},
  signal?: AbortSignal,
): Promise<AskResult> {
  const res = await fetch('/api/ask/stream', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ question, history: history.slice(-6) }),
    signal,
  })

  if (!res.ok || !res.body) {
    // Clean fallback to synchronous /api/ask if streaming endpoint is unavailable
    const fallback = await askQuestion(question, history)
    handlers.onData?.(fallback)
    handlers.onDone?.(fallback.answer)
    return fallback
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const state: { result: AskResult | null; answer: string; doneCalled: boolean; elapsedMs?: number } = {
    result: null,
    answer: '',
    doneCalled: false,
  }

  const dispatchEvent = (rawBlock: string) => {
    let eventName = 'message'
    const dataLines: string[] = []
    for (const rawLine of rawBlock.split(/\r?\n/)) {
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim()
      } else if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).trim())
      }
    }
    if (!dataLines.length) return
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>
    } catch {
      return
    }

    if (eventName === 'status') {
      handlers.onStatus?.(String(payload.stage ?? ''), String(payload.message ?? ''))
    } else if (eventName === 'data') {
      const parsed = payload as unknown as AskResult
      state.result = parsed
      state.answer = String(parsed.answer ?? '')
      handlers.onData?.(parsed)
    } else if (eventName === 'delta') {
      const chunk = String(payload.text ?? '')
      if (chunk) {
        state.answer += chunk
        handlers.onDelta?.(chunk)
      }
    } else if (eventName === 'done') {
      const finalAns = String(payload.answer ?? state.answer).trim()
      const elapsedMs = typeof payload.elapsed_ms === 'number' ? payload.elapsed_ms : undefined
      state.answer = finalAns
      state.elapsedMs = elapsedMs
      state.doneCalled = true
      if (state.result) {
        state.result = { ...state.result, answer: finalAns, elapsed_ms: elapsedMs, streaming: false }
      }
      handlers.onDone?.(finalAns, elapsedMs)
    } else if (eventName === 'error') {
      throw new Error(String(payload.message ?? 'Streaming error'))
    }
  }

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let sep = buffer.indexOf('\n\n')
    while (sep !== -1) {
      const block = buffer.slice(0, sep).trim()
      buffer = buffer.slice(sep + 2)
      if (block) dispatchEvent(block)
      sep = buffer.indexOf('\n\n')
    }
  }
  if (buffer.trim()) {
    dispatchEvent(buffer.trim())
  }

  if (!state.result) {
    throw new Error('Stream ended without data')
  }
  if (!state.doneCalled) {
    const fallbackAns = (state.answer || state.result.answer || '').trim()
    handlers.onDone?.(fallbackAns, state.elapsedMs)
  }
  return { ...state.result, answer: state.answer || state.result.answer, elapsed_ms: state.elapsedMs, streaming: false }
}

export async function fetchExamples(): Promise<string[]> {
  try {
    const r = await fetch('/api/examples')
    const j = await r.json()
    return j.examples as string[]
  } catch {
    return [
      'What is the tomato price in Chennai?',
      'Which market has the cheapest onion price?',
      'Compare potato prices in Tamil Nadu and Kerala.',
      'How have onion prices moved over the last two weeks?',
    ]
  }
}

export interface Meta {
  total_records: number
  latest_date: string
  date_range: [string, string] | null
  days: number
  commodities: string[]
  states: string[]
}

export interface Status {
  records: number
  latest_date: string
  llm_available: boolean
  llm_provider: string | null
  llm_model: string | null
  stt_available?: boolean
  stt_model?: string | null
  data_sync_available: boolean
  voice: string
}

export interface CommoditySnapshot {
  commodity: string
  avg_modal: number
  min_modal: number
  max_modal: number
  markets: number
  lowest_market: string
  lowest_state: string
  delta: number
  pct: number
  tone: 'up' | 'down' | 'flat'
}

export interface MarketSnapshot {
  latest_date: string | null
  latest_date_label: string
  days: number
  commodities: CommoditySnapshot[]
}

export async function fetchMeta(): Promise<Meta | null> {
  try {
    const r = await fetch('/api/meta')
    return await r.json()
  } catch {
    return null
  }
}

export async function fetchStatus(): Promise<Status | null> {
  try {
    const r = await fetch('/api/status')
    return await r.json()
  } catch {
    return null
  }
}

export async function fetchSnapshot(): Promise<MarketSnapshot | null> {
  try {
    const r = await fetch('/api/snapshot')
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  }
}

export async function transcribeAudio(blob: Blob): Promise<string> {
  const mime = (blob.type || 'audio/webm').split(';')[0]
  const ext = mime.includes('wav') ? 'wav' : mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'mp4' : 'webm'
  const res = await fetch('/api/transcribe', {
    method: 'POST',
    headers: {
      'Content-Type': mime,
      'X-Audio-Filename': `speech.${ext}`,
    },
    body: blob,
  })
  if (!res.ok) throw new Error(`STT ${res.status}`)
  const data = (await res.json()) as { text?: string }
  return (data.text ?? '').trim()
}
