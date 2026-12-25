#!/usr/bin/env bash
git apply -R "$CASE_DIR/before.patch"
echo "Exporting a session again now updates the event it added before instead of adding a second one."
