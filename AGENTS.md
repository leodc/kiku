# Working on Kiku

- Work from the root of the `leodc/kiku` clone. Preserve unrelated user changes.
- Use English for commit messages, documentation, interface text, prompts, code comments, and test names. Keep translations, Japanese readings, and multilingual test data in their intended languages.
- Make small local commits, one per change. Use a short imperative subject with a prefix such as `feat`, `fix`, `test`, or `docs`. Review staged changes before committing. Publish only when the user requests it.
- Chrome loads the extension directly from `extension/`. Bundle all resources locally. See the [architecture guide](docs/ARCHITECTURE.md) for the main flows.
- Require an explicit action to capture tab audio. Keep aliases, meeting notes, suggestions and saved history exclusive to Meeting mode. Keep API keys out of Git, logs, screenshots and Chrome Sync. Default to session memory. Only persist a key with explicit opt-in, encrypted through the profile vault.
- Test any behavior you change. Run `npm test` and, for panel, capture, or integration changes, `npm run test:browser`. Automated tests use simulated services.
- When preparing a local build, run `npm run package` and `npm run verify:release`. Review [CONTRIBUTING.md](CONTRIBUTING.md) and update the relevant guides.
