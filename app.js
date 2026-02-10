const searchInput = document.getElementById("search-input");
const clearButton = document.getElementById("search-clear");
const rebuildButton = document.getElementById("rebuild-btn");
const docCountSelect = document.getElementById("doc-count");
const resultsList = document.getElementById("results-list");
const resultsTitle = document.getElementById("results-title");
const resultsSubtitle = document.getElementById("results-subtitle");
const statusText = document.getElementById("status-text");
const metrics = document.getElementById("metrics");
const suggestionsWrap = document.getElementById("query-suggestions");

const detailEmpty = document.getElementById("detail-empty");
const detailContent = document.getElementById("detail-content");
const detailSubject = document.getElementById("detail-subject");
const detailMeta = document.getElementById("detail-meta");
const detailBody = document.getElementById("detail-body");

const folderButtons = Array.from(document.querySelectorAll(".folder-btn"));

let worker = null;
let isReady = false;
let selectedDocId = null;
let lastResults = [];
let searchRequestId = 0;
let docRequestId = 0;
let pendingSearchTimer = null;
let lastKnownStats = null;

initialize();

function initialize() {
  setupInteractions();
  startWorker(parseInt(docCountSelect.value, 10), { forceRebuild: false });
}

function setupInteractions() {
  searchInput.addEventListener("input", () => {
    queueSearch(searchInput.value);
  });

  searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      runSearchNow();
    }
  });

  clearButton.addEventListener("click", () => {
    searchInput.value = "";
    runSearchNow();
    searchInput.focus();
  });

  rebuildButton.addEventListener("click", () => {
    startWorker(parseInt(docCountSelect.value, 10), { forceRebuild: true });
  });

  docCountSelect.addEventListener("change", () => {
    startWorker(parseInt(docCountSelect.value, 10), { forceRebuild: false });
  });

  suggestionsWrap.addEventListener("click", (event) => {
    const trigger = event.target.closest("button[data-query]");
    if (!trigger) {
      return;
    }

    searchInput.value = trigger.dataset.query;
    runSearchNow();
  });

  folderButtons.forEach((button) => {
    button.addEventListener("click", () => {
      folderButtons.forEach((entry) => entry.classList.remove("is-active"));
      button.classList.add("is-active");

      if (!searchInput.value.trim()) {
        runSearchNow();
      }
    });
  });
}

function startWorker(docCount, options) {
  isReady = false;
  selectedDocId = null;
  lastResults = [];
  renderResults([]);
  renderDetail(null);
  setStatus("Preparing local index...", "loading");
  renderMetrics([]);

  const shouldForceRebuild = Boolean(options?.forceRebuild);

  if (worker) {
    worker.terminate();
    worker = null;
  }

  worker = new Worker("search-worker.js", { type: "module" });
  worker.addEventListener("message", onWorkerMessage);

  if (shouldForceRebuild && window.indexedDB) {
    clearCachedIndex(docCount)
      .catch(() => {})
      .finally(() => {
        worker.postMessage({ type: "init", docCount });
      });
  } else {
    worker.postMessage({ type: "init", docCount });
  }
}

function onWorkerMessage(event) {
  const payload = event.data || {};

  if (payload.type === "status") {
    setStatus(payload.message, payload.stage === "build" ? "loading" : "loading");
  }

  if (payload.type === "progress") {
    setStatus(`${payload.message} (${payload.percent.toFixed(1)}%)`, "loading");
  }

  if (payload.type === "ready") {
    isReady = true;
    lastKnownStats = payload.stats || null;
    setStatus("Local index ready. Search is fully in-browser.", "ready");
    renderBaseMetrics(payload.stats);
    renderSuggestions(payload.stats?.suggestions || []);
    runSearchNow();
  }

  if (payload.type === "searchResult") {
    if (payload.queryId !== searchRequestId) {
      return;
    }

    lastResults = payload.results || [];
    const visibleResults = filterByActiveFolder(lastResults);

    renderResults(visibleResults, payload.matchedTerms || []);
    renderSearchHeader(payload);
    renderQueryMetrics(payload);

    if (visibleResults.length > 0) {
      requestDoc(visibleResults[0].id, true);
    } else {
      renderDetail(null);
    }
  }

  if (payload.type === "docResult") {
    if (payload.queryId !== docRequestId) {
      return;
    }

    renderDetail(payload.doc || null);
  }

  if (payload.type === "error") {
    setStatus(`Index error: ${payload.message}`, "error");
  }
}

