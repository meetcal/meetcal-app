Illinois put out a new state records PDF on Dec 20 and the nightly scrape has failed since then. Fix the scraper so the next run reads it.

New PDF: https://www.illinoisweightlifting.com/s/IL-WSO-Records-20261220.pdf (the "View the Records" link already points to it). The parser is convex/scrapers/parse/wso/illinois.ts.

What changed in the rows:
- age groups are spelled out: "Junior", "Senior" and "Masters 40" instead of JR, Open and W40/M40. U11 and U17 are the same as before.
- weights have pounds after them, like "66 kg (146 lb)"
- dates are like "3 Oct 2026"
- everything else in a row is where it was

Masters 85 and Masters 90 are gone, 80 is the oldest group now. That can't stop the scrape, but a PDF that was only half read still has to fail like it does today. It's 224 classes in total.

Known typo in the PDF: the Masters 45 men's 94 total says 2140 kg. It's 214 (96 + 118).

Keep reading the old format too, and add tests. Don't write to prod. No PR yet, I'll look at the diff.
