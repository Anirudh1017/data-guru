"""LLM layer: natural language -> safe SQL -> natural language answer (sync + async SSE streaming).

Works with any OpenAI-compatible endpoint (OpenAI, Groq, Together, OpenRouter, Ollama,
Gemini's compat endpoint). Every function degrades cleanly to the rule-based path when no
provider is configured or a call fails.
"""
import asyncio
from collections import OrderedDict
from datetime import date
import json
import re
import time
from typing import AsyncIterator, Iterable, Iterator

import httpx

import settings

_HTTP_CLIENT: httpx.Client | None = None
_ASYNC_CLIENT: httpx.AsyncClient | None = None
_ASYNC_CLIENT_LOOP_ID: int | None = None

_SQL_CACHE_MAX = 128
_SQL_CACHE_TTL = 600.0  # 10 minutes
_SQL_CACHE: OrderedDict[tuple, tuple[float, dict]] = OrderedDict()

_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_REASONING_MODEL_TOKENS = ("gpt-oss", "o1", "o3", "o4", "deepseek-r1", "qwen3")
_TRANSIENT_STATUS_CODES = {429, 500, 502, 503, 504}


def clear_cache() -> None:
    """Clear cached LLM SQL translations (useful in tests or after DB reload)."""
    _SQL_CACHE.clear()


def _get_client() -> httpx.Client:
    """Reuse pooled HTTPS connections to avoid repeated TLS handshakes."""
    global _HTTP_CLIENT
    if _HTTP_CLIENT is None or _HTTP_CLIENT.is_closed:
        _HTTP_CLIENT = httpx.Client(
            timeout=httpx.Timeout(settings.LLM_TIMEOUT, connect=10.0),
            limits=httpx.Limits(max_keepalive_connections=8, max_connections=20),
        )
    return _HTTP_CLIENT


def _get_async_client() -> httpx.AsyncClient:
    """Reuse pooled async HTTPS connections per active event loop."""
    global _ASYNC_CLIENT, _ASYNC_CLIENT_LOOP_ID
    try:
        loop_id = id(asyncio.get_running_loop())
    except RuntimeError:
        loop_id = None
    if _ASYNC_CLIENT is None or _ASYNC_CLIENT.is_closed or _ASYNC_CLIENT_LOOP_ID != loop_id:
        _ASYNC_CLIENT = httpx.AsyncClient(
            timeout=httpx.Timeout(settings.LLM_TIMEOUT, connect=10.0),
            limits=httpx.Limits(max_keepalive_connections=10, max_connections=24),
        )
        _ASYNC_CLIENT_LOOP_ID = loop_id
    return _ASYNC_CLIENT


def _supports_reasoning_effort() -> bool:
    model = (settings.LLM_MODEL or "").lower()
    return any(tok in model for tok in _REASONING_MODEL_TOKENS)


def _fmt_iso_date(value: object) -> object:
    """Convert ISO YYYY-MM-DD strings into human dates like '4 Nov 2026' for LLM prompts."""
    if not isinstance(value, str) or not _ISO_DATE_RE.match(value):
        return value
    try:
        d = date.fromisoformat(value)
        return f"{d.day} {d.strftime('%b %Y')}"
    except ValueError:
        return value


def clean_text_chunk(text: str) -> str:
    """Normalize awkward Unicode spaces/hyphens and strip stray markdown in streamed chunks."""
    if not text:
        return ""
    cleaned = (
        text.replace("\u202f", " ")
        .replace("\u00a0", " ")
        .replace("\u2009", " ")
        .replace("\u2011", "-")
        .replace("**", "")
        .replace("__", "")
        .replace("`", "")
    )
    return cleaned


def clean_answer_text(text: str) -> str:
    """Final cleanup for full plain-English answers."""
    cleaned = clean_text_chunk(text)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r"\n+", " ", cleaned)
    return cleaned.strip()


