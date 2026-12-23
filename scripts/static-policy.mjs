#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const rootDir = process.cwd();

/** @typedef {{ name: string, pattern: RegExp, message: string }} BannedPattern */

/** @type {BannedPattern[]} */
const suppressionPatterns = [
  {
    name: "eslint-disable",
    pattern: /eslint-disable/,
    message: "Fix the code. If a rule cannot apply, use oxlint-disable-next-line with a reason."
  },
  {
    name: "unexplained lint suppression",
    // Only one line at a time, naming the rule, with the reason after "--".
    pattern: /oxlint-disable(?!-next-line [\w@-]+\/[\w-]+ -- \S)/,
    message: "Write // oxlint-disable-next-line plugin/rule -- reason, and only when the code cannot be fixed."
  },
  {
    name: "@ts-ignore",
    pattern: /@ts-ignore/,
    message: "Use type-safe code or @ts-expect-error with a specific reason."
  }
];

/** @type {BannedPattern[]} */
const sourcePatterns = [
  ...suppressionPatterns,
  {
    name: "plain throw new Error",
    pattern: /\bthrow\s+new\s+Error\s*\(/,
    message: "Use AppError with a machine-readable code instead."
  },
  {
    name: "as any",
    pattern: /\bas\s+any\b/,
    message: "Avoid escaping TypeScript's type system."
  }
];

/**
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function collectTypeScriptFiles(dir) {
  const entries = await fs.readdir(path.join(rootDir, dir), { recursive: true });
  return entries.filter((entry) => entry.endsWith(".ts")).map((entry) => path.join(dir, entry)).toSorted();
}

/**
 * @param {string} filePath
 * @param {BannedPattern[]} bannedPatterns
 * @returns {Promise<string[]>}
 */
async function checkFile(filePath, bannedPatterns) {
  const contents = await fs.readFile(path.join(rootDir, filePath), "utf8");
  return contents.split(/\r?\n/).flatMap((line, index) =>
    bannedPatterns
      .filter(({ pattern }) => pattern.test(line))
      .map(({ name, message }) => `${filePath}:${index + 1}: ${name}: ${message}\n  ${line.trim()}`));
}

const sourceFiles = await collectTypeScriptFiles("src");
const testFiles = await collectTypeScriptFiles("test");
const findings = await Promise.all([
  ...sourceFiles.map(async (file) => checkFile(file, sourcePatterns)),
  ...testFiles.map(async (file) => checkFile(file, suppressionPatterns))
]);
const violations = findings.flat();

if (violations.length > 0) {
  console.error("Static policy violations found:");
  for (const violation of violations) {
    console.error(violation);
  }
  process.exitCode = 1;
} else {
  console.log(`Static policy passed for ${sourceFiles.length} source and ${testFiles.length} test files.`);
}
