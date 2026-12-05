/**
 * runner.js — Orchestrator.
 *
 * Pipeline: Planner → Researchers → Synthesizer → Critic → (one revision
 * pass) → final brief.
 *
 * Every agent action writes a timestamped step to the live trace log
 * (callback supplied by the UI). Errors are caught per-stage: a stage
 * failure is logged and the run degrades gracefully instead of dying.
 *
 * BYOK: when `byok` is set ({ baseUrl, apiKey, model }), an OpenAI-
 * compatible chat-completions client is built. The key is only ever sent
 * to the endpoint the user typed. Without BYOK the pipeline is fully
 * deterministic and keyless.
 */

import { plan } from "./planner.js";
import { researchAll, researchQuestion } from "./researcher.js";
import { synthesize, polishBrief } from "./synthesizer.js";
import { critique, applyRevision } from "./critic.js";

const DEFAULT_MODEL = "gpt-4o-mini";

/** Build a minimal OpenAI-compatible chat client from user BYOK settings. */
export function makeLlmClient(byok) {
  if (!byok || !byok.baseUrl || !byok.apiKey) return null;
  const base = String(byok.baseUrl).replace(/\/+$/, "");
  const model = (byok.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  return async function llm(prompt) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${byok.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.2,
        }),
      });
      if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim()) throw new Error("LLM empty response");
      // Strip code fences if the model wrapped the JSON.
      return text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Run the full pipeline for a topic.
 *
 * @param {string} topic
 * @param {object} opts
 * @param {function} opts.onTrace  (step) => void — receives { time, agent, message, level }
 * @param {object|null} opts.byok  optional BYOK settings
 * @param {AbortSignal} [opts.signal] optional cancellation
 * @returns {Promise<{ brief, trace, stats }>}
 */
export async function runResearch(topic, { onTrace = () => {}, byok = null, signal = null } = {}) {
  const started = Date.now();
  const trace = [];
  const log = (agent, message, level = "info") => {
    const step = {
      time: new Date().toISOString(),
      elapsedMs: Date.now() - started,
      agent,
      message,
      level,
    };
    trace.push(step);
    onTrace(step);
  };
  const checkCancelled = () => {
    if (signal && signal.aborted) throw new Error("Run cancelled by user.");
  };

  log("orchestrator", `Starting research run for topic: "${topic}"`);
  const llm = makeLlmClient(byok);
  if (llm) log("orchestrator", "BYOK configured — LLM polish enabled (optional passes only).");
  else log("orchestrator", "No BYOK key — running fully deterministic, keyless mode.");

  // ── Stage 1: Planner ──────────────────────────────────────────────
  log("planner", "Decomposing topic into research questions…");
  const { questions, method } = await plan(topic, llm);
  log("planner", `Plan ready (${method}): ${questions.length} questions.`);
  questions.forEach((q, i) => log("planner", `  Q${i + 1}. ${q}`));
  checkCancelled();

  // ── Stage 2: Researchers (parallel) ──────────────────────────────
  log("researcher", `Spawning ${questions.length} researcher agents (Wikipedia + OpenAlex + Hacker News)…`);
  const { perQuestion, allItems, totalFailures } = await researchAll(questions);
  for (const r of perQuestion) {
    const counts = Object.entries(r.sources).map(([k, v]) => `${k}:${v}`).join(", ");
    log("researcher", `Q "${r.question.slice(0, 60)}…" → ${r.items.length} items (${counts}) in ${r.ms}ms.`);
    for (const f of r.failures) {
      log("researcher", `Source failed for one question: ${f.tool} — ${f.error}`, "warn");
    }
  }
  if (totalFailures.length > 0) {
    log("orchestrator", `${totalFailures.length} tool call(s) failed; continuing with the evidence that succeeded.`, "warn");
  }
  log("researcher", `Evidence pool: ${allItems.length} unique items.`);
  checkCancelled();

  // ── Stage 3: Synthesizer ──────────────────────────────────────────
  log("synthesizer", "Building brief from retrieved evidence only (extractive)…");
  let brief = synthesize(topic, perQuestion, allItems);
  log("synthesizer", `Draft brief: ${brief.keyFacts.length} key facts, confidence ${brief.confidence}/100.`);
  if (llm) {
    log("synthesizer", "Requesting LLM polish (evidence-only prompt)…");
    try {
      const polished = await polishBrief(brief, allItems, llm);
      if (polished) {
        brief = polished;
        log("synthesizer", "LLM polish applied — will be re-verified by the Critic.");
      } else {
        log("synthesizer", "LLM polish unavailable or invalid — keeping extractive draft.", "warn");
      }
    } catch (err) {
      log("synthesizer", `LLM polish failed (${err.message}) — keeping extractive draft.`, "warn");
    }
  }
  checkCancelled();

  // ── Stage 4: Critic ───────────────────────────────────────────────
  log("critic", "Verifying every key fact has a source and is supported by it…");
  let verdict = critique(brief, allItems);
  log(
    "critic",
    `Coverage ${verdict.coverage.toFixed(2)} — ${verdict.kept.length}/${brief.keyFacts.length} facts verified.` +
      (verdict.flagged.length ? ` ${verdict.flagged.length} flagged.` : " All facts pass.")
  );
  for (const f of verdict.flagged) {
    log("critic", `Flagged fact #${f.index + 1}: ${f.reasons.join("; ")}`, "warn");
  }

  // ── Stage 5: ONE revision pass ────────────────────────────────────
  if (!verdict.passed && brief.keyFacts.length > 0) {
    log("critic", "Triggering ONE revision pass: re-querying for flagged claims, then dropping what cannot be supported.");
    // Re-query once per flagged question area with a narrower query.
    const flaggedQuestions = [...new Set(verdict.flagged.map((f) => f.fact.text))];
    const retryTopic = `${topic} ${flaggedQuestions[0].split(" ").slice(0, 4).join(" ")}`;
    try {
      const extra = await researchQuestion(retryTopic);
      if (extra.items.length > 0) {
        log("critic", `Revision re-query found ${extra.items.length} more items.`);
        allItems.push(...extra.items);
      }
    } catch (err) {
      log("critic", `Revision re-query failed (${err.message}) — proceeding to drop flagged claims.`, "warn");
    }
    // Re-audit against the enlarged pool, then drop what still fails.
    verdict = critique(brief, allItems);
    brief = applyRevision(brief, verdict);
    log(
      "critic",
      `After revision: ${brief.keyFacts.length} facts kept, coverage ${verdict.coverage.toFixed(2)}.`
    );
  }
  checkCancelled();

  const stats = {
    topic,
    questions: questions.length,
    evidenceItems: allItems.length,
    factsKept: brief.keyFacts.length,
    factsDropped: verdict.flagged.length,
    coverage: verdict.coverage,
    confidence: brief.confidence,
    toolFailures: totalFailures.length,
    method: brief.method,
    durationMs: Date.now() - started,
  };
  log("orchestrator", `Run complete in ${stats.durationMs}ms — ${stats.factsKept} sourced facts, confidence ${brief.confidence}/100.`);
  return { brief, trace, stats };
}
