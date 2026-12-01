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

print("\n== Prompt quality & text sanitization ==")
dirty = "Onion prices slipped\u202fby **₹11** (\u20110.4%) on\u00a04\u202fNov\u202f2026."
cleaned = llm.clean_answer_text(dirty)
check("clean_answer_text strips nbsp/narrow-space/non-breaking-hyphen/markdown", cleaned == "Onion prices slipped by ₹11 (-0.4%) on 4 Nov 2026.", repr(cleaned))

msgs = llm._phrase_messages(
    "How have onion prices moved?",
    ["Date", "Avg Modal Price (₹/quintal)"],
    [["2026-10-15", 2929], ["2026-11-04", 2918]],
    highlights=[
        {"label": "Latest rate", "value": "₹2,918/qtl", "detail": "4 Nov 2026"},
        {"label": "21-day shift", "value": "-₹11 (-0.4%)", "detail": "Prices eased"},
    ],
    source_date="2026-11-04",
)
user_prompt = msgs[1]["content"]
check("phrase prompt formats ISO dates to readable dates", "15 Oct 2026" in user_prompt and "4 Nov 2026" in user_prompt and "2026-10-15" not in user_prompt, user_prompt)
check("phrase prompt embeds verified highlight facts", "21-day shift: -₹11 (-0.4%) (Prices eased)" in user_prompt, user_prompt)

print("\n== SQL cache hit & invalidation ==")
llm.clear_cache()
real_chat = llm._chat
calls = {"n": 0}
try:
    def fake_chat(messages, temperature=0.0, max_tokens=500, **kw):
        calls["n"] += 1
        return '{"sql": "SELECT market, state, modal_price FROM mandi_prices WHERE LOWER(commodity)=\'tomato\' LIMIT 5", "rationale": "cached test"}'

    llm._chat = fake_chat
    first_sql = llm.generate_sql("Cheapest tomato test")
    second_sql = llm.generate_sql("  cheapest   tomato TEST  ")
    check("first SQL call misses cache", first_sql["cached"] is False and calls["n"] == 1, (first_sql, calls["n"]))
    check("repeat normalized SQL call hits cache", second_sql["cached"] is True and calls["n"] == 1, (second_sql, calls["n"]))
    llm.clear_cache()
    third_sql = llm.generate_sql("Cheapest tomato test")
    check("clear_cache forces fresh SQL generation", third_sql["cached"] is False and calls["n"] == 2, (third_sql, calls["n"]))
finally:
    llm._chat = real_chat
    llm.clear_cache()

print("\n== Market snapshot endpoint ==")
snap_resp = client.get("/api/snapshot")
snap = snap_resp.json()
check("snapshot status 200", snap_resp.status_code == 200, snap_resp.status_code)
check("snapshot lists all 6 commodities with live averages", len(snap.get("commodities", [])) == 6 and all(c["avg_modal"] > 0 and c["lowest_market"] for c in snap["commodities"]), snap)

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
    llm.clear_cache()
    resp_live = client.post("/api/ask/stream", json={"question": "Which market has the cheapest onion price?"})
    ev_live = parse_sse(resp_live.text)
    deltas_live = [p["text"] for e, p in ev_live if e == "delta"]
    data_live = next((p for e, p in ev_live if e == "data"), {})
    done_live = next((p for e, p in ev_live if e == "done"), {})
    ans_live = done_live.get("answer", "")
    check("live stream emitted data + deltas + done", bool(data_live.get("rows")) and len(deltas_live) >= 1 and len(ans_live) > 10, {"deltas": len(deltas_live), "done": done_live})
    check("live answer free of weird unicode & ISO dates", "\u202f" not in ans_live and "\u2011" not in ans_live and "2026-" not in ans_live and "**" not in ans_live, repr(ans_live))

    # Second call should hit SQL cache and deliver data much faster
    resp_cached = client.post("/api/ask/stream", json={"question": "Which market has the cheapest onion price?"})
    ev_cached = parse_sse(resp_cached.text)
    data_cached = next((p for e, p in ev_cached if e == "data"), {})
    check("repeat stream hits SQL cache", data_cached.get("cached") is True and data_cached.get("data_ms", 9999) < 200, data_cached.get("data_ms"))

    # Trend query should align with highlights and avoid raw ISO dates
    resp_trend = client.post("/api/ask/stream", json={"question": "How have onion prices moved over the last two weeks?"})
    ev_trend = parse_sse(resp_trend.text)
    done_trend = next((p for e, p in ev_trend if e == "done"), {})
    ans_trend = done_trend.get("answer", "")
    check("live trend prose clean & human-dated", len(ans_trend) > 15 and "2026-" not in ans_trend and "\u202f" not in ans_trend and "\u2011" not in ans_trend, repr(ans_trend))
    print(f"   sample live cheapest ({data_live.get('data_ms')}ms data, {done_live.get('elapsed_ms')}ms total; cached data {data_cached.get('data_ms')}ms): {ans_live}")
    print(f"   sample live trend ({done_trend.get('elapsed_ms')}ms total): {ans_trend}")

print("\n" + ("ALL STREAMING CHECKS PASS" if not failures else f"{len(failures)} FAILURES: {failures}"))
sys.exit(1 if failures else 0)
