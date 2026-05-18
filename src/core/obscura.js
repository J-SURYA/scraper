import { spawn } from "child_process";
import { createConnection } from "net";
import { Config } from "../../config.js";
import { Logger } from "../utils/logger.js";

const MAX_RESTARTS = 3;
const RESTART_DELAY_MS = 2000;

let _proc = null;
let _restartCount = 0;
let _stopping = false;

/**
 * Start the Obscura process if not already running.
 * @returns {Promise<void>}
 */
export async function startObscura() {
  if (_proc) return;
  _stopping = false;
  await _spawn();
}

/**
 * Stop the Obscura process if running.
 * @returns {Promise<void>}
 */
export async function stopObscura() {
  if (!_proc) return;
  _stopping = true;
  Logger.info("Stopping Obscura…");
  await _kill(5000);
}

/**
 * Restart Obscura and re-open the CDP port.
 * @returns {Promise<void>}
 */
export async function recycleObscura() {
  if (Config.ENGINE !== "obscura") return;

  Logger.info("Recycling Obscura process…");
  _stopping = true;
  await _kill(5000);
  _stopping = false;
  await sleep(RESTART_DELAY_MS);
  await _spawn();
  Logger.info("Obscura recycled and ready");
}

/**
 * Ensure Obscura is healthy or restart with limits.
 * @returns {Promise<void>}
 */
export async function ensureObscura() {
  if (Config.ENGINE !== "obscura" || _stopping) return;

  const healthy = await _isHealthy();
  if (healthy) return;

  if (_restartCount >= MAX_RESTARTS) {
    throw new Error(`Obscura failed to recover after ${MAX_RESTARTS} restart attempts`);
  }

  const procAlive = _proc !== null;
  const portAlive = procAlive ? await _portOpen() : false;
  Logger.warn(`Obscura unhealthy (proc=${procAlive} port=${portAlive}) — restarting (${_restartCount + 1}/${MAX_RESTARTS})…`);

  await _kill(3000);
  await sleep(RESTART_DELAY_MS);
  await _spawn();

  _restartCount++;
  Logger.info(`Obscura restarted (total restarts: ${_restartCount})`);
}

/**
 * Reset restart attempt tracking.
 * @returns {void}
 */
export function resetRestartCount() {
  _restartCount = 0;
}

/**
 * Check if the current process and port are healthy.
 * @returns {Promise<boolean>}
 */
async function _isHealthy() {
  if (!_proc) return false;
  return _portOpen();
}

/**
 * Spawn the Obscura process and wait for readiness.
 * @returns {Promise<void>}
 */
async function _spawn() {
  const args = [
    "serve",
    "--port", String(Config.OBSCURA_PORT),
    "--stealth",
    "--workers", String(Config.OBSCURA_WORKERS),
  ];

  Logger.info(`Starting Obscura: ${Config.OBSCURA_BINARY} ${args.join(" ")}`);

  _proc = spawn(Config.OBSCURA_BINARY, args, { stdio: ["ignore", "pipe", "pipe"] });

  _proc.stdout.on("data", (d) => Logger.debug(`[obscura] ${d.toString().trimEnd()}`));
  _proc.stderr.on("data", (d) => Logger.debug(`[obscura] ${d.toString().trimEnd()}`));

  _proc.on("exit", (code, signal) => {
    if (!_stopping) {
      Logger.warn(`Obscura process exited unexpectedly (code=${code} signal=${signal})`);
    }
    _proc = null;
  });

  await _waitForPort(Config.OBSCURA_STARTUP_TIMEOUT_MS);
  Logger.info(`Obscura ready on port ${Config.OBSCURA_PORT} (workers=${Config.OBSCURA_WORKERS})`);
}

/**
 * Terminate the Obscura process with a timeout.
 * @param {number} timeoutMs - Force-kill timeout.
 * @returns {Promise<void>}
 */
async function _kill(timeoutMs) {
  if (!_proc) return;
  return new Promise((resolve) => {
    const force = setTimeout(() => {
      _proc?.kill("SIGKILL");
      resolve();
    }, timeoutMs);
    _proc.once("exit", () => {
      clearTimeout(force);
      _proc = null;
      resolve();
    });
    _proc.kill("SIGTERM");
  });
}

/**
 * Check if the Obscura port is accepting connections.
 * @returns {Promise<boolean>}
 */
function _portOpen() {
  return new Promise((resolve) => {
    const sock = createConnection({ host: "127.0.0.1", port: Config.OBSCURA_PORT });
    sock.once("connect", () => {
      sock.destroy();
      resolve(true);
    });
    sock.once("error", () => {
      sock.destroy();
      resolve(false);
    });
  });
}

/**
 * Wait for the Obscura port to become ready.
 * @param {number} timeoutMs - Max wait in ms.
 * @returns {Promise<void>}
 */
function _waitForPort(timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  return new Promise((resolve, reject) => {
    function attempt() {
      if (Date.now() > deadline) {
        return reject(new Error(`Obscura not ready within ${timeoutMs}ms`));
      }
      const sock = createConnection({ host: "127.0.0.1", port: Config.OBSCURA_PORT });
      sock.once("connect", () => {
        sock.destroy();
        resolve();
      });
      sock.once("error", () => {
        sock.destroy();
        setTimeout(attempt, 500);
      });
    }
    attempt();
  });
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
 * Return the current Obscura PID if running.
 * @returns {number|null}
 */
export function getObscuraPid() {
  return _proc?.pid ?? null;
}