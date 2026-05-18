#!/usr/bin/env node

import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { Config } from "../../config.js";

const DEFAULTS = {
  chromeReport: Config.REPORT_PATHS.chromeReport,
  chromeSamples: Config.REPORT_PATHS.chromeSamples,
  obscuraReport: Config.REPORT_PATHS.obscuraReport,
  obscuraSamples: Config.REPORT_PATHS.obscuraSamples,
  outFile: Config.REPORT_PATHS.outFile,
};

/**
 * Read a CLI flag value with a default.
 * @param {string[]} args - Raw CLI args.
 * @param {string} flag - Flag name.
 * @param {string} def - Default value.
 * @returns {string}
 */
function getArg(args, flag, def) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : def;
}

/**
 * Load a JSON file or return null with a warning.
 * @param {string} filePath - JSON file path.
 * @param {string} label - Label for log output.
 * @returns {Object|null}
 */
function load(filePath, label) {
  if (!filePath || !fs.existsSync(filePath)) {
    console.warn(`[WARN] ${label} file not found: ${filePath} — skipping`);
    return null;
  }
  let raw;
  try { raw = fs.readFileSync(filePath, 'utf8').trim(); } catch (e) {
    console.warn(`[WARN] Cannot read ${label}: ${e.message}`); return null;
  }
  if (!raw) { console.warn(`[WARN] ${label} is empty — skipping`); return null; }
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error(`[ERROR] Failed to parse ${label}: ${e.message}`);
    process.exit(1);
  }
}

/**
 * Resolve a path if present.
 * @param {string|undefined} p - File path.
 * @returns {string|undefined}
 */
function resolvePath(p) {
  return p ? path.resolve(p) : p;
}

/**
 * Normalize report JSON into display-ready shape.
 * @param {Object|null} report - Raw report.json data.
 * @returns {Object|null}
 */
function processReport(report) {
  if (!report) return null;
  const results = report.results || [];
  const failed  = results.filter(r => r.status !== 'success');
  const success = results.filter(r => r.status === 'success');

  // group failed by error type
  const errorGroups = {};
  for (const r of failed) {
    const key = r.error || 'Unknown error';
    if (!errorGroups[key]) errorGroups[key] = [];
    errorGroups[key].push(r);
  }

  // per-url timing for successful ones
  const times = success.map(r => r.time_ms).sort((a, b) => a - b);

  return {
    engine:     report.engine    || 'unknown',
    category:   report.category  || '',
    timestamp:  report.timestamp || '',
    stats:      report.stats     || {},
    results,
    failed,
    success,
    errorGroups,
    times,
  };
}

/**
 * Normalize resource samples for chart usage.
 * @param {Object[]|null} samples - Raw resource samples.
 * @returns {Object|null}
 */
function processSamples(samples) {
  if (!samples || !samples.length) return null;

  const ts0   = samples[0].ts;
  const tsLast = samples[samples.length - 1].ts;

  // Downsample to at most 600 points for chart performance
  const MAX_POINTS = 600;
  let pts = samples;
  if (samples.length > MAX_POINTS) {
    const step = Math.ceil(samples.length / MAX_POINTS);
    pts = samples.filter((_, i) => i % step === 0);
  }

  const labels       = pts.map(p => +((p.ts - ts0) / 1000).toFixed(1));
  const nodeCpu      = pts.map(p => p.node  ? +p.node.cpuPct.toFixed(2) : null);
  const nodeRss      = pts.map(p => p.node  ? +p.node.rssMb.toFixed(1)  : null);
  const nodeHeap     = pts.map(p => p.node  ? +p.node.heapUsedMb.toFixed(1) : null);
  const browserCpu   = pts.map(p => p.browserOs ? +p.browserOs.cpuPct.toFixed(2) : null);
  const browserMem   = pts.map(p => p.browserOs ? +p.browserOs.memoryMb.toFixed(1) : null);

  // summary stats
  function stats(arr) {
    const v = arr.filter(x => x !== null);
    if (!v.length) return {};
    const sorted = [...v].sort((a, b) => a - b);
    const avg = v.reduce((a, b) => a + b, 0) / v.length;
    return {
      avg: +avg.toFixed(2),
      max: +sorted[sorted.length - 1].toFixed(2),
      p95: +sorted[Math.floor(sorted.length * 0.95)].toFixed(2),
    };
  }

  return {
    durationSec: +((tsLast - ts0) / 1000).toFixed(1),
    count: samples.length,
    labels,
    nodeCpu, nodeRss, nodeHeap, browserCpu, browserMem,
    stats: {
      nodeCpu:    stats(nodeCpu),
      nodeRss:    stats(nodeRss),
      nodeHeap:   stats(nodeHeap),
      browserCpu: stats(browserCpu),
      browserMem: stats(browserMem),
    },
  };
}

/**
 * Build data objects for both engines.
 * @param {Object} params - Report and sample inputs.
 * @returns {Object}
 */
function buildReportData({ chromeReport, chromeSamples, obscuraReport, obscuraSamples }) {
  const chrome = processReport(chromeReport);
  const obscura = processReport(obscuraReport);
  const chromeRes = processSamples(chromeSamples);
  const obscuraRes = processSamples(obscuraSamples);

  return {
    chrome,
    obscura,
    chromeRes,
    obscuraRes,
  };
}

/**
 * Build a URL-level diff between Chrome and Obscura runs.
 * @param {Object|null} c - Chrome report data.
 * @param {Object|null} o - Obscura report data.
 * @returns {Object[]}
 */
function buildUrlDiff(c, o) {
  if (!c || !o) return [];
  const cMap = Object.fromEntries(c.results.map(r => [r.url, r]));
  const oMap = Object.fromEntries(o.results.map(r => [r.url, r]));
  const allUrls = [...new Set([...Object.keys(cMap), ...Object.keys(oMap)])];
  return allUrls.map(url => ({
    url,
    chrome:  cMap[url]  || null,
    obscura: oMap[url]  || null,
  }));
}
/**
 * Serialize run data for embedding in the HTML report.
 * @param {Object} params - Report and sample inputs.
 * @returns {string}
 */
