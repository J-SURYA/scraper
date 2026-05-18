import fs from "fs/promises";
import { Config } from "../../config.js";

const LEVELS = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };

/**
 * Static logger with file output and configurable log levels.
 * Logs to console and async file append. Failures are silently ignored.
 */
export class Logger {
  static #level = LEVELS[Config.LOG_LEVEL] ?? LEVELS.INFO;

  /**
   * @param {string} level - Log level (DEBUG, INFO, WARN, ERROR)
   * @param {string} message - Log content
   * @returns {void}
   * @private
   */
  static #write(level, message) {
    if (LEVELS[level] < Logger.#level) return;
    const line = `[${new Date().toISOString()}] [${level}] ${message}`;
    console.log(line);
    fs.appendFile(Config.LOG_FILE, line + "\n").catch(() => {});
  }

  /**
   * @param {string} msg - Debug message
   * @returns {void}
   */
  static debug(msg) { Logger.#write("DEBUG", msg); }

  /**
   * @param {string} msg - Info message
   * @returns {void}
   */
  static info(msg) { Logger.#write("INFO", msg); }

  /**
   * @param {string} msg - Warning message
   * @returns {void}
   */
  static warn(msg) { Logger.#write("WARN", msg); }

  /**
   * @param {string} msg - Error message
   * @returns {void}
   */
  static error(msg) { Logger.#write("ERROR", msg); }

  /**
   * @param {string} title - Section title
   * @returns {void}
   */
  static section(title) {
    const bar = "─".repeat(60);
    const lines = [`\n${bar}`, `  ${title}`, bar].join("\n");
    console.log(lines);
    fs.appendFile(Config.LOG_FILE, lines + "\n").catch(() => {});
  }

  /**
   * @param {number} done - Completed items count
   * @param {number} total - Total items count
   * @returns {void}
   */
  static progress(done, total) {
    const pct = ((done / total) * 100).toFixed(1);
    Logger.info(`Progress: ${done}/${total} (${pct}%)`);
  }

  /**
   * @param {Object} timing - Performance statistics object
   * @param {string} timing.engine - Engine name
   * @param {number} timing.totalUrls - Total URLs processed
   * @param {number} timing.successCount - Successful operations count
   * @param {number} timing.failedCount - Failed operations count
   * @param {Object} timing.perUrl - Per-URL timing metrics
   * @param {number} timing.perUrl.totalMs - Total render time in ms
   * @param {number} timing.perUrl.avgMs - Average render time in ms
   * @param {number} timing.perUrl.medianMs - Median render time in ms
   * @param {number} timing.perUrl.minMs - Minimum render time in ms
   * @param {number} timing.perUrl.maxMs - Maximum render time in ms
   * @param {number} timing.perUrl.p95Ms - 95th percentile in ms
   * @param {Object} timing.testElapsed - Test elapsed metrics
   * @param {number} timing.testElapsed.totalMs - Total test duration in ms
   * @param {number} timing.testElapsed.overheadMs - Overhead time in ms
   * @param {number} timing.testElapsed.recycleMs - Recycle time in ms
   * @param {number} timing.testElapsed.throughputPerMinute - URLs per minute
   * @returns {void}
   */
  static stats(timing) {
    Logger.section("Performance Statistics");
    Logger.info(`Engine              : ${timing.engine}`);
    Logger.info(`Total URLs          : ${timing.totalUrls}`);
    Logger.info(`Succeeded           : ${timing.successCount}`);
    Logger.info(`Failed              : ${timing.failedCount}`);

    Logger.info(`\nPer-URL Stats (pure render time):`);
    Logger.info(`  Total             : ${(timing.perUrl.totalMs / 1000).toFixed(2)}s`);
    Logger.info(`  Avg               : ${timing.perUrl.avgMs}ms`);
    Logger.info(`  Median            : ${timing.perUrl.medianMs}ms`);
    Logger.info(`  Min               : ${timing.perUrl.minMs}ms`);
    Logger.info(`  Max               : ${timing.perUrl.maxMs}ms`);
    Logger.info(`  P95               : ${timing.perUrl.p95Ms}ms`);

    Logger.info(`\nTest Elapsed (includes all overhead):`);
    Logger.info(`  Total             : ${(timing.testElapsed.totalMs / 1000).toFixed(2)}s`);
    Logger.info(`  Overhead          : ${(timing.testElapsed.overheadMs / 1000).toFixed(2)}s`);
    Logger.info(`  Recycle time      : ${(timing.testElapsed.recycleMs / 1000).toFixed(2)}s`);
    Logger.info(`  Throughput        : ${timing.testElapsed.throughputPerMinute} URLs/min`);
  }
}