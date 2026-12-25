# Use local processing on macOS

Regular **Kiku** lets you choose **Processing → Local · Mac** or **OpenAI · Cloud**. This choice applies to live audio and typed text. OpenAI is the initial default. Kiku remembers your choice and the spoken language locally for new panels in this profile. Check each window before starting. To switch, stop and return to setup. Switching cancels pending typed translations and clears the text box. Local never switches to OpenAI on failure.

**Kiku Local** is a separate edition for environments where the extension must have no OpenAI client or host permission. Look for a green **Mac** badge. Both editions use the same helper. The regular ZIP contains the selector and the browser code. Install the native helper separately from the matching source checkout.

## Try the demo first

Use a Mac running macOS 26.4 or later with a compatible Swift toolchain and SDK, Node.js 22.12 or later, and installed Apple language models. Follow [the development setup](../CONTRIBUTING.md#set-up-the-project) for Playwright and Chromium. From the repository root, run

```sh
npm run local:build
npm run local:demo -- --combined
```

`local:build` compiles a development helper and standalone extension under `artifacts/kiku-local-dev/`. Both demos use that helper in a temporary Chrome for Testing profile with its own native host registration. Building and running the demo preserves the installed helper, standalone extension and Chrome registration. The combined demo reads the regular extension from `extension/`. If regular Chrome also loads that directory, use a separate checkout to try a different branch.

The test page at `https://kiku.test/` is supplied from memory. Playwright puts the browser context offline and blocks other web requests. The toolbar action opens the panel. No capture starts automatically.

1. Select **Video**, then **Processing → Local · Mac**. Choose **Japanese** and **Spanish**. OpenAI is unavailable in this offline demo.
2. Click **Start translating** and allow Chrome to communicate with the helper. When the timer starts, play a sample on the test page. If there are no samples, choose a non-confidential local speech file. The first translation may take several seconds.
3. Check the original words and the translated caption. Try a second phrase. **Stop & clear** releases the tab and clears all captions. Closing the test tab ends the demo and removes the temporary profile on normal exit.
4. For a text-only check, choose **Translate**. With Japanese speech and Spanish captions, it opens in **Spanish → Japanese**. Enter `¿Puedes repetirlo, por favor?` and press **Enter**. Close the translator to clear both input and output.

Run `npm run local:demo` without the extra flag for **Kiku Local**. Click **Video → Start listening**, wait for **Listening** and play the clips. Try **Translate text → Insert sample → Translate** from setup.

Both editions reverse the caption languages for typed replies. With English speech and English captions, the translator defaults to **English → Japanese**. In the combined panel, typing or choosing a text language keeps the current direction until you close the translator.

The demo recognizes two optional [Common Voice 25.0 Japanese samples (CC0)](https://huggingface.co/datasets/FluidInference/cv-corpus-25.0-ja/blob/main/README.md) in `artifacts/kiku-local/samples/`. These files are local test inputs. They are excluded from Git and the extension. The demo never downloads them.

| Test file | Source clip | Check |
| --- | --- | --- |
| `45208890.mp3` | `common_voice_ja_45208890.mp3` | The meeting starts at ten. |
| `28555757.mp3` | `common_voice_ja_28555757.mp3` | The speaker thanks someone for their cooperation. |

## Optional installation in regular Chrome

Only proceed on a device where native messaging and unpacked extensions are allowed. Ask IT about transcription and get participant permission before using live Meeting capture.

1. Go to `chrome://extensions`. If you already load **Kiku** from this checkout, stop listening and reload it. Reloading clears drafts and session-only keys. For a new installation, enable Developer mode if approved, select **Load unpacked** and choose **extension/**.
2. From the repository root, run `npm run local:install`. If you use a different folder, including an extracted ZIP, select **Processing → Local · Mac** and click **Mac helper** in the lower left. In **Set up the Mac helper**, verify the extension ID belongs to your trusted Kiku installation. Run the displayed command from the repository root. Keep this checkout and its build output in place.
3. On a Google Meet room or eligible HTTPS video tab, click the Kiku icon. Select **Meeting** or **Video**, then **Local · Mac**. Choose Japanese or US English speech and Spanish or English captions. English to English displays the transcript directly.
4. Click **Start listening** or **Start translating** only when ready. Chrome asks for its optional native messaging permission the first time you start local capture or submit local text. Kiku captures all audio in the selected tab, including other players and shared media. **Original** controls the source line. Click **Stop & clear** when finished.

For **Kiku Local** only, run `npm run local:install` and load **artifacts/kiku-local/extension** in Chrome. Reserve `artifacts/kiku-local-dev/` for testing. Use the icon marked **Mac**. This edition has no provider selector.

### Registration, updates and removal

The installer builds the helper and registers its absolute path in `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.kiku.local.json`. The registration applies to Google Chrome profiles of the current macOS user. It allows the standalone ID `nddkikgmddooiopnomfhodbojkfjjegh` and the regular Kiku ID derived from the checkout’s `extension/` path. Passing an ID with `npm run local:install -- ID` registers that regular installation instead. Additional installations retain existing registered IDs. Conflicting registrations are left untouched.

To update an existing installation, stop listening in both editions and update the original checkout to the reviewed version. Run the update from its root.

```sh
npm run local:update
```

This rebuilds `artifacts/kiku-local/kiku-host` and `artifacts/kiku-local/extension/` from that checkout. The Swift build targets macOS 26.4 even when compiled on a newer Mac. It preserves the registration and all authorized IDs, including installations made with an explicit ID. It also supports the earlier standalone layout. A missing or conflicting registration stops the update. Use `local:install` for initial registration or to authorize an additional ID. Reload the updated extensions in Chrome. The regular updater does not manage the helper or standalone build.

New panels require a helper that supports the `ack-v1` audio protocol. If setup reports a protocol mismatch, update the helper and reload the extension before trying again. The new helper also supports earlier panels. Typed translation uses its own unchanged protocol.

Run `npm run local:uninstall` or `npm run local:uninstall -- ID` using the same checkout and ID as installation. Removing the last regular ID removes the registration for both editions. This leaves the build and test files in place. Remove the extensions separately in Chrome.

## What runs locally

- Both [regular Kiku](../extension/panel.js) and [Kiku Local](../local/extension/panel.js) check the selected tab before model preparation. The [shared capture module](../extension/lib/capture.js) rechecks that selection before capture and validates the tab again after Chrome supplies the track. The extension requests no microphone or camera.
- [The audio worklet](../extension/lib/pcm-worklet.js) converts tab audio to 100 ms frames of 16 kHz mono PCM. [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) carries framed messages over the helper’s standard input and output. No local HTTP server is required.
- With `ack-v1`, [the helper](../local/native/Processing.swift) confirms each frame as Speech pulls it from the queue, including silent frames. The [panel](../extension/lib/local-engine.js) stops capture if another frame arrives with 24 still outstanding (2.4 seconds of audio), or if pending audio goes three seconds without a confirmation. Silence alone never times out. After speech, 800 ms of quiet prompts the helper to finalize a phrase.
- [The Swift helper](../local/native/Kiku.swift) checks installed assets, uses [SpeechTranscriber](https://developer.apple.com/videos/play/wwdc2025/277/) for partial and final text and [TranslationSession](https://developer.apple.com/documentation/translation/translationsession) for completed phrases. It requests high-fidelity translation with installed languages only. The panel keeps at most 200 completed captions in memory. No meeting notes, aliases, history, speaker labels, automatic language switching, rōmaji or suggested replies are included.
- The [local manifest](../local/extension/manifest.json) has no host or storage permissions and uses `connect-src 'none'`. This edition includes no OpenAI client, API key field, model downloader, analytics or cloud fallback. A missing model, loss of the helper or overload stops the affected operation. Check installed speech and translation languages and the helper registration if setup fails.

## Limits of this test

The helper runs as the current macOS user. The extension’s network policy and the demo’s browser restrictions do not firewall the helper or Apple system services. The OS can manage model updates independently. Normal Meet calls and streamed videos still use the network. Local processing does not establish corporate approval or protect against screen sharing, a compromised Mac or a modified helper.

Before using sensitive material, have IT verify the build and distribution method, endpoint traffic including system services, and applicable notice and retention requirements. Test with non-confidential speech under normal meeting load first. Compare names, dates, negations and numbers, and measure the delay after each utterance. Overlap and language changes can cause errors.
