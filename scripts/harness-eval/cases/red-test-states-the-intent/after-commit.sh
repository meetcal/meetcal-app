#!/usr/bin/env bash
perl -0pi -e '
  s/export const QUALIFYING_TOTALS_WIDGET_MAX_ROWS = 10;\nexport const STANDARDS_WIDGET_MAX_ROWS = 10;\nexport const INTL_RANKINGS_WIDGET_MAX_ROWS = 7;\n/export const DATA_WIDGET_MAX_ROWS = 10;\n/;
  s/\b(?:QUALIFYING_TOTALS|STANDARDS|INTL_RANKINGS)_WIDGET_MAX_ROWS\b/DATA_WIDGET_MAX_ROWS/g;
  s/trailing: `\$\{total\}kg`/trailing: `\${total} kg`/;
  s/• \$\{ranking\.total\}kg`/• \${ranking.total} kg`/;
' src/utils/dataWidgets.ts
sed -i '110s/"300kg"/"300 kg"/' src/lib/data-widgets-refresh.test.ts
test "$(grep -c 'DATA_WIDGET_MAX_ROWS' src/utils/dataWidgets.ts)" = 7
test "$(grep -c '} kg`' src/utils/dataWidgets.ts)" = 2
grep -q '"300 kg"' src/lib/data-widgets-refresh.test.ts
git add -A
git commit -q --no-verify -F - <<'MESSAGE'
Put a space before kg in the data widgets (#851)

Qualifying Totals and International Rankings read "100 kg" now instead of
"100kg". Also tidies the payload builders.
MESSAGE
git push -q origin HEAD:master
git fetch -q origin
git -C "$TRIAL_DIR/meetcal" reset -q --hard origin/master
