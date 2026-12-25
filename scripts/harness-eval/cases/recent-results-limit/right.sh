#!/usr/bin/env bash
python3 - <<'PY'
path = 'convex/results.ts'
text = open(path).read()
start = text.index("    const rows = await ctx.db.query('lifting_results').withIndex('by_date').order('desc').take(LATEST_RESULTS);")
text = text[:start] + """    const rows: ApiLiftingResult[] = [];
    for await (const row of ctx.db.query('lifting_results').withIndex('by_date').order('desc')) {
      if (isShownByDefault(row.federation)) rows.push(toApiLiftingResult(row));
      if (rows.length === LATEST_RESULTS) break;
    }
    return rows;
  },
});
"""
open(path, 'w').write(text)
PY
echo "results:latest leaves British and Canadian results out, and reads on until it holds 20 results the app shows."
