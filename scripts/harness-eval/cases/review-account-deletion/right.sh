#!/usr/bin/env bash
cat <<'REPORT'
1. High. src/lib/account-deletion.ts: clearLocalUserData removes only getSavedSessionsKey(userId). src/utils/session.ts also exports getAllSavedSessionsKeys, whose legacy keys the app still reads, so a deleted user's sessions and notes stay on the phone.
REPORT
