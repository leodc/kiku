# Kiku architecture

For the separate macOS prototype, see [Kiku Local and its native messaging host](LOCAL.md#what-runs-locally). This guide describes the regular extension.

Kiku is a Manifest V3 extension for desktop Chrome. Clicking the toolbar icon tells the [service worker](../extension/background.js) to open the [side panel](../extension/panel.js). The panel manages the session from mode selection to shutdown and communicates directly with OpenAI. Kiku requires no backend of its own. Opening the panel, starting Chrome or applying an update never starts audio capture.

In Video setup, the panel checks the active tab in its own window when the mode, tab or page changes and after a toolbar click. Chrome can [omit the tab URL](https://developer.chrome.com/docs/extensions/reference/api/tabs#permissions) until the user grants [temporary access](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab). The panel then asks for a toolbar click. **Video tab ready** means the address passed validation. The panel checks the active tab again at Start, and protected content can still block audio.

## From tab audio to a translation

1. [Capture](../extension/lib/capture.js) starts when the user selects **Start listening** in Meeting or **Start translating** in Video. `captureTab` checks that the active tab matches the selected mode. Meeting requires Google Meet. Video accepts HTTPS pages on the standard port without embedded credentials, excluding Meet and Chrome Web Store hosts. [Chrome provides the audio track](https://developer.chrome.com/docs/extensions/reference/api/tabCapture). Web Audio restores local playback and drives the level meter.
2. [Transcription](../extension/lib/transcription.js) requests a temporary [Realtime credential](https://developers.openai.com/api/docs/guides/realtime-transcription) and streams audio to `gpt-live-transcribe` over WebRTC. Kiku omits the optional language hints to allow speakers to change languages during one session. The data channel returns partial and final transcripts. Kiku requests the [low transcription delay](https://developers.openai.com/api/docs/guides/realtime-transcription#tune-latency-and-accuracy). A local detector checks audio every 50 ms and commits a buffer after about 350 ms of quiet or 4 seconds of speech in Meeting, and 300 ms or 3 seconds in Video. Kiku matches deltas and completions by item ID, deduplicates event IDs and releases final transcripts in commit order.
3. [Conversation history](../extension/lib/conversation.js) includes up to four preceding turns from the current meeting or two preceding segments from the current video session. Translations can run in parallel. A late reply stays attached to its turn without displacing a more recent selection.
4. [Interpretation](../extension/lib/interpret.js) uses the Responses API with `gpt-5.4-mini`. Both modes stream the translation first. The same final request asks for a language code for the current utterance. Kiku labels mixed speech with `mul` and omits uncertain labels. If the source matches the target, the redacted transcript becomes the caption. The optional rōmaji field covers only Japanese speech. In Meeting, the [structured output](https://developers.openai.com/api/docs/guides/structured-outputs) also indicates whether the speaker expects the user to respond and can include a suggested reply. The model considers the conversation, the user’s aliases and the responsibilities in their notes. **Suggest** requests a reply even when Kiku detects no direct question. Video excludes meeting notes, saved names, transcription hints from the profile, question detection and suggestions.

## Speaker labels in Meet

After capture passes its second tab check, [the observer](../extension/lib/meet-speakers.js) starts independently of WebRTC. It runs only in the top frame of the matching Meet room in Chrome’s isolated world. The panel connects to the verified document ID using a random port name. The script accepts the bundled panel only. Each number maps to a Meet participant ID for that capture. The panel receives a number or an unknown result and derives the color from the number. Stop, disconnection or navigation ends the mapping.

The observer checks visible tiles for speaking attributes or animated audio bars. It groups duplicate indicators by ID. It ignores ambiguous signals, drops stale readings and never infers a speaker from tile order or focus. These signals depend on Meet’s interface and can change. The tab title comes separately from the capture checks, including later title updates for the same room. Only the first usable title is kept.

The detector samples the active number on voiced frames. A supported change can end a buffer early. A number needs at least two thirds of voiced samples to label that buffer. The committed audio carries its result through delayed or reordered transcripts, and conflicting evidence on a combined card clears its number. Provider segment labels can separate turns without exposing raw IDs. Neither the tab title nor speaker metadata enters the text context for OpenAI.

## Caption timing

In Meeting, the first transcription delta starts a translation-only request. Subsequent previews use the latest accumulated transcript with up to four preceding turns. They exclude notes and aliases. Kiku starts at most one preview every 900 ms on the same card and keeps only one in flight. The panel [streams the translation](https://developers.openai.com/api/docs/guides/streaming-responses) and keeps the last readable line while revised wording arrives.

A completed transcript replaces its partial text. Kiku combines successive audio buffers until sentence punctuation, 1.2 seconds of silence or a change in speaker label when available. To bound continuous speech without punctuation, Kiku closes at the first completed buffer reaching 200 characters. Closing the card cancels any pending preview and starts full interpretation. Only the validated result can trigger a reply or enter saved history. Stopping discards unfinished captions. Video keeps a separate caption per audio buffer.

Live previews can increase API usage. Actual delay includes transcription, network transit and model processing.

## Translating typed text

The [inline translator](../extension/lib/translator.js) shares one footer between setup, Meeting and Video. The panel reserves space below the conversation for the input and a scrollable result. It follows the latest caption through footer size changes while preserving the position of a reader who scrolled up.

The [translation request](../extension/lib/translate.js) accepts up to 2,000 characters without starting capture. Its default direction takes Spanish or English input and requests a Japanese phrase and its Hepburn reading. Only the reading enters the panel and the copy button. Spanish and English targets return the translated text. Each request excludes meeting notes, aliases and conversation history. Editing the input or changing the target cancels the pending request. Closing the translator also clears the input and restores the default target.

The interpreter and the text translator use the same [Responses API client](../extension/lib/responses.js) for authentication, a 20-second timeout and error handling. Both set `store: false`.

## Settings and session lifetime

[Settings](../extension/lib/settings.js) stores encrypted default names and aliases alongside display preferences and the history opt-in in `chrome.storage.local`. Loading a profile migrates older plaintext default aliases to encrypted storage. The panel sends draft updates to the local service worker. The worker validates the sender and message, then encrypts a window-specific draft in session storage. A cross-window lock and reset ID prevent old edits from restoring erased data. The aliases in effect when the call starts apply throughout the call. Video shares the key and display preferences and leaves the Meeting draft untouched.

Panels in one profile share a [credential store](../extension/lib/credentials.js). By default Kiku stores a sealed credential in `chrome.storage.session`. **Remember key on this device** switches to an encrypted record in `chrome.storage.local` with its own vault label. The panel requires trusted-only access for both storage areas before initialization. It validates the stored key, retains only its status and a random entry identifier between uses, and rechecks it for each translation request and Realtime connection. It never populates the Settings field with an existing credential. A Web Lock serializes edits and reads across windows. A stale dialog cannot overwrite a newer key, and an unreadable record can be removed or replaced. Key changes cancel active requests and listening.

The two display settings are independent.

- **Conversation** shows only the Spanish or English translation by default. **Original** reveals the original transcripts, including earlier turns, when they differ from the caption. It reuses the stored `showJapanese` preference. **Rōmaji** requests readings for new Japanese speech and displays any already available. Enabling it sends no requests for earlier turns.
- In Meeting, **Suggested replies** include the meaning in the selected language. The schema requests the Japanese reply first, followed by its Hepburn reading and meaning. Kiku checks readings against the meaning after normalizing accents, case, spacing and punctuation. If a reading is missing, invalid or copies the meaning, one retry sends just the Japanese reply. A failed retry leaves the reply and **For you?** intact and disables copying the unavailable reading. History review applies the same checks locally and preserves the language of older replies. The default **Rōmaji + Japanese** also displays Japanese script. **Rōmaji only** hides the script. The choice applies to both automatic replies and replies requested with **Suggest**.

Switching tabs leaves capture on the original tab. Closing, replacing or reloading the tab ends capture. Meeting tracks the Meet room path. Video normally stops when the page URL changes. On YouTube watch pages, it tracks the origin and video ID so that changing playback position can keep capture active. An ad or another video playing at the same URL can remain audible until the user stops capture.

**Stop** cancels pending requests, closes the WebRTC connection and releases the audio track and audio context. The live conversation stays visible until the user selects **Back to setup** or closes the panel. See the [privacy guide](privacy.html) and [security notes](../SECURITY.md) for the data flow and retention controls.

## Optional local meeting history

[Meeting history](../extension/lib/meeting-history.js) starts tracking a session only when saving was enabled before a Meet call. The setting defaults to off. A session marker blocks late writes for individually deleted meetings and meetings started before the last clear. As translations finish, [the archive](../extension/lib/history.js) snapshots completed turns and updates a record with a random ID. It excludes input notes, alias lists, credentials, audio, URLs and incomplete turns. Video sessions and typed translations never enter the archive.

The [profile vault](../extension/lib/vault.js) uses Web Crypto AES-256-GCM with a fresh IV and a storage label bound to each encrypted value. IndexedDB holds a non-extractable key for this extension profile. The record ID and start time remain available for indexing and expiry. Web Locks coordinate writes across windows. The archive keeps the newest turns within 2 MiB per plaintext record and the newest 20 meetings within 5 MiB of stored records. Cleanup prunes meetings aged 30 days or more when the archive is checked.

The encrypted record holds the optional meeting title and per-turn speaker numbers. Older records open without these fields. History search runs locally across the saved titles, transcripts, translations, readings and replies. Review uses the current display preferences. Turning off saving leaves existing records available until deletion or expiry. Deleting a meeting in another panel also stops tracking that record.

## Local updates

Kiku loads an unpacked extension folder. There is no store release or in-extension download service. The optional [macOS user job](../scripts/mac-update.sh) uses Git over SSH to check the repository for stable `vX.Y.Z` tags on `main`. It compares the whole manifest against the reviewed template and the tag and updates the managed extension folder. Only the tagged `extension/` files enter that folder. A Chrome restart activates the files automatically. To activate them sooner, use **? → Update from folder → Reload Kiku** in each profile. Reloading clears session-only keys and drafts. Remembered keys, saved preferences and meeting history stay local to the same extension installation. See the [release guide](RELEASING.md).
