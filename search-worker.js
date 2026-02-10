const INDEX_VERSION = 1;
const DB_NAME = "local-mail-index";
const STORE_NAME = "indexes";
const CACHE_KEY_PREFIX = "mail-v";

const DEFAULT_LIMIT = 120;
const TOKENS_PER_DOC = 7;

const FIRST_NAMES = [
  "Avery",
  "Jules",
  "Kai",
  "River",
  "Morgan",
  "Taylor",
  "Casey",
  "Jordan",
  "Sasha",
  "Drew",
  "Blake",
  "Riley",
  "Quinn",
  "Hayden",
  "Parker",
  "Alex",
  "Noah",
  "Elliot",
  "Reese",
  "Skyler",
  "Micah",
  "Rowan",
  "Sam",
  "Shawn",
  "Cameron",
  "Marlow",
  "Kendall",
  "Reagan",
  "Dakota",
  "Finley",
  "Tobin",
  "Ari"
];

const LAST_NAMES = [
  "Nguyen",
  "Patel",
  "Sanchez",
  "Kim",
  "Jordan",
  "Shah",
  "Reed",
  "Torres",
  "Walker",
  "Chen",
  "Bennett",
  "Brooks",
  "Foster",
  "Morris",
  "Diaz",
  "Bailey",
  "Howard",
  "Cruz",
  "Perry",
  "Long",
  "Ward",
  "Gray",
  "Myers",
  "Powell",
  "Griffin",
  "Peters",
  "Barnes",
  "Ross",
  "Cole",
  "Stone",
  "Murray",
  "Fox"
];

const MAIL_DOMAINS = [
  "northstar.io",
  "harbor.dev",
  "atlasmail.co",
  "sunline.app",
  "peakops.net",
  "greenfield.ai",
  "ledgergrid.com",
  "taproot.cloud"
];

const SUBJECT_VERBS = [
  "Need update on",
  "Action required:",
  "Notes for",
  "Decision on",
  "Proposal for",
  "Status check:",
  "Planning",
  "Review",
  "Follow-up",
  "Heads up:",
  "Summary:",
  "Escalation"
];

const MAILBOXES = ["inbox", "starred", "snoozed", "sent", "archive", "spam", "trash"];

const TOPIC_CLUSTERS = [
  ["payments", "invoice", "billing", "refund", "receipts", "reconcile", "charges", "wire"],
  ["security", "audit", "vulnerability", "rotation", "incident", "encryption", "firewall", "compliance"],
  ["onboarding", "handoff", "training", "welcome", "access", "checklist", "orientation", "mentor"],
  ["search", "index", "latency", "ranking", "token", "query", "snippet", "highlight"],
  ["deploy", "release", "rollback", "migration", "pipeline", "build", "artifact", "hotfix"],
  ["roadmap", "strategy", "milestone", "quarter", "planning", "alignment", "goal", "initiative"],
  ["support", "ticket", "escalation", "resolution", "customer", "feedback", "sla", "impact"],
  ["sales", "renewal", "contract", "pricing", "quote", "opportunity", "forecast", "pipeline"],
  ["design", "prototype", "ux", "component", "accessibility", "typography", "mockup", "layout"],
  ["legal", "nda", "terms", "policy", "review", "agreement", "signature", "compliance"]
];

const SHARED_TERMS = [
  "urgent",
  "today",
  "tomorrow",
  "nextweek",
  "project",
  "client",
  "meeting",
  "summary",
  "action",
  "blocked",
  "approved",
  "review",
  "followup",
  "weekly",
  "monthly",
  "draft",
  "final",
  "priority",
  "owner",
  "status",
  "handover",
  "reminder",
  "notes",
  "team",
  "board",
  "risk",
  "analysis",
  "experiment",
  "budget",
  "timeline",
  "alpha",
  "beta"
];

const QUERY_SUGGESTIONS = [
  "invoice refund",
  "security audit",
  "deploy rollback",
  "search latency",
  "roadmap quarter",
  "support escalation",
  "design prototype",
  "renewal pricing"
];

let indexState = null;
let scratch = null;

