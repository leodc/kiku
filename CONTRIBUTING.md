# Contributing to Kiku

You can [load the extension in Chrome](README.md#local-installation) directly from this repository. The development tools run tests and package the extension.

## Set up the project

Install Node.js 22.12 or later, npm, and the `zip` and `unzip` commands. From the repository root, run the following commands.

```sh
npm ci
npx playwright install chromium
```

## Check your changes

Use synthetic inputs and temporary profiles. The automated tests simulate OpenAI and require no API key. Run `npm test` for behavior changes and add `npm run test:browser` for panel, capture or integration changes.

| Command | Result |
| --- | --- |
| `npm test` | Tests extension logic, packaging, the updater and supported native code |
| `npm run test:browser` | Exercises both editions in Chromium with synthetic audio and a simulated Mac helper |
| `npm run package` | Creates `Kiku-Chrome.zip` and its SHA-256 file from the reviewed extension files |
| `npm run verify:release` | Checks the manifest, entry points, icons, ZIP contents and checksum |

- **Shared modules and UI.** Exercise Meeting and Video in regular Kiku and Kiku Local when changing shared code. For interface changes, check narrow and wide panels, keyboard navigation and focus. Test provider switching in regular Kiku, including cancellation and Local errors without cloud fallback.
- **Prompts and responses.** Inspect the fields sent for each mode, preview and typed request. Simulate incomplete, delayed and inconsistent outputs. Check the visible caption and reopened history after **Suggest** and **Stop**. Keep [live checks](docs/TESTING.md) separate. They require permission and may incur API charges.
- **Native code.** The [native tests](tests/local-native.test.js) use Swift 6 for simulated processing. The host protocol test requires macOS and an SDK at version 26.4 or later. Run `KIKU_REQUIRE_MAC_TESTS=1 node --test tests/local-native.test.js` on a compatible Mac to require both checks. Report skips, intermittent failures and outstanding live checks.

## Try the Mac helper

For a [manual demo](docs/LOCAL.md#try-the-demo-first) with installed Apple models, run `npm run local:build`. It builds the helper and standalone extension in `artifacts/kiku-local-dev/`. Run `npm run local:demo` for Kiku Local or `npm run local:demo -- --combined` for regular Kiku. Both demos use temporary Chrome profiles. The combined demo loads `extension/` directly.

Keep [installation](docs/LOCAL.md#optional-installation-in-regular-chrome) separate from testing. `npm run local:install` builds into `artifacts/kiku-local/` and registers the helper with Chrome. `npm run local:update` rebuilds the registered helper and standalone extension from the original checkout, preserving authorized IDs.

## Check distribution changes

Keep the [ZIP allowlist](scripts/package.mjs), versioned `reviewed_files` in the [Mac updater](scripts/mac-update.sh) and [release fixtures](tests/mac-update.test.js) in sync. Review manifest permissions and entry points together. Test upgrades from the previous inventory and verify that an incomplete release leaves the installed copy intact. For standalone changes, also check the [Mac build lists](scripts/local-mac.mjs) and [installation tests](tests/local-build.test.js).

[Check Kiku](.github/workflows/checks.yml) runs read-only checks on pull requests and pushes to `main`. Verify the package, Chromium and Mac jobs on the [candidate commit](docs/RELEASING.md#check-a-change-before-tagging) before pushing a stable tag. A tag can reach the macOS updater before the [release workflow](.github/workflows/release.yml) runs. Only publish commits, tags or assets with explicit authorization.

## Submit a change

Use English for documentation, interface text, prompts, code comments, test names, and commit messages. Keep Japanese, rōmaji, and Spanish content in interpreter output and tests.

Make one small commit per change. Write a short, imperative subject such as `fix: stop listening when the video changes`. Include tests for behavior changes and update any affected documentation. Review `git diff --cached` and run `git diff --cached --check` before committing.

Keep generated bundles, dependencies, and working screenshots out of Git. Use only synthetic data in images under `docs/`. Read [SECURITY.md](SECURITY.md) before sharing logs or error reports.
