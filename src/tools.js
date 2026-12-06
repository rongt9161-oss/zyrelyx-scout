/**
 * tools.js — Tool registry for Scout.
 *
 * Every tool is a small, keyless, CORS-friendly public API. A tool never
 * throws hard enough to kill a run: `callTool` catches failures, records
 * them, and returns an empty result set so the pipeline can continue with
 * whatever evidence the other sources produced.
 *
 * Timeout: 8s per attempt. Retries: 1, with exponential backoff (600ms).
 */

export const TOOL_TIMEOUT_MS = 8000;
export const TOOL_MAX_RETRIES = 1;
export const TOOL_RETRY_DELAY_MS = 600;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch JSON with a hard timeout and one retry.
 * Returns the parsed JSON, or throws the last error seen.
 */
async function fetchJsonWithRetry(url, { timeoutMs = TOOL_TIMEOUT_MS } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= TOOL_MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      clearTimeout(timer);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText || ""}`.trim());
      }
      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      lastError = err.name === "AbortError"
        ? new Error(`timeout after ${timeoutMs}ms`)
        : err;
      if (attempt < TOOL_MAX_RETRIES) await sleep(TOOL_RETRY_DELAY_MS * (attempt + 1));
    }
  }
  throw lastError;
}

/** Normalise a raw evidence item. Snippets are stripped of HTML tags and entities. */
function evidence({ title, url, snippet, source }) {
  const clean = String(snippet || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return { title: String(title || "Untitled").trim(), url, snippet: clean, source };
}

/**
 * Wikipedia search with article extracts.
 * API: https://en.wikipedia.org/w/api.php (action=query, generator=search,
 * prop=extracts). Search snippets are truncated fragments that rarely
 * contain a complete sentence, so we fetch each hit's lead section as
 * plain text instead — real sentences the Synthesizer can quote.
 * `origin=*` makes the call CORS-safe from a browser page.
 */
export async function searchWikipedia(query, limit = 5) {
  const url =
    "https://en.wikipedia.org/w/api.php?action=query&generator=search" +
    `&gsrsearch=${encodeURIComponent(query)}&gsrlimit=${limit}` +
    "&prop=extracts&exintro=1&explaintext=1&exsentences=4" +
    "&format=json&origin=*";
  const data = await fetchJsonWithRetry(url);
  const pages = Object.values(data?.query?.pages || {})
    .sort((a, b) => (a.index || 0) - (b.index || 0));
  return pages.map((p) => {
    const full = String(p.extract || "").replace(/\s+/g, " ").trim();
    // Cap the snippet, cutting at a sentence boundary when possible.
    const cut = full.slice(0, 700);
    const lastStop = Math.max(
      cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? ")
    );
    const snippet = lastStop > 200 ? cut.slice(0, lastStop + 1) : cut;
    return evidence({
      title: p.title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, "_"))}`,
      snippet,
      source: "Wikipedia",
    });
  });
}

/**
 * OpenAlex scholarly works search (papers, preprints).
 * API: https://api.openalex.org/works?search=... — no key, CORS-enabled.
 */
export async function searchOpenAlex(query, limit = 5) {
  const url =
    "https://api.openalex.org/works?search=" +
    `${encodeURIComponent(query)}&per-page=${limit}` +
    "&select=id,title,doi,publication_year,abstract_inverted_index";
  const data = await fetchJsonWithRetry(url);
  const results = (data?.results) || [];
  return results.map((w) => {
    let snippet = "";
    if (w.abstract_inverted_index) {
      // Rebuild the abstract from the inverted index.
      const words = [];
      for (const [word, positions] of Object.entries(w.abstract_inverted_index)) {
        for (const pos of positions) words[pos] = word;
      }
      // Cut at a sentence boundary so facts never end mid-word.
      const full = words.join(" ");
      const cut = full.slice(0, 400);
      const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
      snippet = lastStop > 120 ? cut.slice(0, lastStop + 1) : cut;
    }
    if (!snippet) snippet = `Scholarly work (${w.publication_year || "year unknown"}).`;
    const doi = w.doi ? w.doi.replace(/^https?:\/\/doi\.org\//, "") : null;
    return evidence({
      title: w.title || "Untitled work",
      url: doi ? `https://doi.org/${doi}` : (w.id || "https://openalex.org"),
      snippet,
      source: "OpenAlex",
    });
  });
}

/**
 * Hacker News search (Algolia HN API) — practitioner discussion.
 * API: https://hn.algolia.com/api/v1/search — no key, CORS-enabled.
 */
export async function searchHackerNews(query, limit = 5) {
  const url =
    "https://hn.algolia.com/api/v1/search?query=" +
    `${encodeURIComponent(query)}&tags=story&hitsPerPage=${limit}`;
  const data = await fetchJsonWithRetry(url);
  const results = (data?.hits) || [];
  return results.map((h) => {
    // Snippet is the story title as a single sentence, so the extractive
    // synthesizer can quote it. Discussion stats stay out of the snippet
    // on purpose: a stats sentence ("Discussed on Hacker News (16 points…)")
    // would otherwise be extracted as a "fact".
    const title = (h.title || "Untitled HN story").trim();
    const snippet = `${title.replace(/[.。!?\s]+$/, "")}.`;
    return evidence({
      title,
      url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      snippet,
      source: "Hacker News",
    });
  });
}

/** The registry: name -> { fn, description }. The runner iterates this. */
export const TOOLS = {
  wikipedia: {
    fn: searchWikipedia,
    description: "Wikipedia full-text search — encyclopedic background.",
  },
  openalex: {
    fn: searchOpenAlex,
    description: "OpenAlex — peer-reviewed papers and preprints.",
  },
  hackernews: {
    fn: searchHackerNews,
    description: "Hacker News (Algolia) — practitioner discussion and sentiment.",
  },
};

/**
 * Call one registered tool safely.
 * Always resolves: { tool, items, ok, error?, attempts, ms }.
 * A per-source failure is recorded here and never propagates.
 */
export async function callTool(name, query) {
  const started = Date.now();
  const tool = TOOLS[name];
  if (!tool) {
    return { tool: name, items: [], ok: false, error: `unknown tool: ${name}`, attempts: 0, ms: 0 };
  }
  try {
    const items = await tool.fn(query);
    return { tool: name, items, ok: true, error: null, attempts: 1, ms: Date.now() - started };
  } catch (err) {
    return {
      tool: name,
      items: [],
      ok: false,
      error: err && err.message ? err.message : String(err),
      attempts: TOOL_MAX_RETRIES + 1,
      ms: Date.now() - started,
    };
  }
}

/**
 * Call every registered tool in parallel for one query.
 * Returns { results, failures } — failures are data, not exceptions.
 */
export async function callAllTools(query) {
  const names = Object.keys(TOOLS);
  const results = await Promise.all(names.map((name) => callTool(name, query)));
  return {
    results,
    failures: results.filter((r) => !r.ok),
  };
}
