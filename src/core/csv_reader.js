import fs from "fs/promises";

/**
 * Reads a CSV file and extracts URL values.
 */
export class CsvReader {
  /**
   * @param {string} filePath - CSV file path.
   */
  constructor(filePath) {
    this.filePath = filePath;
  }

  /**
   * Parse a CSV line into fields with basic quote handling.
   * @param {string} line - CSV line.
   * @returns {string[]}
   * @private
   */
  static #parseLine(line) {
    const values = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = line[i + 1];

      if (ch === '"') {
        if (inQuotes && next === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
        continue;
      }

      if (ch === "," && !inQuotes) {
        values.push(current);
        current = "";
        continue;
      }

      current += ch;
    }

    values.push(current);
    return values.map((v) => v.trim());
  }

  /**
   * Read the CSV file and return unique URLs.
   * @returns {Promise<string[]>}
   */
  async getUrls() {
    const raw = await fs.readFile(this.filePath, "utf-8");
    const lines = raw
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) return [];

    const headers = CsvReader.#parseLine(lines[0]).map((h) => h.toLowerCase());
    const urlIndex = headers.indexOf("url");
    const urlRe = /^https?:\/\//i;
    const urls = [];

    for (const line of lines.slice(1)) {
      const row = CsvReader.#parseLine(line);

      if (urlIndex >= 0 && row[urlIndex]) {
        const v = row[urlIndex].trim();
        if (urlRe.test(v)) {
          urls.push(v);
          continue;
        }
      }

      for (const v of row) {
        if (urlRe.test(v.trim())) {
          urls.push(v.trim());
          break;
        }
      }
    }

    return [...new Set(urls)];
  }
}