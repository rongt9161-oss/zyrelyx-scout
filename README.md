# Scout — Multi-Agent Research Brief Generator

Type a topic. Scout's pipeline of agents — **Planner → Researchers → Synthesizer → Critic** —
searches public sources, drafts a structured research brief from the retrieved evidence only,
and drops any claim the Critic cannot verify. It runs entirely in the browser: **no backend,
no account, no API key required.**

## What it does

1. **Planner** decomposes the topic into 3–5 research questions (deterministic; optional
   LLM polish if you bring your own key).
2. **Researchers** — one agent per question — query **Wikipedia**, **OpenAlex** (papers) and
   **Hacker News** in parallel. A per-source failure is logged in the trace and never kills
   the run (8 s timeout, 1 retry with backoff).
3. **Synthesizer** builds the brief extractively from retrieved evidence only: TL;DR, key
   facts each with ≥1 source link, open questions, and a confidence score.
4. **Critic** verifies every key fact has a source and is actually supported by it
   (word-overlap check), triggers **one revision pass** (re-query, then drop what still
   fails), and computes a coverage score (verified facts / total facts).

The live **agent-trace panel** logs every agent action with a timestamp as the run happens,
and the finished brief can be **exported as Markdown**.

## Architecture

```
index.html ── UI: topic input, sample topics, trace panel, brief panel, BYOK panel
styles.css ── dark UI (system fonts, no frameworks)
src/
  main.js        ── DOM wiring, trace rendering, Markdown export, BYOK storage
  runner.js      ── orchestrator: Planner → Researchers → Synthesizer → Critic → revision
  planner.js     ── deterministic question decomposition (+ optional LLM polish)
  researcher.js  ── one researcher per question; parallel tool calls; dedupe
  tools.js       ── tool registry: Wikipedia, OpenAlex, Hacker News (keyless, CORS)
  synthesizer.js ── extractive brief builder (+ optional LLM polish, evidence-only)
  critic.js      ── source + support verification, coverage score, revision
test-harness.mjs ── Node end-to-end test runner (not part of the shipped app)
```

Design choices worth noting:

- **Evidence-only by default.** The synthesizer is extractive; the LLM (if any) may only
  polish wording under a strict "use only the provided evidence, cite every claim" prompt,
  and the Critic re-verifies the polished text. Nothing is ever invented.
- **Failure is data, not a crash.** Every tool call resolves with `{ ok, items, error }`;
  the runner logs failures and continues with whatever evidence succeeded.
- **No build step, no frameworks, no third-party JS.** Vanilla ES modules + browser APIs
  (`fetch`, `AbortController`, `localStorage`). Open `index.html` and it runs.
- **BYOK is optional and local.** An OpenAI-compatible base URL + key may be saved in
  `localStorage` for the optional polish passes. The key is sent only to the endpoint the
  user types, and the demo works fully without it.

## How to run

**Option A — just open it:** double-click `index.html`, or open it from any browser.
(ES modules + `fetch` to the public APIs work from `file://` in modern browsers; if your
browser blocks module loading from `file://`, use Option B.)

**Option B — any static server:**

```bash
python3 -m http.server 8000   # then open http://localhost:8000
# or: npx serve .            # or: npx http-server .
```

Then type a topic (or click a sample) and press **Run research**. A run typically takes
2–4 seconds. **Export as Markdown** downloads the brief as `scout-brief-<topic>.md`.

### Optional BYOK

Click "Optional: bring your own key (BYOK)", enter an OpenAI-compatible base URL
(e.g. `https://api.openai.com/v1`), your API key, and a model name, then **Save locally**.
Scout uses it only for the optional planner/synthesizer polish passes. **Clear** removes
it from `localStorage`. Without BYOK everything still works — the deterministic pipeline
is the default.

## API credits

| Source | Use | Endpoint |
|---|---|---|
| Wikipedia | Encyclopedic background | `en.wikipedia.org/w/api.php` (search + article-lead extracts, `origin=*`) |
| OpenAlex | Papers & preprints | `api.openalex.org/works` |
| Hacker News | Practitioner discussion | `hn.algolia.com/api/v1/search` (Algolia HN API) |

All three are public, keyless, CORS-friendly APIs. No other network calls are made,
except to the user-configured BYOK endpoint when BYOK is enabled.

## Test report

See [TEST-REPORT.md](TEST-REPORT.md) — real end-to-end runs against the live APIs
(Dec 5, 2026): two sample topics, full traces, briefs, timings, and failure-resilience
checks (critic dropping unsupported facts, empty topic, nonsense topic).

## Disclosure (Zyrelyx Global AI Hackathon)

- Built **Dec 5–7, 2026** for the **Zyrelyx Global AI Hackathon** (Devpost, Dec 1–7 sprint
  window). **All application code, prompts, and agent logic were written fresh during
  the sprint window.** No code was copied from any earlier project.
- No third-party code beyond browser APIs: vanilla JavaScript, no frameworks, no
  libraries, no build step. The only external components are the three public APIs
  listed above (used as data sources, not code) and the optional user-configured
  BYOK endpoint.
- No pre-trained model is bundled; the optional BYOK polish pass calls a model the
  user configures themselves.
- Demo results in TEST-REPORT.md are real runs against the live APIs, not fabricated.