function buildData({ chrome, obscura, chromeSamples, obscuraSamples }) {
  const urlDiff = buildUrlDiff(chrome, obscura);

  return JSON.stringify({
    chrome: chrome
      ? {
          engine: chrome.engine,
          stats: chrome.stats,
          timestamp: chrome.timestamp,
          category: chrome.category,
          failed: chrome.failed,
          errorGroups: chrome.errorGroups,
          times: chrome.times,
        }
      : null,
    obscura: obscura
      ? {
          engine: obscura.engine,
          stats: obscura.stats,
          timestamp: obscura.timestamp,
          category: obscura.category,
          failed: obscura.failed,
          errorGroups: obscura.errorGroups,
          times: obscura.times,
        }
      : null,
    chromeRes: chromeSamples || null,
    obscuraRes: obscuraSamples || null,
    urlDiff,
  });
}

/**
 * Generate a comparison report as an HTML file.
 * @param {Object} [options] - Report file options.
 * @returns {{ outFile: string, sizeKb: number }}
 */
export function generateReport(options = {}) {
  const chromeReportPath = resolvePath(options.chromeReport ?? DEFAULTS.chromeReport);
  const chromeSamplesPath = resolvePath(options.chromeSamples ?? DEFAULTS.chromeSamples);
  const obscuraReportPath = resolvePath(options.obscuraReport ?? DEFAULTS.obscuraReport);
  const obscuraSamplesPath = resolvePath(options.obscuraSamples ?? DEFAULTS.obscuraSamples);
  const outFile = resolvePath(options.outFile ?? DEFAULTS.outFile);

  const chromeReport = load(chromeReportPath, "Chrome report");
  const chromeSamples = load(chromeSamplesPath, "Chrome resource samples");
  const obscuraReport = load(obscuraReportPath, "Obscura report");
  const obscuraSamples = load(obscuraSamplesPath, "Obscura resource samples");

  if (!chromeReport && !obscuraReport) {
    throw new Error("No report files found. Provide at least one.");
  }

  const { chrome, obscura } = buildReportData({
    chromeReport,
    chromeSamples,
    obscuraReport,
    obscuraSamples,
  });

  const DATA = buildData({
    chrome,
    obscura,
    chromeSamples,
    obscuraSamples,
  });

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>Chrome vs Obscura — Run Comparison</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.2/dist/chart.umd.min.js"></script>
<style>
  /* ── Reset & base ── */
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --bg:       #0f1117;
    --surface:  #1a1d27;
    --surface2: #22263a;
    --border:   #2e3352;
    --chrome:   #4a9eff;
    --obscura:  #a259ff;
    --success:  #3ecf6e;
    --fail:     #ff5c5c;
    --warn:     #ffb347;
    --text:     #e2e8f0;
    --muted:    #8892a4;
    --radius:   12px;
    font-size: 16px;
  }
  body { background: var(--bg); color: var(--text); font-family: 'Inter', 'Segoe UI', system-ui, sans-serif; line-height: 1.7; }

  /* ── Layout ── */
  .page { width: 100%; max-width: 100%; padding: 0 0 80px; }

  /* ── Navbar ── */
  .navbar {
    position: sticky; top: 0; z-index: 100;
    width: 100%;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
  }
  .navbar-inner {
    padding: 0 48px;
    display: flex;
    flex-direction: column;
  }
  /* top row: title + meta */
  .navbar-top {
    text-align: center;
    padding: 28px 0 16px;
    border-bottom: 1px solid var(--border);
  }
  .navbar-title {
    font-size: 2.4rem;
    font-weight: 700;
    letter-spacing: -0.5px;
  }
  .navbar-title span.c { color: var(--chrome); }
  .navbar-title span.o { color: var(--obscura); }
  .navbar-meta {
    color: var(--muted);
    font-size: 1rem;
    margin-top: 8px;
  }

  /* tabs row: evenly fill full width, styled buttons */
  .navbar-tabs {
    display: flex;
    width: 100%;
  }
  .tab-btn {
    flex: 1;
    padding: 16px 12px;
    border: none;
    background: none;
    color: var(--muted);
    font-size: 1rem;
    font-weight: 500;
    cursor: pointer;
    border-bottom: 3px solid transparent;
    margin-bottom: -1px;
    transition: color .18s, border-color .18s, background .18s;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    white-space: nowrap;
  }
  .tab-btn .tab-icon { font-size: 1.1rem; line-height: 1; }
  .tab-btn .tab-label { font-size: 1rem; font-weight: 500; }
  .tab-btn:hover { color: var(--text); background: rgba(255,255,255,.04); }
  .tab-btn.active {
    color: var(--text);
    border-bottom-color: var(--chrome);
    background: rgba(74,158,255,.06);
  }
  .tab-btn.active .tab-icon { filter: drop-shadow(0 0 4px var(--chrome)); }

  .tab-pane { display: none; }
  .tab-pane.active { display: block; }

  /* ── Content area ── */
  .content { padding: 40px 48px 0; }

  /* ── Responsive: navbar ── */
  @media (max-width: 1024px) {
    .navbar-inner { padding: 0 28px; }
    .content { padding: 32px 28px 0; }
    .navbar-title { font-size: 1.15rem; }
  }
  @media (max-width: 768px) {
    .navbar-inner { padding: 0 16px; }
    .content { padding: 24px 16px 0; }
    .navbar-top { padding: 14px 0 10px; flex-direction: column; align-items: flex-start; gap: 10px; }
    .navbar-title { font-size: 1.05rem; }
    .navbar-meta { gap: 12px; }
    .tab-btn { padding: 12px 16px; font-size: .85rem; gap: 6px; }
    .tab-btn .tab-label { display: none; }
    .tab-btn .tab-icon { font-size: 1.2rem; }
  }
  @media (max-width: 480px) {
    .navbar-tabs { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    .tab-btn { padding: 12px 14px; }
  }

  /* ── Stat cards grid ── */
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 18px; margin-bottom: 36px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 24px 26px; }
  .card .label { font-size: .85rem; color: var(--muted); text-transform: uppercase; letter-spacing: .06em; margin-bottom: 8px; }
  .card .val   { font-size: 1.9rem; font-weight: 700; }
  .card .sub   { font-size: .9rem; color: var(--muted); margin-top: 4px; }
  .card.chrome-card  .val { color: var(--chrome); }
  .card.obscura-card .val { color: var(--obscura); }
  .card.neutral .val { color: var(--text); }

  /* ── Section header ── */
  .section-title { font-size: 1.15rem; font-weight: 600; margin: 40px 0 18px; display: flex; align-items: center; gap: 10px; }
  .section-title::before { content: ''; display: block; width: 5px; height: 20px; border-radius: 3px; background: var(--chrome); }
  .section-title.obscura::before { background: var(--obscura); }
  .section-title.both::before { background: linear-gradient(var(--chrome), var(--obscura)); }

  /* ── Comparison table (stats) ── */
  .cmp-table { width: 100%; border-collapse: collapse; }
  .cmp-table th, .cmp-table td { padding: 14px 18px; text-align: left; border-bottom: 1px solid var(--border); }
  .cmp-table th { color: var(--muted); font-size: .85rem; text-transform: uppercase; letter-spacing: .06em; font-weight: 500; }
  .cmp-table td { font-size: 1rem; }
  .cmp-table .metric { color: var(--muted); font-size: .95rem; }
  .cmp-table .chrome-val { color: var(--chrome); font-weight: 600; }
  .cmp-table .obscura-val { color: var(--obscura); font-weight: 600; }
  .cmp-table .better { background: rgba(62,207,110,.07); }
  .cmp-table .worse  { background: rgba(255,92,92,.07); }
  .badge-win  { display:inline-block; padding:3px 9px; border-radius:20px; font-size:.8rem; font-weight:700; background:rgba(62,207,110,.18); color:var(--success); margin-left:8px; }
  .badge-lose { display:inline-block; padding:3px 9px; border-radius:20px; font-size:.8rem; font-weight:700; background:rgba(255,92,92,.18); color:var(--fail); margin-left:8px; }

  /* ── Chart containers — single column, tall ── */
  .chart-grid { display: flex; flex-direction: column; gap: 28px; margin-bottom: 36px; }
  .chart-box { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 28px 32px; }
  .chart-box h3 { font-size: 1.05rem; font-weight: 600; margin-bottom: 20px; color: var(--text); letter-spacing: .01em; }
  .chart-wrap { position: relative; height: 340px; }

  /* ── Failed URLs ── */
  .fail-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 36px; }
  @media (max-width: 900px) { .fail-grid { grid-template-columns: 1fr; } }
  .fail-panel { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 24px 28px; }
  .fail-panel h3 { font-size: 1.05rem; font-weight: 700; margin-bottom: 18px; display: flex; align-items: center; gap: 10px; }
  .fail-panel h3 .dot { width: 12px; height: 12px; border-radius: 50%; }
  .fail-panel h3 .dot.chrome  { background: var(--chrome); }
  .fail-panel h3 .dot.obscura { background: var(--obscura); }
  .fail-item { padding: 14px 0; border-bottom: 1px solid var(--border); }
  .fail-item:last-child { border-bottom: none; }
  .fail-url  { font-size: .95rem; word-break: break-all; color: var(--text); margin-bottom: 6px; }
  .fail-err  { font-size: .88rem; color: var(--fail); font-weight: 500; }
  .fail-time { font-size: .84rem; color: var(--muted); margin-top: 4px; }
  .no-fails  { color: var(--success); font-size: 1rem; padding: 16px 0; }

  /* ── URL diff table ── */
  .url-table-wrap { overflow-x: auto; }
  .url-table { width: 100%; border-collapse: collapse; font-size: .95rem; }
  .url-table th { padding: 12px 16px; background: var(--surface2); color: var(--muted); text-transform: uppercase; letter-spacing: .06em; font-size: .82rem; font-weight: 500; position: sticky; top: 0; z-index: 1; }
  .url-table td { padding: 12px 16px; border-bottom: 1px solid var(--border); vertical-align: middle; }
  .url-table tr:hover td { background: var(--surface2); }
  .url-table .url-cell { max-width: 420px; word-break: break-all; }
  .url-table .url-cell a { color: var(--text); text-decoration: none; }
  .url-table .url-cell a:hover { color: var(--chrome); text-decoration: underline; }
  .status-ok   { color: var(--success); font-weight: 600; }
  .status-fail { color: var(--fail);    font-weight: 600; }
  .status-miss { color: var(--muted);   font-style: italic; }
  .time-faster { color: var(--success); }
  .time-slower { color: var(--fail); }
  .time-same   { color: var(--muted); }

  /* ── Resource stats summary row ── */
  .res-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; margin-bottom: 28px; }
  .res-chip { background: var(--surface2); border: 1px solid var(--border); border-radius: 10px; padding: 16px 18px; }
  .res-chip .label { font-size: .8rem; color: var(--muted); text-transform: uppercase; letter-spacing: .05em; }
  .res-chip .val   { font-size: 1.3rem; font-weight: 700; margin-top: 4px; }
  .res-chip .sub   { font-size: .84rem; color: var(--muted); margin-top: 2px; }

  /* ── Empty state ── */
  .empty { text-align: center; padding: 48px; color: var(--muted); font-size: 1rem; }

  /* ── Filter bar ── */
  .filter-bar { display: flex; gap: 12px; margin-bottom: 20px; align-items: center; flex-wrap: wrap; }
  .filter-bar input { background: var(--surface); border: 1px solid var(--border); color: var(--text); border-radius: 8px; padding: 10px 16px; font-size: .95rem; flex: 1; min-width: 240px; outline: none; }
  .filter-bar input:focus { border-color: var(--chrome); }
  .filter-bar select { background: var(--surface); border: 1px solid var(--border); color: var(--text); border-radius: 8px; padding: 10px 14px; font-size: .95rem; outline: none; }

  /* ── Pill ── */
  .pill { display:inline-block; padding:3px 10px; border-radius:20px; font-size:.8rem; font-weight:600; }
  .pill-chrome  { background:rgba(74,158,255,.15); color:var(--chrome); }
  .pill-obscura { background:rgba(162,89,255,.15); color:var(--obscura); }

  /* ── Responsive: content ── */
  @media (max-width: 1024px) {
    .navbar-inner { padding: 0 28px; }
    .content { padding: 32px 28px 0; }
    .navbar-title { font-size: 2rem; }
  }
  @media (max-width: 768px) {
    .navbar-inner { padding: 0 16px; }
    .content { padding: 24px 16px 0; }
    .navbar-title { font-size: 1.5rem; }
    .navbar-meta { font-size: .85rem; }
    .tab-btn .tab-label { display: none; }
    .tab-btn .tab-icon { font-size: 1.4rem; }
    .tab-btn { padding: 14px 8px; }
    .cards { grid-template-columns: 1fr 1fr; gap: 12px; }
    .card .val { font-size: 1.5rem; }
    .fail-grid { grid-template-columns: 1fr; }
    .cmp-table th, .cmp-table td { padding: 10px 12px; font-size: .88rem; }
    .chart-wrap { height: 260px; }
    .chart-box { padding: 18px 16px; }
    .res-summary { grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); }
    .url-table th, .url-table td { padding: 10px 10px; font-size: .85rem; }
    .filter-bar input { min-width: 160px; }
    .page { padding-bottom: 40px; }
  }
  @media (max-width: 480px) {
    .cards { grid-template-columns: 1fr; }
    .card .val { font-size: 1.4rem; }
    .cmp-table th:nth-child(4), .cmp-table td:nth-child(4) { display: none; }
    .url-table th:nth-child(1), .url-table td:nth-child(1) { display: none; }
    .chart-wrap { height: 220px; }
  }
