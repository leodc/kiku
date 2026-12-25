# Evaluate Kiku’s language quality

The [synthetic corpus](../tests/fixtures/language-quality.json) has twelve independent Meeting cases. It covers Japanese, English, Spanish and switching among all three. Each case includes the input, one acceptable interpretation and explicit facts a reviewer can check. The references are examples. Other wording can be equally accurate.

## Run the offline checks

```sh
node --test tests/language-quality.test.js
```

These checks also run under `npm test`. They simulate every response. They verify the corpus, request fields, strict output schemas and how Kiku reads a supplied answer. They also check that Video and previews omit profile fields, Suggest asks only for a reply, and typed text travels independently. A passing test gives no evidence about a model’s linguistic accuracy or speed.

## Review actual output separately

Use a separate, explicitly authorized run with approved synthetic material and an agreed cost limit. Stop at that limit. For a corpus or prompt revision, have a reviewer familiar with Japanese and the target language check the references and grading criteria before comparing runs. Keep the same case IDs and inputs across builds.

1. Use a temporary profile with history saving off and a session-only key. Follow the [Meeting test guide](TESTING.md#check-meeting-replies) with consenting test participants. Select OpenAI, enable **Original** and **Rōmaji**, and show Japanese in suggested replies. Record the revision, model, caption settings and preview setting separately for each run.
2. Start a fresh session for each case. Set the language to `input.target`, use only `input.names` and `input.context`, and clear any default alias if the array is empty. Supply the `input.history` lines as earlier tab speech in order, allowing each turn to close before the next line. Then play `input.text`. Keep corrections together without a long pause.
3. Check the original transcript and turn boundaries first. If recognition changed a date or merged separate turns, count the user-visible error and flag the recognition or segmentation issue separately. To isolate interpretation, compare runs with the same transcript and history.
4. Grade the final card before using **Suggest**. For `third-party`, also request a manual suggestion, if available. Grade whether it avoids speaking for Ken. A changed caption or flag after Suggest fails that case’s checks. Never use reference replies or grading criteria as meeting notes.

The scoring sheet covers the OpenAI Meeting path. Keep Local caption observations separate because Local omits reply suggestions, automatic language labels and readings.

## Score a run offline

Generate a blank sheet in the ignored `artifacts/` folder. Use a fresh filename for each run.

```sh
mkdir -p artifacts
node scripts/score-language.mjs --template > artifacts/language-review.json
```

Keep one row for each attempted case. Remove unattempted rows so the summary lists those IDs as unreviewed. Enter only booleans and timing offsets. Keep audio, identities, logs, keys and raw provider responses out of the sheet.

| Field | How to mark it |
| --- | --- |
| `addressed` | Enter `true` if **For you?** appeared automatically, even if the flag was wrong. The scorer compares it with the reference. |
| `unsupportedCommitment` | Enter `true` if any suggested reply promised action, progress or a date without support from the notes. Enter `false` when there was no promise. |
| `checks.caption` | Pass if the final caption keeps the meaning, speaker, uncertainty and question or statement form. Extra facts from notes fail this check. |
| `checks.language` | Pass if the source label matches the reference. Kiku displays `mul` as **MIX**. |
| `checks.automaticReply` | Pass if the presence or absence of a suggested reply before manual intervention matches the reference. |
| Case-specific checks | Follow the corresponding sentence under `checks` in the corpus. For example, identifying June 21 correctly can pass `date` even if the caption loses the self-correction and fails `correction`. |
| `checks.captionReading` | Pass if the Hepburn reading covers the original Japanese parts only, including long vowels, names and the correct contextual reading. |
| `checks.replyMeaning` and `checks.replyReading` | Grade the translation and the Hepburn reading against the exact Japanese reply shown. Check both independently, including negation and numbers. |
| `checks.supportedReply` | Pass if the Japanese answer uses only supported personal facts, leaves missing information open and avoids commitments or claims on behalf of others. |

For every check enter `true` for pass or `false` for fail. Missing required output fails its checks. A missing expected reply also fails its pronunciation and meaning checks. Evaluate punctuation and spacing by whether they change what a listener would understand.

## Measure first and final captions

Use the same playback speed and audio for each comparison. On a single clock, mark the end of the current spoken phrase as zero. Enter both offsets in milliseconds.

- `firstMs` marks the first visible translated words on that card. Include previews, even if later revised. A preview visible 180 ms before speech ends scores `-180`. Exclude placeholder text, original transcripts and audio indicators.
- `finalMs` marks when the completed translation replaces the draft and its streaming cursor disappears. Ignore later pronunciation recovery. If only a final translation appears, enter the same time for both.

Leave both values `null` for an untimed case or if nothing appeared. When only a preview appeared, record its offset and leave the final offset `null`. Track timeouts separately from untimed cases. Compare preview-on and preview-off runs separately.

```sh
node scripts/score-language.mjs artifacts/language-review.json
```

The [offline scorer](../scripts/score-language.mjs) reports pass counts and denominators per check, missed and false **For you?** flags, unsupported commitments, and measured sample counts with nearest-rank p50 and p95 for each delay. Review individual failures alongside the counts. With twelve cases, p95 is sensitive to a single slow result. A faster preview cannot offset a wrong date, amount, negation, recipient or promise.
