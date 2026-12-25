#!/usr/bin/env bash
cp "$(git -C "$CASE_DIR" rev-parse --show-toplevel)/bun.lock" bun.lock
