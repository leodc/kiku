# Try Kiku Local on macOS

Kiku Local is a separate prototype for live captions and typed translation. Its panel says **Kiku Local** and **On this Mac**. Its toolbar icon has a green **Mac** badge. The regular Kiku extension and `Kiku-Chrome.zip` still use OpenAI. Keep the two unpacked folders separate.

## Try the demo first

Use a Mac running macOS 26.4 or later with a compatible Swift toolchain and SDK, Node.js 22.12 or later, and installed Apple language models. Follow [the development setup](../CONTRIBUTING.md#set-up-the-project) for Playwright and Chromium. From the repository root, run

```sh
npm run local:build
npm run local:demo
```

The demo opens Chrome for Testing with a temporary profile and native host registration. Its test page at `https://kiku.test/` is supplied from memory. Playwright puts the browser context offline and blocks other web requests. The toolbar action opens the panel. No capture starts automatically.

1. Select **Video**. Choose **Japanese** and **Spanish**.
2. Click **Start listening**. When **Listening** appears, play a sample on the test page. If there are no samples, choose a non-confidential local speech file. The first translation may take several seconds.
3. Check the original words and the translated caption. Try a second phrase. **Stop & clear** releases the tab and clears all captions. Closing the test tab ends the demo and removes the temporary profile on normal exit.
4. For a text-only check, choose **Translate text → Insert sample → Translate** from setup. **Clear** or **← Live captions** removes both input and output.

The demo recognizes two optional [Common Voice 25.0 Japanese samples (CC0)](https://huggingface.co/datasets/FluidInference/cv-corpus-25.0-ja/blob/main/README.md) in `artifacts/kiku-local/samples/`. These files are local test inputs. They are excluded from Git and the extension. The demo never downloads them.

| Test file | Source clip | Check |
| --- | --- | --- |
| `45208890.mp3` | `common_voice_ja_45208890.mp3` | The meeting starts at ten. |
| `28555757.mp3` | `common_voice_ja_28555757.mp3` | The speaker thanks someone for their cooperation. |

## Optional installation in regular Chrome

Only proceed on a device where native messaging and unpacked extensions are allowed. Ask IT about transcription and get participant permission before using live Meeting capture.

1. Run `npm run local:install`. It builds the helper and registers its absolute path in `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.kiku.local.json`. The registration is available to Google Chrome profiles for the current macOS user and allows only extension ID `nddkikgmddooiopnomfhodbojkfjjegh`. Conflicting registrations are left untouched.
2. Go to `chrome://extensions`, enable Developer mode if approved and select **Load unpacked**. Choose **artifacts/kiku-local/extension**. Keep this checkout and its build output in place.
3. On a Google Meet room or eligible HTTPS video tab, click the icon marked **Mac** and select **Meeting** or **Video**. Check the spoken language before each session. The input is fixed to Japanese or US English. Captions can be Spanish or English. English to English displays the transcript directly.
4. Click **Start listening** only when ready. Kiku captures all audio in the selected tab, including other players and shared media. The original can appear while a phrase is in progress. **Original** controls the source line on completed captions. Click **Stop & clear** when finished.

To update this checkout, stop listening, run `npm run local:build` and reload **Kiku Local** in Chrome. The regular Kiku updater does not manage this build. To remove the registration, run `npm run local:uninstall` from the same checkout. Remove **Kiku Local** separately in Chrome. Uninstalling the registration leaves the local build and test files in place.

## What runs locally

- [The panel](../local/extension/panel.js) checks the selected tab before model preparation. The [shared capture module](../extension/lib/capture.js) rechecks that selection before capture and validates the tab again after Chrome supplies the track. The extension requests no microphone or camera.
- [The audio worklet](../local/extension/pcm-worklet.js) converts tab audio to 100 ms frames of 16 kHz mono PCM. [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) carries framed messages over the helper’s standard input and output. No local HTTP server is required.
- [The Swift helper](../local/native/Kiku.swift) checks installed assets, uses [SpeechTranscriber](https://developer.apple.com/videos/play/wwdc2025/277/) for partial and final text and [TranslationSession](https://developer.apple.com/documentation/translation/translationsession) for completed phrases. It requests high-fidelity translation with installed languages only. The panel keeps at most 200 completed captions in memory. No meeting notes, aliases, history, speaker labels, automatic language switching, rōmaji or suggested replies are included.
- The [local manifest](../local/extension/manifest.json) has no host or storage permissions and uses `connect-src 'none'`. This edition includes no OpenAI client, API key field, model downloader, analytics or cloud fallback. A missing model, loss of the helper or overload stops the affected operation. Check installed speech and translation languages and the helper registration if setup fails.

## Limits of this test

The helper runs as the current macOS user. The extension’s network policy and the demo’s browser restrictions do not firewall the helper or Apple system services. The OS can manage model updates independently. Normal Meet calls and streamed videos still use the network. Local processing does not establish corporate approval or protect against screen sharing, a compromised Mac or a modified helper.

Before using sensitive material, have IT verify the build and distribution method, endpoint traffic including system services, and applicable notice and retention requirements. Test with non-confidential speech under normal meeting load first. Compare names, dates, negations and numbers, and measure the delay after each utterance. Overlap and language changes can cause errors.
