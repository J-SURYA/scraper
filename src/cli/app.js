#!/usr/bin/env node

import { Command } from "commander";
import path from "path";
import { Config } from "../../config.js";
import { Scraper } from "../core/scraper.js";
import { Logger } from "../utils/logger.js";
import { startObscura, stopObscura } from "../core/obscura.js";
import { generateReport } from "../core/generate_report.js";

/**
 * Runs a scraper session with engine setup and teardown.
 * @param {(scraper: Scraper) => Promise<void>} fn - Work to execute with a started scraper.
 * @returns {Promise<void>}
 */
async function withScraper(fn) {
  if (Config.ENGINE === "obscura") await startObscura();

  const scraper = new Scraper();
  try {
    await scraper.start();
    await fn(scraper);
  } catch (err) {
    Logger.error(`Fatal: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await scraper.stop();
    if (Config.ENGINE === "obscura") await stopObscura();
  }
}

const program = new Command();

program
  .name("web-scraper")
  .description(`Unified web scraper (engine: ${Config.ENGINE})`)
  .version("1.0.0");

program
  .command("single <url>")
  .description("Scrape a single URL")
  .action((url) =>
    withScraper(async (scraper) => {
      const result = await scraper.scrapeOne(url);
      console.log(`\nDone — status: ${result.status} | time: ${result.timeMs}ms`);
      if (result.status === "success") {
        console.log(`Rendered : ${result.renderedPath}`);
        console.log(`Parsed   : ${result.parsedPath}`);
      } else {
        console.log(`Error    : ${result.error}`);
      }
    })
  );

program
  .command("csv <csvPath>")
  .description("Scrape all URLs from a CSV file")
  .action((csvPath) =>
    withScraper(async (scraper) => {
      const results = await scraper.scrapeCsv(path.resolve(csvPath));
      const ok = results.filter((r) => r.status === "success").length;
      console.log(`\nDone — ${ok}/${results.length} succeeded`);
    })
  );

program
  .command("report")
  .description("Generate a comparison report from Chrome/Obscura runs")
  .option("--chrome-report <path>", "Path to Chrome report.json")
  .option("--chrome-samples <path>", "Path to Chrome resource_samples.json")
  .option("--obscura-report <path>", "Path to Obscura report.json")
  .option("--obscura-samples <path>", "Path to Obscura resource_samples.json")
  .option("--out <path>", "Output HTML file path")
  .action((opts) => {
    const result = generateReport({
      chromeReport: opts.chromeReport ? path.resolve(opts.chromeReport) : undefined,
      chromeSamples: opts.chromeSamples ? path.resolve(opts.chromeSamples) : undefined,
      obscuraReport: opts.obscuraReport ? path.resolve(opts.obscuraReport) : undefined,
      obscuraSamples: opts.obscuraSamples ? path.resolve(opts.obscuraSamples) : undefined,
      outFile: opts.out ? path.resolve(opts.out) : undefined,
    });
    console.log(`\nDone — wrote ${result.outFile} (${result.sizeKb} KB)\n`);
  });

process.on("SIGINT", async () => {
  await stopObscura();
  process.exit(0);
});

process.on("SIGTERM", async () => {
  await stopObscura();
  process.exit(0);
});

program.parse();