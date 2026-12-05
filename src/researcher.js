/**
 * researcher.js — Researcher agents.
 *
 * One researcher per research question. Each researcher fires all
 * registered tools in parallel (Wikipedia + OpenAlex + Hacker News),
 * deduplicates evidence by URL, and tags every item with the question
 * it answers. Tool failures are recorded, never thrown.
 */

import { callTool } from "./tools.js";

/** Short keyword query for sources that need terse queries (Hacker News). */
export function shortQuery(question) {
  const stop = new Set([
    "what", "is", "are", "the", "a", "an", "and", "or", "of", "in", "on",
    "for", "to", "with", "how", "why", "should", "do", "does", "can",
    "its", "their", "main", "current", "state", "future", "outlook",
  ]);
  return String(question || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !stop.has(w))
    .slice(0, 5)
    .join(" ");
}

/** Deduplicate evidence items by URL (first occurrence wins). */
export function dedupeEvidence(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = (item.url || item.title || "").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Research a single question.
 * Returns {
 *   question, items: [...evidence], sources: { wikipedia: n, ... },
 *   failures: [{ tool, error }], ms
 * } — failures are data, the run continues regardless.
 */
export async function researchQuestion(question) {
  const started = Date.now();
  // Wikipedia and OpenAlex handle full questions well; Hacker News needs
  // a short keyword query (full sentences return zero hits on Algolia).
  const results = await Promise.all([
    callTool("wikipedia", question),
    callTool("openalex", question),
    callTool("hackernews", shortQuery(question)),
  ]);
  const failures = results.filter((r) => !r.ok);
  const items = [];
  const sources = {};
  for (const r of results) {
    sources[r.tool] = r.items.length;
    for (const item of r.items) {
      items.push({ ...item, question });
    }
  }
  return {
    question,
    items: dedupeEvidence(items),
    sources,
    failures: failures.map((f) => ({ tool: f.tool, error: f.error })),
    ms: Date.now() - started,
  };
}

/**
 * Research all questions in parallel (one researcher agent each).
 * Returns { perQuestion: [...], allItems, totalFailures }.
 */
export async function researchAll(questions) {
  const perQuestion = await Promise.all(questions.map((q) => researchQuestion(q)));
  const allItems = dedupeEvidence(perQuestion.flatMap((r) => r.items));
  const totalFailures = perQuestion.flatMap((r) =>
    r.failures.map((f) => ({ ...f, question: r.question }))
  );
  return { perQuestion, allItems, totalFailures };
}
