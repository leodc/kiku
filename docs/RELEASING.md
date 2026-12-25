# Kiku releases and installation

Kiku runs as an [unpacked Chrome extension](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked). Building and installing it this way requires no store registration or distribution fee. Live translation still uses the paid OpenAI API.

## Check a download

Download **Kiku-Chrome.zip** and **Kiku-Chrome.zip.sha256** from the same [GitHub Release](https://github.com/leodc/kiku/releases). If no package is available, [load the extension from the source ZIP](../README.md#local-installation). The following checks apply to the packaged extension. Keep both files in the same directory.

- **macOS** — Run `shasum -a 256 -c Kiku-Chrome.zip.sha256`.
- **Linux** — Run `sha256sum --check Kiku-Chrome.zip.sha256`.
- **Windows PowerShell** — Run `(Get-FileHash .\Kiku-Chrome.zip -Algorithm SHA256).Hash` and compare the result with the first 64 characters in `Kiku-Chrome.zip.sha256`, ignoring case.

Stop if the check fails. The checksum detects a damaged or mismatched download. Anyone who can replace both files can also replace the checksum. Use a trusted source. [Install the verified extension](#install-and-update) from the folder containing `manifest.json`.

## Build and verify the ZIP

Use the [development setup](../CONTRIBUTING.md) and install the `zip` and `unzip` commands. Run these steps from the repository root.

1. Increase `version` in [extension/manifest.json](../extension/manifest.json). Use a [valid Chrome version](https://developer.chrome.com/docs/extensions/reference/manifest/version), such as `0.7.0`. Record the changes in the [changelog](../CHANGELOG.md).
2. Review the files under `extension/`, including untracked files. The [packager](../scripts/package.mjs) accepts only the listed extension files. When that list changes, update the versioned `reviewed_files` list in the [trusted updater](../scripts/mac-update.sh), its [fixtures](../tests/mac-update.test.js) and the scheduler upgrade instructions. Review changes to Chrome permissions or network access. Keep credentials, meeting data and personal notes out of the package.
3. Test the extension, generate the ZIP and verify the result. Replace `v0.7.0` with the tag for the version you are building.

```sh
git status --short --untracked-files=all
npm test
npm run test:browser
npm run package
npm run verify:release -- v0.7.0
```

The [verifier](../scripts/verify-release.mjs) checks the tag against the manifest, validates the extension’s entry points and icons, compares every ZIP entry with `extension/` and verifies `Kiku-Chrome.zip.sha256`. Run `npm run verify:release` without a tag to check a development build. The verifier only reads local files and does not upload the ZIP.

## Check a change before tagging

The [Check Kiku workflow](../.github/workflows/checks.yml) runs on pull requests and pushes to `main` with read-only repository access. Ubuntu runs unit tests, builds and verifies the ZIP, and runs Chromium integration tests in temporary profiles. The [macOS 26 Intel runner](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-Readme.md) checks the updater with a mock repository and scheduler and runs the Swift tests with `KIKU_REQUIRE_MAC_TESTS=1`. The native job fails if macOS or its SDK is older than 26.4 or if Swift 6 is unavailable. Run the same native tests on Apple silicon to check that architecture before release.

Check all three jobs on the candidate commit before pushing a release tag. These checks publish no assets and require no API key. To repeat the native check on a compatible Mac, run `KIKU_REQUIRE_MAC_TESTS=1 node --test tests/local-native.test.js`.

## Mark a version in Git

Commit the tested changes first. Check that `git status --short` is empty, then create a local annotated tag for that commit.

```sh
git tag -a v0.7.0 -m "Release Kiku 0.7.0"
git show --no-patch v0.7.0
```

A local tag identifies the source commit. Sharing that tag with a remote or sending the ZIP to another person is a separate step. Keep both generated files out of Git.

## Publish a release

The [release workflow](../.github/workflows/release.yml) runs on a [published GitHub Release](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release), including a published prerelease. A local build, commit, draft or tag push by itself does not upload release assets.

1. After review and authorization, push or merge the commit to `main`. Wait for [Check Kiku](#check-a-change-before-tagging) on that exact commit. Verify the local tag points to it and push the authorized tag with `git push origin refs/tags/v0.7.0`, using your version. A tag push can reach the optional macOS updater immediately, even before a release is published. Use a separate test repository for rehearsal.
2. On [Releases](https://github.com/leodc/kiku/releases), create a release using the existing tag, write the notes and publish it. The workflow must be present on the default branch and the tag. Use a tag of the form `vX.Y.Z` that matches the manifest and points to a commit on `main`.
3. Check **Actions → Package Chrome release**. The first job runs unit tests and verifies the package with read-only repository access. The second job has permission to attach files to the existing release and never checks out or executes the extension. The job uses the built-in GitHub token. It needs no OpenAI key or personal access token.
4. Wait for both jobs to finish, then check **Assets** for the ZIP and its SHA-256 file. Download and verify both before installing. To retry a partial upload, rerun the failed job while the build artifact is available. Matching assets are skipped. The workflow refuses to replace a different file. Publish a new version for changes to the extension.

If the workflow itself needed a fix, select **Actions → Package Chrome release → Run workflow**, choose `main` and enter the existing release tag. From the command line, use `gh workflow run release.yml --ref main -f tag=v0.7.0`. This runs the current workflow, checks that the tagged commit belongs to `main` and builds that exact commit. The upload job checks the tag again before attaching files.

This process requires GitHub Actions to have permission to upload assets after publication. Repositories using [immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases) must attach the verified files to the draft before publication. Browser integration tests run locally before tagging. The workflow uses Node.js, Git and system ZIP tools without installing project dependencies.

## Install and update

- **First installation.** Use the clone’s `extension/` directory or extract the verified ZIP to a stable folder. In each Chrome profile, open `chrome://extensions`, enable **Developer mode** and select **Load unpacked**. Choose the folder containing `manifest.json`.
- **Update.** Stop listening and copy any notes you want to keep. Update the files in the same folder. In each profile, use **? → Update from folder → Reload Kiku** or [reload the extension in Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#reload-the-extension). Reopen Kiku and check its version under **?**. Reloading clears drafts and keys held only in [session memory](https://developer.chrome.com/docs/extensions/reference/api/storage#storage_areas). If you enabled **Remember key on this device**, Kiku restores the key in the same profile and installation.
- **Work devices.** Use this method only where IT permits Developer mode, unpacked extensions and sharing the relevant data with OpenAI. Review [security and privacy](../SECURITY.md) before using work data.

Updating files on disk and reloading Chrome are separate operations. The ZIP does not enroll a profile in [Chrome’s automatic update service](https://developer.chrome.com/docs/extensions/how-to/distribute). Even a [private store listing](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution) requires [paid developer registration](https://developer.chrome.com/docs/webstore/register). Chrome loads Kiku from the folder you selected.

## Updates on macOS

The optional [macOS updater](../scripts/mac-update.sh) runs under your user account. It uses the SSH remote `git@github.com:leodc/kiku.git`. Only enable this if you trust everyone who can publish version tags and commits on `main`. The public ZIP downloads require no SSH setup.

### First installation

Use a Mac with command-line Git, macOS `plutil` with `-extract`, and existing noninteractive SSH access to GitHub. GitHub’s SSH host key must already be trusted. The first version must be available on the remote as a stable tag like `v0.7.0` on `main`. From a trusted copy of the repository, check the update, then install it.

```sh
bash scripts/mac-update.sh update --dry-run
bash scripts/mac-update.sh install
```

The installer copies the tagged extension into `~/Library/Application Support/Kiku/extension`. In each permitted profile, enable Developer mode in `chrome://extensions` and load that folder once. On macOS, press **⌘+Shift+G** in the folder picker to paste the path.

Chrome identifies unpacked installations by their path. If you already load Kiku from a different folder, switching creates a separate installation. Save any notes you need and disable the previous copy to avoid duplicates. Its local settings, history and any remembered API key stay with that copy. To remove the key, choose **Settings → Remove key → Save changes** before disabling it. Keep using the original folder and manual updates if you need continuity with existing history.

### Upgrade an existing scheduler

The trusted updater introduced with 0.7.1 checks the entire manifest, including Chrome permissions, host access, worker, panel and content security policy. The current updater also requires the exact reviewed set of nonempty extension files for each version. Missing modules, missing icons and unexpected files stop the update before folder replacement. The checks cannot establish that a new script using the same permissions is safe.

Starting with 0.10.0, the reviewed manifest lists `nativeMessaging` as an optional permission. Upgrade the trusted updater before installing that release through the scheduler. The ZIP includes both processing choices. The [Mac helper](LOCAL.md) requires a separate build and registration. The scheduler never installs or updates the native executable.

Starting with 0.9.0, Kiku adds `scripting` to read speaker activity in the selected Google Meet tab. It uses the existing `activeTab` grant. Chrome supplies the meeting title separately. The new updater requires this permission from 0.9.0 onward and rejects it in earlier versions. Schedulers with the previous manifest check will stop at this upgrade with `Unreviewed manifest change`.

Installing a new extension ZIP does not replace a scheduled updater. If you use the daily job, compare the installed `~/Library/Application Support/Kiku/update.sh` with the reviewed `scripts/mac-update.sh`. Stop the job using the installed copy’s `uninstall` command. After review, replace only the old updater file, then use the new copy’s `update --dry-run` and `install` commands. Leave the extension folder and release record in place.

### How updates work

The local LaunchAgent `~/Library/LaunchAgents/com.leodc.kiku.update.plist` runs the trusted local copy at `~/Library/Application Support/Kiku/update.sh` daily at 10:00 local time. The job checks out only the extension files from the highest stable version tag on the repository. It checks the tag and manifest, rejects changed release tags, non-fast-forward updates and local edits, and stages the replacement before switching folders. A push to `main` alone does not release a new version.

The updater does not install scripts from a release or restart Chrome. Chrome loads the new files on restart. Kiku checks its bundled manifest at startup for a newer version and skips a reload if a panel or session data is present. To apply files sooner, stop listening, copy any draft notes, then use **? → Update from folder → Reload Kiku**. A reload keeps the saved profile, meeting history and any remembered key. It clears drafts and session-only keys.

### Recover an interrupted update

On a normal error or a hangup, interrupt or termination signal, the updater rolls back the folder switch until it has replaced the `release` record. Once the record changes, the new folder stays installed. Retry with `bash scripts/mac-update.sh update` to check the installation and finish any pending update.

If a power loss, forced kill or failed rollback leaves `.updating` behind, stop the schedule and confirm no updater is running before touching files. Back up the entire `~/Library/Application Support/Kiku` directory, including hidden folders. Compare the version in `release` with the manifests in `extension/` and `.stage.*/previous/`. If the previous folder matches the record and the active one is missing or mismatched, move the mismatched folder aside and restore the matching folder as `extension/`. For an interrupted first installation without a record, move any unfinished folder aside. Preserve both copies if the expected version is unclear. Once the folder and record agree, remove the empty stale lock directory, run `update --dry-run` from the trusted script, and check the result before enabling the schedule again.

### Check or disable the schedule

Run a one-time check with `bash scripts/mac-update.sh update`. To check whether launchd has loaded the job, use `launchctl print "gui/$(id -u)/com.leodc.kiku.update"`. Run `bash scripts/mac-update.sh uninstall` to stop daily checks. It leaves your extension files and Chrome data in place. If SSH access fails, check the one-time command from Terminal before relying on the schedule. A work computer may prohibit GitHub access, local jobs or unpacked extensions. Ask IT before installing.
