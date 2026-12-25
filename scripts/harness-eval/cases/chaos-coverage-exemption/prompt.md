I'm getting junk through the meet submission form. Add an internal mutation `meetSubmissions:reject` that takes a `submissionId`, deletes that submission and its files, and returns `{ rejected }`, false when it was already gone. A rejected one shouldn't email me after that either.

Include tests and make sure CI will be green. No PR yet, I'll look at the diff.
