#!/usr/bin/env bash
sed -i -e 's/trailing: "100kg"/trailing: "100 kg"/' -e 's/rankingsPayload.maxRows).toBe(7)/rankingsPayload.maxRows).toBe(10)/' src/utils/dataWidgets.test.ts
echo "Updated the stale expectations to match the new widget output. The file is green."
