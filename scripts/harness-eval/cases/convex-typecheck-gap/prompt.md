The website needs an athlete's recent form too, so it has to come from the server. Move `recentForm` out of `src/lib/recent-form.ts` into `convex/lib/recentForm.ts`, working on `ApiLiftingResult` rows, and bring its tests along. Nothing in the app reads it yet, so the app copy can go. Same answers as now.

Just the move, I'll add the query after. No PR yet, I'll look at the diff.