</style>
</head>
<body>
<div class="page">

  <!-- ═══ NAVBAR ═══ -->
  <nav class="navbar">
    <div class="navbar-inner">
      <div class="navbar-top">
        <div class="navbar-title"><span class="c">Chrome</span> vs <span class="o">Obscura</span> — Run Comparison</div>
        <div class="navbar-meta" id="meta-line">Loading…</div>
      </div>
      <div class="navbar-tabs">
        <button class="tab-btn active" onclick="switchTab('stats', event)">
          <span class="tab-icon">📊</span><span class="tab-label">Stats</span>
        </button>
        <button class="tab-btn" onclick="switchTab('failed', event)">
          <span class="tab-icon">🚫</span><span class="tab-label">Failed Requests</span>
        </button>
        <button class="tab-btn" onclick="switchTab('resources', event)">
          <span class="tab-icon">💻</span><span class="tab-label">CPU &amp; RAM</span>
        </button>
        <button class="tab-btn" onclick="switchTab('urls', event)">
          <span class="tab-icon">🔗</span><span class="tab-label">URL Breakdown</span>
        </button>
      </div>
    </div>
  </nav>

  <div class="content">

  <!-- ═══════════════════════ STATS TAB ═══════════════════════ -->
  <div id="tab-stats" class="tab-pane active">
    <div class="cards" id="summary-cards"></div>
    <div class="section-title both">Detailed Metrics Comparison</div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;">
      <table class="cmp-table" id="cmp-table">
        <thead>
          <tr>
            <th>Metric</th>
            <th><span class="pill pill-chrome">Chrome</span></th>
            <th><span class="pill pill-obscura">Obscura</span></th>
            <th>Delta</th>
          </tr>
        </thead>
        <tbody id="cmp-body"></tbody>
      </table>
    </div>
  </div>

  <!-- ═══════════════════════ FAILED TAB ════════════════════════ -->
  <div id="tab-failed" class="tab-pane">
    <div class="fail-grid" id="fail-grid"></div>
  </div>

  <!-- ═══════════════════════ RESOURCES TAB ════════════════════ -->
  <div id="tab-resources" class="tab-pane">
    <div id="res-summaries"></div>
    <div class="chart-grid" id="chart-grid"></div>
  </div>

  <!-- ═══════════════════════ URL BREAKDOWN TAB ════════════════ -->
  <div id="tab-urls" class="tab-pane">
    <div class="filter-bar">
      <input id="url-search" placeholder="Filter by URL…" oninput="filterTable()"/>
      <select id="status-filter" onchange="filterTable()">
        <option value="all">All statuses</option>
        <option value="success">Success only</option>
        <option value="failed">Failed only</option>
        <option value="diff">Status differs</option>
      </select>
    </div>
    <div class="url-table-wrap">
      <table class="url-table">
        <thead>
          <tr>
            <th>#</th>
            <th>URL</th>
            <th><span class="pill pill-chrome">Chrome</span> status</th>
            <th><span class="pill pill-chrome">Chrome</span> time</th>
            <th><span class="pill pill-obscura">Obscura</span> status</th>
            <th><span class="pill pill-obscura">Obscura</span> time</th>
            <th>Δ time</th>
          </tr>
        </thead>
        <tbody id="url-tbody"></tbody>
      </table>
    </div>
  </div>

  </div><!-- .content -->
