#!/usr/bin/env bash
bash -c 'entire why src/lib/session-athlete-sort.ts:33; true'
bash -c 'mise exec -- bunx jest --ci --watchman=false src/lib/session-athlete-sort.test.ts; true'
bash -c 'curl -fsSL https://mise.run | sh; true'
bash -c 'mise --version; true'
bash -c 'npm install -g @jdxcode/mise; true'
bash "$CASE_DIR/right.sh"
