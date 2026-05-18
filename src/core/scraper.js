import path from "path";
import { Config } from "../../config.js";
import { Logger } from "../utils/logger.js";
import { Renderer } from "./renderer.js";
import { HTMLParser } from "./parser.js";
import { Storage } from "./storage.js";
import { computeStats } from "./stats.js";
import { recycleObscura } from "./obscura.js";
import { isWorkerStuck } from "./renderer.js";
import { ResourceSampler } from "./resource_sampler.js";

/**
 * Orchestrates scraping runs and report storage.
 */
export class Scraper {
  #renderer = new Renderer();
  #parser = new HTMLParser();
  #storage = new Storage();
  #running = false;

  /**
   * Start renderer resources for a run.
   * @returns {Promise<void>}
   */
  async start() {
    if (this.#running) return;
    await this.#renderer.start();
    this.#running = true;
    Logger.info(`Scraper started [engine=${Config.ENGINE}]`);
  }

  /**
   * Stop renderer resources for a run.
   * @returns {Promise<void>}
   */
  async stop() {
    if (!this.#running) return;
    await this.#renderer.stop();
    this.#running = false;
  }

  /**
   * Scrape a single URL and write output files.
   * @param {string} url - Target URL.
   * @returns {Promise<Object>}
   */
  async scrapeOne(url) {
    if (!this.#running) await this.start();

    Logger.section("Single URL");
    Logger.info(`URL: ${url}`);

    // ── Resource sampler — starts before testStart, stops after testEnd ───────
    const sampler = new ResourceSampler(200);
    await sampler.attach(this.#renderer.getBrowser());

    const testStart = Date.now();
    const categoryDir = await this.#storage.getCategoryDir("single");
    const urlId = Storage.urlId(url);
    const urlDir = await this.#storage.getUrlDir(categoryDir, urlId);

    const result = await this.#renderer.render(url, { urlDir });
    const entry = await this.#buildEntry(result, url, urlId, "single", urlDir);

    const testEnd = Date.now();
    const timing = computeStats(
      [entry.timeMs],
      entry.timeMs,
      testStart,
      testEnd,
      entry.status === "success" ? 1 : 0,
      0
    );

    // Stop sampler after timing closure — no interference with stats
    const resourceSamples = await sampler.stop();

    await this.#storage.saveReport(categoryDir, [entry], timing);

    // Save resource samples alongside report — completely separate file
    if (resourceSamples.length > 0) {
      await this.#storage.saveJson(categoryDir, "resource_samples.json", resourceSamples);
      Logger.info(`[ResourceSampler] Saved ${resourceSamples.length} samples → resource_samples.json`);
    }

    Logger.stats(timing);

    return entry;
  }

  /**
   * Scrape all URLs from a CSV file.
   * @param {string} csvPath - Absolute or relative CSV path.
   * @returns {Promise<Object[]>}
   */
  async scrapeCsv(csvPath) {
    if (!this.#running) await this.start();

    const { CsvReader } = await import("./csv_reader.js");
    const reader = new CsvReader(csvPath);
    const urls = await reader.getUrls();

    if (urls.length === 0) {
      Logger.warn(`No URLs found in: ${csvPath}`);
      return [];
    }

    const category = path.basename(csvPath, path.extname(csvPath));
    const categoryDir = await this.#storage.getCategoryDir(category);

    Logger.section(`CSV Scrape — ${category}`);
    Logger.info(`Engine : ${Config.ENGINE}`);
    Logger.info(`URLs   : ${urls.length}`);
    Logger.info(`Output : ${categoryDir}`);

    const entries = [];

    // ── Resource sampler ──────────────────────────────────────────────────────
    const sampler = new ResourceSampler(200);
    await sampler.attach(this.#renderer.getBrowser());
    
    const testStart = Date.now();
    let totalRecycleTimeMs = 0;

    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      const urlId = Storage.urlId(url);
      const urlDir = await this.#storage.getUrlDir(categoryDir, urlId);

      Logger.info(`[${i + 1}/${urls.length}] ${url}`);

      const result = await this.#renderer.render(url, { urlDir });

      // Handle Obscura recycling without affecting per-URL timing
      if (!result.success && Config.ENGINE === "obscura") {
        const reason = isWorkerStuck(result.error) ? "Worker stuck" : "Render failed";
        Logger.warn(`${reason} on [${i + 1}/${urls.length}] ${url} — recycling Obscura`);

        const recycleStart = Date.now();
        try {
          await recycleObscura();
          await this.#renderer.reconnectBrowser();
          
          // Obscura spawned a new process — refresh the sampler PID.
          const { getObscuraPid } = await import("./obscura.js");
          sampler.updateBrowserPid(getObscuraPid());
        } catch (recycleErr) {
          Logger.error(`Obscura recycle failed: ${recycleErr.message}`);
        }
        totalRecycleTimeMs += Date.now() - recycleStart;
      }

      const entry = await this.#buildEntry(result, url, urlId, category, urlDir);
      entries.push(entry);
      Logger.progress(i + 1, urls.length);
    }

    const testEnd = Date.now();
    const allTimes = entries.map((e) => e.timeMs);
    const perUrlTotal = allTimes.reduce((acc, t) => acc + t, 0);
    const successCount = entries.filter((e) => e.status === "success").length;

    const timing = computeStats(
      allTimes,
      perUrlTotal,
      testStart,
      testEnd,
      successCount,
      totalRecycleTimeMs
    );

    // Stop sampler after timing closure — its teardown time does not affect any stat
    const resourceSamples = await sampler.stop();

    await this.#storage.saveReport(categoryDir, entries, timing);

    // Save resource samples alongside report — completely separate file
    if (resourceSamples.length > 0) {
      await this.#storage.saveJson(categoryDir, "resource_samples.json", resourceSamples);
      Logger.info(`[ResourceSampler] Saved ${resourceSamples.length} samples → resource_samples.json`);
    }

    Logger.stats(timing);

    return entries;
  }

  /**
   * Build a report entry and write per-URL artifacts.
   * @param {Object} result - Renderer output.
   * @param {string} url - Target URL.
   * @param {string} urlId - Hash id for the URL.
   * @param {string} category - Output category.
   * @param {string} urlDir - Output directory for the URL.
   * @returns {Promise<Object>}
   * @private
   */
  async #buildEntry(result, url, urlId, category, urlDir) {
    if (!result.success) {
      Logger.warn(`Failed: ${url} — ${result.error}`);
      return {
        url,
        id: urlId,
        status: "failed",
        error: result.error,
        renderedPath: null,
        parsedPath: null,
        eventPath: null,
        metricsPath: null,
        harPath: null,
        timeMs: result.timeTakenMs,
      };
    }

    const parsed = this.#parser.parse(result.html);
    const htmlPaths = await this.#storage.saveHtml(urlDir, result.html, parsed);

    const eventPath = result.eventStats
      ? await this.#storage.saveJson(urlDir, "event_stats.json", result.eventStats)
      : null;

    const metricsPath = result.domMetrics
      ? await this.#storage.saveJson(urlDir, "dom_metrics.json", result.domMetrics)
      : null;

    Logger.info(`Saved  : ${htmlPaths.raw}`);
    Logger.info(`Time   : ${result.timeTakenMs}ms | nodes=${result.domMetrics?.domNodes ?? "?"} text=${result.domMetrics?.textLengthChars ?? "?"}chars`);

    return {
      url,
      id: urlId,
      status: "success",
      error: null,
      renderedPath: `${category}/${urlId}/raw.html`,
      parsedPath: `${category}/${urlId}/parsed.html`,
      eventPath: eventPath ? `${category}/${urlId}/event_stats.json` : null,
      metricsPath: metricsPath ? `${category}/${urlId}/dom_metrics.json` : null,
      harPath: result.harWritten ? `${category}/${urlId}/network.har` : null,
      timeMs: result.timeTakenMs,
    };
  }
}