self.onmessage = async (event) => {
  const payload = event.data || {};

  if (payload.type === "init") {
    try {
      const targetDocs = sanitizeDocCount(payload.docCount);
      await initializeIndex(targetDocs);
      postMessage({
        type: "ready",
        stats: publicStats(indexState, true)
      });
    } catch (error) {
      postMessage({
        type: "error",
        message: normalizeError(error)
      });
    }
  }

  if (payload.type === "search") {
    if (!indexState) {
      postMessage({ type: "searchResult", queryId: payload.queryId, results: [], elapsedMs: 0, totalHits: 0 });
      return;
    }

    const limit = Number.isInteger(payload.limit) ? payload.limit : DEFAULT_LIMIT;
    const queryText = typeof payload.query === "string" ? payload.query : "";
    const started = performance.now();
    const results = runSearch(queryText, limit);
    const elapsedMs = performance.now() - started;

    postMessage({
      type: "searchResult",
      queryId: payload.queryId,
      results: results.items,
      totalHits: results.totalHits,
      normalizedQuery: results.normalizedQuery,
      matchedTerms: results.matchedTerms,
      elapsedMs
    });
  }

  if (payload.type === "doc") {
    if (!indexState || !Number.isInteger(payload.id)) {
      postMessage({ type: "docResult", queryId: payload.queryId, doc: null });
      return;
    }

    const doc = materializeDoc(payload.id);
    postMessage({ type: "docResult", queryId: payload.queryId, doc });
  }

  if (payload.type === "stats") {
    postMessage({ type: "statsResult", stats: publicStats(indexState, false) });
  }
};

function sanitizeDocCount(raw) {
  if (!raw || Number.isNaN(Number(raw))) {
    return 1_000_000;
  }

  const parsed = Math.max(250_000, Math.min(2_000_000, Number(raw)));

  if (parsed <= 400_000) {
    return 250_000;
  }
  if (parsed >= 1_500_000) {
    return 2_000_000;
  }
  return 1_000_000;
}

async function initializeIndex(docCount) {
  indexState = null;
  scratch = null;
  postMessage({ type: "status", stage: "load", message: "Checking local IndexedDB cache..." });

  const cacheKey = `${CACHE_KEY_PREFIX}${INDEX_VERSION}:${docCount}`;
  const cached = await readCache(cacheKey);

  if (cached && validateCache(cached, docCount)) {
    indexState = hydrateFromCache(cached);
    scratch = new Uint32Array(indexState.wordCount);
    postMessage({ type: "status", stage: "load", message: "Loaded local index from cache." });
    return;
  }

  postMessage({
    type: "status",
    stage: "build",
    message: `Building local index for ${formatNumber(docCount)} documents...`
  });

  const started = performance.now();
  const state = buildIndex(docCount, (progress) => {
    postMessage({
      type: "progress",
      stage: "build",
      done: progress.done,
      total: progress.total,
      percent: progress.percent,
      message: `Indexing ${formatNumber(progress.done)} / ${formatNumber(progress.total)} docs`
    });
  });

  state.buildMs = performance.now() - started;
  indexState = state;
  scratch = new Uint32Array(indexState.wordCount);

  postMessage({ type: "status", stage: "save", message: "Saving index in IndexedDB..." });

  try {
    await writeCache(cacheKey, dehydrateForCache(state));
    postMessage({ type: "status", stage: "save", message: "Cached local index for fast reloads." });
  } catch (error) {
    postMessage({
      type: "status",
      stage: "save",
      message: "Index built, but cache write was skipped (storage quota or browser policy)."
    });
  }
}

function buildIndex(docCount, onProgress) {
  const vocab = buildVocabulary();
  const vocabLookup = Object.create(null);
  for (let i = 0; i < vocab.length; i += 1) {
    vocabLookup[vocab[i]] = i;
  }

  const wordCount = Math.ceil(docCount / 32);
  const bitsets = new Array(vocab.length);
  for (let i = 0; i < vocab.length; i += 1) {
    bitsets[i] = new Uint32Array(wordCount);
  }

  const docTokens = new Uint16Array(TOKENS_PER_DOC);
  const reportEvery = Math.max(20_000, Math.floor(docCount / 50));

  for (let docId = 0; docId < docCount; docId += 1) {
    fillTokenIndexes(docId, vocab.length, docTokens);

    for (let i = 0; i < TOKENS_PER_DOC; i += 1) {
      setBit(bitsets[docTokens[i]], docId);
    }

    if ((docId + 1) % reportEvery === 0 || docId + 1 === docCount) {
      onProgress({
        done: docId + 1,
        total: docCount,
        percent: ((docId + 1) / docCount) * 100
      });
    }
  }

  return {
    createdAt: Date.now(),
    buildMs: 0,
    docCount,
    wordCount,
    vocab,
    vocabLookup,
    bitsets,
    suggestions: QUERY_SUGGESTIONS
  };
}

