# Kiku security review · 0.7.1 (historical)

The decision, findings and test counts below apply to version 0.7.1. For the current extension, see [Security and privacy](../SECURITY.md) and the [changes since the review](#changes-since-the-review).

## Decision

Kiku is a personal, bring-your-own-key extension. This build reduces accidental disclosure, unintended recording and cross-window data retention. **A shared or privileged OpenAI key still belongs on a trusted server.** Anyone who controls the unlocked Chrome profile or the installed extension code can use the key while Kiku can use it. A key that unlocks automatically after an update shares that trust boundary.

For a personal installation, use a dedicated restricted project key, leave **Remember key on this device** off on shared or managed computers, and monitor usage. Keep meeting history off unless the participants and your organization permit retention. If a key has been exposed, revoke it in the [OpenAI dashboard](https://platform.openai.com/api-keys). Removing the copy from Kiku does not revoke it.

For a team deployment, authenticate users on a backend, apply per-user permissions and usage limits, proxy Responses requests and mint short-lived Realtime credentials. Follow [OpenAI’s key safety guidance](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety). This build retains the personal direct-to-OpenAI workflow.

## Scope

The review covered the 0.7.0 extension and the local 0.7.1 changes, including the credential lifecycle, storage access, WebRTC, Responses streaming, display and clipboard, history, Chrome permissions, packaging, release workflow and optional macOS updater. Reviewers used the public repository clone, controlled service responses and temporary browser profiles. No personal browser profile, live API key, real meeting, account activity, device configuration or installed scheduler was inspected. Severity describes the impact in this deployment, with exposure conditions listed below.

## Findings and fixes

| Priority | Exposure in 0.7.0 | Change in 0.7.1 | Verification |
| --- | --- | --- | --- |
| High | A pasted key in notes or aliases could be included repeatedly in model inputs or visible replies. | Reject or redact recognizable credentials in user fields, drafts, hints, structured output, streams and history. Filter the configured key from text at request boundaries. | [Secret filtering](../tests/secrets.test.js), [Responses](../tests/responses.test.js), [Realtime](../tests/transcription.test.js) and [panel](../tests/browser/panel.test.js) |
| Medium | Session keys and drafts were readable as plaintext values by trusted extension contexts. A failed retention change could leave two copies. | Encrypt session items under separate labels, restrict both storage areas, remove the other retention mode before writing, and recheck the key under a lock before use. A failed transition may require re-entry. A damaged alias record cannot prevent independent removal of a stored key. | [Credential and storage tests](../tests/security.test.js), [panel](../tests/browser/panel.test.js), [restart](../tests/browser/history.test.js) |
| High | Clear my data left other windows’ drafts behind. Older editors and late history writes could restore deleted content or a prior saving preference. | Reset all open panels in this installation, cancel pending work and invalidate old writes. Apply profile and history checks under separate cross-window locks. | [Archive](../tests/history.test.js), [history UI](../tests/browser/history.test.js) and [panel](../tests/browser/panel.test.js) |
| High | A stale tab selection or a non-room Meet page could pass initial setup. | Require a room code, recheck the tab and media identity before WebRTC and stop when access is lost. This does not establish that participants consented. | [Capture](../tests/capture.test.js) and [browser capture](../tests/browser/capture.test.js) |
| Medium | The optional scheduled updater accepted changes to browser capabilities without manual review. ZIP output paths could follow local links. | Check the complete reviewed manifest. Reject linked destinations and replace outputs via private staging. A previously installed scheduler requires a [separate upgrade](RELEASING.md#upgrade-an-existing-scheduler). | [macOS updater](../tests/mac-update.test.js) and [packaging](../tests/release.test.js) |

## Changes since the review

Version 0.9.0 added `scripting` for the [Meet speaker observer](ARCHITECTURE.md#speaker-labels-in-meet). It uses the existing temporary tab grant. Page indicators and titles are untrusted. Labels are hints for the reader and do not authorize actions.

Version 0.10.0 added optional `nativeMessaging` to [regular Kiku](../extension/manifest.json). The panel requests permission when the user starts Local capture or submits Local text. Local sends the selected languages and tab audio or typed text to the [Mac helper](LOCAL.md#what-runs-locally). If permission is denied or the helper fails, the operation stops without switching to OpenAI. Regular Kiku retains its OpenAI host permission and profile storage.

[Kiku Local](../local/extension/manifest.json) requires `nativeMessaging` and omits the cloud client, host permissions and browser storage permission. Both editions use the same separately installed helper. It runs as the macOS user, outside the extension's network policy. Review the helper and its authorized extension IDs separately. The [scheduled updater](RELEASING.md#upgrade-an-existing-scheduler) updates only the regular extension.

## Boundaries that still matter

- The [Chrome storage model](https://developer.chrome.com/docs/extensions/reference/api/storage) separates extension data from web pages. Authenticated encryption protects stored values in isolation. The non-extractable encryption key lives in the same Chrome profile. It cannot prevent a compromised extension from using the vault. The configured API key necessarily exists in memory during use.
- The panel loads bundled scripts only, uses text nodes for model output, forbids frames and requires Trusted Types for script sinks. The worker accepts window-scoped draft writes from the bundled panel. The 0.7.1 review found no new Chrome permissions or third-party endpoints for that version.
- With OpenAI selected, audio from the entire captured tab goes to OpenAI. The text filter cannot prevent disclosure through speech, screen sharing, a clipboard, arbitrary secret formats or confidential facts in notes. Treat all model responses as suggestions and review before copying or speaking. See [data flows and retention](../SECURITY.md).
- A checksum detects a damaged file. A publisher who can replace both the ZIP and checksum or publish new code with the same permissions can still change behavior. Review the publisher and update source.
- During the 0.7.1 review, a local pattern scan of the reachable public Git history, working files and generated package found only synthetic test placeholders. The npm advisory check reported no known vulnerabilities in the locked development dependencies at the time. Neither result establishes that a private key has never been exposed.

## Reproduce the checks

### Current working tree

Follow [CONTRIBUTING.md](../CONTRIBUTING.md) for the development setup. Use a clean checkout to test exactly `HEAD`. The commands below include any uncommitted edits and replace the local ZIP and checksum. The tests use synthetic inputs and simulated services.

```sh
npm test
npm run test:browser
npm run package
npm run verify:release
shasum -a 256 -c Kiku-Chrome.zip.sha256
```

Check for skipped native tests and review the [CI jobs](RELEASING.md#check-a-change-before-tagging). Use the [offline checklist](TESTING.md#check-key-storage-offline) for manual verification. For a release candidate, pass its matching version tag to the [ZIP verifier](RELEASING.md#build-and-verify-the-zip).

### Historical 0.7.1 checks

The original assessment covered 108 unit tests and 33 Chromium tests. To repeat those checks, use a separate checkout of `v0.7.1` and follow its development setup. In that checkout, run the commands above with `npm run verify:release -- v0.7.1` as the verification step. The optional `npm audit --ignore-scripts` query contacts npm and reports advisories available today.
