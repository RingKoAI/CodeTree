/**
 * Copy the tree-sitter grammars required at runtime into dist/grammars.
 *
 * The server looks for `grammars/` next to the compiled parse directory, so a
 * published package and a local build use the same lookup order.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const { REQUIRED_GRAMMARS } = await import(pathToFileURL(path.join(root, 'dist', 'config.js')).href);

const source = path.join(root, 'node_modules', 'tree-sitter-wasms', 'out');
const target = path.join(root, 'dist', 'grammars');
fs.mkdirSync(target, { recursive: true });

let copied = 0;
const missing = [];
for (const grammar of REQUIRED_GRAMMARS) {
  const from = path.join(source, grammar);
  if (!fs.existsSync(from)) {
    missing.push(grammar);
    continue;
  }
  fs.copyFileSync(from, path.join(target, grammar));
  copied += 1;
}

process.stdout.write(`[*] grammars: copied ${copied}/${REQUIRED_GRAMMARS.length} to dist/grammars\n`);
if (missing.length > 0) {
  process.stderr.write(`[!] missing grammars in tree-sitter-wasms: ${missing.join(', ')}\n`);
  process.exitCode = 1;
}
