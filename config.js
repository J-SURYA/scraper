import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BASE_DIR = path.resolve(__dirname);

const ENGINE = (process.env.ENGINE || "chrome").toLowerCase();
if (ENGINE !== "chrome" && ENGINE !== "obscura") {
  throw new Error(`Unknown ENGINE "${ENGINE}". Must be "chrome" or "obscura".`);
}

export const Config = {
  ENGINE,
  BASE_DIR,
  DATA_DIR: path.join(BASE_DIR, "data"),
  OUTPUT_DIR: path.join(BASE_DIR, "output"),

  // Navigation
  TIMEOUT_MS: Number.parseInt(process.env.TIMEOUT_MS || "30000", 10),
  WAIT_UNTIL: process.env.WAIT_UNTIL || "domcontentloaded",
  WAIT_AFTER_LOAD_MS: Number.parseInt(process.env.WAIT_AFTER_LOAD_MS || "2000", 10),
  SETTLE_MS: 500,
  MAX_RETRIES: Number.parseInt(process.env.MAX_RETRIES || "2", 10),

  // Content validation
  MIN_CONTENT_LENGTH: Number.parseInt(process.env.MIN_CONTENT_LENGTH || "100", 10),

  // Scroll
  ENABLE_SCROLL: process.env.ENABLE_SCROLL !== "false",
  SCROLL_STEPS: Number.parseInt(process.env.SCROLL_STEPS || "8", 10),
  SCROLL_STEP_DELAY_MS: Number.parseInt(process.env.SCROLL_STEP_DELAY_MS || "200", 10),

  // Event simulation
  ENABLE_EVENT_SIM: process.env.ENABLE_EVENT_SIM !== "false",
  EVENT_MOUSE_MOVES: Number.parseInt(process.env.EVENT_MOUSE_MOVES || "5", 10),
  EVENT_CLICK_COUNT: Number.parseInt(process.env.EVENT_CLICK_COUNT || "3", 10),
  EVENT_KEYSTROKES: Number.parseInt(process.env.EVENT_KEYSTROKES || "8", 10),
  EVENT_SCROLL_STEPS: Number.parseInt(process.env.EVENT_SCROLL_STEPS || "5", 10),

  // HAR capture
  ENABLE_HAR: process.env.ENABLE_HAR !== "false",
  HAR_CONTENT: process.env.HAR_CONTENT || "omit",

  // Report defaults
  REPORT_PATHS: {
    chromeReport: path.join(BASE_DIR, "output", "chrome", process.env.DEFAULT_REPORT_CATEGORY || "Test (1)", "report.json"),
    chromeSamples: path.join(BASE_DIR, "output", "chrome", process.env.DEFAULT_REPORT_CATEGORY || "Test (1)", "resource_samples.json"),
    obscuraReport: path.join(BASE_DIR, "output", "obscura", process.env.DEFAULT_REPORT_CATEGORY || "Test (1)", "report.json"),
    obscuraSamples: path.join(BASE_DIR, "output", "obscura", process.env.DEFAULT_REPORT_CATEGORY || "Test (1)", "resource_samples.json"),
    outFile: path.join(BASE_DIR, "output", "comparison (1).html"),
  },

  // Chrome-specific
  CHROME_ARGS: [
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-web-security",
    "--disable-features=IsolateOrigins,site-per-process",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
  ],
  CHROME_PATH: process.env.CHROME_PATH || "/usr/bin/google-chrome",

  // Obscura-specific
  OBSCURA_BINARY: process.env.OBSCURA_BINARY || "/home/surya-pt8233/Documents/Tasks/task3/obscura/target/release/obscura",
  OBSCURA_PORT: Number.parseInt(process.env.OBSCURA_PORT || "9222", 10),
  OBSCURA_WORKERS: Number.parseInt(process.env.OBSCURA_WORKERS || "1", 10),
  OBSCURA_CDP_URL: process.env.OBSCURA_CDP_URL || "ws://127.0.0.1:9222/devtools/browser",
  OBSCURA_STARTUP_TIMEOUT_MS: Number.parseInt(process.env.OBSCURA_STARTUP_TIMEOUT_MS || "15000", 10),

  // Logging
  LOG_LEVEL: process.env.LOG_LEVEL || "INFO",
  LOG_FILE: path.join(BASE_DIR, "scraper.log"),

  ensureDirectories() {
    [this.DATA_DIR, this.OUTPUT_DIR].forEach((dir) => {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    });
  },
};

Config.ensureDirectories();