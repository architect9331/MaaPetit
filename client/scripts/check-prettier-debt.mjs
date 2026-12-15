#!/usr/bin/env node
/**
 * Keeps the Prettier exemption list in `.prettierignore` shrinking.
 *
 * `.prettierignore` lists legacy files that predate the formatter. Without a
 * guard, a file that someone reformats by hand stays exempt forever and the
 * debt never goes down. This script reads every entry under the
 * "Legacy files awaiting reformatting" heading and fails when one of them is
 * already Prettier-clean, because that entry should then be deleted.
 *
 * The Prettier Node API is used instead of the CLI: an explicitly named path is
 * still skipped by `.prettierignore`, so the CLI cannot inspect exempt files.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ignorePath = path.join(clientRoot, '.prettierignore');
const DEBT_HEADING = '# Legacy files awaiting reformatting';

/** Entries exempt for a reason other than "not yet reformatted". */
const NOT_DEBT = new Set(['src/index.css', 'src/maapetit.css']);

const require = createRequire(import.meta.url);
const prettier = require('prettier');

function readDebtEntries() {
  const lines = readFileSync(ignorePath, 'utf8').split('\n');
  const start = lines.indexOf(DEBT_HEADING);
  if (start === -1) {
    throw new Error(`Missing "${DEBT_HEADING}" heading in .prettierignore`);
  }
  return lines
    .slice(start + 1)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !NOT_DEBT.has(line));
}

const config = await prettier.resolveConfig(path.join(clientRoot, 'src/App.tsx'));
const entries = readDebtEntries();
const alreadyClean = [];

for (const entry of entries) {
  const absolute = path.join(clientRoot, entry);
  let source;
  try {
    source = readFileSync(absolute, 'utf8');
  } catch {
    // A deleted or renamed file should also leave the list.
    alreadyClean.push(`${entry} (missing)`);
    continue;
  }
  const formatted = await prettier.format(source, { ...config, filepath: absolute });
  if (formatted === source) alreadyClean.push(entry);
}

if (alreadyClean.length > 0) {
  console.error(
    'These entries are already Prettier-clean (or no longer exist) yet are still\n' +
      'listed in .prettierignore. Remove them from the "Legacy files awaiting\n' +
      'reformatting" section so the exemption list keeps shrinking:\n',
  );
  for (const file of alreadyClean) console.error(`  ${file}`);
  process.exit(1);
}

console.log(`Prettier debt ratchet OK: ${entries.length} files still awaiting reformatting.`);
