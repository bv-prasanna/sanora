import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

const testFiles = readdirSync("tests")
  .filter(file => file.endsWith(".test.ts"))
  .sort()
  .map(file => "tests/" + file);

if (testFiles.length === 0) {
  console.error("No test files found.");
  process.exit(1);
}

const result = spawnSync(process.execPath, [
  "--experimental-test-coverage",
  "--import", "tsx",
  "--test",
  ...testFiles
], {
  encoding: "utf8",
  maxBuffer: 20 * 1024 * 1024
});

const output = (result.stdout || "") + (result.stderr || "");
process.stdout.write(result.stdout || "");
process.stderr.write(result.stderr || "");

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status || 1);

const summary = output.match(/all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)/);
if (!summary) {
  console.error("Coverage summary could not be parsed; refusing to pass without measured coverage.");
  process.exit(1);
}

const [lines, branches, functions] = summary.slice(1).map(Number);
const thresholds = {
  lines: Number(process.env.COVERAGE_LINES || 98),
  branches: Number(process.env.COVERAGE_BRANCHES || 98),
  functions: Number(process.env.COVERAGE_FUNCTIONS || 98)
};
const actual = { lines, branches, functions };
let failed = false;
for (const [metric, threshold] of Object.entries(thresholds)) {
  const value = actual[metric];
  const passed = Number.isFinite(value) && Number.isFinite(threshold) && value >= threshold;
  console.log(`Coverage ${metric}: ${value.toFixed(2)}% (minimum ${threshold.toFixed(2)}%) ${passed ? "PASS" : "FAIL"}`);
  if (!passed) failed = true;
}
if (failed) process.exit(1);
