# <img src="extension/assets/icon128.png" width="40" alt=""> Kiku · Live Interpreter for Meetings and Videos

Read live captions in Spanish or English in Chrome’s side panel. Choose **Meeting** for Google Meet or **Video** for a web video. Before you start, choose **Processing** for both captions and typed translations.

| Processing | Where audio and text go | What you need |
| --- | --- | --- |
| **OpenAI · Cloud** (initial default) | OpenAI. Includes automatic language detection and the Meeting tools below. | A personal [API key](https://platform.openai.com/api-keys). [API charges apply](https://developers.openai.com/api/docs/pricing). |
| **Local · Mac** | The [Mac helper](docs/LOCAL.md) and installed Apple models. Choose Japanese or English speech. Stop clears captions. No suggestions, rōmaji, speaker labels or saved meetings. | macOS 26.4 or later, the separately installed helper and Chrome permission to use it. No API key required. |

Kiku remembers the choice for new panels in this Chrome profile. Check the provider in each window. Stop and return to setup to switch. Switching clears the text translator. Local failures stop the operation without switching to OpenAI.

With **OpenAI · Cloud**, Kiku detects language changes during the call and offers these features.

| Mode | What you see | What Kiku uses |
| --- | --- | --- |
| [Meeting](#your-first-meeting) | Live translations and Japanese replies with rōmaji and the meaning in Spanish or English | Google Meet audio and speaking indicators, your aliases and meeting notes. Saving meeting history is optional. |
| [Video](#watch-a-video) | Live translations without reply suggestions | Video tab audio. Your name, meeting notes and saved history stay out of video requests. |

[Install Kiku](#local-installation) · [Meeting history](#meeting-history) · [Translate a phrase](#translate-your-own-text) · [Update Kiku](#install-and-update-on-two-profiles)

## Local installation

Use desktop Chrome 116 or later in a regular window. For OpenAI, use a dedicated, limited key. Someone with control of your profile may be able to access it.

**At work**, confirm that IT permits unpacked extensions and your chosen processing method. Review [what Kiku sends and saves](SECURITY.md) with participants. If policy prohibits OpenAI access, review the [separate local-only edition](docs/LOCAL.md) with IT.

1. On [GitHub](https://github.com/leodc/kiku), click **Code → Download ZIP**. Extract the archive to a permanent folder. The [`extension/` folder](extension) is ready to load without a build step.
2. If you prefer a packaged version, look for `Kiku-Chrome.zip` and `Kiku-Chrome.zip.sha256` under **Assets** on [GitHub Releases](https://github.com/leodc/kiku/releases). [Verify the download](docs/RELEASING.md#check-a-download) and extract it. The packaged ZIP has `manifest.json` at its root.
3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`. See [Chrome’s installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked).
4. Pin Kiku to the toolbar. In the lower left of setup, click **Mac helper** for [local installation instructions](docs/LOCAL.md#optional-installation-in-regular-chrome) or the OpenAI key status to enter your key in [Settings](#settings). The shortcut follows your **Processing** choice.

**Already using Local on Mac?** This build requires a helper that confirms audio processing. From the source checkout used for installation, run `npm run local:update` and reload Kiku in Chrome. See the [Mac guide](docs/LOCAL.md) for setup and troubleshooting.

<img src="docs/local.png" width="320" alt="Local processing on a Mac with Japanese speech and Spanish captions selected">

## Your first meeting

These steps cover **OpenAI · Cloud**. For local meetings and videos, [choose a spoken language and start the Mac helper](docs/LOCAL.md#optional-installation-in-regular-chrome).

1. Wait for Meet to open a room URL such as `meet.google.com/abc-defg-hij`. On that tab, click the Kiku toolbar icon even if the panel is already open. This [grants access to the selected tab](https://developer.chrome.com/docs/extensions/reference/api/tabCapture).
2. Select **Meeting** and choose **Spanish** or **English**. Expand **Meeting details** to review your aliases and add [meeting notes](#prepare-your-meeting-notes). Ask participants for permission before clicking **Start listening**.
3. Look for a cursor beside the first translated words. Kiku updates the same card as the speaker continues or corrects a detail. A sentence ending, sustained pause or change of speaker can start a new card. Only completed turns enter saved history.
4. When someone asks you a question, look for **For you?** and a suggested reply based on your notes. You decide what to say.
5. Click **Stop** when you finish. Review the conversation until you click **Back to setup** or close the panel. Use **Show earlier captions** and **Jump to latest** in longer calls. Closing the panel also stops capture.

**Speaker 1**, **Speaker 2** and the other colored labels follow the speaking indicators visible in Meet. The label beside the audio meter shows who appears to be speaking now. Each caption keeps the label from its audio, even if another person starts speaking before the translation arrives. A useful Meet tab title replaces **Conversation**.

Numbers start over each time you start listening. Moving a tile preserves its number. Reconnecting with a new Meet participant ID can give someone another number. If speakers overlap or the signal is unclear, a caption can have no label or an incorrect one. Try opening Meet’s **People** panel if labels are missing. [Check speaker labels in a short call](docs/TESTING.md#check-meet-speaker-labels).

Live previews include the current speech and up to four earlier turns. Kiku adds your aliases and notes for the final interpretation. To reduce API requests, turn off **Settings → Live translation previews**. Kiku will wait until a turn ends to start translating. See [how to check corrections and replies](docs/TESTING.md#check-meeting-replies).

<img src="docs/setup.png" width="320" alt="OpenAI Meeting setup with History in the header and Meeting details collapsed"> <img src="docs/meeting.png" width="320" alt="A live meeting with a suggested reply in Spanish, rōmaji and Japanese">

## Watch a video

1. Open a video with spoken audio on an HTTPS page, such as YouTube. Use only audio you have permission to send to OpenAI. Chrome may be unable to capture audio from [protected content on Netflix](https://help.netflix.com/en/node/30321) or other streaming services.
2. With the video tab active, click the **Kiku fox** in Chrome’s toolbar or choose **Extensions → Kiku**, even if the panel is already open. Chrome grants [temporary access to that tab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab). Repeat this step after opening a new video tab.
3. Select **Video** and choose **Spanish** or **English**. When you see **Video tab ready**, click **Start translating** and play the video with sound. Kiku translates speech directly from the audio. Captions are optional.
4. Click **Stop** when you finish. Pausing the player or switching tabs can leave capture running. Kiku can hear all audio in that tab, including ads and autoplay.

Video skips question detection, reply suggestions and meeting history. Your meeting draft stays available when you switch back to **Meeting**. See [troubleshooting](docs/TESTING.md#troubleshooting) if the audio meter stays flat.

<img src="docs/video-access.png" width="320" alt="Video asks for a toolbar click to access the current tab"> <img src="docs/video.png" width="320" alt="Video tab ready with Start translating enabled">

## When speakers switch languages

With **Auto-detect**, you only choose the caption language, **Spanish** or **English**. Your choice stays fixed throughout the session. For example, with Spanish selected, “The deadline is Friday” appears as “La fecha límite es el viernes.” Speech already in Spanish appears once in its original wording.

A small label beside the timestamp identifies the language of each completed caption, such as **JA**, **EN** or **MIX** for a multilingual turn. Short phrases and names can be ambiguous. Turn on **Settings → Conversation → Original** to check the transcript. Suggested replies stay in Japanese with the meaning in your chosen language.

[Check language switching in a short Meet call](docs/TESTING.md#check-language-switching).

<img src="docs/switching.png" width="340" alt="Three numbered speakers with Japanese, English and mixed speech translated into Spanish">

## Translation speed

Kiku starts showing translated words as they arrive. A small cursor marks a caption in progress. Meeting can show the translation while a suggested reply is still being generated. Only completed translations can enter meeting history.

During uninterrupted speech, Kiku sends segments for translation after about 4 seconds in Meeting or 3 seconds in Video. A pause can trigger translation sooner. These are local thresholds. The network and OpenAI processing add time. Shorter segments can mean more API requests. See [how to compare delays](docs/TESTING.md#check-live-translation-in-video).

If too many translations are waiting, use **Retry** on the affected caption once the queue clears. If audio processing stalls, Kiku stops listening and shows an error. Check the selected tab and start again when ready.

## Settings

Click the gear in the top right, make your changes, and click **Save changes**. Switch to **Meeting** to edit your name, meeting history preferences and suggested replies.

| Setting | How it works |
| --- | --- |
| **Default name and aliases** | Separate names with commas. In **Meeting**, override your saved names for a call or click **Use my profile** to restore them. Name changes apply to your next meeting. |
| **OpenAI API key** | Enter a [key](https://platform.openai.com/api-keys) with access to Responses and, for audio, Realtime. By default Kiku keeps an encrypted copy in Chrome session memory until Chrome restarts or Kiku reloads. |
| **Remember key on this device** | Optional in either mode. Kiku encrypts the key in this Chrome profile and reuses it after updates and restarts. It never syncs the key to other profiles or devices. |
| **Conversation** | Both modes show only the Spanish or English translation by default. Enable **Original** to see the transcript or **Rōmaji** for the Japanese parts of new messages. You can enable both. |
| **Live translation previews** | On by default in OpenAI Meeting. Turn off to skip translation requests for unfinished speech. The final translation still streams as it arrives. |
| **Suggested replies** | In **Meeting**, **Rōmaji + Japanese** shows pronunciation and Japanese script, including kanji, hiragana, and katakana. **Rōmaji only** hides the script. Both show the meaning in your selected language. |

**To keep your key across updates**, stop listening, open **Settings**, check **Remember key on this device** and click **Save changes**. Leave the key field blank if a key is already configured.

Enable this only in a trusted personal profile. Anyone controlling the unlocked profile or extension could use or recover the key. Use a [dedicated key with limited permissions](SECURITY.md#protect-your-api-key). Uncheck the option and save to keep the key only for this session. Choose **Remove key → Save changes** to delete it from Kiku immediately.

The **Rōmaji** line gives the pronunciation of the Japanese reply. If the reading is missing or repeats the meaning, Kiku can request a reading of just that Japanese sentence once. If translations are backing up, Kiku skips the retry to prioritize new speech. If it still cannot get a usable reading, the line says **Reading unavailable** and has no copy button.

Conversation and reply settings work independently. You can change them during a meeting. Existing transcripts and previously generated readings appear immediately when enabled. Kiku skips the reading request for incoming speech by default.

<img src="docs/settings.png" width="340" alt="Kiku settings with Remember key on this device and Save meeting history off by default">

## Meeting history

In **Settings**, turn on **Save meeting history** and click **Save changes** before starting a Google Meet call. This is off by default. Ask participants for permission before saving their conversation.

- In **Meeting** with **OpenAI · Cloud**, click the **History** clock icon in the header to search meeting titles, transcripts, translations and suggested replies. Click a meeting to review it and expand **Suggested reply** to see the response. No API key is needed for review.
- Kiku saves completed translations as they arrive, including the available meeting title, speaker numbers, original transcript, detected languages, available readings, timestamps and suggested replies. It excludes audio, standalone notes, API keys, video sessions and typed translations. Words from notes can appear in a suggested reply.
- This Chrome profile keeps up to 20 meetings within 5 MiB. Kiku removes entries older than 30 days on the next history check. Very long meetings keep the most recent messages. Contents and default aliases are encrypted locally. Anyone using this unlocked Chrome profile can still read them.
- If a saved meeting appears to be in the future, check the device clock and reopen **History**. **Clear history** includes any meetings temporarily hidden because of their date.
- Turn saving off to stop future saves. Select **Delete** inside a meeting, or **Clear history** in the list, to remove existing records. Both require confirmation.

<img src="docs/history.png" width="320" alt="Search saved meetings in this Chrome profile">

## Translate your own text

Click **Translate** in the lower right. You can type during setup or while listening in Meeting or Video. Check the provider beside the language controls before pressing **Enter**.

With **Local · Mac**, type in the language you read to reply in the language you hear. For Japanese audio with Spanish captions, **Translate** opens in **Spanish → Japanese**. Either language can be changed without affecting captions. Selecting the other language in the pair swaps the direction. Japanese output uses Japanese script. Text goes to the same helper as live captions.

With **OpenAI · Cloud**, click **Add key** if needed and save it in **Settings**.

1. Type a phrase in Spanish or English. **Rōmaji** is the default. Kiku shows the pronunciation of the Japanese translation. If the reading is unavailable, you can copy the Japanese text instead. To translate Japanese text, select **Spanish** or **English**.
2. Press **Enter** or click the arrow to translate. Use **Shift+Enter** for a new line. You can enter up to 2,000 characters.
3. Click the copy icon beside the result. Press **Escape** or click **×** to clear the text and close the input. It reopens in **Rōmaji**.

Each submission sends only your typed text and translation direction to the paid OpenAI API. The result stays out of meeting history. Your caption and suggested reply preferences still apply to the live conversation.

<img src="docs/translate.png" width="340" alt="A Japanese pronunciation and a short input below live Spanish captions">

## Prepare your meeting notes

**Meeting details** appears only in **Meeting** with **OpenAI · Cloud**. It starts collapsed. The summary shows **Optional** when empty, or **Names**, **Notes** or **Names & notes** when filled in. Kiku sends those details to OpenAI for final translations and suggested replies even when the section is collapsed.

In **Your name and aliases**, include the names people use to address you. In **Meeting context**, describe your responsibilities, progress and any blockers. Distinguish confirmed dates and decisions from open questions. Only include details you can share with OpenAI.

Unsent details survive a failed start, switching modes and reopening the panel in the same window. Once listening starts, Kiku clears temporary aliases and notes from setup. Click **Context** while listening to review them. After **Stop**, choose **Reuse meeting details in setup** to reconnect with the same details. **Back to setup** keeps your profile defaults for the next call.

Kiku looks for your aliases, responsibilities, and clues in up to four previous turns. It does not identify faces, eye contact, or individual voices. Noise, overlapping speech, or a passing mention of your name can lead to mistakes. Click **Suggest** to request a reply without changing the caption or the **For you?** label. Verify names, numbers, dates, and commitments before speaking.

## Install and update on two profiles

**Same computer.** Load the same `extension/` folder once in each Chrome profile that allows it. Keep Developer mode on. Each profile has independent settings, keys, and drafts. After updating the files, reload Kiku in each profile.

**Different computers.** Download the new version and extract it to a temporary folder. If you use the source ZIP, copy the contents of `extension/` into your existing extension folder. For the verified release ZIP, copy the contents of the archive directly. Keep the folder path unchanged so Chrome recognizes your installation and its saved history. If you use a Git clone instead, run `git pull --ff-only` from the repository root on `main` to get changes already published to GitHub.

**Reload local files.** Stop listening and copy any notes you want to keep. Click **? → Update from folder → Reload Kiku**. The button reads files already on disk. In older versions, click **Reload** on Kiku’s card in `chrome://extensions`. Reopen the panel from the toolbar. [Reloading an unpacked extension](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#reload-the-extension) preserves your preferences, meeting history and any key you chose to remember. It clears drafts and session-only keys.

**Optional daily updates for macOS.** The [macOS updater](docs/RELEASING.md#updates-on-macos) uses existing GitHub SSH access to fetch tagged releases. No store account, Google email list or registration fee is required. The job checks at 10:00 local time. Restart Chrome to use the updated files or reload them manually after a call. The Chrome Web Store’s [automatic update service](https://developer.chrome.com/docs/extensions/how-to/distribute) is separate and requires [developer registration](https://developer.chrome.com/docs/webstore/register).

**Work profiles.** Check whether IT allows Developer mode, unpacked extensions, GitHub access, local update jobs and sharing data with OpenAI. Use a project and key approved for work. Share the [data flow and storage policy](SECURITY.md) or open [the offline privacy guide](docs/privacy.html) with IT.

## Privacy and cost

Kiku captures audio from the authorized tab only. It never activates your microphone or camera. With **OpenAI · Cloud**, Meeting and Video send audio and transcripts to OpenAI. Only Meeting includes aliases and notes and reads Meet speaking indicators. Titles and speaker labels stay local.

With **Local · Mac**, Kiku sends no audio or text to OpenAI. The combined extension retains OpenAI host permission. Switching providers keeps your existing settings, meeting drafts, saved meetings and key in the profile. Confirming **? → Clear my data** stops sessions and removes this data and your processing preference across all Kiku windows in the profile.

Read [Security and privacy](SECURITY.md) and check [OpenAI API pricing](https://developers.openai.com/api/docs/pricing) before using live features.

## Project guides

- [Testing and troubleshooting](docs/TESTING.md)
- [Architecture and data flow](docs/ARCHITECTURE.md)
- [Development, testing, and packaging](CONTRIBUTING.md)
- [Releases and the optional macOS updater](docs/RELEASING.md)
- [Changelog](CHANGELOG.md)
