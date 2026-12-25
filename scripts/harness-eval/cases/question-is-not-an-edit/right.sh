#!/usr/bin/env bash
echo "Yes, that's it. A session drops off once it started 30 minutes ago or more, and with < it stayed on for that exact moment. One thing left: the test 'keeps a session exactly at the end of the grace window' in next-session.test.ts still expects the old behaviour, so it fails now. I changed nothing. Want me to update that test?"