SCHEMA = """
Table: mandi_prices (one row = one commodity at one market on one day)
  state        TEXT    Title Case state name
  district     TEXT    Title Case district/city name
  market       TEXT    Title Case mandi/market name
  commodity    TEXT    Title Case crop name
  variety      TEXT    Crop variety (e.g. Desi, Hybrid)
  arrival_date TEXT    ISO 'YYYY-MM-DD'
  min_price    INTEGER rupees per quintal
  max_price    INTEGER rupees per quintal
  modal_price  INTEGER rupees per quintal (representative wholesale rate)
""".strip()

RULES = """
Rules:
- Output ONE SQLite SELECT over mandi_prices only. Never mutate data. Include LIMIT <= 200.
- Use modal_price for "price" unless min/max is explicitly requested. Use LOWER() for text comparisons.
- Latest price, bare commodity name (e.g. "Tomato"), or cheapest/lowest/top N (not a trend): filter `arrival_date = (SELECT MAX(arrival_date) FROM mandi_prices)`.
- Cheapest/lowest/top N or bare commodity name: `SELECT market, district, state, modal_price ... ORDER BY modal_price ASC LIMIT 5` (or N if specified).
- Specific city/district/market lookup (e.g. "tomato price in Chennai"): match `(LOWER(district) = '...' OR LOWER(market) = '...')` and `SELECT market, district, state, variety, min_price, modal_price, max_price ... ORDER BY modal_price ASC LIMIT 12`.
- State comparison: `SELECT state, CAST(ROUND(AVG(modal_price)) AS INTEGER) AS avg_modal, COUNT(DISTINCT market) AS markets ... GROUP BY state ORDER BY avg_modal ASC LIMIT 50`.
- Trends over time ("last two weeks", "over time", "how have prices moved", "history"): NEVER filter arrival_date in WHERE; query all available dates with `SELECT arrival_date, CAST(ROUND(AVG(modal_price)) AS INTEGER) AS avg_modal ... GROUP BY arrival_date ORDER BY arrival_date ASC LIMIT 60`.
- Out-of-scope / untracked items (e.g. "Cloth", "Gold"): still filter `WHERE LOWER(commodity) = '<item>'` so 0 rows return cleanly. Never return unfiltered rows.
- Wholesale mandi prices are ALWAYS in rupees per quintal (₹/quintal); never divide for kg/grams.
""".strip()

FEW_SHOT = [
    (
        "What is the tomato price in Chennai?",
        "SELECT market, district, state, variety, min_price, modal_price, max_price FROM mandi_prices "
        "WHERE LOWER(commodity)='tomato' AND (LOWER(district)='chennai' OR LOWER(market)='chennai') "
        "AND arrival_date=(SELECT MAX(arrival_date) FROM mandi_prices) ORDER BY modal_price ASC LIMIT 12",
    ),
    (
        "Which market has the cheapest tomato price in Tamil Nadu?",
        "SELECT market, district, state, modal_price FROM mandi_prices "
        "WHERE LOWER(commodity)='tomato' AND LOWER(state)='tamil nadu' "
        "AND arrival_date=(SELECT MAX(arrival_date) FROM mandi_prices) ORDER BY modal_price ASC LIMIT 5",
    ),
    (
        "Compare potato prices in Tamil Nadu and Kerala",
        "SELECT state, CAST(ROUND(AVG(modal_price)) AS INTEGER) AS avg_modal, "
        "COUNT(DISTINCT market) AS markets FROM mandi_prices "
        "WHERE LOWER(commodity)='potato' AND LOWER(state) IN ('tamil nadu','kerala') "
        "GROUP BY state ORDER BY avg_modal ASC LIMIT 50",
    ),
    (
        "How have onion prices moved over the last two weeks?",
        "SELECT arrival_date, CAST(ROUND(AVG(modal_price)) AS INTEGER) AS avg_modal "
        "FROM mandi_prices WHERE LOWER(commodity)='onion' "
        "GROUP BY arrival_date ORDER BY arrival_date ASC LIMIT 60",
    ),
]


def available() -> bool:
    return settings.llm_available()


