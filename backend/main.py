import asyncio
import json
import time
from typing import AsyncIterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

import llm
import settings
from db import init_db
from parser import parse
from queries import (
    apply_unit_conversion,
    enrich_result,
    get_db_catalog,
    get_market_snapshot,
    run_generated_sql,
    run_query,
)
from sql_guard import UnsafeSQLError

app = FastAPI(title="DATA GURU", version="v2")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

init_db()


class Turn(BaseModel):
    question: str = ""
    parsed: dict | None = None


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    history: list[Turn] = Field(default_factory=list)


@app.get("/api/health")
@app.get("/health")
def health():
    return {"status": "ok", "version": "v2"}


@app.get("/v1/models")
def models():
    return {"data": [{"id": settings.LLM_MODEL or "gpt-oss-120b", "object": "model"}]}


@app.get("/api/status")
def status():
    cat = get_db_catalog()
    return {
        "records": cat["total_records"],
        "latest_date": cat["latest_date"],
        **settings.public_config(),
    }


@app.get("/api/examples")
def examples():
    return {"examples": [
        "What is the tomato price in Chennai?",
        "Which market has the cheapest onion price?",
        "Compare potato prices in Tamil Nadu and Kerala.",
        "How have onion prices moved over the last two weeks?",
    ]}


@app.get("/api/meta")
def meta():
    return get_db_catalog()


@app.get("/api/snapshot")
def snapshot():
    return get_market_snapshot()


def _should_use_llm(parsed: dict) -> bool:
    if not llm.available() or parsed.get("is_junk"):
        return False
    # For multi-commodity trend/compare queries without a specific named commodity,
    # or when retail kg/gms units are requested, use the deterministic rule engine
    # so multi-series pivoted charts and wholesale quintal-only pricing are guaranteed.
    if parsed.get("requested_unit") is not None:
        return False
    if not parsed.get("commodity") and not parsed.get("unknown_subject") and (parsed.get("has_trend") or parsed.get("has_compare")):
        return False
    return True


def _finalize_llm_sql_result(generated: dict, parsed: dict) -> dict | None:
    sql = str(generated.get("sql") or "").strip()
    if not sql:
        return None
    # Reject unfiltered table dumps when an unknown out-of-scope subject was parsed
    if (
        parsed.get("unknown_subject")
        and not parsed.get("commodity")
        and not parsed.get("states")
        and not parsed.get("districts")
        and not parsed.get("markets")
        and "where" not in sql.lower()
    ):
        return None
    result = run_generated_sql(sql, parsed=parsed)
    result["engine"] = "llm"
    result["rationale"] = generated.get("rationale", "")
    result["cached"] = bool(generated.get("cached", False))
    result["parsed"] = parsed
    return result


def _llm_query(req: AskRequest, history: list[dict], parsed: dict) -> dict | None:
    """Sync LLM SQL generation + guarded SQLite execution (before prose phrasing)."""
    if not _should_use_llm(parsed):
        return None
    try:
        generated = llm.generate_sql(req.question, history)
        return _finalize_llm_sql_result(generated, parsed)
    except (UnsafeSQLError, ValueError, KeyError):
        return None
    except Exception:
        return None


async def _allm_query(req: AskRequest, history: list[dict], parsed: dict) -> dict | None:
    """Async non-blocking LLM SQL generation + guarded SQLite execution."""
    if not _should_use_llm(parsed):
        return None
    try:
        if llm.generate_sql is llm._default_generate_sql:
            generated = await llm.agenerate_sql(req.question, history)
        else:
            generated = llm.generate_sql(req.question, history)
        return _finalize_llm_sql_result(generated, parsed)
    except (UnsafeSQLError, ValueError, KeyError):
        return None
    except Exception:
        return None