function queueSearch(query) {
  if (!isReady) {
    return;
  }

  if (pendingSearchTimer) {
    clearTimeout(pendingSearchTimer);
  }

  pendingSearchTimer = setTimeout(() => {
    pendingSearchTimer = null;
    dispatchSearch(query);
  }, 60);
}

function runSearchNow() {
  if (!isReady) {
    return;
  }

  if (pendingSearchTimer) {
    clearTimeout(pendingSearchTimer);
    pendingSearchTimer = null;
  }

  dispatchSearch(searchInput.value);
}

function dispatchSearch(query) {
  searchRequestId += 1;
  worker.postMessage({
    type: "search",
    queryId: searchRequestId,
    query,
    limit: 120
  });
}

function requestDoc(id, autoSelect = false) {
  if (!Number.isInteger(id)) {
    return;
  }

  selectedDocId = id;
  highlightSelectedMessage();

  docRequestId += 1;
  worker.postMessage({ type: "doc", id, queryId: docRequestId, autoSelect });
}

function renderResults(items, matchedTerms = []) {
  if (!items || items.length === 0) {
    resultsList.innerHTML = '<li class="empty-row">No matching local messages.</li>';
    return;
  }
  const rows = items.slice(0, 120);

  resultsList.innerHTML = rows
    .map((item) => {
      const highlightedSubject = highlightTerms(item.subject, matchedTerms);
      const highlightedSnippet = highlightTerms(item.snippet, matchedTerms);

      return `
      <li>
        <button class="message-item ${selectedDocId === item.id ? "is-selected" : ""}" data-id="${item.id}">
          <div class="message-row">
            <span class="from">${escapeHtml(item.fromName)}</span>
            <span class="date">${formatDate(item.timestamp)}</span>
          </div>
          <div class="subject">${highlightedSubject}</div>
          <div class="snippet">${highlightedSnippet}</div>
        </button>
      </li>
      `;
    })
    .join("");

  Array.from(resultsList.querySelectorAll("button[data-id]")).forEach((node) => {
    node.addEventListener("click", () => {
      const id = Number(node.dataset.id);
      requestDoc(id, false);
    });
  });
}

function renderDetail(doc) {
  if (!doc) {
    detailEmpty.classList.remove("hidden");
    detailContent.classList.add("hidden");
    detailSubject.textContent = "";
    detailMeta.textContent = "";
    detailBody.textContent = "";
    return;
  }

  detailEmpty.classList.add("hidden");
  detailContent.classList.remove("hidden");
  detailSubject.textContent = doc.subject;
  detailMeta.textContent = `${doc.fromName} <${doc.fromEmail}> • ${formatDateTime(doc.timestamp)} • ${doc.mailbox}`;
  detailBody.textContent = doc.body;
}

function renderBaseMetrics(stats) {
  if (!stats) {
    renderMetrics([]);
    return;
  }

  const parts = [
    `${formatNumber(stats.docCount)} docs`,
    `${formatNumber(stats.vocabSize)} terms`,
    `${formatMegabytes(stats.estimatedBytes)} index`
  ];

  if (stats.buildMs) {
    parts.push(`build ${stats.buildMs.toFixed(0)} ms`);
  }

  renderMetrics(parts);
}