function runSearch(queryText, limit) {
  const normalized = tokenize(queryText);
  const termIndexes = [];
  const matchedTerms = [];

  for (let i = 0; i < normalized.length; i += 1) {
    const term = normalized[i];
    const termIndex = indexState.vocabLookup[term];
    if (Number.isInteger(termIndex)) {
      termIndexes.push(termIndex);
      matchedTerms.push(term);
    }
  }

  if (termIndexes.length === 0) {
    return {
      items: normalized.length === 0 ? latestDocs(limit) : [],
      totalHits: normalized.length === 0 ? indexState.docCount : 0,
      normalizedQuery: normalized,
      matchedTerms
    };
  }

  scratch.set(indexState.bitsets[termIndexes[0]]);

  for (let t = 1; t < termIndexes.length; t += 1) {
    const source = indexState.bitsets[termIndexes[t]];
    for (let w = 0; w < indexState.wordCount; w += 1) {
      scratch[w] &= source[w];
    }
  }

  const items = [];
  let totalHits = 0;

  for (let wordIndex = indexState.wordCount - 1; wordIndex >= 0; wordIndex -= 1) {
    let word = scratch[wordIndex];

    if (word === 0) {
      continue;
    }

    for (let bit = 31; bit >= 0; bit -= 1) {
      if (((word >>> bit) & 1) === 0) {
        continue;
      }

      const docId = (wordIndex << 5) + bit;
      if (docId >= indexState.docCount) {
        continue;
      }

      totalHits += 1;
      if (items.length < limit) {
        items.push(materializeDoc(docId, matchedTerms));
      }
    }
  }

  return {
    items,
    totalHits,
    normalizedQuery: normalized,
    matchedTerms
  };
}

function latestDocs(limit) {
  const items = [];
  let docId = indexState.docCount - 1;

  while (items.length < limit && docId >= 0) {
    items.push(materializeDoc(docId));
    docId -= 1;
  }

  return items;
}

function materializeDoc(docId, matchedTerms = []) {
  const seed = hash32(docId + 11);
  const docTokens = new Uint16Array(TOKENS_PER_DOC);
  fillTokenIndexes(docId, indexState.vocab.length, docTokens);

  const topicA = indexState.vocab[docTokens[0]];
  const topicB = indexState.vocab[docTokens[1]];
  const topicC = indexState.vocab[docTokens[2]];
  const topicD = indexState.vocab[docTokens[3]];
  const allTopics = [];
  for (let i = 0; i < docTokens.length; i += 1) {
    allTopics.push(indexState.vocab[docTokens[i]]);
  }

  const fromName = `${FIRST_NAMES[seed % FIRST_NAMES.length]} ${LAST_NAMES[(seed >>> 8) % LAST_NAMES.length]}`;
  const fromEmail = `${FIRST_NAMES[seed % FIRST_NAMES.length].toLowerCase()}.${LAST_NAMES[(seed >>> 8) % LAST_NAMES.length].toLowerCase()}@${MAIL_DOMAINS[(seed >>> 16) % MAIL_DOMAINS.length]}`;

  const subject = `${SUBJECT_VERBS[(seed >>> 4) % SUBJECT_VERBS.length]} ${topicA} ${topicB}`;
  const timestamp = Date.now() - (indexState.docCount - docId) * 62_000;
  const mailbox = MAILBOXES[seed % MAILBOXES.length];

  const body = [
    `Hello team,`,
    ``,
    `Quick note on ${topicA} and ${topicB}.`,
    ``,
    `- Current status: ${topicC} remains on track, but ${topicD} may need follow-up this week.`,
    `- Requested action: align the ${topicA} owner with the ${topicB} reviewer before the next milestone.`,
    `- Risk: if ${topicC} slips, it will affect timeline and budget assumptions.`,
    `- Indexed tags: ${allTopics.join(", ")}`,
    ``,
    `Please reply with blockers and confirm ownership by EOD.`,
    ``,
    `${fromName}`,
    `${fromEmail}`
  ].join("\n");

  const fallbackSnippet = `${topicA} ${topicB} ${topicC} ${topicD} update with timeline, owner, and risk details.`;
  const snippet =
    matchedTerms.length > 0
      ? `Matched terms: ${matchedTerms.join(", ")} | Context: ${topicA}, ${topicB}, ${topicC}`
      : fallbackSnippet;

  return {
    id: docId,
    mailbox,
    fromName,
    fromEmail,
    subject,
    snippet,
    timestamp,
    body
  };
}

