/**
 * main.js — UI wiring for Scout.
 *
 * Connects the DOM to the runner: reads the topic, streams the agent
 * trace into the live panel, renders the brief, exports Markdown, and
 * manages the optional BYOK settings (stored ONLY in localStorage).
 */

import { runResearch } from "./runner.js";

const BYOK_STORAGE_KEY = "scout-byok-v1";

const $ = (id) => document.getElementById(id);
const els = {
  topic: $("topic"),
  runBtn: $("run-btn"),
  cancelBtn: $("cancel-btn"),
  sampleBtns: document.querySelectorAll("[data-sample]"),
  trace: $("trace-log"),
  traceEmpty: $("trace-empty"),
  status: $("status"),
  progress: $("progress"),
  brief: $("brief"),
  briefEmpty: $("brief-empty"),
  exportBtn: $("export-btn"),
  byokToggle: $("byok-toggle"),
  byokPanel: $("byok-panel"),
  byokBase: $("byok-base"),
  byokKey: $("byok-key"),
  byokModel: $("byok-model"),
  byokSave: $("byok-save"),
  byokClear: $("byok-clear"),
  byokStatus: $("byok-status"),
};

let currentRun = null; // { controller, brief }
let lastBrief = null;

/* ── BYOK settings (localStorage only; never leaves the browser except ──
   to the endpoint the user typed, and only for optional polish passes) */
function loadByok() {
  try {
    const raw = localStorage.getItem(BYOK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.baseUrl && parsed.apiKey ? parsed : null;
  } catch {
    return null;
  }
}

function saveByok() {
  const baseUrl = els.byokBase.value.trim();
  const apiKey = els.byokKey.value.trim();
  const model = els.byokModel.value.trim() || "gpt-4o-mini";
  if (!baseUrl || !apiKey) {
    setByokStatus("Base URL and API key are both required to enable BYOK.", "warn");
    return;
  }
  try {
    new URL(baseUrl);
  } catch {
    setByokStatus("Base URL does not look like a valid URL.", "warn");
    return;
  }
  localStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify({ baseUrl, apiKey, model }));
  setByokStatus("Saved locally. The key is only sent to the endpoint above, for optional polish passes.", "ok");
  refreshByokUi();
}

function clearByok() {
  localStorage.removeItem(BYOK_STORAGE_KEY);
  els.byokBase.value = "";
  els.byokKey.value = "";
  els.byokModel.value = "";
  setByokStatus("BYOK settings cleared. The demo runs fully without a key.", "ok");
  refreshByokUi();
}

function setByokStatus(msg, kind) {
  els.byokStatus.textContent = msg;
  els.byokStatus.dataset.kind = kind || "";
}

function refreshByokUi() {
  const saved = loadByok();
  if (saved) {
    els.byokBase.value = saved.baseUrl;
    els.byokKey.value = saved.apiKey;
    els.byokModel.value = saved.model || "";
    setByokStatus("BYOK configured (stored in this browser only). Optional polish passes will use it.", "ok");
  }
}

/* ── Trace panel ─────────────────────────────────────────────────── */
const AGENT_LABELS = {
  orchestrator: "Orchestrator",
  planner: "Planner",
  researcher: "Researcher",
  synthesizer: "Synthesizer",
  critic: "Critic",
};

