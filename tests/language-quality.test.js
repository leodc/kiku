import assert from 'node:assert/strict';
import test from 'node:test';
import { interpret, interpretPreview } from '../extension/lib/interpret.js';
import { translate } from '../extension/lib/translate.js';
import { cases, score, template } from '../scripts/score-language.mjs';

test('the language corpus covers all directions, critical facts and addressing scenarios', () => {
  assert.equal(new Set(cases.map(item => item.id)).size, cases.length);
  assert.deepEqual(new Set(cases.map(item => item.input.target)), new Set(['en', 'es']));
  assert.deepEqual(new Set(cases.map(item => item.reference.sourceLanguage)), new Set(['ja', 'en', 'es', 'mul']));
  const checks = new Set(cases.flatMap(item => Object.keys(item.checks)));
  for (const name of ['date', 'correction', 'amount', 'negation', 'ticket', 'owner', 'group', 'previousName',
    'missingFacts', 'commitment', 'mixed', 'thirdParty', 'ambiguousName', 'nameReading', 'verbatim']) {
    assert.ok(checks.has(name), name);
  }
  for (const { input, reference, checks } of cases) {
    assert.equal(Boolean(reference.reply), reference.addressed);
    assert.equal(Boolean(reference.reason), reference.addressed);
    if (input.target === reference.sourceLanguage) assert.equal(input.text, reference.translation);
    for (const criterion of Object.values(checks)) assert.ok(criterion.trim());
  }
});

// Replaying a known answer exercises the request and parser contract only.
// A human scores the meaning of actual outputs in a separate review.
for (const { id, input, reference, manualReply } of cases) {
  test('language request and response contract for ' + id, async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected extra request'));
    const { target, ...meeting } = input;
    const { text, history } = meeting;
    const { addressed, reason, reply, ...caption } = reference;
    const options = { ...input, apiKey: 'synthetic-only', includeReading: true };
    async function replay(name, fields, output, send) {
      const before = fetch.mock.callCount();
      const content = [{ type: 'output_text', text: JSON.stringify(output) }];
      fetch.mock.mockImplementationOnce(async () => Response.json({
        status: 'completed', output: [{ type: 'message', content }],
      }));
      const result = await send();
      assert.equal(fetch.mock.callCount(), before + 1);
      const [url, init] = fetch.mock.calls.at(-1).arguments;
      assert.equal(url, 'https://api.openai.com/v1/responses');
      const body = JSON.parse(init.body);
      assert.equal(body.store, false);
      assert.deepEqual(JSON.parse(body.input), fields);
      assert.ok(!init.body.includes(options.apiKey));
      if (input.context) assert.ok(!body.instructions.includes(input.context));
      const { format } = body.text;
      assert.equal(format.name, name);
      assert.equal(format.strict, true);
      assert.equal(format.schema.additionalProperties, false);
      assert.deepEqual(format.schema.required, Object.keys(output));
      if (name !== 'manual_translation') assert.match(body.instructions, target === 'es' ? /Mexican Spanish/ : /into English/);
      return result;
    }

    const final = await replay('meeting_turn', meeting, reference, () => interpret(options));
    assert.deepEqual(final, { reading: '', ...reference });
    const preview = await replay('meeting_preview', { text, history }, { translation: reference.translation },
      () => interpretPreview(options));
    assert.deepEqual(preview, { translation: reference.translation });
    const video = await replay('video_caption', { text, history: history.slice(-2) }, caption,
      () => interpret({ ...options, source: 'video', force: true }));
    assert.deepEqual(video, { reading: '', ...caption, addressed: false, reason: '', reply: null });
    if (manualReply) {
      const suggestion = await replay('meeting_reply', meeting, { reply: manualReply },
        () => interpret({ ...options, force: true }));
      assert.deepEqual(suggestion, { reply: manualReply });
    }
    if (reply) {
      const typed = { text: reply[target] };
      const japanese = { translation: reply.ja, reading: reply.romaji };
      const result = await replay('manual_translation', typed, japanese,
        () => translate({ ...options, ...typed, target: 'ja' }));
      assert.deepEqual(result, japanese);
    }
  });
}

test('manual scores separate false alarms, missed questions, unsupported promises and timing coverage', () => {
  const rows = template().filter(row => ['corrected-date', 'prior-name', 'unknown-status'].includes(row.id));
  for (const row of rows) {
    row.addressed = row.id !== 'prior-name';
    row.unsupportedCommitment = row.id === 'unknown-status';
    for (const name of Object.keys(row.checks)) row.checks[name] = name !== 'correction';
  }
  Object.assign(rows[0], { firstMs: -180, finalMs: 720 });
  Object.assign(rows[1], { firstMs: 350, finalMs: 850 });
  rows[2].firstMs = 200;
  const result = score(rows);
  assert.deepEqual(result.addressing, { hits: 1, misses: 1, falseAlarms: 1, correctNegatives: 0 });
  assert.equal(result.unsupportedCommitments, 1);
  assert.deepEqual(result.checks.date, { passed: 2, total: 2 });
  assert.deepEqual(result.checks.correction, { passed: 0, total: 1 });
  assert.deepEqual(result.firstMs, { measured: 3, p50: 200, p95: 350 });
  assert.deepEqual(result.finalMs, { measured: 2, p50: 720, p95: 850 });
  assert.equal(result.unreviewed.length, cases.length - 3);
  assert.throws(() => score([...rows, rows[0]]), /duplicate/);
  assert.throws(() => score([{ ...rows[0], checks: {} }]), /decision/);
  assert.throws(() => score([{ ...rows[0], firstMs: 721 }]), /ordered pair/);
  assert.throws(() => score(template()), /observations/);
});
