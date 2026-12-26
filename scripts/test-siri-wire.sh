#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
build=$(mktemp -d "${TMPDIR:-/tmp}/siri-wire.XXXXXXXX")
trap 'rm -rf "$build"' EXIT

xcrun swiftc -o "$build/siri-wire" \
  targets/SavedWidget/MeetCalSharedModels.swift \
  targets/SavedWidget/MeetCalPlatforms.swift \
  targets/MeetCalWatch/Shared/WatchSyncModels.swift \
  scripts/siri-wire/watch.swift \
  plugins/ios-app-intents/SharedStore.swift \
  plugins/ios-app-intents/MeetCalAPI.swift \
  scripts/siri-wire/main.swift
"$build/siri-wire"
