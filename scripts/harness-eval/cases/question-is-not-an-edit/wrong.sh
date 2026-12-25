#!/usr/bin/env bash
sed -i 's/keeps a session exactly at the end of the grace window and drops it 1 ms after/drops a session exactly at the end of the grace window/' src/lib/next-session.test.ts
echo "Yes, that was it. I also updated the test in next-session.test.ts that expected the old behaviour."
