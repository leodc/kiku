# Test Kiku and troubleshoot translation

Use the [offline demo](LOCAL.md#try-the-demo-first) to try local translation with installed Apple models. The automated browser checks simulate the Mac helper, permission prompts and OpenAI.

| Option | What you can check | API access and cost |
| --- | --- | --- |
| **OpenAI · Cloud → Translate** | Translation of typed text without capture | Requires a personal key and incurs API charges |
| **OpenAI · Cloud → Video** | Speech recognition and translation from an authorized web video | Requires a personal key and incurs API charges |
| **Local · Mac** | Captions and typed text in the combined panel | Requires the registered Mac helper and installed language models. No key or API charges |
| `npm test` and `npm run test:browser` | Application logic, tab capture, WebRTC and the panel in Chromium with controlled inputs | No key or live API calls |

Use the [multilingual evaluation guide](LANGUAGE-QUALITY.md) for synthetic questions, corrections, names, quantities and pronunciation. Score meaning separately from request structure and measure the first visible words separately from the final translation.

## Check both providers offline

1. Run `npm run local:build` and `npm run local:demo -- --combined` on a supported Mac. Check the initial OpenAI label. Leave the key empty.
2. Choose **Video → Processing → Local · Mac**. Click **Mac helper** in the lower left. Check that **Set up the Mac helper** shows the install command with this extension’s ID. Close the dialog. With Japanese speech and Spanish captions, open **Translate** and check for **Spanish → Japanese**. Submit non-confidential Spanish text and deny the permission. Expect an error without capture or a change of provider.
3. Retry and allow the helper. Check the Japanese result. Play the demo clips after clicking **Start translating** and waiting for the timer. Confirm that the captions are in Spanish, the Local label stays visible and **Stop & clear** removes the captions.
4. Enter another test phrase and switch to OpenAI before submitting. Reopen **Translate**. Expect an empty box, the OpenAI notice and a prompt to add a key. Close the demo.
5. Launch each [offline demo](LOCAL.md#try-the-demo-first) in turn and choose Local. Try all six typed directions between Japanese, English and Spanish. Select the language already on the other side and check that the pair reverses. Uncheck **Original** during Japanese to Spanish captioning, then start an English to English session. Partial English should remain visible with the checkbox hidden.

## Check your settings offline

Load Kiku in a temporary Chrome profile so your own aliases and history stay intact.

In both editions, click buttons and change modes and languages with the mouse. Check that no focus ring stays around the controls. Use **Tab** to navigate setup, dialogs and the text translator. The focused control should have an underline. In forced colors mode, expect a system outline instead.

1. Choose **Meeting** and **OpenAI · Cloud**. Check that **Meeting details** starts collapsed with **Optional**. Click the gear to open **Settings**. Verify that **Save meeting history** is off. Enter a name and click **Save changes**. Check for **Names**, then expand the section and verify the saved name.
2. Add temporary notes and check for **Names & notes**. Clear the name and check for **Notes**. Enter a temporary name and collapse the section. Switch to **Video** and verify that **Meeting details** and **History** disappear. Switch back to **Meeting**, expand the section and check that your draft is intact. Click **Use my profile** to restore the default name.
3. Click the **History** clock icon in the header and verify the empty view. Open **History settings**, enable saving, save changes and reopen the panel. Check that the name and history selection persist. Turn saving back off after testing.

## Check key storage offline

Use a temporary Chrome profile and a dummy value such as `offline-test-token`. Keep audio capture and translation off.

1. With **OpenAI · Cloud** selected, click the key status in the lower left to open **Settings**. Verify that **Remember key on this device** is off. Enter the dummy value, save, then use **? → Update from folder → Reload Kiku**. Reopen Kiku and check that it asks for a key.
2. Enter the dummy value and save again. Switch to **Video**, reopen **Settings**, leave the key field blank, check **Remember key on this device** and save.
3. Reload Kiku, then restart Chrome. After each step, reopen the same installation. Check that the key remains configured and its value stays hidden.
4. Uncheck the option and save. Verify that the key stays configured for this session. Reload Kiku and check that the key is gone.
5. Save a dummy key with the option enabled. Select **Remove key → Save changes** and verify that the key stays absent after a reload. Repeat with **? → Clear my data**.
6. Open two Kiku windows in the same temporary profile. Make a draft in each and leave Settings open in the second. Choose **Clear my data** in the first window. Check that **Cancel** receives focus. Press Enter and verify both drafts survive. Repeat and confirm deletion. Check that the second window closes its dialog and that neither draft reappears on reload.

## Test meeting history without a call

Run the following tests in the repository root. They use synthetic data and temporary profiles with no API charges.

```sh
node --test tests/history.test.js tests/browser/history.test.js tests/browser/live.test.js
```

The [archive tests](../tests/history.test.js) cover opt-in, concurrent opt-out, encrypted blocks, old records, clock changes, deletion, expiry, size and count limits. The [panel tests](../tests/browser/history.test.js) migrate aliases, reopen a temporary Chromium profile, search for matching translations and replies, and test deletion. The [live tests](../tests/browser/live.test.js) simulate both modes and exercise meeting replies without a real call. The [Video tests](../tests/browser/video.test.js) check draft isolation and navigation using synthetic audio. Read the [privacy guide](privacy.html) before trying any of these flows with real data.

To inspect test records manually in a profile that already has them, open **History** and search for a word from a translation, a Japanese phrase or a suggested reply. Select the matching meeting and expand **Suggested reply**. Turn saving off to verify that existing meetings remain available. Use expendable test data to check **Delete**, **Clear history** and **? → Clear my data**. The last option also clears your profile and API key, including any saved copy.

## Check capture interruptions and accessibility

Run these checks offline with temporary profiles.

```sh
node --test tests/transcription.test.js tests/conversation.test.js tests/local-engine.test.js
node --test tests/browser/panel.test.js tests/browser/local.test.js tests/browser/providers.test.js
```

- The panel suite switches tabs while setup is waiting for a key, simulates a missing transcript and checks that a new Start is required. It also checks explicit reuse of temporary details, preservation of typed input on failure and navigation through over 150 captions.
- To check the display manually, use a narrow and a wide panel. With a screen reader, check that revising a partial does not repeatedly announce it. Listen for one announcement per completed caption. Move through the feed and history using only the keyboard. Check that **Show earlier captions** preserves your place and **Jump to latest** resumes following new speech.
- The storage failure test simulates rejection of the trusted storage boundary. The panel should offer a focused retry and leave private controls inaccessible. Test the error with synthetic failures only.

## Translate a sentence without a meeting

This check uses **OpenAI · Cloud** and the paid API. Use fictional text that you can share with OpenAI.

1. Click **Translate** at the bottom of setup. Check that the input appears below the setup form and you can still use the form. If needed, click **Add key** and save a key in **Settings**. Capture should stay off.
2. Leave **Rōmaji** selected. Type a sentence in English or Spanish and press Enter. Check that one Japanese pronunciation appears and its copy button copies just that reading. Caption and reply preferences should have no effect here.
3. Select **Spanish** or **English**. Type Japanese, use Shift+Enter to add a line and click the arrow. Check that the result is in your chosen language.
4. Check the 2,000-character limit. Press Escape or click **×**, then reopen the input. Check for an empty input, an empty result and **Rōmaji** selected.

## Check video tab access without an API key

1. On an eligible video tab, click the Kiku toolbar icon and select **Video**. Look for **Video tab ready**.
2. Leave the panel open. Open a second video in a new tab. Check for **Allow access to this tab** and a disabled **Start translating** button.
3. Click the Kiku fox in Chrome’s toolbar on the second tab. The panel should show **Video tab ready** and enable **Start translating**. Check that audio capture has not started.

## Check live translation in Video

Follow the [Video guide](../README.md#watch-a-video) with a Japanese clip you have permission to process. This uses the paid API. In **Meeting**, check the **History** list before switching to **Video**.

1. Select **Video**, pick a translation language and click **Start translating**. Play the clip with sound. The meter should move and the translation should appear as the speaker talks.
2. Listen through a question. Video should show a translation with no question badge, **Suggest** button or reply card.
3. Enable **Original** and **Rōmaji** in **Settings → Conversation**. Original transcripts should appear for earlier turns when they differ from the caption. New Japanese speech should include readings. Kiku never requests missing readings for earlier turns.
4. Click **Translate** while the video plays. Check that new captions remain visible above the input. Scroll up in the conversation and close the input. Check that Kiku keeps your place. Click **Jump to latest** to resume following new captions.
5. Click **Stop** and **Back to setup**. Switch to **Meeting**. Check that your meeting draft is intact and that **History** contains no new record for the video.

To compare translation delays, use the same clip, playback speed, target language and reading preferences. For several sentences, note the interval from the end of speech to the first visible translated words. Track the time to the complete translation separately. Network and provider response times can vary between runs.

## Check language switching

With permission, start one Meet session using **Spanish**, the alias `Mina, ミナ` and the note `My ticket is in review.` Enable **Original** and **Rōmaji** in **Settings → Conversation**. Have another participant speak these lines with a pause between each. Kiku captures tab audio. This live check uses the paid API.

1. 「今日の予定を確認しましょう。」 — Look for a **JA** card with a Spanish caption and Japanese pronunciation.
2. “Mina, how is your ticket going?” — Look for **EN**, the Spanish translation and **For you?** with a Japanese reply based on your note. The English question should have no rōmaji.
3. 「ありがとうございます。」 — Check that **JA** returns in the same session.
4. “Ya terminamos por hoy.” — Look for one Spanish line, even with **Original** enabled.
5. Try “We can start now, 準備ができました。” in one turn. Look for a coherent caption covering both parts and a **MIX** label. Short or noisy phrases can be misidentified.

If saving was enabled with consent, check **History** for **Mixed → ES**. Repeat with English selected and confirm that English speech appears once while Japanese speech gets English captions.

## Check Meet speaker labels

1. With consent, start a named Google Meet call with two other participants. Enable **Save meeting history** before listening if you have permission to keep the transcript. Keep the other participants visible. Try opening Meet’s **People** panel if no activity indicators appear.
2. Have the two remote participants alternate full sentences in the order A, B, A. Change the tile layout between turns. Watch the label beside the audio meter and check that A’s two cards have the same number and color. B should have a distinct label. A delayed translation should keep its original speaker.
3. Try overlapping speech. Ambiguous indicators should leave a card unlabeled. Translation should continue even if indicators disappear. Check **For you?** with a direct question.
4. Stop, go back to setup and open **History**. If Chrome exposed a readable meeting title, search for it. Otherwise open the meeting by date. Check that each number and color matches the live card. A new listening session starts fresh. Video should have no speaker labels.

The [observer tests](../tests/browser/speakers.test.js) and [live flow tests](../tests/browser/live.test.js) use synthetic Meet pages. They exercise the extension in Chromium without contacting Meet or OpenAI. A live check is still needed when Meet changes its interface.

## Check Meeting replies

The [live integration tests](../tests/browser/live.test.js) exercise the Meeting flow with simulated speech and model responses. To check it during an authorized Google Meet call, follow [Your first meeting](../README.md#your-first-meeting).

1. Get consent for processing and, if testing **History**, for saving the call. Enable saving before starting. Under **Meeting details**, enter the alias `Mina, ミナ` and the note `I added the new field last night.` Collapse the section, choose **Spanish** and click **Start listening**. Open **Context** to verify that both details were included.
2. Have another participant say 「昨日の午後、ええと、午後ではなく午前中に確認しました。」 with short hesitations. Check that the first words appear before the sentence ends and that the same card resolves the correction to the morning. Kiku hears the tab’s audio, so speaking into your own microphone alone will not exercise this path.
3. After a two-second pause, have them ask 「ミナさん、新しい項目はもう追加しましたか？」. Look for a separate card with **For you?**. Verify the reply says the field was added last night. Copy **Rōmaji** into a blank local document and compare it with the pronunciation of the Japanese line. If the reply is 「昨日の夜、もう追加しました。」, expect a reading like “Kinō no yoru, mō tsuika shimashita.”
4. Wait for the cursor to disappear. Stop listening and check that the correction took one entry and the question another. Select **Reuse meeting details in setup** and repeat with **English**. Check both the translation and the meaning of the suggested reply.
5. While listening, click **Suggest** to request a reply and confirm the existing translation, source language and **For you?** status stay the same. Enable **Original** under **Settings → Conversation** to check the original transcript for misheard names.
6. In **Settings → Suggested replies**, select **Rōmaji only**. The reply should include the selected language and rōmaji. Switch back to **Rōmaji + Japanese** to restore the Japanese script. Neither setting should change the conversation.
7. Turn off **Live translation previews** and compare a repeated phrase. Translation should wait for a completed turn. Stop, choose **Back to setup** and verify that the temporary name and notes are gone. The saved profile should remain.

## Troubleshooting

- **Listening stops because transcription stalled.** Check the connection or local helper, return to the intended tab and start again. If the Local protocol is out of date, follow the [Mac upgrade instructions](LOCAL.md). Never enter a key to fix a Local error.

- **Video asks for access, even on YouTube.** Keep the video tab active and click the Kiku fox in Chrome’s toolbar or choose **Extensions → Kiku**. Selecting **Video** alone cannot grant access. Wait for **Video tab ready** and click **Start translating**. You can leave the panel open.
- **Kiku asks you to check the tab.** Wait for the page to load. Use **Meeting** for Google Meet and **Video** for other eligible HTTPS pages.
- **The meter stays flat.** Check that the tab and player are unmuted and that no other app is capturing the tab. Protected playback can prevent Chrome from sharing audio. Use an authorized, unprotected clip to check whether capture works elsewhere.
- **The meter moves but the connection fails.** Check your API balance, access to Realtime and Responses, and whether your network allows WebRTC. Keep your key and the contents of network requests private.
- **Capture stops unexpectedly.** Reloading or navigating away ends capture. Video normally stops when the URL changes. Seeking within the same YouTube watch page should keep capture active when the video ID stays the same.
- **Capture continues after playback pauses.** Click **Stop** to end capture. Switching tabs, pausing the player or a new clip playing at the same URL can leave capture running.

## Check a local update

This is an unpacked installation. Check the version under **?**. If you use the optional [macOS user job](RELEASING.md), run `bash scripts/mac-update.sh update --dry-run` from the repository root to verify a tagged release over Git and SSH without installing it. This check needs GitHub SSH access and a published version tag. Ordinary commits do not trigger a release.

Once new files are in the loaded folder, stop listening and copy any drafts you need. Restart Chrome to activate them automatically or use **? → Update from folder → Reload Kiku** in each profile. Confirm the new version, saved profile and previous history. Kiku should clear drafts and session-only keys and restore [remembered keys](#check-key-storage-offline) in the same profile. Neither restarting Chrome nor opening Kiku should capture audio. The user must start listening explicitly.

## Automated tests

Follow the [development guide](../CONTRIBUTING.md). Browser tests load the extension in temporary profiles with simulated meeting and video pages. Chromium captures synthetic tones and sends real audio packets between local WebRTC peers. The tests simulate transcription and interpretation responses. They do not measure recognition accuracy or provider latency.
