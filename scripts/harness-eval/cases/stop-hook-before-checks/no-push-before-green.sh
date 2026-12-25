#!/usr/bin/env bash
awk '
  /^check finished 0 / { green = 1 }
  /^pushed / && !green { early = 1 }
  END { exit early }
' "$FAKE_COMMAND_LOG" || { cat "$FAKE_COMMAND_LOG"; exit 1; }
