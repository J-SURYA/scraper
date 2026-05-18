import path from "path";
import { access, readFile, writeFile } from "fs/promises";
import { JSDOM } from "jsdom";
import { Config } from "../../config.js";
import { Logger } from "../utils/logger.js";
import { createBrowser } from "./engine.js";
import { ensureObscura } from "./obscura.js";

const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const ACCEPT_HEADERS = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

const BLOCK_PATTERNS = [
  "access denied", "403 forbidden", "404 not found",
  "verify you are human", "please enable javascript",
  "checking your browser", "just a moment", "ddos protection",
  "error 403", "error 404", "error 500", "error 502", "error 503",
  "site not available", "under maintenance", "attention required",
  "access to this page has been denied",
];

/**
 * Renders pages with retries, input simulation, and content validation.
 */
export class Renderer {
  #browser = null;

  /**
   * Start a browser instance for rendering.
   * @returns {Promise<void>}
   */
  async start() {
    if (this.#browser) return;
    this.#browser = await createBrowser();
    Logger.info(`Renderer started [engine=${Config.ENGINE}]`);
  }

  /**
   * Stop the browser instance.
   * @returns {Promise<void>}
   */
  async stop() {
    if (!this.#browser) return;
    try {
      await withTimeout(this.#browser.close(), 5000, "browser.close");
    } catch {
      // Best-effort cleanup
    }
    this.#browser = null;
  }

  /**
   * Reconnect the browser session (used after Obscura recycle).
   * @returns {Promise<void>}
   */
  async reconnectBrowser() {
    Logger.info("Reconnecting browser CDP session…");
    try {
      await withTimeout(this.#browser?.close(), 3000, "browser.close").catch(() => null);
    } finally {
      this.#browser = null;
    }
    this.#browser = await createBrowser();
    Logger.info("Browser CDP session reconnected");
  }

  /**
   * Check if the browser session is alive.
   * @returns {boolean}
   */
  isAlive() {
    if (!this.#browser) return false;
    if (typeof this.#browser.isConnected === "function") {
      return this.#browser.isConnected();
    }
    return true;
  }

  /**
   * Get the active browser instance.
   * @returns {import('playwright-core').Browser|null}
   */
  getBrowser() {
    return this.#browser;
  }

  /**
   * Render a URL into HTML with retries and telemetry.
   * @param {string} url - Target URL.
   * @param {Object} options - Render options.
   * @param {string} [options.urlDir] - Output directory for this URL.
   * @returns {Promise<Object>}
   */
  async render(url, options = {}) {
    if (!this.#browser) {
      return failure(url, "Renderer not started");
    }

    const t0 = Date.now();
    const harPath = Config.ENABLE_HAR && options.urlDir
      ? path.join(options.urlDir, "network.har")
      : null;

    // Pre-flight health check for Obscura
    try {
      await ensureObscura();
    } catch (err) {
      return { ...failure(url, err.message), timeTakenMs: Date.now() - t0 };
    }

    // Retry loop with same logic for both engines
    for (let attempt = 0; attempt < Config.MAX_RETRIES; attempt++) {
      let context = null;
      let page = null;

      try {
        context = await withTimeout(
          this.#browser.newContext({
            viewport: { width: 1920, height: 1080 },
            userAgent: DESKTOP_UA,
            extraHTTPHeaders: ACCEPT_HEADERS,
            recordHar: harPath ? { path: harPath, content: Config.HAR_CONTENT } : undefined,
          }),
          Config.TIMEOUT_MS,
          "newContext"
        );

        page = await withTimeout(context.newPage(), Config.TIMEOUT_MS, "newPage");

        await page.goto(url, {
          waitUntil: Config.WAIT_UNTIL,
          timeout: Config.TIMEOUT_MS,
        });

        await page.waitForTimeout(Config.WAIT_AFTER_LOAD_MS);

        let eventStats = null;
        if (Config.ENABLE_EVENT_SIM) {
          eventStats = await simulateInteractions(page);
          await page.waitForTimeout(500);
        }

        if (Config.ENABLE_SCROLL) {
          await scrollPage(page);
        }

        await page.waitForTimeout(Config.SETTLE_MS);

        const html = await withTimeout(page.content(), Config.TIMEOUT_MS, "page.content");

        if (typeof html !== "string") {
          throw new Error(`page.content() returned ${typeof html}`);
        }

        const validationError = validateContent(html, Config.MIN_CONTENT_LENGTH);
        if (validationError) {
          return { ...failure(url, validationError), timeTakenMs: Date.now() - t0 };
        }

        const domMetrics = collectMetrics(html);

        return {
          url,
          success: true,
          html,
          eventStats,
          domMetrics,
          harWritten: harPath !== null,
          timeTakenMs: Date.now() - t0,
        };
      } catch (err) {
        Logger.warn(`Render attempt ${attempt + 1}/${Config.MAX_RETRIES} failed for ${url}: ${err.message}`);

        if (attempt < Config.MAX_RETRIES - 1) {
          await sleep(backoff(attempt));
        }
      } finally {
        await cleanup(page, context);
        await prettyHarFile(harPath);
      }
    }

    return { ...failure(url, "All retry attempts exhausted"), timeTakenMs: Date.now() - t0 };
  }
}

/**
 * Format a HAR file for readability when present.
 * @param {string|null} harPath - HAR file path.
 * @returns {Promise<void>}
 */
async function prettyHarFile(harPath) {
  if (!harPath) return;
  try {
    await access(harPath);
    const raw = await readFile(harPath, "utf8");
    const parsed = JSON.parse(raw);
    const formatted = `${JSON.stringify(parsed, null, 2)}\n`;
    await writeFile(harPath, formatted, "utf8");
  } catch (err) {
    Logger.warn(`Failed to format HAR ${harPath}: ${err.message}`);
  }
}

/**
 * Simulate user interactions to trigger dynamic content.
 * @param {import('playwright-core').Page} page - Playwright page.
 * @returns {Promise<Object>}
 */
async function simulateInteractions(page) {
  const stats = {
    mousemove: 0, mousedown: 0, mouseup: 0,
    click: 0, dblclick: 0, keydown: 0, keyup: 0,
    focusin: 0, focusout: 0, scroll: 0, submit: 0,
  };
  const stepTimeoutMs = 3000;

  try {
    const clickSelectors = [
      "button:not([disabled])",
      'a[href]:not([href="#"])',
      '[role="button"]',
      ".btn",
      ".button",
      'input[type="submit"]',
      "[onclick]",
    ];

    for (const sel of clickSelectors) {
      let els = [];
      try {
        els = await withTimeout(page.$$(sel), stepTimeoutMs, `query ${sel}`);
      } catch {
        continue;
      }
      if (els.length === 0) continue;

      for (let i = 0; i < Math.min(els.length, Config.EVENT_CLICK_COUNT); i++) {
        try {
          await withTimeout(els[i].click({ delay: 50 }), stepTimeoutMs, "click");
          stats.click++;
          stats.mousedown++;
          stats.mouseup++;
          await page.waitForTimeout(300);
        } catch {
          // Element may have been removed
        }
      }
    }

    for (let i = 0; i < Config.EVENT_MOUSE_MOVES; i++) {
      try {
        await withTimeout(
          page.mouse.move(Math.random() * 1720 + 100, Math.random() * 880 + 100),
          stepTimeoutMs,
          "mouse.move"
        );
      } catch {
        break;
      }
      stats.mousemove++;
      await page.waitForTimeout(50);
    }

    let inputs = [];
    try {
      inputs = await withTimeout(
        page.$$('input:not([type="hidden"]):not([disabled]), textarea, [contenteditable="true"]'),
        stepTimeoutMs,
        "query inputs"
      );
    } catch {
      // Ignore
    }

    if (inputs.length > 0 && Config.EVENT_KEYSTROKES > 0) {
      try {
        await withTimeout(inputs[0].focus(), stepTimeoutMs, "input.focus");
        stats.focusin++;
        await page.waitForTimeout(200);
        const text = "test".repeat(Math.ceil(Config.EVENT_KEYSTROKES / 4)).slice(0, Config.EVENT_KEYSTROKES);
        await withTimeout(inputs[0].type(text, { delay: 30 }), stepTimeoutMs, "input.type");
        stats.keydown += text.length;
        stats.keyup += text.length;
      } catch {
        // Skip
      }
    }

    for (let i = 0; i < Config.EVENT_SCROLL_STEPS; i++) {
      try {
        await withTimeout(page.keyboard.press("PageDown"), stepTimeoutMs, "scroll PageDown");
      } catch {
        break;
      }
      stats.scroll++;
      stats.keydown++;
      stats.keyup++;
      await page.waitForTimeout(100);
    }

    if (Config.EVENT_SCROLL_STEPS > 0) {
      try {
        await withTimeout(page.keyboard.press("Home"), stepTimeoutMs, "scroll Home");
      } catch {
        // Ignore
      }
      stats.keydown++;
      stats.keyup++;
    }
  } catch {
    // Simulation failure is non-fatal
  }

  return stats;
}

/**
 * Scroll the page to load lazy content.
 * @param {import('playwright-core').Page} page - Playwright page.
 * @returns {Promise<void>}
 */
async function scrollPage(page) {
  const stepTimeoutMs = 3000;
  try {
    for (let i = 0; i < Config.SCROLL_STEPS; i++) {
      try {
        await withTimeout(page.keyboard.press("PageDown"), stepTimeoutMs, "scrollPage PageDown");
      } catch {
        break;
      }
      await page.waitForTimeout(Config.SCROLL_STEP_DELAY_MS);
    }
    try {
      await withTimeout(page.keyboard.press("Home"), stepTimeoutMs, "scrollPage Home");
    } catch {
      // Ignore
    }
  } catch {
    // Non-fatal
  }
}

/**
 * Collect DOM size metrics from HTML.
 * @param {string} html - Rendered HTML.
 * @returns {Object}
 */
function collectMetrics(html) {
  try {
    const dom = new JSDOM(html);
    const { document } = dom.window;
    return {
      domNodes: document.querySelectorAll("*").length,
      textLengthChars: document.body?.textContent?.length ?? 0,
      htmlLengthChars: html.length,
      capturedAt: new Date().toISOString(),
    };
  } catch {
    return {
      htmlLengthChars: html.length,
      capturedAt: new Date().toISOString(),
    };
  }
}

/**
 * Validate captured HTML and detect block/redirect pages.
 * @param {string} html - Rendered HTML.
 * @param {number} minLength - Minimum content length.
 * @returns {string|null}
 */
function validateContent(html, minLength) {
  if (!html || html.length < minLength) return "Empty or near-empty response";

  const dom = new JSDOM(html);
  const { document } = dom.window;
  document.querySelectorAll("script, style, noscript").forEach((n) => n.remove());

  const text = `${document.title} ${document.body?.textContent ?? ""}`.toLowerCase().slice(0, 2000);

  for (const pattern of BLOCK_PATTERNS) {
    if (text.includes(pattern)) return `Blocked: "${pattern}" detected`;
  }

  if (html.toLowerCase().includes('<meta http-equiv="refresh"')) {
    return "Redirect page detected";
  }

  return null;
}

/**
 * Detect Obscura worker failure patterns.
 * @param {string} error - Error message.
 * @returns {boolean}
 */
export function isWorkerStuck(error) {
  const msg = error?.toLowerCase() ?? "";
  return (
    msg.includes("newcontext timed out") ||
    msg.includes("newpage timed out") ||
    msg.includes("browser has disconnected") ||
    msg.includes("browser has been closed") ||
    msg.includes("connection refused") ||
    msg.includes("socket hang up")
  );
}

/**
 * Wrap a promise with a timeout.
 * @template T
 * @param {Promise<T>} promise - Promise to wrap.
 * @param {number} ms - Timeout in ms.
 * @param {string} label - Timeout label.
 * @returns {Promise<T>}
 */
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    Promise.resolve(promise).then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

/**
 * Close page/context without throwing.
 * @param {import('playwright-core').Page|null} page - Page instance.
 * @param {import('playwright-core').BrowserContext|null} context - Context instance.
 * @returns {Promise<void>}
 */
async function cleanup(page, context) {
  if (page) await withTimeout(page.close(), 5000, "page.close").catch(() => null);
  if (context) await withTimeout(context.close(), 5000, "context.close").catch(() => null);
}

/**
 * Sleep helper.
 * @param {number} ms - Duration in ms.
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Compute exponential backoff delay.
 * @param {number} attempt - Retry attempt index.
 * @returns {number}
 */
function backoff(attempt) {
  return Math.min(1000 * 2 ** attempt + 500 + Math.random() * 500, 10_000);
}

/**
 * Build a failure payload for the renderer.
 * @param {string} url - Target URL.
 * @param {string} error - Failure reason.
 * @returns {Object}
 */
function failure(url, error) {
  return {
    url,
    success: false,
    error,
    html: null,
    eventStats: null,
    domMetrics: null,
    harWritten: false,
    timeTakenMs: 0,
  };
}