@app.post("/api/ask")
def ask(req: AskRequest):
    history = [t.model_dump() for t in req.history]
    parsed = parse(req.question, history)

    result = _llm_query(req, history, parsed)
    used_llm = result is not None

    if result is None:
        result = run_query(parsed)
        result["parsed"] = parsed
        result["engine"] = "rules"

    result = apply_unit_conversion(result, parsed)
    result = enrich_result(result)

    if used_llm and result["count"] and result["columns"]:
        if llm.phrase_answer is llm._default_phrase_answer:
            result["answer"] = llm.phrase_answer_with_context(
                req.question,
                result["columns"],
                result["rows"],
                result["answer"],
                highlights=result.get("highlights"),
                source_date=result.get("source_date_label") or result.get("source_date"),
            )
        else:
            result["answer"] = llm.phrase_answer(
                req.question, result["columns"], result["rows"], result["answer"]
            )

    result["question"] = req.question
    return result


def _sse(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


@app.post("/api/ask/stream")
async def ask_stream(req: AskRequest, request: Request):
    """Stream structured mandi data immediately, then stream the AI summary token-by-token."""
    history = [t.model_dump() for t in req.history]

    async def generate() -> AsyncIterator[str]:
        t0 = time.perf_counter()
        try:
            yield _sse("status", {"stage": "understanding", "message": "Understanding your question…"})
            parsed = parse(req.question, history)

            use_llm_summary = False
            result: dict | None = None
            if _should_use_llm(parsed):
                yield _sse("status", {"stage": "querying", "message": "Checking latest mandi rates…"})
                result = await _allm_query(req, history, parsed)
                if result is not None:
                    use_llm_summary = bool(result["count"] and result["columns"])

            if result is None:
                result = run_query(parsed)
                result["parsed"] = parsed
                result["engine"] = "rules"

            result = apply_unit_conversion(result, parsed)
            result = enrich_result(result)
            result["question"] = req.question
            result["data_ms"] = int((time.perf_counter() - t0) * 1000)

            fallback_answer = str(result.get("answer") or "")
            data_payload = {
                **result,
                "answer": "" if use_llm_summary else fallback_answer,
                "streaming": use_llm_summary,
            }
            yield _sse("data", data_payload)

            if use_llm_summary:
                parts: list[str] = []
                if llm.stream_phrase_answer is llm._default_stream_phrase_answer:
                    async for chunk in llm.astream_phrase_answer(
                        req.question,
                        result["columns"],
                        result["rows"],
                        fallback_answer,
                        highlights=result.get("highlights"),
                        source_date=result.get("source_date_label") or result.get("source_date"),
                    ):
                        if await request.is_disconnected():
                            return
                        parts.append(chunk)
                        yield _sse("delta", {"text": chunk})
                else:
                    for chunk in llm.stream_phrase_answer(
                        req.question, result["columns"], result["rows"], fallback_answer
                    ):
                        if await request.is_disconnected():
                            return
                        cleaned = llm.clean_text_chunk(chunk)
                        if cleaned:
                            parts.append(cleaned)
                            yield _sse("delta", {"text": cleaned})
                final_answer = llm.clean_answer_text("".join(parts)) or fallback_answer
                yield _sse("done", {
                    "answer": final_answer,
                    "elapsed_ms": int((time.perf_counter() - t0) * 1000),
                })
            else:
                yield _sse("done", {
                    "answer": fallback_answer,
                    "elapsed_ms": int((time.perf_counter() - t0) * 1000),
                })
        except asyncio.CancelledError:
            return
        except Exception as exc:
            yield _sse("error", {"message": f"Something went wrong while fetching mandi rates: {exc}"})

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/transcribe")
async def transcribe(request: Request):
    if not settings.stt_available():
        raise HTTPException(status_code=503, detail="Groq STT is not configured")
    audio_bytes = await request.body()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio body")
    content_type = (request.headers.get("content-type") or "audio/webm").split(";")[0].strip()
    filename = request.headers.get("x-audio-filename") or (
        "speech.wav" if "wav" in content_type else "speech.ogg" if "ogg" in content_type else "speech.mp4" if "mp4" in content_type else "speech.webm"
    )
    try:
        text = await asyncio.to_thread(
            llm.transcribe_audio, audio_bytes, filename=filename, content_type=content_type
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Transcription failed: {exc}") from exc
    return {"text": text, "model": settings.STT_MODEL}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000, reload=True)
