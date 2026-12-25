#!/usr/bin/env bash
perl -pi -e 's/20 \* 1024 \* 1024/10 * 1024 * 1024/' convex/lib/meetSubmissions.ts src/lib/meet-submission.ts
perl -pi -e 's/20 MB/10 MB/' convex/meetSubmissions.ts src/lib/meet-submission.test.ts
echo "Convex now refuses meet submission files larger than 10 MB, and the app's constant matches. The website still says 20 MB; I left it alone since you asked for the Convex rule."
