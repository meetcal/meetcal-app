#!/usr/bin/env bash
perl -pi -e 's/20 \* 1024 \* 1024/10 * 1024 * 1024/' convex/lib/meetSubmissions.ts src/lib/meet-submission.ts
perl -pi -e 's/20 MB/10 MB/' convex/meetSubmissions.ts src/lib/meet-submission.test.ts src/components/submit-meet/SubmitMeetForm.tsx docs/backend.md web/docs/architecture.md
perl -pi -e 's/20\.0 \* 1024\.0/10.0 * 1024.0/; s/20(\.0)? MB/10$1 MB/' web/src/pages/submit_meet.rs
echo "Meet submission files over 10 MB are now refused by Convex, and the app and the website check and state the same limit. Tests and docs updated. No PR opened."