function renderQueryMetrics(searchPayload) {
  if (!lastKnownStats) {
    return;
  }

  const parts = [
    `${formatNumber(lastKnownStats.docCount)} docs`,
    `${formatNumber(lastKnownStats.vocabSize)} terms`,
    `${formatMegabytes(lastKnownStats.estimatedBytes)} index`,
    `${formatNumber(searchPayload.totalHits || 0)} hits`,
    `query ${Number(searchPayload.elapsedMs || 0).toFixed(2)} ms`
  ];

  renderMetrics(parts);
}

function renderMetrics(items) {
  metrics.innerHTML = items
    .map((entry) => `<span class="metric">${escapeHtml(entry)}</span>`)
    .join("");
}

function renderSearchHeader(payload) {
  const query = searchInput.value.trim();

  if (!query) {
    resultsTitle.textContent = "Latest Mail";
    resultsSubtitle.textContent = "Showing newest local messages";
    return;
  }

  resultsTitle.textContent = `Search: ${query}`;
  resultsSubtitle.textContent = `${formatNumber(payload.totalHits || 0)} matches in ${(payload.elapsedMs || 0).toFixed(2)} ms`;
}

function renderSuggestions(suggestions) {
  const normalized = Array.isArray(suggestions) && suggestions.length > 0 ? suggestions : [];

  suggestionsWrap.innerHTML = normalized
    .map(
      (query) =>
        `<button class="suggestion-chip" data-query="${escapeHtml(query)}" type="button">${escapeHtml(query)}</button>`
    )
    .join("");
}

function setStatus(message, state) {
  statusText.textContent = message;
  statusText.classList.remove("status-loading", "status-ready", "status-error");

  if (state === "ready") {
    statusText.classList.add("status-ready");
    return;
  }

  if (state === "error") {
    statusText.classList.add("status-error");
    return;
  }

  statusText.classList.add("status-loading");
}

function highlightSelectedMessage() {
  Array.from(resultsList.querySelectorAll(".message-item")).forEach((row) => {
    const id = Number(row.dataset.id);
    row.classList.toggle("is-selected", id === selectedDocId);
  });
}

function getActiveFolder() {
  const active = folderButtons.find((button) => button.classList.contains("is-active"));
  return active ? active.dataset.folder : "inbox";
}

function filterByActiveFolder(items) {
  const activeFolder = getActiveFolder();
  const normalized = Array.isArray(items) ? items : [];

  if (activeFolder === "inbox") {
    return normalized.slice(0, 120);
  }

  return normalized.filter((item) => item.mailbox === activeFolder).slice(0, 120);
}

function clearCachedIndex(docCount) {
  const dbName = "local-mail-index";
  const storeName = "indexes";
  const key = `mail-v1:${docCount}`;

  return new Promise((resolve, reject) => {
    const openRequest = indexedDB.open(dbName, 1);

    openRequest.onupgradeneeded = () => {
      const db = openRequest.result;
      if (!db.objectStoreNames.contains(storeName)) {
        db.createObjectStore(storeName);
      }
    };

    openRequest.onerror = () => reject(openRequest.error);

    openRequest.onsuccess = () => {
      const db = openRequest.result;
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      const deleteRequest = store.delete(key);

      deleteRequest.onsuccess = () => resolve();
      deleteRequest.onerror = () => reject(deleteRequest.error);
    };
  });
}

function highlightTerms(text, terms) {
  if (!terms || terms.length === 0) {
    return escapeHtml(text);
  }

  const safeText = escapeHtml(text);
  const escapedTerms = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

  if (escapedTerms.length === 0) {
    return safeText;
  }

  const regex = new RegExp(`\\b(${escapedTerms.join("|")})\\b`, "gi");
  return safeText.replace(regex, "<mark>$1</mark>");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatDate(timestamp) {
  return new Date(timestamp).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric"
  });
}

function formatDateTime(timestamp) {
  return new Date(timestamp).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString("en-US");
}

function formatMegabytes(bytes) {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}