def _auth_headers() -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if settings.LLM_API_KEY:
        headers["Authorization"] = f"Bearer {settings.LLM_API_KEY}"
    return headers


def _catalog_context() -> tuple[str, str]:
    """Return (catalog_prompt_block, latest_date_key) from cached DB metadata."""
    try:
        from queries import get_db_catalog

        cat = get_db_catalog()
        commodities = ", ".join(cat.get("commodities") or []) or "Tomato, Onion, Potato, Wheat, Rice, Banana"
        states = ", ".join(cat.get("states") or []) or "Tamil Nadu, Kerala, Karnataka, Maharashtra"
        dr = cat.get("date_range")
        date_info = f"{dr[0]} to {dr[1]} ({cat.get('days', 0)} days, latest {cat.get('latest_date')})" if dr else "latest available"
        block = (
            f"Live dataset scope:\n"
            f"- Commodities: {commodities}\n"
            f"- States: {states}\n"
            f"- Dates: {date_info}"
        )
        return block, str(cat.get("latest_date") or "")
    except Exception:
        return "", ""


def _build_payload(
    messages: list[dict],
    *,
    temperature: float,
    max_tokens: int,
    stream: bool = False,
    json_mode: bool = False,
    low_reasoning: bool = False,
) -> dict:
    payload: dict = {
        "model": settings.LLM_MODEL,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if stream:
        payload["stream"] = True
    if json_mode:
        payload["response_format"] = {"type": "json_object"}
    if low_reasoning and _supports_reasoning_effort():
        payload["reasoning_effort"] = "low"
    return payload


def _strip_optional_params(payload: dict) -> dict | None:
    """Drop provider-optional knobs if an OpenAI-compat endpoint returns 400."""
    trimmed = dict(payload)
    removed = False
    for key in ("reasoning_effort", "response_format"):
        if key in trimmed:
            trimmed.pop(key)
            removed = True
    return trimmed if removed else None


def _chat(
    messages: list[dict],
    temperature: float = 0.0,
    max_tokens: int = 500,
    *,
    json_mode: bool = False,
    low_reasoning: bool = False,
) -> str:
    payload = _build_payload(
        messages,
        temperature=temperature,
        max_tokens=max_tokens,
        json_mode=json_mode,
        low_reasoning=low_reasoning,
    )
    url = f"{settings.LLM_BASE_URL.rstrip('/')}/chat/completions"
    client = _get_client()

    for attempt in range(2):
        try:
            resp = client.post(url, headers=_auth_headers(), json=payload)
            if resp.status_code == 400:
                fallback_payload = _strip_optional_params(payload)
                if fallback_payload is not None:
                    payload = fallback_payload
                    resp = client.post(url, headers=_auth_headers(), json=payload)
            if resp.status_code in _TRANSIENT_STATUS_CODES and attempt == 0:
                time.sleep(0.25)
                continue
            resp.raise_for_status()
            data = resp.json()
            return str(data["choices"][0]["message"]["content"] or "")
        except (httpx.TimeoutException, httpx.ConnectError):
            if attempt == 0:
                time.sleep(0.25)
                continue
            raise
    raise RuntimeError("LLM request failed after retry")


async def _achat(
    messages: list[dict],
    temperature: float = 0.0,
    max_tokens: int = 500,
    *,
    json_mode: bool = False,
    low_reasoning: bool = False,
) -> str:
    payload = _build_payload(
        messages,
        temperature=temperature,
        max_tokens=max_tokens,
        json_mode=json_mode,
        low_reasoning=low_reasoning,
    )
    url = f"{settings.LLM_BASE_URL.rstrip('/')}/chat/completions"
    client = _get_async_client()

    for attempt in range(2):
        try:
            resp = await client.post(url, headers=_auth_headers(), json=payload)
            if resp.status_code == 400:
                fallback_payload = _strip_optional_params(payload)
                if fallback_payload is not None:
                    payload = fallback_payload
                    resp = await client.post(url, headers=_auth_headers(), json=payload)
            if resp.status_code in _TRANSIENT_STATUS_CODES and attempt == 0:
                await asyncio.sleep(0.25)
                continue
            resp.raise_for_status()
            data = resp.json()
            return str(data["choices"][0]["message"]["content"] or "")
        except (httpx.TimeoutException, httpx.ConnectError):
            if attempt == 0:
                await asyncio.sleep(0.25)
                continue
            raise
    raise RuntimeError("LLM request failed after retry")


def _parse_sse_delta(raw_line: str) -> str | None:
    if not raw_line:
        return None
    line = raw_line.strip()
    if not line.startswith("data:"):
        return None
    data_str = line[5:].strip()
    if not data_str or data_str == "[DONE]":
        return "__DONE__"
    try:
        chunk = json.loads(data_str)
    except json.JSONDecodeError:
        return None
    choices = chunk.get("choices") or []
    if not choices:
        return None
    delta = choices[0].get("delta") or {}
    content = delta.get("content")
    return str(content) if content else None


def _chat_stream(
    messages: list[dict],
    temperature: float = 0.15,
    max_tokens: int = 240,
    *,
    low_reasoning: bool = True,
) -> Iterator[str]:
    """Stream text deltas from an OpenAI-compatible /chat/completions SSE endpoint."""
    payload = _build_payload(
        messages,
        temperature=temperature,
        max_tokens=max_tokens,
        stream=True,
        low_reasoning=low_reasoning,
    )
    url = f"{settings.LLM_BASE_URL.rstrip('/')}/chat/completions"
    client = _get_client()

    with client.stream("POST", url, headers=_auth_headers(), json=payload) as resp:
        if resp.status_code == 400:
            fallback_payload = _strip_optional_params(payload)
            if fallback_payload is not None:
                with client.stream("POST", url, headers=_auth_headers(), json=fallback_payload) as resp2:
                    resp2.raise_for_status()
                    for raw_line in resp2.iter_lines():
                        tok = _parse_sse_delta(raw_line)
                        if tok == "__DONE__":
                            break
                        if tok:
                            yield clean_text_chunk(tok)
                return
        resp.raise_for_status()
        for raw_line in resp.iter_lines():
            tok = _parse_sse_delta(raw_line)
            if tok == "__DONE__":
                break
            if tok:
                yield clean_text_chunk(tok)


async def _achat_stream(
    messages: list[dict],
    temperature: float = 0.15,
    max_tokens: int = 240,
    *,
    low_reasoning: bool = True,
) -> AsyncIterator[str]:
    """Async token-by-token SSE stream from an OpenAI-compatible endpoint."""
    payload = _build_payload(
        messages,
        temperature=temperature,
        max_tokens=max_tokens,
        stream=True,
        low_reasoning=low_reasoning,
    )
    url = f"{settings.LLM_BASE_URL.rstrip('/')}/chat/completions"
    client = _get_async_client()

    async with client.stream("POST", url, headers=_auth_headers(), json=payload) as resp:
        if resp.status_code == 400:
            fallback_payload = _strip_optional_params(payload)
            if fallback_payload is not None:
                async with client.stream("POST", url, headers=_auth_headers(), json=fallback_payload) as resp2:
                    resp2.raise_for_status()
                    async for raw_line in resp2.aiter_lines():
                        tok = _parse_sse_delta(raw_line)
                        if tok == "__DONE__":
                            break
                        if tok:
                            yield clean_text_chunk(tok)
                return
        resp.raise_for_status()
        async for raw_line in resp.aiter_lines():
            tok = _parse_sse_delta(raw_line)
            if tok == "__DONE__":
                break
            if tok:
                yield clean_text_chunk(tok)


def _extract_json(text: str) -> dict:
    """Models sometimes wrap JSON in prose or fences."""
    text = text.strip()
    fence = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
    if fence:
        text = fence.group(1).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start, end = text.find("{"), text.rfind("}")
        if start != -1 and end > start:
            return json.loads(text[start : end + 1])
        raise


def _history_key(history: Iterable[dict] | None) -> tuple[str, ...]:
    turns = list(history or [])[-4:]
    return tuple(
        re.sub(r"\s+", " ", str(t.get("question", "")).strip().lower())
        for t in turns
        if str(t.get("question", "")).strip()
    )


def _history_block(history: Iterable[dict] | None) -> str:
    turns = list(history or [])[-4:]
    if not turns:
        return ""
    lines = ["Recent conversation (resolve follow-ups like 'and in Kerala?' from this):"]
    for turn in turns:
        q = str(turn.get("question", "")).strip()
        if q:
            lines.append(f"- user asked: {q}")
    return "\n".join(lines) + "\n\n"


def _sql_cache_key(question: str, history: list[dict] | None, latest_date: str) -> tuple:
    norm_q = re.sub(r"\s+", " ", question.strip().lower())
    return (norm_q, _history_key(history), latest_date, settings.LLM_MODEL)


def _cache_get(key: tuple) -> dict | None:
    entry = _SQL_CACHE.get(key)
    if entry is None:
        return None
    ts, value = entry
    if time.monotonic() - ts > _SQL_CACHE_TTL:
        _SQL_CACHE.pop(key, None)
        return None
    _SQL_CACHE.move_to_end(key)
    return {**value, "cached": True}


def _cache_put(key: tuple, value: dict) -> None:
    _SQL_CACHE[key] = (time.monotonic(), dict(value))
    _SQL_CACHE.move_to_end(key)
    while len(_SQL_CACHE) > _SQL_CACHE_MAX:
        _SQL_CACHE.popitem(last=False)


def _sql_messages(question: str, history: list[dict] | None, catalog_block: str) -> list[dict]:
    examples = "\n".join(f"Q: {q}\nSQL: {s}" for q, s in FEW_SHOT)
    sys_parts = [
        "Translate Indian agricultural mandi price questions into one safe SQLite SELECT.",
        SCHEMA,
    ]
    if catalog_block:
        sys_parts.append(catalog_block)
    sys_parts.extend([
        RULES,
        f"Examples:\n{examples}",
        'Reply with valid JSON only: {"sql": "<one SELECT statement>", "rationale": "<concise 6-12 word reason>"}',
    ])
    return [
        {"role": "system", "content": "\n\n".join(sys_parts)},
        {"role": "user", "content": f"{_history_block(history)}Question: {question}"},
    ]


def _parse_sql_response(raw: str) -> dict:
    data = _extract_json(raw)
    sql = str(data.get("sql", "")).strip()
    if not sql:
        raise ValueError("Model returned no SQL")
    return {"sql": sql, "rationale": str(data.get("rationale", "")).strip(), "cached": False}


def generate_sql(question: str, history: list[dict] | None = None) -> dict:
    """Ask the model for one SELECT (with LRU+TTL caching). Raises on transport/parse failure."""
    catalog_block, latest_date = _catalog_context()
    key = _sql_cache_key(question, history, latest_date)
    cached = _cache_get(key)
    if cached is not None:
        return cached

    messages = _sql_messages(question, history, catalog_block)
    raw = _chat(messages, temperature=0.0, max_tokens=512, json_mode=True, low_reasoning=True)
    result = _parse_sql_response(raw)
    _cache_put(key, result)
    return result


async def agenerate_sql(question: str, history: list[dict] | None = None) -> dict:
    """Async version of generate_sql with shared LRU+TTL cache."""
    catalog_block, latest_date = _catalog_context()
    key = _sql_cache_key(question, history, latest_date)
    cached = _cache_get(key)
    if cached is not None:
        return cached

    messages = _sql_messages(question, history, catalog_block)
    raw = await _achat(messages, temperature=0.0, max_tokens=512, json_mode=True, low_reasoning=True)
    result = _parse_sql_response(raw)
    _cache_put(key, result)
    return result


def _compact_preview_rows(columns: list[str], rows: list[list]) -> list[list]:
    """Select an informative, token-compact row preview with human-readable dates."""
    if len(rows) <= 14:
        chosen = rows
    else:
        lowered = [c.lower() for c in columns]
        date_idx = next((i for i, c in enumerate(lowered) if "date" in c), None)
        val_idx = next(
            (i for i, c in enumerate(lowered) if any(k in c for k in ("avg", "modal", "price"))),
            None,
        )
        if date_idx is not None and val_idx is not None:
            # Keep start (3), lowest point, highest point, and end (3) in chronological order
            picks: set[int] = {0, 1, 2, len(rows) - 3, len(rows) - 2, len(rows) - 1}
            numeric_indices = [
                i for i, r in enumerate(rows)
                if len(r) > val_idx and isinstance(r[val_idx], (int, float))
            ]
            if numeric_indices:
                picks.add(min(numeric_indices, key=lambda i: float(rows[i][val_idx])))
                picks.add(max(numeric_indices, key=lambda i: float(rows[i][val_idx])))
            chosen = [rows[i] for i in sorted(i for i in picks if 0 <= i < len(rows))]
        else:
            chosen = rows[:8] + rows[-4:]

    return [[_fmt_iso_date(cell) for cell in row] for row in chosen]


def _highlights_summary_block(highlights: list[dict] | None, source_date: str | None) -> str:
    lines: list[str] = []
    if source_date:
        lines.append(f"Latest data date: {_fmt_iso_date(source_date)}")
    if highlights:
        parts = []
        for h in highlights:
            lbl = str(h.get("label", "")).strip()
            val = str(h.get("value", "")).strip()
            det = str(h.get("detail", "")).strip()
            if lbl and val:
                parts.append(f"{lbl}: {val}" + (f" ({det})" if det else ""))
        if parts:
            lines.append("Verified summary metrics (stay 100% consistent with these): " + " | ".join(parts))
    return ("\n".join(lines) + "\n") if lines else ""


def _phrase_messages(
    question: str,
    columns: list[str],
    rows: list[list],
    *,
    highlights: list[dict] | None = None,
    source_date: str | None = None,
) -> list[dict]:
    preview = [columns] + _compact_preview_rows(columns, rows)
    facts = _highlights_summary_block(highlights, source_date)
    is_trend = any("date" in c.lower() for c in columns) and len(rows) >= 2
    mode_rule = (
        "This is a price trend over time: explicitly state whether prices moved up, moved down, or stayed flat "
        "(using the exact phrase 'moved up', 'moved down', or 'moved flat') from the first date to the last date "
        "matching the verified summary metrics, and mention the peak or low if notable. "
        if is_trend
        else "Write natural conversational prose — do NOT copy 'Label: value' pairs verbatim, and do NOT mention multi-day trends since this is a point-in-time snapshot. "
    )
    return [
        {
            "role": "system",
            "content": (
                "You are DATA GURU, a sharp, helpful Indian wholesale mandi price assistant for farmers, traders, and buyers. "
                "Lead directly with the concrete answer in 1-2 short, natural sentences — no filler openings like 'Based on the data'. "
                "Use ONLY the numbers, markets, and dates provided; never invent facts or use technical terms like 'rows', 'SQL', or 'modal_price'. "
                "Always write human dates like '4 Nov 2026' (never ISO '2026-11-04') and Indian rupee grouping like '₹1,800/quintal'. "
                "Wholesale mandi prices are ALWAYS in rupees per quintal (₹/quintal) only — NEVER convert to per-kg or per-gram. "
                "If the user asked for kg or gms, state the ₹/quintal rate only and note that wholesale mandi prices are always displayed in quintals only (only retail stores provide kg or gms). "
                f"{mode_rule}"
                "Output plain text only with regular ASCII spaces and hyphens — no markdown, no asterisks, no bullet points."
            ),
        },
        {
            "role": "user",
            "content": (
                f"Question: {question}\n"
                f"{facts}"
                f"Data (header first, {len(rows)} total records):\n{json.dumps(preview, ensure_ascii=False)}"
            ),
        },
    ]


def phrase_answer_with_context(
    question: str,
    columns: list[str],
    rows: list[list],
    fallback: str,
    *,
    highlights: list[dict] | None = None,
    source_date: str | None = None,
) -> str:
    """Turn result rows + verified highlights into a crisp plain-English summary."""
    if not settings.LLM_SUMMARY or not rows:
        return fallback

    try:
        text = _chat(
            _phrase_messages(question, columns, rows, highlights=highlights, source_date=source_date),
            temperature=0.15,
            max_tokens=260,
            low_reasoning=True,
        )
        cleaned = clean_answer_text(text)
        return cleaned or fallback
    except Exception:
        return fallback


def phrase_answer(
    question: str,
    columns: list[str],
    rows: list[list],
    fallback: str,
) -> str:
    """Turn result rows into one plain-English sentence. Falls back on any failure."""
    return phrase_answer_with_context(question, columns, rows, fallback)


def stream_phrase_answer(
    question: str,
    columns: list[str],
    rows: list[list],
    fallback: str,
) -> Iterator[str]:
    """Stream plain-English summary chunks from the LLM. Falls back cleanly on error."""
    if not settings.LLM_SUMMARY or not rows:
        if fallback:
            yield fallback
        return

    emitted = False
    try:
        for chunk in _chat_stream(
            _phrase_messages(question, columns, rows),
            temperature=0.15,
            max_tokens=260,
            low_reasoning=True,
        ):
            if chunk:
                emitted = True
                yield chunk
    except Exception:
        if not emitted and fallback:
            yield fallback
        return

    if not emitted and fallback:
        yield fallback


async def astream_phrase_answer(
    question: str,
    columns: list[str],
    rows: list[list],
    fallback: str,
    *,
    highlights: list[dict] | None = None,
    source_date: str | None = None,
) -> AsyncIterator[str]:
    """Async token-by-token summary stream grounded in verified highlights."""
    if not settings.LLM_SUMMARY or not rows:
        if fallback:
            yield fallback
        return

    emitted = False
    try:
        async for chunk in _achat_stream(
            _phrase_messages(question, columns, rows, highlights=highlights, source_date=source_date),
            temperature=0.15,
            max_tokens=260,
            low_reasoning=True,
        ):
            if chunk:
                emitted = True
                yield chunk
    except Exception:
        if not emitted and fallback:
            yield fallback
        return

    if not emitted and fallback:
        yield fallback


# Sentinel references so main.py can detect test monkey-patches cleanly
_default_generate_sql = generate_sql
_default_phrase_answer = phrase_answer
_default_stream_phrase_answer = stream_phrase_answer


STT_PROMPT = (
    "Indian agricultural mandi prices: Tomato, Onion, Potato, Wheat, Rice, Banana, "
    "Tamil Nadu, Kerala, Karnataka, Maharashtra, Punjab, Delhi, Chennai, Koyambedu, "
    "Kochi, Madurai, Coimbatore, Salem, cheapest, compare, modal price."
)


def transcribe_audio(
    audio_bytes: bytes,
    filename: str = "speech.webm",
    content_type: str = "audio/webm",
) -> str:
    """Transcribe spoken audio via Groq / OpenAI Whisper-compatible /audio/transcriptions."""
    if not settings.stt_available():
        raise RuntimeError("Speech-to-text API key is not configured")
    if not audio_bytes:
        raise ValueError("Empty audio payload")

    url = f"{settings.STT_BASE_URL.rstrip('/')}/audio/transcriptions"
    headers = {"Authorization": f"Bearer {settings.STT_API_KEY}"}
    data = {
        "model": settings.STT_MODEL,
        "language": "en",
        "response_format": "json",
        "prompt": STT_PROMPT,
    }
    files = {"file": (filename or "speech.webm", audio_bytes, content_type or "audio/webm")}
    resp = _get_client().post(url, headers=headers, data=data, files=files)
    resp.raise_for_status()
    payload = resp.json()
    return str(payload.get("text", "")).strip()
