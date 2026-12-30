#!/usr/bin/env node
// Fails if a tracked file contains something shaped like a real credential. Run before every push.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const PATTERNS = [
  [/si_(seller|buyer)_[A-Za-z0-9]{16,}/, 'Surplus key'],
  [/inf_[A-Za-z0-9]{20,}/, 'inference key'],
  [/sk-[A-Za-z0-9_-]{20,}/, 'provider key'],
  [/gh[opsu]_[A-Za-z0-9]{20,}/, 'GitHub token'],
  [/discord(app)?\.com\/api\/webhooks\/\d{6,}\/[A-Za-z0-9_-]{20,}/, 'Discord webhook'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\b0x[a-fA-F0-9]{64}\b/, 'private key or hash'],
  [/AKIA[0-9A-Z]{16}/, 'AWS access key'],
];
// Placeholders used in docs and tests.
const ALLOW = [/si_seller_TESTONLY/, /si_seller_your_key/, /si_seller_\*\*\*/];

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(Boolean);
let bad = 0;
for (const file of files) {
  if (!fs.existsSync(file) || fs.statSync(file).size > 2_000_000) continue;
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const [re, name] of PATTERNS) {
      if (re.test(line) && !ALLOW.some((a) => a.test(line))) {
        bad += 1;
        process.stderr.write(`${file}:${i + 1}: looks like a ${name}\n`);
      }
    }
  });
}
if (bad) {
  process.stderr.write(`\n${bad} possible secret(s). Remove them before committing.\n`);
  process.exit(1);
}
process.stdout.write(`check-secrets: ${files.length} files clean\n`);
