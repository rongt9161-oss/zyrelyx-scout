/**
 * synthesizer.js — Synthesizer agent.
 *
 * Builds a structured brief from retrieved evidence ONLY. The default
 * path is purely extractive: sentences are lifted from evidence
 * snippets and each key fact keeps its source link(s). Nothing is
 * invented — if there is no evidence, the brief says so.
 *
 * When a BYOK LLM is configured, an optional polish pass may rewrite
 * the wording under a strict prompt ("use only the provided evidence,
 * cite every claim"). The polished text is re-checked by the Critic
 * before it is accepted; a failed polish falls back to the extractive
 * brief.
 */

const MAX_FACTS = 8;
const MAX_SENTENCE_CHARS = 280;

/** Split a snippet into sentences, keeping only complete, well-formed ones. */
function sentencesOf(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    // Complete sentence only: starts capitalised, ends with terminal
    // punctuation, no ellipsis / truncation markers from search snippets.
    .filter((s) => s.length > 40 && s.length <= MAX_SENTENCE_CHARS)
    .filter((s) => /^[A-Z0-9"“(]/.test(s) && /[.!?]$/.test(s))
    .filter((s) => !s.includes("...") && !s.includes("…"));
}

/** Score a sentence for "fact-likeness": numbers, dates, named entities. */
function factScore(sentence) {
  let score = 0;
  if (/\d/.test(sentence)) score += 2; // numbers, years, percentages
  if (/\b(19|20)\d{2}\b/.test(sentence)) score += 1; // a year
  if (/[A-Z][a-z]+ [A-Z][a-z]+/.test(sentence)) score += 1; // named entity
  if (sentence.split(" ").length > 8) score += 1;
  return score;
}

/** Content words of the topic, lightly stemmed ("reactors" → "reactor"). */
function topicKeywords(topic) {
  const stop = new Set([
    "what", "is", "are", "the", "a", "an", "and", "or", "of", "in", "on",
    "for", "to", "with", "how", "why", "state", "future", "outlook",
  ]);
  const stem = (w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
  return new Set(
    String(topic || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !stop.has(w))
      .map(stem)
  );
}

/** How many topic keywords appear in an item's title (whole words, stemmed). */
function titleRelevance(item, keywords) {
  if (!keywords || keywords.size === 0) return 0;
  const stem = (w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
  const words = new Set(
    String(item.title || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .map(stem)
  );
  let hits = 0;
  for (const k of keywords) if (words.has(k)) hits++;
  return hits;
}

/**
 * Pick the best fact sentences from the evidence pool.
 * Each fact: { text, sources: [{ title, url, source }] }.
 * A fact may carry up to 2 source links (same sentence seen in 2 items).
 *
 * Topic relevance: search can return tangential items (e.g. "Fusion
 * power" for a small-modular-reactor topic). When at least a few
 * candidate sentences come from items whose TITLE mentions the topic,
 * the pool is restricted to those items so number-rich but off-topic
 * sentences cannot outscore relevant ones. Title relevance also adds
 * a scoring bonus in mixed pools. If there are not enough relevant
 * sentences, the full pool is used — a thinner brief beats an empty
 * one, and a broader brief beats a three-fact one.
 */
export function extractFacts(items, maxFacts = MAX_FACTS, topic = "") {
  const keywords = topicKeywords(topic);
  let pool = items;
  if (keywords.size > 0) {
    const relevant = items.filter((i) => titleRelevance(i, keywords) >= 1);
    const relevantSentences = relevant.reduce(
      (n, i) => n + sentencesOf(i.snippet).length, 0
    );
    if (relevant.length > 0 && relevantSentences >= 3) pool = relevant;
  }
  const candidates = [];
  for (const item of pool) {
    const relevance = titleRelevance(item, keywords);
    for (const sentence of sentencesOf(item.snippet)) {
      candidates.push({
        text: sentence,
        score: factScore(sentence) + 2 * relevance,
        source: { title: item.title, url: item.url, source: item.source },
      });
    }
  }
  // Highest-scoring first; skip near-duplicates (same first 60 chars).
  candidates.sort((a, b) => b.score - a.score);
  const facts = [];
  const seen = new Set();
  for (const c of candidates) {
    const key = c.text.slice(0, 60).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = facts.find(
      (f) => f.text.slice(0, 60).toLowerCase() === key
    );
    if (existing) continue;
    facts.push({ text: c.text, sources: [c.source] });
    if (facts.length >= maxFacts) break;
  }
  return facts;
}

/**
 * TL;DR: the first complete sentence from Wikipedia, else OpenAlex,
 * else the top fact. Within a source, items whose title mentions the
 * topic win over tangential hits.
 */
function buildTldr(items, facts, topic = "") {
  const keywords = topicKeywords(topic);
  for (const preferred of ["Wikipedia", "OpenAlex"]) {
    const fromSource = items.filter((i) => i.source === preferred && i.snippet);
    const item =
      fromSource.find((i) => titleRelevance(i, keywords) >= 1) || fromSource[0];
    if (item) {
      const first = sentencesOf(item.snippet)[0];
      if (first) return first;
    }
  }
  return facts.length > 0
    ? facts[0].text
    : "No retrievable evidence was found for this topic.";
}

/**
 * Open questions: research questions that produced little or no
 * evidence, plus a generic "what is missing" note when evidence is thin.
 */
function buildOpenQuestions(perQuestion, allItems) {
  const open = [];
  for (const r of perQuestion) {
    if (r.items.length === 0) {
      open.push(`No sources retrieved for: "${r.question}" — try rephrasing or a narrower query.`);
    } else if (r.items.length < 3) {
      open.push(`Thin evidence for: "${r.question}" (${r.items.length} source${r.items.length === 1 ? "" : "s"}). What else is known here?`);
    }
  }
  if (allItems.length === 0) {
    open.push("No evidence was retrieved from any source — check the network or try a different topic.");
  }
  return open.slice(0, 5);
}

/** Confidence: 0–100, from evidence volume and source diversity. */
export function confidenceScore(allItems, facts, perQuestion) {
  if (allItems.length === 0) return 0;
  const sources = new Set(allItems.map((i) => i.source)).size;
  const questionsCovered = perQuestion.filter((r) => r.items.length > 0).length;
  const coverage = questionsCovered / Math.max(perQuestion.length, 1);
  const volume = Math.min(allItems.length / 15, 1); // 15+ items = full marks
  const diversity = sources / 3; // 3 sources = full marks
  const factsRatio = Math.min(facts.length / 6, 1);
  return Math.round(100 * (0.35 * coverage + 0.25 * volume + 0.2 * diversity + 0.2 * factsRatio));
}

/**
 * Build the extractive brief.
 * Returns { tldr, keyFacts, openQuestions, confidence, method }.
 */
export function synthesize(topic, perQuestion, allItems) {
  const facts = extractFacts(allItems, MAX_FACTS, topic);
  return {
    topic,
    tldr: buildTldr(allItems, facts, topic),
    keyFacts: facts,
    openQuestions: buildOpenQuestions(perQuestion, allItems),
    confidence: confidenceScore(allItems, facts, perQuestion),
    method: "extractive",
  };
}

/**
 * Optional LLM polish of the extractive brief. The prompt hands the LLM
 * the evidence and forbids any claim not backed by it. Returns the
 * polished brief, or null on any failure (caller keeps the extractive one).
 */
export async function polishBrief(brief, allItems, llm) {
  if (typeof llm !== "function") return null;
  const evidenceBlock = allItems
    .slice(0, 15)
    .map((i, n) => `[${n + 1}] ${i.title} (${i.source}) — ${i.snippet}`)
    .join("\n");
  const prompt = [
    "You are a careful research editor. Rewrite the research brief below",
    "using ONLY the evidence provided. Every key fact must keep a source",
    "citation from the evidence. Do not add facts, numbers, or claims that",
    "are not in the evidence. If a fact cannot be supported, drop it.",
    "Return ONLY JSON: {\"tldr\": string, \"keyFacts\": [{\"text\": string,",
    "\"sourceIndexes\": [number]}]}.",
    "",
    "EVIDENCE:",
    evidenceBlock,
    "",
    "CURRENT BRIEF:",
    JSON.stringify({ tldr: brief.tldr, keyFacts: brief.keyFacts.map((f) => f.text) }),
  ].join("\n");
  try {
    const raw = await llm(prompt);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.tldr !== "string" || !Array.isArray(parsed.keyFacts)) return null;
    const keyFacts = parsed.keyFacts
      .filter((f) => f && typeof f.text === "string" && f.text.trim())
      .map((f) => {
        const sources = (Array.isArray(f.sourceIndexes) ? f.sourceIndexes : [])
          .map((idx) => allItems[idx - 1])
          .filter(Boolean)
          .map((i) => ({ title: i.title, url: i.url, source: i.source }));
        return { text: f.text.trim(), sources };
      })
      .filter((f) => f.sources.length > 0);
    if (keyFacts.length === 0) return null;
    return { ...brief, tldr: parsed.tldr.trim(), keyFacts, method: "llm-polished" };
  } catch {
    return null;
  }
}
