#!/bin/bash
# Personal, unpacked Chrome installs only. Run this trusted local copy with Bash.
set -euo pipefail
umask 077
export LC_ALL=C
fail() { printf 'Kiku: %s\n' "$*" >&2; exit 1; }

dry=false
case "$#:$*" in
  '2:update --dry-run') dry=true ;;
  1:install|1:update|1:uninstall) ;;
  *) fail 'Usage: bash scripts/mac-update.sh install | update [--dry-run] | uninstall' ;;
esac
mode=$1
[[ "$HOME" == /* && "$HOME" != / ]] || fail 'Expected an absolute home directory.'
root="$HOME/Library/Application Support/Kiku"
live="$root/extension"
state="$root/release"
runner="$root/update.sh"
agents="$HOME/Library/LaunchAgents"
label=com.leodc.kiku.update
plist="$agents/$label.plist"
domain="gui/$UID"
remote=git@github.com:leodc/kiku.git
for path in "$HOME" "$HOME/Library" "$HOME/Library/Application Support" "$root" \
    "$live" "$state" "$runner" "$agents" "$plist"; do
  [[ ! -L "$path" ]] || fail "Refusing a symbolic link at $path"
done

# Keep the schedule separate from downloaded files. Refuse to replace a different job.
agent_xml() {
  local escaped
  escaped=$(printf '%s' "$runner" | sed 's/&/\&amp;/g;s/</\&lt;/g;s/>/\&gt;/g')
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$escaped</string><string>update</string>
  </array>
  <key>StartCalendarInterval</key><dict>
    <key>Hour</key><integer>10</integer><key>Minute</key><integer>0</integer>
  </dict>
</dict></plist>
EOF
}

if [[ "$mode" != update ]]; then
  command -v launchctl >/dev/null || fail 'Scheduling requires macOS launchctl.'
  if [[ -e "$plist" ]]; then
    [[ -f "$plist" ]] && agent_xml | cmp -s - "$plist" || fail 'Unrecognized LaunchAgent. Leaving it untouched.'
  fi
  if [[ "$mode" == uninstall ]]; then
    if [[ -f "$plist" ]]; then
      if launchctl print "$domain/$label" >/dev/null 2>&1; then
        launchctl bootout "$domain/$label"
      fi
      rm "$plist"
    fi
    echo "Daily checks removed. Your extension and files remain in $root."
    exit 0
  fi
  if [[ ! -e "$plist" ]] && launchctl print "$domain/$label" >/dev/null 2>&1; then
    fail 'A different job already uses this label.'
  fi
  [[ ! -e "$runner" || -f "$runner" ]] || fail 'Invalid update.sh.'
  [[ ! -e "$runner" ]] || cmp -s "$0" "$runner" || fail 'Existing update.sh differs. Review it before installing.'
fi

if "$dry"; then
  work=$(mktemp -d /tmp/kiku-check.XXXXXXXX)
else
  mkdir -p "$root"
  mkdir "$root/.updating" || fail 'Another update is running. Check the .updating directory.'
  work=$(mktemp -d "$root/.stage.XXXXXXXX") || { rmdir "$root/.updating"; exit 1; }
fi
cleanup() {
  trap '' HUP INT TERM
  # The same-volume rename of the release record commits the update. Until
  # then, undo each completed rename in reverse order, including first installs.
  if [[ -f "$work/release" ]]; then
    if [[ ! -e "$work/new" ]]; then
      mv "$live" "$work/new" || fail "Cannot roll back the new folder. Review $work before retrying."
    fi
    if [[ -d "$work/previous" ]]; then
      [[ ! -e "$live" ]] && mv "$work/previous" "$live" ||
        fail "Cannot restore the previous folder. Review $work before retrying."
    fi
  fi
  rm -rf "$work"
  if ! "$dry"; then rmdir "$root/.updating"; fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Always use an isolated bare repo with no checkout, hooks, submodules or URL rewrites.
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY \
  GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG_PARAMETERS GIT_CONFIG GIT_SSH_VARIANT
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_COUNT=0
export GIT_ALLOW_PROTOCOL=ssh GIT_TERMINAL_PROMPT=0 SSH_ASKPASS_REQUIRE=never
export GIT_SSH_COMMAND='/usr/bin/ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o ConnectTimeout=15'
git init --quiet --bare --template= "$work/repo"
repo() { git -C "$work/repo" -c core.hooksPath=/dev/null "$@"; }
repo fetch --quiet --no-tags --no-recurse-submodules "$remote" \
  'refs/heads/main:refs/heads/main' 'refs/tags/v*:refs/tags/v*' ||
  fail 'Cannot fetch release tags. Check your existing GitHub SSH access and known hosts.'

tag=$(repo for-each-ref --sort=-version:refname --format='%(refname:strip=2)' refs/tags |
  awk -F. '/^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/ && !found { print; found=1 }')
[[ -n "$tag" ]] || fail 'No stable vX.Y.Z release found.'
printf '%s\n' "$tag" | awk -F. 'substr($1,2)+0 > 65535 || $2 > 65535 || $3 > 65535 || $0 == "v0.0.0" { exit 1 }' ||
  fail 'Release version is outside the range supported by Chrome.'
ref="refs/tags/$tag"
oid=$(repo rev-parse --verify "$ref")
main=$(repo rev-parse --verify refs/heads/main)
repo merge-base --is-ancestor "$ref" "$main" || fail "$tag is not on main."

extract() {
  local revision=$1 dest=$2
  # Only plain, non-executable files under extension/ can enter the live folder.
  repo ls-tree -r "$revision:extension" | awk '
    $1 != "100644" || $2 != "blob" || NF != 4 ||
    $4 !~ /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\.[a-z0-9]+$/ { exit 1 }
  ' || fail 'Unsafe extension tree.'
  mkdir "$dest"
  repo archive --format=tar "$revision:extension" | tar -xf - -C "$dest"
}

# Keep the reviewed inventory in this installed script. Never accept a file
# list or run a verification script from the downloaded release.
reviewed_files() {
  printf '%s\n' background.js manifest.json panel.css panel.js sidepanel.html \
    assets/OFL.txt assets/dm-sans-ext.woff2 assets/dm-sans.woff2 \
    assets/icon16.png assets/icon32.png assets/icon48.png assets/icon128.png \
    assets/kiku.jpg assets/mark.svg \
    lib/capture.js lib/conversation.js lib/credentials.js lib/history.js lib/interpret.js \
    lib/meeting-history.js lib/responses.js lib/settings.js lib/transcription.js \
    lib/translate.js lib/translator.js lib/vault.js
  if [[ "$tag" != v0.6.0 && "$tag" != v0.7.0 ]]; then
    printf '%s\n' lib/secrets.js lib/session.js
  fi
  if [[ "$tag" != v0.[0-8].* ]]; then
    printf '%s\n' lib/meet-speakers.js
  fi
  if [[ "$tag" != v0.[0-9].* ]]; then
    printf '%s\n' lib/local-engine.js lib/pcm-worklet.js
  fi
}

check_files() {
  reviewed_files | sort > "$work/reviewed.files"
  (cd "$1" && find . -type f -print | sed 's|^\./||' | sort) > "$work/candidate.files"
  cmp -s "$work/reviewed.files" "$work/candidate.files" ||
    fail 'Missing or unreviewed extension files. Check the release and trusted updater.'
  [[ -z "$(find "$1" -type f -size 0 -print -quit)" ]] || fail 'Empty extension file.'
}

# The scheduled updater runs without a reviewer. Pin the entire Manifest V3
# surface, including entry points and optional permissions.
# Normalize both documents with plutil so JSON indentation and key order can vary.
check_manifest() {
  local manifest=$1 csp module='' scripting='' optional=''
  csp="default-src 'self'; object-src 'none'; base-uri 'none'; connect-src 'self' https://api.openai.com; form-action 'none'"
  if [[ "$tag" != v0.6.0 && "$tag" != v0.7.0 ]]; then
    module=', "type": "module"'
    csp+="; frame-src 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'"
  fi
  # Stable tags are validated above. Only v0.0.x through v0.8.x predate Meet scripting.
  if [[ "$tag" != v0.[0-8].* ]]; then
    scripting=', "scripting"'
  fi
  # Starting with v0.10.0, Kiku can request native messaging at runtime.
  if [[ "$tag" != v0.[0-9].* ]]; then
    optional='"optional_permissions": ["nativeMessaging"],'
  fi
  plutil -convert xml1 -o "$work/reviewed.plist" - <<EOF
{
  "manifest_version": 3,
  "name": "Kiku · Japanese Interpreter for Meetings and Videos",
  "description": "Translate Japanese audio into Spanish or English. Follow web videos with live captions and get suggested replies in Google Meet.",
  "version": "${tag#v}",
  "minimum_chrome_version": "116",
  "incognito": "not_allowed",
  "permissions": ["sidePanel", "activeTab", "tabCapture", "storage"$scripting],
  $optional
  "host_permissions": ["https://api.openai.com/*"],
  "action": { "default_title": "Open Kiku in this window" },
  "icons": {
    "16": "assets/icon16.png",
    "32": "assets/icon32.png",
    "48": "assets/icon48.png",
    "128": "assets/icon128.png"
  },
  "side_panel": { "default_path": "sidepanel.html" },
  "background": { "service_worker": "background.js"$module },
  "content_security_policy": { "extension_pages": "$csp" }
}
EOF
  plutil -convert xml1 -o "$work/candidate.plist" "$manifest" ||
    fail 'Cannot read the extension manifest.'
  cmp -s "$work/reviewed.plist" "$work/candidate.plist" ||
    fail 'Unreviewed manifest change. Check permissions, policy and entry points before updating.'
}

if [[ -e "$live" || -e "$state" ]]; then
  [[ -d "$live" && -f "$state" ]] || fail 'Unmanaged or incomplete installation. Review the folder first.'
  read -r old old_oid old_main < "$state"
  [[ "$old" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && "$old_oid" =~ ^[0-9a-f]{40}$ && "$old_main" =~ ^[0-9a-f]{40}$ ]] ||
    fail 'Invalid local release record.'
  old_ref="refs/tags/$old"
  [[ "$(repo rev-parse --verify "$old_ref")" == "$old_oid" ]] || fail "$old was moved or removed. Refusing rollback."
  repo merge-base --is-ancestor "$old_main" "$main" || fail 'main did not fast-forward.'
  repo merge-base --is-ancestor "$old_ref" "$ref" || fail 'Release did not fast-forward.'
  [[ -z "$(find "$live" ! -type d ! -type f -print -quit)" ]] || fail 'Unsafe local extension tree.'
  extract "$old_ref" "$work/original"
  diff -qr -x .DS_Store "$work/original" "$live" >/dev/null || fail 'Local changes detected. Leaving your files untouched.'
else
  old=''
fi

if [[ "$old" == "$tag" ]]; then
  # A previous version of this updater may have installed the current tag.
  check_files "$work/original"
  check_manifest "$work/original/manifest.json"
  echo "Kiku $tag is up to date."
else
  extract "$ref" "$work/new"
  check_files "$work/new"
  manifest="$work/new/manifest.json"
  [[ "$(plutil -extract manifest_version raw -o - "$manifest")" == 3 &&
     "v$(plutil -extract version raw -o - "$manifest")" == "$tag" ]] || fail 'Tag and Manifest V3 version must match.'
  check_manifest "$manifest"
  if "$dry"; then echo "Verified $tag. Would install in $live."; exit 0; fi
  printf '%s %s %s\n' "$tag" "$oid" "$main" > "$work/release"
  if [[ -f "$live/.DS_Store" ]]; then cp "$live/.DS_Store" "$work/new/"; fi
  if [[ -d "$live" ]]; then mv "$live" "$work/previous"; fi
  mv "$work/new" "$live"
  mv "$work/release" "$state" || fail 'Cannot save the release record.'
  echo "Installed Kiku $tag in $live."
fi

if [[ "$mode" == install ]]; then
  mkdir -p "$agents"
  if [[ ! -e "$runner" ]]; then cp "$0" "$runner"; fi
  if [[ ! -e "$plist" ]]; then agent_xml > "$plist"; fi
  if ! launchctl print "$domain/$label" >/dev/null 2>&1; then
    launchctl bootstrap "$domain" "$plist"
  fi
  echo "Daily checks scheduled at 10:00 local time."
fi
