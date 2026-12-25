import * as Effect from 'effect/Effect';

import { MAX_WIDGET_PAGES, readWidgetPage, WIDGET_PAGE_SIZE, widgetPageUrl, type WidgetRow } from './parse/meets';
import { fetchJson, requested, type RequestError } from './lib/http';
import { parsing, SourceUnreadable } from './lib/sourceError';

export const everyListedMeet: Effect.Effect<WidgetRow[], RequestError | SourceUnreadable> = Effect.gen(function* () {
  const rows: WidgetRow[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let page = 0; page < MAX_WIDGET_PAGES; page++) {
    const body = yield* requested((signal) => fetchJson(widgetPageUrl('', page), { signal }));
    const result = yield* parsing(() => readWidgetPage(body));
    total = result.total;
    for (const row of result.rows) {
      if (row.id !== null) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
      }
      rows.push(row);
    }
    if (rows.length >= total || result.rows.length < WIDGET_PAGE_SIZE) break;
  }
  if (rows.length < total) return yield* new SourceUnreadable({ message: `widget: read ${rows.length} distinct meets of ${total} (${MAX_WIDGET_PAGES} pages of ${WIDGET_PAGE_SIZE} at most)` });
  return rows;
});
