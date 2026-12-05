/**
 * critic.js — Critic agent.
 *
 * Verifies the brief before it ships:
 *  1. Every key fact must carry at least one source link.
 *  2. Every fact's wording must overlap with its cited evidence
 *     (word-overlap check) — a cheap, deterministic proxy for
 *     "this claim is actually supported by that source".
 *  3. Coverage score = sourced facts / total facts.
 *
 * If any fact fails, the critic triggers ONE revision pass: the runner
 * re-queries with a narrower query or drops the flagged claims.
 * The critic never invents replacements — it only removes or flags.
 */

const MIN_OVERLAP = 0.25; // fraction of fact words found in cited snippet

/** Tokenise to lowercase content words (stop-words removed). */
function contentWords(text) {
  const stop = new Set([
    "the", "a", "an", "and", "or", "of", "in", "on", "for", "to", "with",
    "is", "are", "was", "were", "be", "been", "it", "its", "this", "that",
    "as", "at", "by", "from", "which", "have", "has", "had", "not", "but",
  ]);
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stop.has(w));
}

/**
 * Word overlap between a fact and a snippet: 0–1.
 * 1 = every content word of the fact appears in the snippet.
 */
export function wordOverlap(factText, snippet) {
  const factWords = [...new Set(contentWords(factText))];
  if (factWords.length === 0) return 0;
  const snippetWords = new Set(contentWords(snippet));
  const hits = factWords.filter((w) => snippetWords.has(w)).length;
  return hits / factWords.length;
}

/**
 * Audit one fact against the evidence pool.
 * Returns { ok, reasons[] }.
 */
export function auditFact(fact, allItems) {
  const reasons = [];
  if (!fact.sources || fact.sources.length === 0) {
    reasons.push("no source link");
    return { ok: false, reasons };
  }
  // Best overlap across the fact's cited sources.
  let best = 0;
  for (const src of fact.sources) {
    const item = allItems.find((i) => i.url === src.url);
    const snippet = item ? item.snippet : "";
    // Also compare against the source title — short facts may match it.
    best = Math.max(best, wordOverlap(fact.text, snippet), wordOverlap(fact.text, src.title || ""));
  }
  if (best < MIN_OVERLAP) {
    reasons.push(`weak support (overlap ${best.toFixed(2)} < ${MIN_OVERLAP})`);
  }
  return { ok: reasons.length === 0, reasons, overlap: best };
}

/**
 * Critique a whole brief.
 * Returns {
 *   passed: boolean,            // true when every fact is verified
 *   coverage: number,           // sourced+verified facts / total facts (0–1)
 *   flagged: [{ index, fact, reasons }],
 *   kept: [...verified facts],
 *   dropped: [...flagged facts],
 * }
 */
export function critique(brief, allItems) {
  const flagged = [];
  const kept = [];
  brief.keyFacts.forEach((fact, index) => {
    const audit = auditFact(fact, allItems);
    if (audit.ok) {
      kept.push(fact);
    } else {
      flagged.push({ index, fact, reasons: audit.reasons });
    }
  });
  const total = Math.max(brief.keyFacts.length, 1);
  return {
    passed: flagged.length === 0,
    coverage: kept.length / total,
    flagged,
    kept,
    dropped: flagged.map((f) => f.fact),
  };
}

/**
 * Apply the critic's verdict: drop flagged facts, keep the verified ones.
 * Returns the revised brief (same object shape, method annotated).
 */
export function applyRevision(brief, verdict) {
  return {
    ...brief,
    keyFacts: verdict.kept,
    method: `${brief.method}+critic-revised`,
  };
}