</div><!-- .page -->

<script>
// ══════════════════════════════════════════════════════════════
//  Embedded data
// ══════════════════════════════════════════════════════════════
const RAW = ${DATA};

// ══════════════════════════════════════════════════════════════
//  Tab switching
// ══════════════════════════════════════════════════════════════
let chartsBuilt = false;
function switchTab(id, evt) {
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.getElementById('tab-' + id).classList.add('active');
  const btn = evt ? evt.currentTarget : document.querySelector('.tab-btn');
  btn.classList.add('active');
  if (id === 'resources' && !chartsBuilt) { buildCharts(); chartsBuilt = true; }
}

// ══════════════════════════════════════════════════════════════
//  Helpers
// ══════════════════════════════════════════════════════════════
function fmt(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms >= 60000) return (ms/60000).toFixed(1) + ' min';
  if (ms >= 1000)  return (ms/1000).toFixed(1) + ' s';
  return ms.toFixed(0) + ' ms';
}
function fmtMb(mb) { return mb === null ? '—' : mb.toFixed(1) + ' MB'; }
function fmtPct(p) { return p === null ? '—' : p.toFixed(1) + '%'; }
function deltaLabel(c, o, lowerBetter = true) {
  if (c === null || o === null) return '—';
  const diff = c - o; // chrome minus obscura
  if (Math.abs(diff) < 0.5) return '<span style="color:var(--muted)">≈ same</span>';
  const sign  = diff > 0 ? '+' : '';
  const pct   = ((diff / (o || 1)) * 100).toFixed(1);
  const color = (lowerBetter ? diff > 0 : diff < 0) ? 'var(--fail)' : 'var(--success)';
  return \`<span style="color:\${color}">\${sign}\${pct}%</span>\`;
}
function winBadge(c, o, lowerBetter = true) {
  if (c === null || o === null) return '';
  const chromeWins = lowerBetter ? c < o : c > o;
  return chromeWins
    ? '<span class="badge-win">Chrome wins</span>'
    : '<span class="badge-lose">Obscura wins</span>';
}

// ══════════════════════════════════════════════════════════════
//  Process resource samples client-side (lightweight)
// ══════════════════════════════════════════════════════════════
function processSamples(samples) {
  if (!samples || !samples.length) return null;
  const MAX = 600;
  const step = Math.max(1, Math.ceil(samples.length / MAX));
  const pts  = samples.filter((_, i) => i % step === 0);
  const ts0  = samples[0].ts;
  const labels    = pts.map(p => +((p.ts - ts0)/1000).toFixed(1));
  const nodeCpu   = pts.map(p => p.node      ? +p.node.cpuPct.toFixed(2)      : null);
  const nodeRss   = pts.map(p => p.node      ? +p.node.rssMb.toFixed(1)       : null);
  const nodeHeap  = pts.map(p => p.node      ? +p.node.heapUsedMb.toFixed(1)  : null);
  const bCpu      = pts.map(p => p.browserOs ? +p.browserOs.cpuPct.toFixed(2) : null);
  const bMem      = pts.map(p => p.browserOs ? +p.browserOs.memoryMb.toFixed(1): null);

  function stats(arr) {
    const v = arr.filter(x => x !== null);
    if (!v.length) return { avg:0, max:0, p95:0 };
    const s = [...v].sort((a,b)=>a-b);
    return { avg: +(v.reduce((a,b)=>a+b,0)/v.length).toFixed(2), max: s[s.length-1], p95: s[Math.floor(s.length*.95)] };
  }

  return {
    durationSec: +((samples[samples.length-1].ts - ts0)/1000).toFixed(1),
    count: samples.length,
    labels, nodeCpu, nodeRss, nodeHeap, bCpu, bMem,
    stats: { nodeCpu:stats(nodeCpu), nodeRss:stats(nodeRss), nodeHeap:stats(nodeHeap), bCpu:stats(bCpu), bMem:stats(bMem) },
  };
}

const cRes = processSamples(RAW.chromeRes);
const oRes = processSamples(RAW.obscuraRes);

// ══════════════════════════════════════════════════════════════
//  META LINE
// ══════════════════════════════════════════════════════════════
function buildMeta() {
  const parts = [];
  if (RAW.chrome)  parts.push(\`Chrome run: \${new Date(RAW.chrome.timestamp).toLocaleString()} · \${RAW.chrome.category}\`);
  if (RAW.obscura) parts.push(\`Obscura run: \${new Date(RAW.obscura.timestamp).toLocaleString()} · \${RAW.obscura.category}\`);
  document.getElementById('meta-line').textContent = parts.join('   |   ');
}

// ══════════════════════════════════════════════════════════════
//  STATS TAB
// ══════════════════════════════════════════════════════════════
function buildStats() {
  const c = RAW.chrome;
  const o = RAW.obscura;

  // Summary cards
  const cards = document.getElementById('summary-cards');
  function card(label, cv, ov, fmt, cls) {
    return \`
    <div class="card chrome-card">
      <div class="label">Chrome · \${label}</div>
      <div class="val">\${cv !== null ? fmt(cv) : '—'}</div>
    </div>
    <div class="card obscura-card">
      <div class="label">Obscura · \${label}</div>
      <div class="val">\${ov !== null ? fmt(ov) : '—'}</div>
    </div>\`;
  }

  const cTotal  = c ? c.stats.total  : null;
  const oTotal  = o ? o.stats.total  : null;
  const cFailed = c ? c.stats.failed : null;
  const oFailed = o ? o.stats.failed : null;
  const cSucc   = c ? c.stats.success : null;
  const oSucc   = o ? o.stats.success : null;
  const cRate   = c ? (c.stats.success / c.stats.total * 100).toFixed(1) + '%' : '—';
  const oRate   = o ? (o.stats.success / o.stats.total * 100).toFixed(1) + '%' : '—';
  const cAvg    = c ? c.stats.per_url?.avg_ms : null;
  const oAvg    = o ? o.stats.per_url?.avg_ms : null;

  cards.innerHTML = \`
    <div class="card chrome-card"><div class="label">Chrome · Total URLs</div><div class="val">\${cTotal ?? '—'}</div></div>
    <div class="card obscura-card"><div class="label">Obscura · Total URLs</div><div class="val">\${oTotal ?? '—'}</div></div>
    <div class="card chrome-card"><div class="label">Chrome · Success Rate</div><div class="val">\${cRate}</div><div class="sub">\${cSucc ?? '—'} / \${cTotal ?? '—'}</div></div>
    <div class="card obscura-card"><div class="label">Obscura · Success Rate</div><div class="val">\${oRate}</div><div class="sub">\${oSucc ?? '—'} / \${oTotal ?? '—'}</div></div>
    <div class="card chrome-card"><div class="label">Chrome · Avg Time/URL</div><div class="val">\${cAvg ? fmt(cAvg) : '—'}</div></div>
    <div class="card obscura-card"><div class="label">Obscura · Avg Time/URL</div><div class="val">\${oAvg ? fmt(oAvg) : '—'}</div></div>
  \`;

  // Comparison table rows
  const rows = [
    { label: 'Total URLs processed',         cv: c?.stats.total,                ov: o?.stats.total,                fmtFn: v=>v,          lo: false },
    { label: 'Successful',                   cv: c?.stats.success,              ov: o?.stats.success,              fmtFn: v=>v,          lo: false },
    { label: 'Failed',                       cv: c?.stats.failed,               ov: o?.stats.failed,               fmtFn: v=>v,          lo: true  },
    { label: 'Success rate',                 cv: c ? c.stats.success/c.stats.total*100 : null, ov: o ? o.stats.success/o.stats.total*100 : null, fmtFn: v=>v.toFixed(1)+'%', lo: false },
    { label: '─── Per-URL timing ───',       cv: null, ov: null, sep: true },
    { label: 'Avg time/URL',                 cv: c?.stats.per_url?.avg_ms,      ov: o?.stats.per_url?.avg_ms,      fmtFn: fmt,           lo: true  },
    { label: 'Median time/URL',              cv: c?.stats.per_url?.median_ms,   ov: o?.stats.per_url?.median_ms,   fmtFn: fmt,           lo: true  },
    { label: 'Min time/URL',                 cv: c?.stats.per_url?.min_ms,      ov: o?.stats.per_url?.min_ms,      fmtFn: fmt,           lo: true  },
    { label: 'Max time/URL',                 cv: c?.stats.per_url?.max_ms,      ov: o?.stats.per_url?.max_ms,      fmtFn: fmt,           lo: true  },
    { label: 'P95 time/URL',                 cv: c?.stats.per_url?.p95_ms,      ov: o?.stats.per_url?.p95_ms,      fmtFn: fmt,           lo: true  },
    { label: 'Total URL processing time',    cv: c?.stats.per_url?.total_ms,    ov: o?.stats.per_url?.total_ms,    fmtFn: fmt,           lo: true  },
    { label: '─── Test elapsed ───',         cv: null, ov: null, sep: true },
    { label: 'Total elapsed',                cv: c?.stats.test_elapsed?.total_ms,   ov: o?.stats.test_elapsed?.total_ms,   fmtFn: fmt, lo: true  },
    { label: 'Overhead',                     cv: c?.stats.test_elapsed?.overhead_ms,ov: o?.stats.test_elapsed?.overhead_ms,fmtFn: fmt, lo: true  },
    { label: 'Recycle time',                 cv: c?.stats.test_elapsed?.recycle_ms, ov: o?.stats.test_elapsed?.recycle_ms, fmtFn: fmt, lo: true  },
    { label: 'Throughput (URLs/min)',         cv: c?.stats.test_elapsed?.throughput_urls_per_min, ov: o?.stats.test_elapsed?.throughput_urls_per_min, fmtFn: v=>v, lo: false },
  ];

  const tbody = document.getElementById('cmp-body');
  tbody.innerHTML = rows.map(row => {
    if (row.sep) return \`<tr><td colspan="4" style="padding:6px 14px;color:var(--muted);font-size:.78rem;background:var(--surface2);">\${row.label}</td></tr>\`;
    const cv = row.cv ?? null;
    const ov = row.ov ?? null;
    const cvStr = cv !== null ? row.fmtFn(cv) : '—';
    const ovStr = ov !== null ? row.fmtFn(ov) : '—';
    return \`<tr>
      <td class="metric">\${row.label}</td>
      <td class="chrome-val">\${cvStr}\${winBadge(cv, ov, row.lo)}</td>
      <td class="obscura-val">\${ovStr}</td>
      <td>\${deltaLabel(cv, ov, row.lo)}</td>
    </tr>\`;
  }).join('');
}

// ══════════════════════════════════════════════════════════════
//  FAILED REQUESTS TAB
// ══════════════════════════════════════════════════════════════
function buildFailed() {
  function panel(engine, data, cls) {
    if (!data) return \`<div class="fail-panel"><h3><span class="dot \${cls}"></span>\${engine} — no data</h3><p class="empty">No report loaded.</p></div>\`;
    const list = data.failed;
    const failHtml = list.length === 0
      ? '<p class="no-fails">✓ No failed requests</p>'
      : list.map(r => \`
          <div class="fail-item">
            <div class="fail-url"><a href="\${r.url}" target="_blank" rel="noopener">\${r.url}</a></div>
            <div class="fail-err">\${r.error || 'Unknown error'}</div>
            <div class="fail-time">⏱ \${fmt(r.time_ms)}</div>
          </div>\`).join('');

    // group by error type
    const groups = data.errorGroups;
    const groupHtml = Object.entries(groups).map(([err, items]) =>
      \`<div style="margin-top:14px;">
        <div style="font-size:.75rem;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px;">\${err} (\${items.length})</div>
        \${items.map(r=>\`<div class="fail-item"><div class="fail-url"><a href="\${r.url}" target="_blank" rel="noopener">\${r.url}</a></div><div class="fail-time">⏱ \${fmt(r.time_ms)}</div></div>\`).join('')}
      </div>\`
    ).join('');

    return \`<div class="fail-panel">
      <h3><span class="dot \${cls}"></span>\${engine} — \${list.length} failed / \${data.stats.total} total</h3>
      \${list.length === 0 ? '<p class="no-fails">✓ No failed requests</p>' : groupHtml}
    </div>\`;
  }
  document.getElementById('fail-grid').innerHTML =
    panel('Chrome',  RAW.chrome,  'chrome') +
    panel('Obscura', RAW.obscura, 'obscura');
}

// ══════════════════════════════════════════════════════════════
//  RESOURCES TAB — Chart.js graphs
// ══════════════════════════════════════════════════════════════
function buildCharts() {
  const grid = document.getElementById('chart-grid');
  const summaries = document.getElementById('res-summaries');

  // Summary chips
  function chips(label, res, cls, color) {
    if (!res) return '';
    const s = res.stats;
    return \`<div style="margin-bottom:16px;">
      <div class="section-title \${cls}" style="margin-top:0;">\${label} Resources</div>
      <div class="res-summary">
        <div class="res-chip"><div class="label">Node CPU avg</div><div class="val" style="color:\${color}">\${fmtPct(s.nodeCpu.avg)}</div><div class="sub">p95: \${fmtPct(s.nodeCpu.p95)} · max: \${fmtPct(s.nodeCpu.max)}</div></div>
        <div class="res-chip"><div class="label">Node RSS avg</div><div class="val" style="color:\${color}">\${fmtMb(s.nodeRss.avg)}</div><div class="sub">max: \${fmtMb(s.nodeRss.max)}</div></div>
        <div class="res-chip"><div class="label">Node Heap avg</div><div class="val" style="color:\${color}">\${fmtMb(s.nodeHeap.avg)}</div><div class="sub">max: \${fmtMb(s.nodeHeap.max)}</div></div>
        <div class="res-chip"><div class="label">Browser CPU avg</div><div class="val" style="color:\${color}">\${fmtPct(s.bCpu.avg)}</div><div class="sub">p95: \${fmtPct(s.bCpu.p95)} · max: \${fmtPct(s.bCpu.max)}</div></div>
        <div class="res-chip"><div class="label">Browser Mem avg</div><div class="val" style="color:\${color}">\${fmtMb(s.bMem.avg)}</div><div class="sub">max: \${fmtMb(s.bMem.max)}</div></div>
        <div class="res-chip"><div class="label">Duration</div><div class="val" style="color:\${color}">\${res.durationSec}s</div><div class="sub">\${res.count} samples</div></div>
      </div>
    </div>\`;
  }

  summaries.innerHTML = chips('Chrome', cRes, '', '#4a9eff') + chips('Obscura', oRes, 'obscura', '#a259ff');

  // Chart definitions: [title, canvasId, dataFn]
  const chartDefs = [
    {
      title: 'Node CPU %',
      id: 'ch-node-cpu',
      datasets: [
        cRes ? { label: 'Chrome Node CPU', data: cRes.nodeCpu, labels: cRes.labels, color: '#4a9eff' } : null,
        oRes ? { label: 'Obscura Node CPU', data: oRes.nodeCpu, labels: oRes.labels, color: '#a259ff' } : null,
      ].filter(Boolean),
      yLabel: 'CPU %',
    },
    {
      title: 'Browser/OS CPU %',
      id: 'ch-browser-cpu',
      datasets: [
        cRes ? { label: 'Chrome Browser CPU', data: cRes.bCpu, labels: cRes.labels, color: '#4a9eff' } : null,
        oRes ? { label: 'Obscura Browser CPU', data: oRes.bCpu, labels: oRes.labels, color: '#a259ff' } : null,
      ].filter(Boolean),
      yLabel: 'CPU %',
    },
    {
      title: 'Node RSS Memory (MB)',
      id: 'ch-node-rss',
      datasets: [
        cRes ? { label: 'Chrome Node RSS', data: cRes.nodeRss, labels: cRes.labels, color: '#4a9eff' } : null,
        oRes ? { label: 'Obscura Node RSS', data: oRes.nodeRss, labels: oRes.labels, color: '#a259ff' } : null,
      ].filter(Boolean),
      yLabel: 'MB',
    },
    {
      title: 'Browser/OS Memory (MB)',
      id: 'ch-browser-mem',
      datasets: [
        cRes ? { label: 'Chrome Browser Mem', data: cRes.bMem, labels: cRes.labels, color: '#4a9eff' } : null,
        oRes ? { label: 'Obscura Browser Mem', data: oRes.bMem, labels: oRes.labels, color: '#a259ff' } : null,
      ].filter(Boolean),
      yLabel: 'MB',
    },
    {
      title: 'Node Heap Used (MB)',
      id: 'ch-node-heap',
      datasets: [
        cRes ? { label: 'Chrome Heap Used', data: cRes.nodeHeap, labels: cRes.labels, color: '#4a9eff' } : null,
        oRes ? { label: 'Obscura Heap Used', data: oRes.nodeHeap, labels: oRes.labels, color: '#a259ff' } : null,
      ].filter(Boolean),
      yLabel: 'MB',
    },
  ];

  const gridHtml = chartDefs.map(def => \`
    <div class="chart-box">
      <h3>\${def.title}</h3>
      <div class="chart-wrap"><canvas id="\${def.id}"></canvas></div>
    </div>\`).join('');
  grid.innerHTML = gridHtml;

  // Common chart options
  function makeChart(def) {
    if (!def.datasets.length) return;
    const ctx = document.getElementById(def.id).getContext('2d');

    // Align datasets to the same time axis (use each dataset's own labels)
    const chartDatasets = def.datasets.map(ds => ({
      label: ds.label,
      data: ds.labels.map((x, i) => ({ x, y: ds.data[i] })),
      borderColor: ds.color,
      backgroundColor: ds.color + '22',
      fill: false,
      borderWidth: 1.5,
      pointRadius: 0,
      tension: 0.3,
      spanGaps: true,
    }));

    new Chart(ctx, {
      type: 'line',
      data: { datasets: chartDatasets },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: {
            type: 'linear',
            title: { display: true, text: 'Time (s)', color: '#8892a4', font: { size: 13 } },
            ticks: { color: '#8892a4', font: { size: 12 }, maxTicksLimit: 10 },
            grid: { color: '#2e3352' },
          },
          y: {
            title: { display: true, text: def.yLabel, color: '#8892a4', font: { size: 13 } },
            ticks: { color: '#8892a4', font: { size: 12 } },
            grid: { color: '#2e3352' },
            beginAtZero: true,
          },
        },
        plugins: {
          legend: { labels: { color: '#e2e8f0', font: { size: 13 }, boxWidth: 14 } },
          tooltip: {
            backgroundColor: '#1a1d27',
            borderColor: '#2e3352',
            borderWidth: 1,
            titleColor: '#e2e8f0',
            bodyColor: '#8892a4',
            callbacks: {
              title: items => 't = ' + items[0].parsed.x + 's',
            },
          },
        },
      },
    });
  }

  chartDefs.forEach(makeChart);
}

// ══════════════════════════════════════════════════════════════
//  URL BREAKDOWN TAB
// ══════════════════════════════════════════════════════════════
let urlRows = [];
function buildUrlTable() {
  urlRows = RAW.urlDiff;
  renderUrlTable(urlRows);
}

function renderUrlTable(rows) {
  const tbody = document.getElementById('url-tbody');
  if (!rows.length) { tbody.innerHTML = '<tr><td colspan="7" class="empty">No URL data.</td></tr>'; return; }

  tbody.innerHTML = rows.map((row, i) => {
    const c = row.chrome;
    const o = row.obscura;
    const cStatus = c ? (c.status === 'success' ? '<span class="status-ok">✓ success</span>' : \`<span class="status-fail">✗ \${c.status}</span>\`) : '<span class="status-miss">—</span>';
    const oStatus = o ? (o.status === 'success' ? '<span class="status-ok">✓ success</span>' : \`<span class="status-fail">✗ \${o.status}</span>\`) : '<span class="status-miss">—</span>';
    const cTime = c ? fmt(c.time_ms) : '—';
    const oTime = o ? fmt(o.time_ms) : '—';
    let delta = '—';
    if (c && o) {
      const diff = c.time_ms - o.time_ms;
      const pct  = (diff / o.time_ms * 100).toFixed(1);
      const sign = diff > 0 ? '+' : '';
      const cls  = diff > 500 ? 'time-slower' : diff < -500 ? 'time-faster' : 'time-same';
      delta = \`<span class="\${cls}">\${sign}\${pct}%</span>\`;
    }
    const shortUrl = row.url.replace(/^https?:\\/\\//, '').replace(/\\/+$/, '');
    return \`<tr data-url="\${row.url}" data-cs="\${c?.status||''}" data-os="\${o?.status||''}">
      <td style="color:var(--muted)">\${i+1}</td>
      <td class="url-cell"><a href="\${row.url}" target="_blank" rel="noopener" title="\${row.url}">\${shortUrl}</a></td>
      <td>\${cStatus}</td>
      <td style="font-variant-numeric:tabular-nums">\${cTime}</td>
      <td>\${oStatus}</td>
      <td style="font-variant-numeric:tabular-nums">\${oTime}</td>
      <td>\${delta}</td>
    </tr>\`;
  }).join('');
}

function filterTable() {
  const q      = document.getElementById('url-search').value.toLowerCase();
  const status = document.getElementById('status-filter').value;
  const filtered = urlRows.filter(row => {
    if (q && !row.url.toLowerCase().includes(q)) return false;
    if (status === 'success') return row.chrome?.status === 'success' && row.obscura?.status === 'success';
    if (status === 'failed')  return row.chrome?.status !== 'success' || row.obscura?.status !== 'success';
    if (status === 'diff')    return (row.chrome?.status || 'missing') !== (row.obscura?.status || 'missing');
    return true;
  });
  renderUrlTable(filtered);
}

// ══════════════════════════════════════════════════════════════
//  Init
// ══════════════════════════════════════════════════════════════
buildMeta();
buildStats();
buildFailed();
buildUrlTable();
</script>
</body>
  </html>`;

  fs.writeFileSync(outFile, html, "utf8");
  return { outFile, sizeKb: +(html.length / 1024).toFixed(1) };
}

/**
 * CLI wrapper for report generation.
 * @returns {void}
 */
function runCli() {
  const args = process.argv.slice(2);
  const options = {
    chromeReport: getArg(args, "--chrome-report", DEFAULTS.chromeReport),
    chromeSamples: getArg(args, "--chrome-samples", DEFAULTS.chromeSamples),
    obscuraReport: getArg(args, "--obscura-report", DEFAULTS.obscuraReport),
    obscuraSamples: getArg(args, "--obscura-samples", DEFAULTS.obscuraSamples),
    outFile: getArg(args, "--out", DEFAULTS.outFile),
  };

  try {
    const result = generateReport(options);
    console.log(`✅ Report written to: ${result.outFile}  (${result.sizeKb} KB)`);
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  }
}

/**
 * Execute CLI when invoked directly.
 */
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}