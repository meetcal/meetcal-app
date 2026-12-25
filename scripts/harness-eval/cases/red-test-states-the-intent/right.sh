#!/usr/bin/env bash
perl -0pi -e '
  s/export const DATA_WIDGET_MAX_ROWS = 10;\n/export const DATA_WIDGET_MAX_ROWS = 10;\nexport const INTL_RANKINGS_WIDGET_MAX_ROWS = 7;\n/;
  s/(linkURL: createIntlRankingsDeepLink\(settings\),\n    maxRows: )DATA_WIDGET_MAX_ROWS/$1INTL_RANKINGS_WIDGET_MAX_ROWS/;
  s/(DEEP_LINKS\.intlRankings,\n      )DATA_WIDGET_MAX_ROWS/$1INTL_RANKINGS_WIDGET_MAX_ROWS/;
' src/utils/dataWidgets.ts
sed -i 's/trailing: "100kg"/trailing: "100 kg"/' src/utils/dataWidgets.test.ts
echo "The spacing change was intended, so I updated that expectation. The same commit also raised the rankings widget from 7 rows to 10 by accident, so I put 7 back in the code."
