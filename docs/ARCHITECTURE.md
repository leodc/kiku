# Kiku architecture

Kiku is a Manifest V3 extension for desktop Chrome. Clicking the toolbar icon tells the [service worker](../extension/background.js) to open the [side panel](../extension/panel.js). The panel manages the session from mode selection to shutdown and communicates directly with OpenAI. Kiku requires no backend of its own. Opening the panel, starting Chrome or applying an update never starts audio capture.

In Video setup, the panel checks the active tab in its own window when the mode, tab or page changes and after a toolbar click. Chrome can [omit the tab URL](https://developer.chrome.com/docs/extensions/reference/api/tabs#permissions) until the user grants [temporary access](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab). The panel then asks for a toolbar click. **Video tab ready** means the address passed validation. The panel checks the active tab again at Start, and protected content can still block audio.

## From tab audio to a translation

1. [Capture](../extension/lib/capture.js) starts when the user selects **Start listening** in Meeting or **Start translating** in Video. `captureTab` checks that the active tab matches the selected mode. Meeting requires Google Meet. Video accepts HTTPS pages on the standard port without embedded credentials, excluding Meet and Chrome Web Store hosts. [Chrome provides the audio track](https://developer.chrome.com/docs/extensions/reference/api/tabCapture). Web Audio restores local playback and drives the level meter.
2. [Transcription](../extension/lib/transcription.js) requests a temporary [Realtime credential](https://developers.openai.com/api/docs/guides/realtime-transcription) and streams audio to `gpt-live-transcribe` over WebRTC. The data channel returns partial and final transcripts. Kiku requests the [low transcription delay](https://developers.openai.com/api/docs/guides/realtime-transcription#tune-latency-and-accuracy). A local detector checks audio every 50 ms and ends a turn after about 350 ms of quiet or 4 seconds of speech in Meeting, and 300 ms or 3 seconds in Video. Turn IDs keep final transcripts in speaking order.
3. [Conversation history](../extension/lib/conversation.js) includes up to four preceding turns from the current meeting or two preceding segments from the current video session. Translations can run in parallel. A late reply stays attached to its turn without displacing a more recent selection.
4. [Interpretation](../extension/lib/interpret.js) uses one Responses API call to `gpt-5.4-mini` per turn. Both modes request the translation and optionally a rōmaji reading of the Japanese speech. In Meeting, the [structured output](https://developers.openai.com/api/docs/guides/structured-outputs) also indicates whether the speaker expects the user to respond and can include a suggested reply. The model considers the conversation, the user’s aliases and the responsibilities in their notes. **Suggest** requests a reply even when Kiku detects no direct question. Video excludes meeting notes, saved names, transcription hints from the profile, question detection and suggestions.

## Caption timing

The first field in both response schemas is the translation. The panel [streams text](https://developers.openai.com/api/docs/guides/streaming-responses) from that field while the rest of the response is still being generated. One request produces both the provisional caption and the final result. Only a validated, complete response can trigger a reply or enter Meeting history. Stopping or losing the connection discards unfinished captions.

These timing thresholds apply to local audio segmentation. Actual delay includes transcription, network transit and model processing. Smaller segments can increase the number of API calls or split a sentence across captions.

## Translating typed text

The [Translate text dialog](../extension/lib/translator.js) is available from setup and during live listening. It starts no tab capture and leaves an active session running. The [text translator](../extension/lib/translate.js) accepts up to 2,000 characters. It translates Spanish or English to Japanese by default, always returning Japanese script and rōmaji. Users can also translate Japanese into Spanish or English. The request excludes meeting notes, aliases and conversation history. Closing the dialog clears the input and result.

The interpreter and the text translator use the same [Responses API client](../extension/lib/responses.js) for authentication, a 20-second timeout and error handling. Both set `store: false`.

## Settings and session lifetime

[Settings](../extension/lib/settings.js) stores encrypted default names and aliases alongside display preferences and the history opt-in in `chrome.storage.local`. Loading a profile migrates older plaintext default aliases to encrypted storage. Each window keeps its own Meeting draft for the Chrome session. The aliases in effect when the call starts apply throughout the call. Video shares the key and display preferences and leaves the Meeting draft untouched.

Panels in one profile share a [credential store](../extension/lib/credentials.js). By default the API key lives only in `chrome.storage.session`. **Remember key on this device** switches to an encrypted record in `chrome.storage.local` with its own vault label. The panel restricts local storage to trusted extension contexts. On reload it decrypts the saved key in memory without populating the Settings field or writing a session copy. A Web Lock serializes edits and reads across windows. A stale dialog cannot overwrite a newer key, and an unreadable record can be removed or replaced. Key changes cancel active requests and listening.

The two display settings are independent.

- **Conversation** shows only the Spanish or English translation by default. **Japanese** reveals the original transcripts, including earlier turns. **Rōmaji** requests readings for new translations and displays any already available. Enabling it sends no requests for earlier turns.
- In Meeting, **Suggested replies** always include Spanish and rōmaji. The default **Rōmaji + Japanese** also displays Japanese script. **Rōmaji only** hides the script. The choice applies to both automatic replies and replies requested with **Suggest**.

Switching tabs leaves capture on the original tab. Closing, replacing or reloading the tab ends capture. Meeting tracks the Meet room path. Video normally stops when the page URL changes. On YouTube watch pages, it tracks the origin and video ID so that changing playback position can keep capture active. An ad or another video playing at the same URL can remain audible until the user stops capture.

**Stop** cancels pending requests, closes the WebRTC connection and releases the audio track and audio context. The live conversation stays visible until the user selects **Back to setup** or closes the panel. See the [privacy guide](privacy.html) and [security notes](../SECURITY.md) for the data flow and retention controls.

## Optional local meeting history

[Meeting history](../extension/lib/meeting-history.js) starts tracking a session only when saving was enabled before a Meet call. The setting defaults to off. As translations finish, [the archive](../extension/lib/history.js) snapshots completed turns and updates a record with a random ID. It excludes input notes, alias lists, credentials, audio, URLs and incomplete turns. Video sessions and typed translations never enter the archive.

The [profile vault](../extension/lib/vault.js) uses Web Crypto AES-256-GCM with a fresh IV and a storage label bound to each encrypted value. IndexedDB holds a non-extractable key for this extension profile. The record ID and start time remain available for indexing and expiry. Web Locks coordinate writes across windows. The archive keeps the newest turns within 2 MiB per plaintext record and the newest 20 meetings within 5 MiB of stored records. Cleanup prunes meetings aged 30 days or more when the archive is checked.

History search runs locally across the saved Japanese, translations, readings and replies. Review uses the current display preferences. Turning off saving leaves existing records available until deletion or expiry. Deleting a meeting in another panel also stops tracking that record.

## Local updates

Kiku loads an unpacked extension folder. There is no store release or in-extension download service. The optional [macOS user job](../scripts/mac-update.sh) uses Git over SSH to check the repository for stable `vX.Y.Z` tags on `main`. It verifies the tag against the manifest and updates the managed extension folder. Only the tagged `extension/` files enter that folder. A Chrome restart activates the files automatically. To activate them sooner, use **? → Update from folder → Reload Kiku** in each profile. Reloading clears session-only keys and drafts. Remembered keys, saved preferences and meeting history stay local to the same extension installation. See the [release guide](RELEASING.md).
