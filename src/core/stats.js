import { Config } from "../../config.js";

/**
 * Computes two-layer performance statistics:
 * Layer 1: Per-URL render times (excluding overhead)
 * Layer 2: Total test elapsed time (including all overhead)
 * @param {number[]} times - Per-URL render times.
 * @param {number} perUrlTotalMs - Total per-URL time.
 * @param {number} testStartMs - Test start timestamp.
 * @param {number} testEndMs - Test end timestamp.
 * @param {number} successCount - Count of successful URLs.
 * @param {number} recycleTimeMs - Time spent recycling engine.
 * @returns {Object}
 */
export function computeStats(times, perUrlTotalMs, testStartMs, testEndMs, successCount, recycleTimeMs = 0) {
  if (times.length === 0) {
    return {
      engine: Config.ENGINE,
      totalUrls: 0,
      successCount: 0,
      failedCount: 0,
      perUrl: {
        totalMs: 0,
        avgMs: 0,
        medianMs: 0,
        minMs: 0,
        maxMs: 0,
        p95Ms: 0,
      },
      testElapsed: {
        totalMs: 0,
        overheadMs: 0,
        recycleMs: 0,
        throughputPerMinute: 0,
      },
    };
  }

  const sorted = [...times].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, t) => acc + t, 0);
  const testTotalMs = testEndMs - testStartMs;
  const overheadMs = testTotalMs - perUrlTotalMs;

  return {
    engine: Config.ENGINE,
    totalUrls: times.length,
    successCount,
    failedCount: times.length - successCount,
    perUrl: {
      totalMs: Math.round(sum),
      avgMs: Math.round(sum / sorted.length),
      medianMs: percentile(sorted, 50),
      minMs: sorted[0],
      maxMs: sorted[sorted.length - 1],
      p95Ms: percentile(sorted, 95),
    },
    testElapsed: {
      totalMs: testTotalMs,
      overheadMs: Math.round(overheadMs),
      recycleMs: recycleTimeMs,
      throughputPerMinute: testTotalMs > 0 ? Math.round((successCount / testTotalMs) * 60_000) : 0,
    },
  };
}

/**
 * Return the requested percentile from a sorted array.
 * @param {number[]} sorted - Sorted numeric values.
 * @param {number} p - Percentile value (0-100).
 * @returns {number}
 */
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))];
}