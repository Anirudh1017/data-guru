"""Streaming SSE & response enrichment tests for DATA GURU backend."""
import io
import json
import sys

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

from fastapi.testclient import TestClient
import llm
import main
import settings
from queries import _humanize_column

client = TestClient(main.app)
failures: list[str] = []


def check(name: str, condition: bool, detail=""):
    print(f"{'PASS' if condition else 'FAIL'}  {name}" + (f"  -> {detail}" if not condition else ""))
    if not condition:
        failures.append(name)


def parse_sse(text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    cur_event = "message"
    cur_data: list[str] = []
    for line in text.splitlines():
        if line.startswith("event:"):
            cur_event = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            cur_data.append(line.split(":", 1)[1].strip())
        elif line == "" and cur_data:
            events.append((cur_event, json.loads("\n".join(cur_data))))
            cur_event = "message"
            cur_data = []
    if cur_data:
        events.append((cur_event, json.loads("\n".join(cur_data))))
    return events


print("\n== Column humanization ==")
check("modal_price humanized", _humanize_column("modal_price") == "Modal Price (₹/quintal)")
check("avg_modal humanized", _humanize_column("avg_modal") == "Avg Modal Price (₹/quintal)")
check("arrival_date humanized", _humanize_column("arrival_date") == "Date")
check("already formatted preserved", _humanize_column("Modal (₹)") == "Modal (₹)")

print("\n== SSE streaming (rules path) ==")
real_avail = llm.available
llm.available = lambda: False
try:
    resp = client.post("/api/ask/stream", json={"question": "How have onion prices moved over the last two weeks?"})
    check("stream status 200", resp.status_code == 200, resp.status_code)
    check("stream content-type event-stream", "text/event-stream" in resp.headers.get("content-type", ""), resp.headers.get("content-type"))
    events = parse_sse(resp.text)
    names = [e[0] for e in events]
    check("rules emits status -> data -> done", "status" in names and "data" in names and names[-1] == "done", names)
    data_ev = next(p for e, p in events if e == "data")
    done_ev = next(p for e, p in events if e == "done")
    check("rules trend includes 3 highlights", len(data_ev.get("highlights", [])) == 3, data_ev.get("highlights"))
    check("rules includes formatted source_date_label", data_ev.get("source_date_label") == "4 Nov 2026", data_ev.get("source_date_label"))
    check("rules done answer non-empty", len(done_ev.get("answer", "")) > 10, done_ev)
finally:
    llm.available = real_avail

print("\n== SSE streaming (mocked LLM token stream) ==")
real_avail, real_gen, real_stream = llm.available, llm.generate_sql, llm.stream_phrase_answer
try:
    llm.available = lambda: True
    llm.generate_sql = lambda q, h=None: {
        "sql": "SELECT market, district, state, modal_price FROM mandi_prices "
               "WHERE LOWER(commodity)='onion' AND arrival_date='2026-11-04' "
               "ORDER BY modal_price ASC LIMIT 5",
        "rationale": "top 5 lowest onion markets",
    }
    llm.stream_phrase_answer = lambda q, cols, rows, fb: iter(["The lowest ", "onion price ", "is ₹1,500/quintal."])

    resp = client.post("/api/ask/stream", json={"question": "Which market has the cheapest onion price?"})
    events = parse_sse(resp.text)
    names = [e[0] for e in events]
    deltas = [p["text"] for e, p in events if e == "delta"]
    data_ev = next(p for e, p in events if e == "data")
    done_ev = next(p for e, p in events if e == "done")

    check("mocked stream emits data before deltas", names.index("data") < names.index("delta"), names)
    check("mocked stream emits 3 delta chunks", len(deltas) == 3, deltas)
    check("mocked stream concatenates done answer", done_ev["answer"] == "The lowest onion price is ₹1,500/quintal.", done_ev)
    check("llm columns are humanized", "Modal Price (₹/quintal)" in data_ev["columns"], data_ev["columns"])
    check("llm highlights computed", len(data_ev.get("highlights", [])) == 3, data_ev.get("highlights"))

    # Single-row without min/max prunes 1-bar chart
    llm.generate_sql = lambda q, h=None: {
        "sql": "SELECT market, district, state, modal_price FROM mandi_prices "
               "WHERE LOWER(commodity)='tomato' AND LOWER(state)='maharashtra' "
               "AND arrival_date='2026-11-04' ORDER BY modal_price ASC LIMIT 1",
        "rationale": "lowest tomato in maharashtra",
    }
    resp_one = client.post("/api/ask/stream", json={"question": "Lowest tomato in Maharashtra"})
    ev_one = parse_sse(resp_one.text)
    d_one = next(p for e, p in ev_one if e == "data")
    check("single-point bar pruned unless >=2 points", d_one["chart_type"] is None or len(d_one["chart"]) >= 2, d_one.get("chart"))
finally:
    llm.available, llm.generate_sql, llm.stream_phrase_answer = real_avail, real_gen, real_stream

if settings.llm_available():
    print(f"\n== Live Groq SSE streaming ({settings.LLM_MODEL}) ==")
    resp_live = client.post("/api/ask/stream", json={"question": "Which market has the cheapest onion price?"})
    ev_live = parse_sse(resp_live.text)
    deltas_live = [p["text"] for e, p in ev_live if e == "delta"]
    data_live = next((p for e, p in ev_live if e == "data"), {})
    done_live = next((p for e, p in ev_live if e == "done"), {})
    check("live stream emitted data + deltas + done", bool(data_live.get("rows")) and len(deltas_live) >= 1 and len(done_live.get("answer", "")) > 10, {"deltas": len(deltas_live), "done": done_live})

print("\n" + ("ALL STREAMING CHECKS PASS" if not failures else f"{len(failures)} FAILURES: {failures}"))
sys.exit(1 if failures else 0)
