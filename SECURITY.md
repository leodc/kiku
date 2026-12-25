# Security and privacy

Share the [standalone privacy guide](docs/privacy.html) with participants and IT before using Kiku at work. You can open the HTML file locally.

See the [0.7.1 security review](docs/SECURITY-REVIEW.md) for findings, checks and remaining risks.

## Choose where Kiku processes audio and text

**Processing** applies to **Meeting**, **Video** and typed **Translate** requests. Check it in each panel before starting or submitting text.

- **OpenAI · Cloud** is the initial default. It sends audio and text to OpenAI using your API key. API charges apply. Review your Meeting aliases and notes before each call.
- **Local · Mac** uses an installed helper and Apple language models on your Mac. No API key is required. If permission is denied, a model is missing or the helper fails, Kiku stops the operation without switching to OpenAI.

Switch providers in setup after ending any live session. Switching cancels pending typed translation and clears its input and result. Kiku saves your provider and local spoken language in this Chrome profile for new panels. Already open panels keep their choices. Opening **Translate** does not start or stop capture.

Ask participants for permission to process their words with the selected provider. Ask separately before retaining transcripts. Only play audio you may process. Kiku captures all sound from the selected tab, including ads and shared media. It does not request microphone or camera access. The panel may be visible during screen sharing. Stop capture when finished, even after switching tabs or pausing playback.

## Local processing on macOS

When you start local listening or submit local text, Kiku requests Chrome’s optional [`nativeMessaging` permission](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). The helper receives the chosen languages and tab audio or submitted text over standard input. It returns frame acknowledgments, captions and translations over standard output. If audio processing stops making progress, Kiku ends capture and requires another Start. Kiku sends none of this content to OpenAI. The live view keeps up to 200 completed captions in memory. **Stop & clear** removes them.

Local hides key settings, Meeting drafts and history. It skips the Meet speaker script, aliases, notes, suggestions and history writes. Switching providers leaves existing profile data intact. The regular extension still has OpenAI host access and can load shared settings, validate a stored key locally, restore drafts and check history at startup.

The [separate Kiku Local build](docs/LOCAL.md) omits the OpenAI client, host access and storage permission. Its extension pages use `connect-src 'none'`. Both builds rely on the same separately installed helper, which runs as your macOS user. Chrome’s extension policy does not restrict the helper’s or system services’ network access. Meet and streamed videos still use the network. Have IT review the helper and verify traffic before handling sensitive material.

## Browser access

