/* On Your Marks – the security scan's result, checked against the findings already looked at (build 001; the same
   way as Life Laundry's, Kerry's build standard).

   Semgrep, with its open rules (JavaScript, TypeScript, secrets), reads the app (public/) and the Worker (worker/)
   on GitHub after every push (.github/workflows/checks.yml, job "security"). Each finding someone has looked at is
   listed in security/accepted-findings.json, by rule, file and the words on the line (not the line number, which
   moves), with why it's safe. This fails when a finding isn't on that list, so only something new needs looking at.

     node tests/security-scan.mjs semgrep.json            check
     node tests/security-scan.mjs semgrep.json --write    re-list everything found now (keeps the reasons);
                                                           only after each new finding has been looked at

   An accepted finding that's no longer found is reported, not failed: the code changed, and the list can be
   re-written. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // works on Windows too
const LIST = path.join(ROOT, 'security', 'accepted-findings.json');
const [, , resultFile, flag] = process.argv;
if (!resultFile) {
  console.error('Usage: node tests/security-scan.mjs <semgrep result .json> [--write]');
  process.exit(2);
}
const out = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
if ((out.errors || []).length) {
  console.error('Semgrep reported errors (it may not have read everything):');
  out.errors.forEach((e) => console.error('  ' + (e.message || JSON.stringify(e)).slice(0, 300)));
  process.exit(1);
}
// the rule's own name, whatever folder the rules were read from
const ruleOf = (id) => String(id).replace(/^.*?\b(javascript|typescript|generic)\./, '$1.');
const lineOf = (file, n) => {
  try {
    return fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n')[n - 1].trim();
  } catch {
    return '';
  }
};
/* A line that may hold a secret is never printed or listed: only a fingerprint of it, so the check's output (kept
   on GitHub) and the list can't leak the very key the scan found. */
const hide = (rule, text) =>
  /^generic\.secrets\./.test(rule)
    ? 'sha256:' + crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
    : text;
const found = out.results.map((r) => {
  const rule = ruleOf(r.check_id);
  return { rule, file: r.path, line: hide(rule, lineOf(r.path, r.start.line)), at: r.start.line };
});
const key = (f) => f.rule + '|' + f.file + '|' + f.line;
const list = fs.existsSync(LIST) ? JSON.parse(fs.readFileSync(LIST, 'utf8')) : { reasons: {}, findings: [] };

if (flag === '--write') {
  const missing = [...new Set(found.map((f) => f.rule))].filter((r) => !list.reasons[r]);
  if (missing.length) {
    console.error('Give a reason for each rule in ' + LIST + ' first ("reasons"): ' + missing.join(', '));
    process.exit(1);
  }
  list.findings = found
    .map(({ rule, file, line }) => ({ rule, file, line }))
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  fs.writeFileSync(LIST, JSON.stringify(list, null, 1) + '\n');
  console.log('Listed ' + list.findings.length + ' findings in ' + path.relative(ROOT, LIST));
  process.exit(0);
}

// compare as counts, so a second copy of an accepted line is still new
const left = new Map();
list.findings.forEach((f) => left.set(key(f), (left.get(key(f)) || 0) + 1));
const fresh = [];
found.forEach((f) => {
  const k = key(f),
    n = left.get(k) || 0;
  if (n) left.set(k, n - 1);
  else fresh.push(f);
});
const gone = [...left].filter(([, n]) => n > 0);
console.log(
  'Security scan: ' +
    found.length +
    ' findings, ' +
    (found.length - fresh.length) +
    ' already looked at, ' +
    fresh.length +
    ' new.',
);
if (gone.length)
  console.log('  (' + gone.reduce((a, [, n]) => a + n, 0) + ' accepted no longer found - the list can be re-written.)');
if (fresh.length) {
  console.log('\nNew - look at each, fix it or add it with a reason:');
  fresh.forEach((f) => console.log('  ' + f.rule + '\n    ' + f.file + ':' + f.at + '  ' + f.line.slice(0, 160)));
  process.exit(1);
}
