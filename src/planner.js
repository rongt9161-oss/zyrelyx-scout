/**
 * planner.js — Planner agent.
 *
 * Decomposes a research topic into 3–5 focused research questions.
 * Deterministic by default (no key, no network): a small set of
 * question frames is filled with the topic and then pruned so the plan
 * stays specific to the topic. When a BYOK LLM is configured, an
 * optional polish pass may rewrite the questions — but the deterministic
 * plan is always kept as the fallback, and a failed polish never blocks
 * the run.
 */

export const MIN_QUESTIONS = 3;
export const MAX_QUESTIONS = 5;

/** Stop-words stripped when deriving a short topic label. */
const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "of", "in", "on", "for", "to", "with",
  "how", "what", "why", "is", "are", "do", "does", "can", "should",
]);

/** Short label for the topic, used inside question frames. */
export function topicLabel(topic) {
  const words = String(topic || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP_WORDS.has(w));
  return words.slice(0, 6).join(" ") || String(topic || "this topic").trim();
}

/**
 * Question frames. Each frame is a function of the topic string.
 * The frames cover: definition, current state, applications, risks,
 * and outlook — the five angles a good brief needs.
 */
const FRAMES = [
  (t) => `What is ${t}, and what are its core concepts and key terms?`,
  (t) => `What is the current state of ${t} — recent developments, adoption, and notable examples?`,
  (t) => `What are the main benefits and practical applications of ${t}?`,
  (t) => `What are the main risks, limitations, and open criticisms of ${t}?`,
  (t) => `What is the future outlook for ${t}, and what should a newcomer watch next?`,
];

/** Pick frames for a topic. Short topics get all five; long ones are trimmed. */
function pickFrames(topic) {
  const label = topicLabel(topic);
  const frames = FRAMES.map((f) => f(topic.trim()));
  // Deduplicate defensively (identical frames can only arise from odd input).
  const unique = [...new Set(frames)];
  return unique.slice(0, MAX_QUESTIONS);
}

/**
 * Deterministic plan. Pure function — easy to test, no I/O.
 * Returns { questions, method: "deterministic" }.
 */
export function planQuestions(topic) {
  const clean = String(topic || "").trim();
  if (!clean) throw new Error("Planner: topic must not be empty.");
  const questions = pickFrames(clean);
  if (questions.length < MIN_QUESTIONS) {
    throw new Error("Planner: could not derive enough research questions.");
  }
  return { questions, method: "deterministic" };
}

/**
 * Optional LLM polish. `llm` is a function (prompt) => Promise<string>
 * supplied by the runner when BYOK is configured; it must return a
 * JSON array of question strings. Any failure (bad JSON, too few
 * questions, network error) silently falls back to the deterministic plan.
 */
export async function polishQuestions(topic, baseQuestions, llm) {
  if (typeof llm !== "function") return { questions: baseQuestions, method: "deterministic" };
  const prompt = [
    "You are a research planner. Rewrite the following research questions",
    "so they are specific, non-overlapping, and well suited to web research",
    `about the topic: "${topic}".`,
    "Return ONLY a JSON array of 3-5 question strings, nothing else.",
    "Questions:",
    ...baseQuestions.map((q, i) => `${i + 1}. ${q}`),
  ].join("\n");
  try {
    const raw = await llm(prompt);
    const parsed = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.length >= MIN_QUESTIONS &&
      parsed.length <= MAX_QUESTIONS &&
      parsed.every((q) => typeof q === "string" && q.trim().length > 10)
    ) {
      return { questions: parsed.map((q) => q.trim()), method: "llm-polished" };
    }
  } catch {
    // Fall through to the deterministic plan.
  }
  return { questions: baseQuestions, method: "deterministic" };
}

/**
 * Full planner step: deterministic plan, then an optional LLM polish.
 * Returns { questions, method } where method is "deterministic" or
 * "llm-polished". Never throws for LLM failures — only for empty topics.
 */
export async function plan(topic, llm = null) {
  const base = planQuestions(topic);
  if (!llm) return base;
  return polishQuestions(topic, base.questions, llm);
}
