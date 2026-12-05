/**
 * test-harness.mjs — End-to-end test for Scout (Node, no browser needed).
 *
 * Runs the full pipeline (Planner → Researchers → Synthesizer → Critic)
 * against the REAL public APIs for two sample topics and prints the
 * trace, the brief, and timings. Used to produce TEST-REPORT.md.
 * This file is a test tool only; it is not part of the shipped app.
 */
import { runResearch } from "./src/runner.js";

const topics = process.argv.slice(2);
const toRun = topics.length ? topics : [
  "small modular nuclear reactors",
  "AI agents in customer support",
];

for (const topic of toRun) {
  console.log(`\n${"=".repeat(72)}`);
  console.log(`TOPIC: ${topic}`);
  console.log("=".repeat(72));
  const t0 = Date.now();
  try {
    const { brief, stats } = await runResearch(topic, {
      onTrace: (s) => console.log(
        `[${(s.elapsedMs / 1000).toFixed(1)}s] ${s.agent.toUpperCase()} (${s.level}): ${s.message}`
      ),
    });
    console.log(`\n--- BRIEF ---`);
    console.log(`TL;DR: ${brief.tldr}`);
    console.log(`\nKey facts (${brief.keyFacts.length}):`);
    brief.keyFacts.forEach((f, i) => {
      console.log(`  ${i + 1}. ${f.text}`);
      f.sources.forEach((s) => console.log(`     → ${s.title} (${s.source}) ${s.url}`));
    });
    console.log(`\nOpen questions (${brief.openQuestions.length}):`);
    brief.openQuestions.forEach((q) => console.log(`  - ${q}`));
    console.log(`\nSTATS: ${JSON.stringify(stats, null, 2)}`);
  } catch (err) {
    console.error(`RUN FAILED: ${err.message}`);
  }
  console.log(`Wall time: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