function fillTokenIndexes(docId, vocabSize, out) {
  let state = hash32(docId + 0x9e3779b9);
  let count = 0;

  while (count < TOKENS_PER_DOC) {
    state = xorshift32(state);
    const idx = state % vocabSize;

    let duplicate = false;
    for (let i = 0; i < count; i += 1) {
      if (out[i] === idx) {
        duplicate = true;
        break;
      }
    }

    if (!duplicate) {
      out[count] = idx;
      count += 1;
    }
  }
}

function setBit(bitset, docId) {
  const word = docId >>> 5;
  const offset = docId & 31;
  bitset[word] |= 1 << offset;
}

function buildVocabulary() {
  const seen = Object.create(null);
  const vocab = [];

  const add = (term) => {
    if (!seen[term]) {
      seen[term] = true;
      vocab.push(term);
    }
  };

  for (let i = 0; i < TOPIC_CLUSTERS.length; i += 1) {
    const terms = TOPIC_CLUSTERS[i];
    for (let t = 0; t < terms.length; t += 1) {
      add(terms[t]);
    }
  }

  for (let i = 0; i < SHARED_TERMS.length; i += 1) {
    add(SHARED_TERMS[i]);
  }

  for (let i = 0; i < FIRST_NAMES.length; i += 1) {
    add(FIRST_NAMES[i].toLowerCase());
  }

  for (let i = 0; i < LAST_NAMES.length; i += 1) {
    add(LAST_NAMES[i].toLowerCase());
  }

  return vocab;
}

function tokenize(input) {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);
}

function publicStats(state, includeSuggestions) {
  if (!state) {
    return null;
  }

  const estimatedBytes = state.bitsets.reduce((sum, bitset) => sum + bitset.byteLength, 0);
  return {
    version: INDEX_VERSION,
    docCount: state.docCount,
    vocabSize: state.vocab.length,
    buildMs: state.buildMs,
    createdAt: state.createdAt,
    estimatedBytes,
    suggestions: includeSuggestions ? state.suggestions : undefined
  };
}

function hash32(value) {
  let x = value >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

function xorshift32(state) {
  let x = state >>> 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}

function formatNumber(value) {
  return Number(value).toLocaleString("en-US");
}

function normalizeError(error) {
  if (!error) {
    return "Unknown error";
  }
  return error.message || String(error);
}

function validateCache(raw, docCount) {
  if (!raw) {
    return false;
  }

  if (raw.version !== INDEX_VERSION || raw.docCount !== docCount) {
    return false;
  }

  if (!Array.isArray(raw.vocab) || !Array.isArray(raw.bitsetBuffers)) {
    return false;
  }

  const expectedWordCount = Math.ceil(docCount / 32);
  if (raw.wordCount !== expectedWordCount) {
    return false;
  }

  if (raw.bitsetBuffers.length !== raw.vocab.length) {
    return false;
  }

  return true;
}

function hydrateFromCache(raw) {
  const vocabLookup = Object.create(null);
  for (let i = 0; i < raw.vocab.length; i += 1) {
    vocabLookup[raw.vocab[i]] = i;
  }

  const bitsets = raw.bitsetBuffers.map((buffer) => new Uint32Array(buffer));

  return {
    createdAt: raw.createdAt || Date.now(),
    buildMs: raw.buildMs || 0,
    docCount: raw.docCount,
    wordCount: raw.wordCount,
    vocab: raw.vocab,
    vocabLookup,
    bitsets,
    suggestions: QUERY_SUGGESTIONS
  };
}

function dehydrateForCache(state) {
  return {
    version: INDEX_VERSION,
    createdAt: state.createdAt,
    buildMs: state.buildMs,
    docCount: state.docCount,
    wordCount: state.wordCount,
    vocab: state.vocab,
    bitsetBuffers: state.bitsets.map((bitset) => bitset.buffer)
  };
}

async function readCache(key) {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const request = store.get(key);

    request.onsuccess = () => {
      resolve(request.result || null);
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

async function writeCache(key, value) {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const request = store.put(value, key);

    request.onsuccess = () => {
      resolve();
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, INDEX_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(request.error);
    };
  });
}
