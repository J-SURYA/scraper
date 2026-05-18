import fs from "fs";
import { Config } from "../../config.js";
import { Logger } from "../utils/logger.js";

/**
 * Periodically samples Node and browser process resource usage.
 */
export class ResourceSampler {
  #intervalMs;
  #timer      = null;
  #browserPid = null;
  #pidusage   = null;
  #samples    = [];
  #prevCpu    = null;
  #prevTime   = null;

  /**
   * @param {number} intervalMs - Sampling interval in ms.
   */
  constructor(intervalMs = 200) {
    this.#intervalMs = intervalMs;
  }

  /**
   * Resolves the browser OS PID and loads pidusage for CPU+RAM aggregation.
   * Call once after Renderer.start(), before the scrape loop.
   * @param {import('playwright-core').Browser} browser - Browser instance.
   * @returns {Promise<void>}
   */
  async attach(browser) {
    this.#prevCpu  = process.cpuUsage();
    this.#prevTime = Date.now();

    this.#browserPid = await this.#resolveBrowserPid(browser);

    if (!this.#browserPid) {
      Logger.warn("[ResourceSampler] Browser PID unavailable — browserOs will be skipped");
    } else {
      try {
        const mod = await import("pidusage");
        this.#pidusage = mod.default ?? mod;
      } catch {
        Logger.warn("[ResourceSampler] pidusage unavailable — browserOs will be skipped");
      }
    }

    this.#timer = setInterval(() => {
      this.#takeSample().catch((err) => Logger.debug(`[ResourceSampler] ${err.message}`));
    }, this.#intervalMs);

    Logger.info(`[ResourceSampler] Started — interval=${this.#intervalMs}ms osPid=${this.#browserPid ?? "n/a"} pidusage=${this.#pidusage !== null}`);
  }

  /**
   * Stop the sampler and return collected samples.
   * @returns {Promise<Object[]>}
   */
  async stop() {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    if (this.#pidusage?.destroy) this.#pidusage.destroy();

    Logger.info(`[ResourceSampler] Stopped — ${this.#samples.length} samples saved to resource_samples.json`);
    return this.#samples;
  }

  get samples() {
    return this.#samples;
  }

  /**
   * Update PID after Obscura recycle spawns a new process.
   * @param {number|null} pid - New browser PID.
   * @returns {void}
   */
  updateBrowserPid(pid) {
    this.#browserPid = pid ?? null;
    Logger.debug(`[ResourceSampler] Browser PID updated to ${this.#browserPid ?? "n/a"}`);
  }

  /**
   * Resolve the browser OS PID for sampling.
   * @param {import('playwright-core').Browser} browser - Browser instance.
   * @returns {Promise<number|null>}
   * @private
   */
  async #resolveBrowserPid(browser) {
    if (Config.ENGINE === "chrome") {
      // browser.process() can return null when executablePath is used and the
      // subprocess hasn't fully registered yet — fall back to /proc scan.
      try {
        const pid = (typeof browser.process === "function")
          ? browser.process()?.pid
          : browser.process?.pid;
        if (pid) return pid;
      } catch { /* fall through to /proc scan */ }

      return this.#findChromePid();
    }

    // Obscura: PID comes from the spawned process exported in obscura.js.
    try {
      const { getObscuraPid } = await import("./obscura.js");
      return getObscuraPid() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Scans /proc to find the Chrome/Chromium main process owned by this Node
   * process. Used as fallback when browser.process() returns null.
   * Main process has no --type= flag; renderer/GPU subprocesses all do.
    * @returns {number|null}
    * @private
   */
  #findChromePid() {
    try {
      const nodePid = process.pid;
      const pids    = fs.readdirSync("/proc").filter((f) => /^\d+$/.test(f));

      for (const pid of pids) {
        try {
          const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf-8");

          if (!/chrome|chromium/i.test(cmdline)) continue;
          if (/--type=/.test(cmdline)) continue; // skip renderer/gpu/utility subprocesses

          const status    = fs.readFileSync(`/proc/${pid}/status`, "utf-8");
          const ppid      = parseInt(status.match(/PPid:\s+(\d+)/)?.[1] ?? "0", 10);

          // Accept if direct child of Node, or re-parented to init (ppid=1)
          if (ppid === nodePid || ppid === 1) {
            Logger.debug(`[ResourceSampler] Found Chrome PID ${pid} via /proc scan (ppid=${ppid})`);
            return parseInt(pid, 10);
          }
        } catch { /* entry disappeared between readdir and read — skip */ }
      }
    } catch { /* /proc not available on non-Linux */ }

    return null;
  }

  /**
   * Capture a single usage sample.
   * @returns {Promise<void>}
   * @private
   */
  async #takeSample() {
    const now       = Date.now();
    const cpuDelta  = process.cpuUsage(this.#prevCpu);
    const timeDelta = (now - this.#prevTime) * 1000; // ms → µs to match cpuUsage units
    const mem       = process.memoryUsage();

    // Reset baseline before any await so pidusage latency doesn't skew next CPU reading.
    this.#prevCpu  = process.cpuUsage();
    this.#prevTime = now;

    const nodeSample = {
      cpuPct:      +((cpuDelta.user + cpuDelta.system) / timeDelta * 100).toFixed(2),
      heapUsedMb:  +(mem.heapUsed  / 1048576).toFixed(2),
      heapTotalMb: +(mem.heapTotal / 1048576).toFixed(2),
      rssMb:       +(mem.rss       / 1048576).toFixed(2), // total physical RAM incl. native buffers
      externalMb:  +(mem.external  / 1048576).toFixed(2),
    };

    // OS-level browser CPU + RAM — pidusage recursive:true walks the full
    // process tree (main + renderer/GPU/network children) and sums them.
    let browserOsSample = null;
    if (this.#browserPid && this.#pidusage) {
      try {
        const stats = await this.#pidusage(this.#browserPid, { recursive: true });

        // pidusage returns a single stat object or a { pid: stat } map depending
        // on whether child processes were found.
        const entries = typeof stats.cpu === "number" ? [stats] : Object.values(stats);
        let totalCpu = 0, totalMemory = 0;

        for (const s of entries) {
          if (!s) continue;
          totalCpu    += Number(s.cpu    ?? 0);
          totalMemory += Number(s.memory ?? 0);
        }

        browserOsSample = {
          cpuPct:   +totalCpu.toFixed(2),
          memoryMb: +(totalMemory / 1048576).toFixed(2),
        };
      } catch { /* PID may be momentarily gone during Obscura recycle — skip tick */ }
    }

    this.#samples.push({
      ts:        now,
      node:      nodeSample,
      browserOs: browserOsSample,
    });
  }
}