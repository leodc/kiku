# Contributing to Kiku

You can [load the extension in Chrome](README.md#local-installation) directly from this repository. The development tools run tests and package the extension.

## Set up the project

Install Node.js 22.12 or later, npm, and the `zip` and `unzip` commands. From the repository root, run the following commands.

```sh
npm ci
npx playwright install chromium
```

## Check your changes

| Command | Result |
| --- | --- |
| `npm test` | Runs unit tests for capture, transcription, interpretation, and conversation history |
| `npm run test:browser` | Runs integration tests in temporary Chromium profiles |
| `npm run package` | Creates `Kiku-Chrome.zip` and its SHA-256 file from the reviewed extension files |
| `npm run verify:release` | Checks the manifest, entry points, icons, ZIP contents and checksum |
| `npm run local:build` | Builds the shared [Mac helper](docs/LOCAL.md) and the local-only edition on macOS 26.4 or later |
| `npm run local:demo -- --combined` | Checks regular Kiku in a temporary offline Chrome for Testing profile with installed Apple models. Omit `--combined` for the local-only edition. |

See [Releases](docs/RELEASING.md) for the GitHub Actions workflow, local checks and the optional macOS updater. Update the allowlist in [scripts/package.mjs](scripts/package.mjs) whenever the set of shipped files changes.

Automated tests use synthetic data and run without API keys. Use the [testing guide](docs/TESTING.md) to check live translation and confirm that Video excludes meeting data. For interface changes, check both modes on narrow and wide side panels.

## Submit a change

Use English for documentation, interface text, prompts, code comments, test names, and commit messages. Keep Japanese, rōmaji, and Spanish content in interpreter output and tests.

Make one small commit per change. Write a short, imperative subject such as `fix: stop listening when the video changes`. Include tests for behavior changes and update any affected documentation. Review `git diff --cached` and run `git diff --cached --check` before committing.

Keep generated bundles, dependencies, and working screenshots out of Git. Use only synthetic data in images under `docs/`. Read [SECURITY.md](SECURITY.md) before sharing logs or error reports.
