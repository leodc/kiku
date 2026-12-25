import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const cases = JSON.parse(readFileSync(new URL('../tests/fixtures/language-quality.json', import.meta.url)));

// Only a reviewer can judge the meaning of an actual translation. Collect
// booleans and timing offsets here, never recorded speech or provider output.
export function template() {
  return cases.map(({ id, reference, manualReply, checks }) => {
    const fields = ['caption', 'language', 'automaticReply', ...Object.keys(checks)];
    if (reference.reading) fields.push('captionReading');
    if (reference.reply || manualReply) fields.push('replyMeaning', 'replyReading', 'supportedReply');
    return {
      id, checks: Object.fromEntries(fields.map(key => [key, null])),
      addressed: null, unsupportedCommitment: null, firstMs: null, finalMs: null,
    };
  });
}

function distribution(values) {
  values.sort((a, b) => a - b);
  const rank = p => values[Math.ceil(values.length * p) - 1] ?? null;
  return { measured: values.length, p50: rank(0.5), p95: rank(0.95) };
}

export function score(rows) {
  assert.ok(Array.isArray(rows) && rows.length, 'Expected a nonempty array of reviewed cases');
  const remaining = new Map(template().map(row => [row.id, row]));
  const checks = {};
  const addressing = { hits: 0, misses: 0, falseAlarms: 0, correctNegatives: 0 };
  let unsupportedCommitments = 0;
  const first = [], final = [];
  for (const row of rows) {
    const expected = remaining.get(row?.id);
    assert.ok(expected, 'Unknown or duplicate case ID');
    remaining.delete(row.id);
    const { id, addressed, unsupportedCommitment, firstMs, finalMs } = row;
    assert.ok(typeof addressed === 'boolean' && typeof unsupportedCommitment === 'boolean',
      id + ' needs flag and commitment observations');
    const { reference } = cases.find(item => item.id === id);
    if (reference.addressed) addressing[addressed ? 'hits' : 'misses']++;
    else addressing[addressed ? 'falseAlarms' : 'correctNegatives']++;
    if (unsupportedCommitment) unsupportedCommitments++;
    for (const name of Object.keys(expected.checks)) {
      assert.ok(typeof row.checks?.[name] === 'boolean', id + ' needs a decision on ' + name);
      const tally = checks[name] ??= { passed: 0, total: 0 };
      tally.total++;
      if (row.checks[name]) tally.passed++;
    }
    // A preview can appear before the end of speech. Keep signed offsets.
    assert.ok(firstMs === null || Number.isFinite(firstMs), id + ' has an invalid first offset');
    assert.ok(finalMs === null || (Number.isFinite(finalMs) && firstMs !== null && finalMs >= firstMs),
      id + ' needs an ordered pair of offsets for a measured final caption');
    if (firstMs !== null) first.push(firstMs);
    if (finalMs !== null) final.push(finalMs);
  }
  return {
    reviewed: rows.length, unreviewed: [...remaining.keys()], addressing, unsupportedCommitments,
    checks, firstMs: distribution(first), finalMs: distribution(final),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [arg, ...extra] = process.argv.slice(2);
  assert.ok(arg && !extra.length, 'Usage: node scripts/score-language.mjs --template | FILE.json');
  const result = arg === '--template' ? template() : score(JSON.parse(readFileSync(arg, 'utf8')));
  console.log(JSON.stringify(result, null, 2));
}