function addTraceStep(step) {
  els.traceEmpty?.remove();
  const row = document.createElement("div");
  row.className = `trace-row level-${step.level}`;
  const time = new Date(step.time).toLocaleTimeString([], { hour12: false });
  row.innerHTML =
    `<span class="trace-time">${escapeHtml(time)} · ${(step.elapsedMs / 1000).toFixed(1)}s</span>` +
    `<span class="trace-agent agent-${escapeHtml(step.agent)}">${escapeHtml(AGENT_LABELS[step.agent] || step.agent)}</span>` +
    `<span class="trace-msg">${escapeHtml(step.message)}</span>`;
  els.trace.appendChild(row);
  els.trace.scrollTop = els.trace.scrollHeight;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

/* ── Brief rendering ─────────────────────────────────────────────── */
function renderBrief(brief, stats) {
  lastBrief = { brief, stats };
  els.briefEmpty?.remove();
  els.exportBtn.disabled = false;

  const factsHtml = brief.keyFacts.length
    ? brief.keyFacts.map((f) => {
        const links = f.sources.map(
          (s) => `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener">${escapeHtml(s.title)} (${escapeHtml(s.source)})</a>`
        ).join(" · ");
        return `<li><p>${escapeHtml(f.text)}</p><p class="fact-sources">${links}</p></li>`;
      }).join("")
    : `<li><p>No verifiable facts could be extracted from the retrieved evidence.</p></li>`;

  const openHtml = brief.openQuestions.length
    ? brief.openQuestions.map((q) => `<li>${escapeHtml(q)}</li>`).join("")
    : "<li>None — all research questions returned evidence.</li>";

  els.brief.innerHTML = `
    <h2>Research Brief — ${escapeHtml(brief.topic)}</h2>
    <div class="brief-meta">
      <span>Confidence <strong>${brief.confidence}/100</strong></span>
      <span>Coverage <strong>${(stats.coverage * 100).toFixed(0)}%</strong> sourced facts</span>
      <span>${stats.evidenceItems} evidence items</span>
      <span>${stats.factsKept} facts kept · ${stats.factsDropped} dropped by Critic</span>
      <span>${(stats.durationMs / 1000).toFixed(1)}s · ${escapeHtml(brief.method)}</span>
    </div>
    <h3>TL;DR</h3>
    <p class="tldr">${escapeHtml(brief.tldr)}</p>
    <h3>Key facts</h3>
    <ol class="facts">${factsHtml}</ol>
    <h3>Open questions</h3>
    <ul class="open">${openHtml}</ul>
    <p class="brief-note">Every fact above is cited to a retrieved source. Facts the Critic could not verify were dropped, not invented.</p>`;
}

/* ── Markdown export ─────────────────────────────────────────────── */
function briefToMarkdown(brief, stats) {
  const lines = [
    `# Research Brief — ${brief.topic}`,
    ``,
    `*Generated by Scout (multi-agent research brief generator). Confidence ${brief.confidence}/100 · Coverage ${(stats.coverage * 100).toFixed(0)}% · ${stats.evidenceItems} evidence items · ${(stats.durationMs / 1000).toFixed(1)}s · method: ${brief.method}*`,
    ``,
    `## TL;DR`,
    ``,
    brief.tldr,
    ``,
    `## Key facts`,
    ``,
  ];
  brief.keyFacts.forEach((f, i) => {
    lines.push(`${i + 1}. ${f.text}`);
    for (const s of f.sources) lines.push(`   - [${s.title}](${s.url}) (${s.source})`);
  });
  lines.push(``, `## Open questions`, ``);
  brief.openQuestions.forEach((q) => lines.push(`- ${q}`));
  lines.push(``, `---`, `*Every fact is cited to a retrieved source; unverifiable claims were dropped by the Critic.*`);
  return lines.join("\n");
}

function exportMarkdown() {
  if (!lastBrief) return;
  const md = briefToMarkdown(lastBrief.brief, lastBrief.stats);
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  const slug = lastBrief.brief.topic.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "brief";
  a.href = URL.createObjectURL(blob);
  a.download = `scout-brief-${slug}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ── Run control ─────────────────────────────────────────────────── */
function setRunning(running) {
  els.runBtn.disabled = running;
  els.cancelBtn.disabled = !running;
  els.topic.disabled = running;
  els.progress.hidden = !running;
  // Only set the text when starting. When stopping, the run / cancel /
  // failure handlers own the status line — overwriting it here would
  // erase the "Done — …" outcome summary the moment the run finishes.
  if (running) els.status.textContent = "Running…";
}

async function run() {
  const topic = els.topic.value.trim();
  if (!topic) {
    els.status.textContent = "Enter a topic first.";
    els.topic.focus();
    return;
  }
  const controller = new AbortController();
  currentRun = { controller };
  setRunning(true);
  els.trace.innerHTML = "";
  els.brief.innerHTML = "";
  els.exportBtn.disabled = true;
  lastBrief = null;
  try {
    const { brief, stats } = await runResearch(topic, {
      byok: loadByok(),
      signal: controller.signal,
      onTrace: addTraceStep,
    });
    renderBrief(brief, stats);
    els.status.textContent = `Done — ${stats.factsKept} sourced facts, confidence ${brief.confidence}/100.`;
  } catch (err) {
    if (err && err.message === "Run cancelled by user.") {
      els.status.textContent = "Run cancelled.";
    } else {
      els.status.textContent = `Run failed: ${err && err.message ? err.message : String(err)}`;
      addTraceStep({
        time: new Date().toISOString(),
        elapsedMs: 0,
        agent: "orchestrator",
        message: `Run failed: ${err && err.message ? err.message : String(err)}`,
        level: "error",
      });
    }
  } finally {
    currentRun = null;
    setRunning(false);
  }
}

/* ── Wiring ──────────────────────────────────────────────────────── */
els.runBtn.addEventListener("click", run);
els.topic.addEventListener("keydown", (e) => {
  if (e.key === "Enter") run();
});
els.cancelBtn.addEventListener("click", () => {
  if (currentRun) currentRun.controller.abort();
});
els.sampleBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    els.topic.value = btn.dataset.sample;
    run();
  });
});
els.exportBtn.addEventListener("click", exportMarkdown);
els.byokToggle.addEventListener("click", () => {
  const open = els.byokPanel.hidden;
  els.byokPanel.hidden = !open;
  els.byokToggle.textContent = open ? "Hide BYOK settings ▲" : "Optional: bring your own key (BYOK) ▼";
});
els.byokSave.addEventListener("click", saveByok);
els.byokClear.addEventListener("click", clearByok);

refreshByokUi();
