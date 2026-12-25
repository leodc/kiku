# Changelog

## 0.11.0

This release includes the processing choices introduced in the 0.10.0 development build and the standalone Kiku Local 0.2.0 source. If you use scheduled updates on macOS, [upgrade the trusted updater](docs/RELEASING.md#upgrade-an-existing-scheduler) for the new optional permission.

- Keep capture tied to the tab and room or video selected at Start. Release audio on stalled transcription or a stalled Mac helper. Start again explicitly after an interruption.
- Use temporary aliases and notes for one call. Choose **Reuse meeting details in setup** after Stop to bring them back. Failed starts preserve unsent input.
- Keep confirmed captions when a reply or pronunciation is unavailable. **Suggest** changes only the reply. Ignore temporary speaker changes when splitting a sentence. Preserve numbers and times across audio buffers.
- Turn off **Live translation previews** to reduce OpenAI requests in Meeting. Prioritize complete turns during bursts, browse earlier captions in long conversations and announce each final caption once.
- Save encrypted history in small blocks. Honor opt-out across windows, handle clock changes and require confirmation before clearing all profile data.
- Swap matching typed language selections and show same-language partials in both Local panels. In OpenAI, copy the Japanese translation if a typed reading is unavailable.
- **Mac upgrade required for existing Local users.** Run `npm run local:update` from the updated checkout used for registration and reload Kiku. New users can [install the Mac helper](docs/LOCAL.md#optional-installation-in-regular-chrome) separately. Demo builds use a separate directory.
- Verify the complete Mac update inventory, recover interrupted replacements and normalize ZIP permissions. Add pre-merge checks and a [language evaluation guide](docs/LANGUAGE-QUALITY.md).

## 0.10.0 (development build)

- Choose **OpenAI · Cloud** or **Local · Mac** for Meeting, Video and typed translation. New panels remember your choice. Existing panels keep their current provider.
- [Set up the Mac helper](docs/LOCAL.md) for on-device captions and text translation using installed Apple models. Local clears captions on stop and never falls back to OpenAI.
- Chrome asks for the optional native messaging permission on first local use. Users of the scheduled macOS updater need to [review and upgrade their updater](docs/RELEASING.md#upgrade-an-existing-scheduler).

## 0.9.0

- Meeting assigns a number and color to each detected speaker. The audio meter shows current activity and translated cards keep their speaker when results arrive late. Availability depends on visible Meet indicators.
- Kiku shows the meeting title when available. Optional encrypted history keeps the title and speaker labels. Search by title or open older meetings as before.
- The Meet observer uses Chrome’s `scripting` permission with temporary tab access. Video is unchanged. Users of the scheduled macOS updater need to [upgrade the local script](docs/RELEASING.md#upgrade-an-existing-scheduler).

## 0.8.0

- Meeting and Video now detect the spoken language for each caption. Speakers can switch languages while you keep reading in Spanish or English. Mixed speech is marked **MIX**.
- Turn on **Original** to see the transcript. Kiku shows speech already in the target language once. Rōmaji applies to Japanese speech and suggested replies still use Japanese.
- Saved meetings now include detected languages when available. Older records stay readable.

## 0.7.2

- Open **Translate** at the bottom of the panel and keep reading live captions. Enter translates a phrase, Shift+Enter adds a line and Escape clears and closes the input.
- Typed translations into Japanese show one copyable rōmaji reading by default. Spanish and English remain available for Japanese input. Caption and suggested reply preferences still work independently.

## 0.7.1

- Encrypt session credentials and meeting drafts, limit storage access to trusted extension contexts and filter accidental keys from text and model output.
- Stop stale settings, drafts and meeting writes from restoring deleted data. **Clear my data** applies to all Kiku windows in the current profile.
- Recheck the room or video tab before sending audio. Tighten the content security policy without adding browser permissions.
- Check the complete manifest in the optional macOS updater and reject unsafe package destinations. Existing scheduled jobs need a [separate updater upgrade](docs/RELEASING.md#upgrade-an-existing-scheduler).

## 0.7.0

- See the first translation as Japanese speech arrives in Meeting. Kiku revises the same card through short pauses and corrections, then saves only the finished turn when history is enabled.
- Keep late transcription and translation events from duplicating text or replacing newer captions. A confirmed speaker change can start a new card when labels are available.
- Read suggested replies in the selected language with the pronunciation of the Japanese answer. Kiku retries a missing or copied reading once and removes its copy button if the reading is unavailable.
- Live previews and reading retries can add OpenAI API requests. Preview requests omit aliases and meeting notes. A reading retry sends only the proposed Japanese reply.

## 0.6.0

- Translate Japanese tab audio into Spanish or English with live captions in Chrome’s side panel.
- Use **Meeting** on Google Meet for suggested replies based on aliases, notes and recent conversation. Read each reply in Spanish, rōmaji and Japanese.
- Use **Video** for HTTPS video tabs without sharing meeting details or saving captions. Check tab access before starting.
- Translate typed text in either mode. Choose whether captions also show Japanese text or rōmaji.
- Keep the OpenAI key in memory by default. Opt into encrypted local key storage and meeting history separately.
- Load the extension directly from the source ZIP or install a verified release package.
