import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { Config } from "../../config.js";

/**
 * Handles output directory creation and file persistence.
 */
export class Storage {
  /**
   * @param {string} outputDir - Root output directory.
   */
  constructor(outputDir = Config.OUTPUT_DIR) {
    this.outputDir = outputDir;
  }

  /**
   * Create a short hash id for a URL.
   * @param {string} url - Target URL.
   * @returns {string}
   */
  static urlId(url) {
    return crypto.createHash("md5").update(url).digest("hex").slice(0, 8);
  }

  /**
   * Create or reset a category folder for a run.
   * @param {string} category - Category name.
   * @returns {Promise<string>}
   */
  async getCategoryDir(category) {
    const dir = path.join(this.outputDir, Config.ENGINE, category);
    const exists = await fs.access(dir).then(() => true).catch(() => false);

    if (exists) {
      const files = await fs.readdir(dir).catch(() => []);
      if (files.length > 0) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }

    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  /**
   * Create a per-URL folder inside a category.
   * @param {string} categoryDir - Category directory.
   * @param {string} urlId - URL hash id.
   * @returns {Promise<string>}
   */
  async getUrlDir(categoryDir, urlId) {
    const dir = path.join(categoryDir, urlId);
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  /**
   * Write raw and parsed HTML.
   * @param {string} urlDir - URL output directory.
   * @param {string} raw - Raw HTML.
   * @param {string} parsed - Parsed HTML.
   * @returns {Promise<{raw: string, parsed: string}>}
   */
  async saveHtml(urlDir, raw, parsed) {
    const rawPath = path.join(urlDir, "raw.html");
    const parsedPath = path.join(urlDir, "parsed.html");
    await Promise.all([
      fs.writeFile(rawPath, raw, "utf-8"),
      fs.writeFile(parsedPath, parsed, "utf-8"),
    ]);
    return { raw: rawPath, parsed: parsedPath };
  }

  /**
   * Write a JSON file.
   * @param {string} urlDir - URL output directory.
   * @param {string} filename - JSON filename.
   * @param {Object} data - JSON data.
   * @returns {Promise<string>}
   */
  async saveJson(urlDir, filename, data) {
    const filePath = path.join(urlDir, filename);
    await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf-8");
    return filePath;
  }

  /**
   * Write a report.json for the run.
   * @param {string} categoryDir - Category directory.
   * @param {Object[]} results - Per-URL results.
   * @param {Object} timing - Timing stats.
   * @returns {Promise<string>}
   */
  async saveReport(categoryDir, results, timing) {
    const report = {
      engine: Config.ENGINE,
      category: path.basename(categoryDir),
      timestamp: new Date().toISOString(),
      stats: {
        total: results.length,
        success: timing.successCount,
        failed: timing.failedCount,
        per_url: {
          total_ms: timing.perUrl.totalMs,
          avg_ms: timing.perUrl.avgMs,
          median_ms: timing.perUrl.medianMs,
          min_ms: timing.perUrl.minMs,
          max_ms: timing.perUrl.maxMs,
          p95_ms: timing.perUrl.p95Ms,
        },
        test_elapsed: {
          total_ms: timing.testElapsed.totalMs,
          overhead_ms: timing.testElapsed.overheadMs,
          recycle_ms: timing.testElapsed.recycleMs,
          throughput_urls_per_min: timing.testElapsed.throughputPerMinute,
        },
      },
      results: results.map((r) => ({
        url: r.url,
        id: r.id,
        status: r.status,
        error: r.error ?? null,
        rendered_path: r.renderedPath ?? null,
        parsed_path: r.parsedPath ?? null,
        event_path: r.eventPath ?? null,
        metrics_path: r.metricsPath ?? null,
        har_path: r.harPath ?? null,
        time_ms: r.timeMs,
      })),
    };

    const reportPath = path.join(categoryDir, "report.json");
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2), "utf-8");
    return reportPath;
  }
}