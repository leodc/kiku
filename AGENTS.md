# Working on Kiku

- Work from the root of the `leodc/kiku` clone. Preserve unrelated user changes, including staged files.
- For review-only requests, leave the checkout and installed artifacts unchanged. Prioritize findings by impact. Include evidence, source locations, suggested fixes and untested areas.
- Use English for commit messages, documentation, interface text, prompts, code comments, and test names. Keep translations, Japanese readings, and multilingual test data in their intended languages.

## Protect sessions and data

- Bind capture to the tab and room or video selected at **Start**. Recheck after setup and before forwarding audio. Require another explicit Start after interruption.
- Reserve aliases, notes, the Meet observer, suggestions and history writes for Meeting with OpenAI. Keep aliases and notes out of previews, Video, Local and typed requests. Consume temporary meeting details on successful start and require explicit reuse.
- Never fall back from Local to OpenAI. Keep the standalone edition free of cloud clients, host permissions and browser storage. See [Architecture](docs/ARCHITECTURE.md).
- Keep API keys out of Git, logs, screenshots and Chrome Sync. Default to session memory. Only persist a key with explicit opt-in, encrypted through the profile vault.

## Implement and verify changes

- Follow [CONTRIBUTING.md](CONTRIBUTING.md) and update affected guides. Add regression tests for behavior changes. Run `npm test` and, for panel, capture or integration changes, `npm run test:browser`. Test both editions for shared modules.
- Use synthetic inputs, simulated services and temporary profiles. Report skips, intermittent failures and outstanding live checks. For prompt changes, check outgoing fields and how incomplete, delayed or inconsistent responses affect visible and saved turns.
- Bundle resources locally. Chrome loads regular Kiku from `extension/`. For its ZIP, run `npm run package` and `npm run verify:release`. Review shipped files, permissions and updater compatibility together.
- Use `npm run local:build` and `npm run local:demo` for [Mac development](docs/LOCAL.md). Keep installation, updates and registration changes out of routine tests.
- Make one small local commit per change. Review `git diff --cached` and run `git diff --cached --check` first. Use a short imperative subject with a prefix such as `feat`, `fix`, `test` or `docs`.
- Publish commits, tags or release assets only at the user's explicit request. A stable tag push can trigger [Mac updates](docs/RELEASING.md#updates-on-macos) before GitHub release publication.
