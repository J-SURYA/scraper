import { Config } from "../../config.js";

/**
 * Create a browser instance based on the configured engine.
 * @returns {Promise<import('playwright-core').Browser>}
 */
export async function createBrowser() {
  if (Config.ENGINE === "obscura") {
    return createObscuraBrowser();
  }
  return createChromeBrowser();
}

/**
 * Launch Playwright-managed Chromium.
 * @returns {Promise<import('playwright-core').Browser>}
 */
async function createChromeBrowser() {
  const { chromium } = await import("playwright-core");
  return chromium.launch({
    headless: true,
    executablePath: Config.CHROME_PATH,
    args: Config.CHROME_ARGS,
  });
}

/**
 * Connect to Obscura via CDP.
 * @returns {Promise<import('playwright-core').Browser>}
 */
async function createObscuraBrowser() {
  const { chromium } = await import("playwright-core");
  return chromium.connectOverCDP({ endpointURL: Config.OBSCURA_CDP_URL });
}