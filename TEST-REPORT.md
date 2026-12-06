# TEST-REPORT — Scout end-to-end runs

**Date:** 2026-12-05 (all times CST, Asia/Shanghai)
**Environment:** Node v24.22.1 on the build VM, `node test-harness.mjs` importing the
same `src/*.js` modules the browser app uses. **Zero API keys** — fully keyless mode.
**Method:** full pipeline (Planner → Researchers → Synthesizer → Critic) against the
live public APIs. Raw output saved at `/tmp/scout-test-output.txt` on the VM.

## Run 1 — "small modular nuclear reactors"

- **Duration:** 2.8 s (planner ~0 s, researchers ~2.8 s, synthesizer + critic <0.1 s)
- **Questions:** 5 (deterministic plan)
- **Evidence:** 37 unique items — Wikipedia 20, OpenAlex 25, Hacker News 0
  (HN returned 0 for this topic's keyword queries; logged, run continued normally)
- **Brief:** 8 key facts, all with source links; confidence **93/100**; Critic coverage
  **1.00** (8/8 verified, 0 dropped, no revision pass needed)
- **Tool failures:** 0

TL;DR produced: *"This paper reviews the smallness, modularity and reactor-design aspects
of emerging small modular reactors (SMRs)."*

Sample facts (all verbatim from retrieved evidence, each with its source link):

1. *"Small modular reactors (SMRs) are a class of advanced nuclear fission reactors
   characterized by their compact core size (typically <300 MWe) and passive safety
   systems."* — Technical Overview of Recent Developments in Small Modular Reactors
   in the United States (OpenAlex, doi:10.48550/arxiv.2504.02599)
2. *"Nuclear power has been declining in importance over the last quarter century,
   with its share of global electrical energy generation decreasing from 17.5 percent
   in 1996 to around 10 percent in 2019."* — Small Modular and Advanced Nuclear
   Reactors: A Reality Check (OpenAlex, doi:10.1109/access.2021.3064948)
3. *"Drawing on a newly constructed database of 75 SMR designs, we develop a
   probabilistic framework that estimates when existing and future designs are likely
   to reach First-of-a-Kind (FOAK) operation."* — First-of-a-Kind deployment prospects
   for small modular reactors (OpenAlex)

## Run 2 — "AI agents in customer support"

- **Duration:** 1.5 s
- **Questions:** 5 (deterministic plan)
- **Evidence:** 50 unique items — Wikipedia 21, OpenAlex 25, Hacker News 12
- **Brief:** 8 key facts, all with source links; confidence **100/100**; Critic coverage
  **1.00** (8/8 verified, 0 dropped, no revision pass needed)
- **Tool failures:** 0

TL;DR produced: *"The rapid adoption of artificial intelligence (AI) is shifting from tools
that assist human tasks toward self‐directed, agentic AI systems capable of planning and
executing complex goals with minimal oversight."*

Sample facts:

1. *"An Artificial Intelligence (AI) agent is a software entity that autonomously performs
   tasks or makes decisions based on pre-defined objectives and data inputs."* —
   AI Agents Under Threat: A Survey of Key Security Challenges and Future Pathways
   (OpenAlex, doi:10.1145/3716628)
2. *"Show HN: AI Customer Support Agent Demo with LangChain4j and Spring AI."* —
   Hacker News (github.com/marcushellberg/java-ai-playground)
3. *"Purpose Artificial intelligence (AI) agents have the potential to fundamentally
   change customer experience (CX) by addressing vulnerability."* — Addressing
   vulnerability in customer experience with AI-agents (OpenAlex)

## Issues found during testing (and fixes applied)

1. **Hacker News returned 0 hits for full-question queries** (Algolia needs short
   keyword queries). Fix: `researcher.js` now derives a short keyword query
   (`shortQuery()`) for HN while Wikipedia/OpenAlex keep the full question.
   Verified: HN went from 0 items to 12 in Run 2.
2. **Fragment sentences in briefs** (Wikipedia search snippets and OpenAlex abstracts
   are truncated mid-sentence). Fixes: `synthesizer.js` now only accepts complete
   sentences (capitalised start, terminal punctuation, no ellipsis); `tools.js` cuts
   OpenAlex abstracts at a sentence boundary. Before the fix the TL;DR was a fragment
   (*"which makes it ideal for either nuclear reactors or nuclear bombs."*); after the
   fix all TL;DRs and facts are complete sentences.
3. **HN discussion-stats boilerplate became "facts"** (*"Discussed on Hacker News
   (16 points, 4 comments)."*). Fix: the HN snippet is now just the story title as a
   sentence; stats are no longer embedded in the snippet.
4. **Known remaining imperfection (not fixed):** a few extracted facts carry
   search-snippet artefacts — e.g. Run 2 fact 3 begins mid-sentence (*"Designer, which
   is oriented towards…"*, a Wikipedia snippet fragment that passes the completeness
   filter) and some OpenAlex abstract facts start with a structured-abstract label
   (*"Purpose …"*). Every such fact is still verbatim from its cited source; a
   sentence-boundary filter cannot detect these without an LLM. Accepted as-is for
   the extractive mode.

## Failure-resilience checks (same session, Node)

| Check | Result |
|---|---|
| Critic vs fabricated brief (1 supported fact, 1 unsourced, 1 unsupported) | Kept 1, flagged 2 (`no source link`; `weak support (overlap 0.00 < 0.25)`), coverage 0.33, revision drops them — **pass** |
| Planner with empty topic | Throws `Planner: topic must not be empty.` — **pass** |
| Nonsense topic `zxqv wobble flibberty gibberish 12345` | 0 evidence items, 0 tool failures, brief with 0 facts, confidence 0, 5 open questions, run completes in 2.9 s (no crash) — **pass** |

## Static checks

- `node --check` passes on all 8 JS files (`src/*.js`, `test-harness.mjs`).
- `index.html` served via `python3 -m http.server`: `index.html` 200, `src/runner.js`
  200, `styles.css` 200.
- No third-party JS in the app: no `<script src>` to any CDN, no frameworks, no
  build step. Only network calls are the three public APIs above (+ optional
  user-configured BYOK endpoint).

## Line count

~1,700 lines total (app code ~1,420 incl. `index.html`/`styles.css`; README +
TEST-REPORT ~280). All source files are fresh code written Dec 5, 2026.

## Addendum — 2026-12-06: live-browser verification + fixes

**Live verification (headless Chromium / Playwright, deployed GitHub Pages site):**
full user flow exercised — page load, real run on "small modular nuclear
reactors", live trace streaming, brief render, Markdown export download.
Two live runs completed: **93/100** (30 evidence items, 8 facts kept /
1 dropped by Critic, 2.7 s) and, in a later degraded window, **80/100**
(17 items, 8 kept / 0 dropped). A second-topic run ("AI agents in customer
support") scored **93/100** during the walkthrough-video recording.

**Environment note:** from the build VM's shared egress IP, OpenAlex
returned HTTP 429 throughout Dec-6 testing. The pipeline logged each
failure in the trace and completed on the remaining sources — the
designed failure-isolation behaviour, and a test-network artefact rather
than an app defect.

**Fixes applied Dec 6 (commit `8d52e88`, deployed and re-verified live):**

1. **Status line bug** — `setRunning(false)` overwrote the "Done — …"
   outcome summary with "Idle" the instant a run finished. Fixed in
   `main.js` (the stop path no longer touches the status text).
2. **Wikipedia extracts** — the Wikipedia tool now fetches article-lead
   extracts (`prop=extracts`) instead of search snippets. Snippets
   yielded almost no complete sentences, so in a Wikipedia-only pool
   tangential hits ("Fusion power", "Energy transition") dominated
   fact selection. Briefs are now on-topic even with another source down.
3. **Topic relevance in the Synthesizer** — when at least 3 candidate
   sentences come from items whose title mentions the topic, the fact
   pool is restricted to those items; title relevance also adds a
   scoring bonus, and the TL;DR prefers topic-titled items. Snippet
   HTML entities are now decoded, and an inline SVG favicon was added.

**Walkthrough video:** recorded from the live site with a scripted
headless-browser flow (two real runs, no mocks) — `scout-walkthrough.mp4`,
2 min 08 s, 1280×720, burned-in English captions, silent audio track.