- [`activeTab`](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) and [`tabCapture`](https://developer.chrome.com/docs/extensions/reference/api/tabCapture) let Kiku check a tab’s address after a toolbar click and capture audio when you click **Start listening** or **Start translating**. Video checks tab access during setup without starting capture. Meeting requires a Google Meet room code in the URL. After acquiring audio, Kiku checks the active tab, page and access again before forwarding audio. Video accepts eligible HTTPS pages outside Meet. Protected playback can restrict audio capture. The `sidePanel` permission provides the interface.
- [`scripting`](https://developer.chrome.com/docs/extensions/reference/api/scripting) lets Kiku run a bundled, read-only observer only in Meeting with OpenAI. It uses the temporary tab grant and checks the Meet origin and room again in the top frame. The panel opens a port to that exact document.
- `storage` keeps session data and local preferences in this profile. The extension disables [Incognito access](https://developer.chrome.com/docs/extensions/reference/manifest/incognito) because regular and private windows share local extension storage. Text fields request that the browser disable spell checking and form autocomplete.
- Kiku requests host access only to `https://api.openai.com/*`. It has no always-on content scripts, remote code or analytics. The extension does not contact GitHub to install updates.

## What Kiku processes with OpenAI

| Data | How Kiku uses it and how long it stays available |
| --- | --- |
| OpenAI API key | Both modes use the key to request temporary Realtime credentials and call the Responses API. By default, [`chrome.storage.session`](https://developer.chrome.com/docs/extensions/reference/api/storage#storage_areas) holds an encrypted credential in memory until Chrome restarts or Kiku reloads. [Remembering the key](#protect-your-api-key) across updates is optional. |
| Profile and display preferences | Kiku saves encrypted default names and aliases, display preferences and the history setting in [`chrome.storage.local`](https://developer.chrome.com/docs/extensions/reference/api/storage#storage_areas). They persist in this Chrome profile across restarts. |
| Tab address | Kiku checks the tab and media identity at Start, before requesting capture and after acquiring the audio track. It watches for navigation to a different source. It sends no URL to OpenAI and keeps no browsing log. |
| Drafts | Meeting keeps an encrypted draft per window in session memory. Closing the window removes it. Successful startup consumes temporary aliases and notes. The active panel can restore them to setup on explicit request after Stop. Video has no draft and excludes the saved name, aliases and meeting notes. |
| Meet indicators | The observer uses participant IDs and speaking indicators in memory. It sends only an integer or an unknown result to the panel. Kiku does not collect participant display names for this feature or build voice profiles. The mapping ends when capture stops or the page disconnects. |
| Meeting title | Kiku reads the authorized Meet tab title and filters room codes, links and recognizable credentials. A title can still contain private information. Kiku keeps titles and speaker metadata out of API requests. |
| Audio | Kiku streams tab audio to OpenAI over WebRTC. Only Meeting may send aliases and ticket IDs as transcription hints. Kiku does not save an audio file. |
| Meeting translations and replies | Optional preview requests (on by default) send the current transcript and up to four previous turns from the call. Final translations and **Suggest** also include aliases and notes. If a reply reading needs repair, one additional request sends only the proposed Japanese reply. |
| Video translations | Kiku sends the current transcript and up to two preceding segments from this video session for continuity. Video skips question detection, suggestions and saved meeting history. |
| Optional meeting history | With explicit opt-in, Kiku saves completed Meet turns in the current profile for local review. Opening or searching History makes no OpenAI requests. |
| Text you enter in **Translate** | Kiku sends the text you submit and your chosen translation direction to OpenAI. It excludes your aliases, notes and conversation history. Closing the translator or pressing Escape clears its input and result. |

With OpenAI, Meeting and Video send transcripts for translation even when the original text is hidden. Selecting **Back to setup** or closing the panel clears the live view.

Kiku sets `store: false` on Responses API requests. OpenAI may retain data in abuse monitoring logs. Clearing a draft or closing the translator does not erase data already sent to OpenAI. See [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).

## Saved meetings and deletion

**Save meeting history** is off by default and applies only to Meeting with OpenAI. Set it before starting a Google Meet session. History includes available meeting titles and per-call speaker numbers, original transcripts, detected languages, translations, available readings, question indicators, suggested replies, the target language and timestamps. Names and details from your notes can appear in those texts. The archive excludes the notes and alias fields, API credentials, audio, tab URLs, video sessions and typed translation sessions.

Kiku encrypts saved names, aliases and meeting contents using AES-GCM. IndexedDB holds the non-extractable key in the same Chrome profile. Local record identifiers, start times, part numbers, display preferences, the history setting and its local consent identifier remain readable. Anyone who can use that unlocked profile can read the saved conversations in Kiku.

- Kiku keeps up to 20 meetings within 5 MiB of encrypted history. Each record retains the most recent complete turns that fit in 2 MiB before encryption.
- Kiku removes meetings aged 30 days or more when it next checks the archive. An inactive profile can retain older records on disk until the next check. Meetings more than five minutes ahead of the device clock stay encrypted and count toward both limits. They are excluded from search until the clock catches up. **Clear history** includes them.
- Disabling saving waits for earlier authorized writes across windows. Later writes check that saving is still enabled. For an existing meeting, select **History**, open the meeting and confirm **Delete**. **Clear history** removes all saved meetings while preserving your preferences. Copied text can remain on your clipboard.

## Protect your API key

Both Chrome storage areas are restricted to trusted extension contexts. Session-only keys and remembered keys use separate authenticated storage labels. Kiku reads the credential into memory to authenticate requests. The live conversation record and the Settings form do not retain a copy of the configured key.

**Remember key on this device** is off by default. If you enable it in **Settings** and save, Kiku encrypts the API key with AES-GCM and stores it separately from your preferences in `chrome.storage.local`. IndexedDB holds a non-extractable encryption key in the same profile. Kiku restores the API key automatically after a restart, reload or update of the same installation. Kiku never puts it in Chrome Sync.

Only enable this in a trusted personal profile. Anyone controlling your unlocked profile or the extension code, including a malicious update, could use or recover the key. Use a dedicated key with limited permissions.

Clicking **Stop**, closing the panel or switching providers leaves the key available. To manage it, return to setup and select **OpenAI · Cloud**. Selecting a provider alone sends no content.

- Uncheck **Remember key on this device** and save to delete the encrypted copy and keep the key in memory for this session.
- Select **Settings → Remove key → Save changes** to delete the key from Kiku, including any saved copy.
- From either provider, select **? → Clear my data** and confirm to also delete your saved profile, preferences, meeting history and drafts in all windows in this Chrome profile. This stops active requests and restores **OpenAI · Cloud** as the default. It leaves the Mac helper installed.

Enter the key only in the API key field. With OpenAI, Kiku filters recognizable key patterns from notes, aliases, hints, transcriptions, translated output and history. The request layer also filters the configured key from text sent for translation. These checks cannot recognize every secret or protect spoken credentials in audio.

Even session-only keys can be exposed. Keep secrets out of screenshots, network logs and shared files. If you suspect a leak, revoke the key in the [OpenAI dashboard](https://platform.openai.com/api-keys), review usage and generate a new key.

Before offering a service to others, keep permanent credentials on an authenticated server. Make Responses API calls there and issue only [temporary Realtime credentials](https://developers.openai.com/api/docs/guides/realtime-transcription) to the browser. See [OpenAI’s API key safety guidance](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety).

## Local distribution

Use the [verified ZIP](docs/RELEASING.md#check-a-download) from a trusted source. The package contains only extension code and assets. It excludes Git metadata, API keys, browser storage and installer scripts. Anyone can download the source and published releases. Never add your own credentials or settings to the extension folder.

This build uses unpacked files. The optional [macOS updater](scripts/mac-update.sh) runs as your user and uses Git over SSH to fetch version tags from the repository. Install it only if you trust the repository and the people who control its release tags. Keep SSH credentials out of the extension folder. The updater compares the entire manifest with a reviewed template and checks the complete file inventory for the tagged version. Code changes with unchanged privileges still require trust in the publisher. The updater does not access Chrome profile data or start a listening session.

On a managed device, confirm that IT permits Developer mode, the installation method and the selected provider. See [release and update instructions](docs/RELEASING.md).

## Reporting a problem

For routine issues, include the version from **?**, Chrome version and reproduction steps with synthetic inputs. Avoid screenshots of meetings, API keys, browser profiles, network traces and private URLs. Report security concerns directly to the maintainer through a trusted private channel.
