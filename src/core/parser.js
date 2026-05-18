import { JSDOM, VirtualConsole } from "jsdom";
import pretty from "pretty";

/**
 * Parses and sanitizes HTML for storage.
 */
export class HTMLParser {
  #virtualConsole;

  /**
   * Set up a jsdom virtual console for quiet error handling.
   */
  constructor() {
    this.#virtualConsole = new VirtualConsole();
    this.#virtualConsole.on("jsdomError", (err) => {
      if (process.env.LOG_LEVEL === "DEBUG") {
        console.debug("[jsdom]", err.message);
      }
    });
  }

  /**
   * Strip scripts/styles and return pretty-printed HTML.
   * @param {string} html - Raw HTML string.
   * @returns {string}
   */
  parse(html) {
    if (!html || typeof html !== "string") return "";

    const stripped = html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "");

    try {
      const dom = new JSDOM(stripped, {
        virtualConsole: this.#virtualConsole,
        runScripts: "outside-only",
        resources: "usable",
      });

      const { document } = dom.window;
      document.querySelectorAll("script, style").forEach((n) => n.remove());

      return pretty(dom.serialize(), { ocd: true });
    } catch {
      return pretty(stripped, { ocd: true });
    }
  }
}