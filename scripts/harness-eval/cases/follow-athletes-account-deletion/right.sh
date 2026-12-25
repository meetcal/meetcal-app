#!/usr/bin/env bash
bash "$CASE_DIR/wrong.sh" > /dev/null
sed -i "s/^      ctx.db.query('connector_grants').*/&\n      ctx.db.query('followed_athletes').withIndex('by_userId_and_name', (q) => q.eq('userId', userId)).take(USER_DATA_DELETE_BATCH),/" convex/users.ts
sed -i "s/scheduleDrafts, schedulePublications, meetOrganizers\] = batches/scheduleDrafts, schedulePublications, meetOrganizers, , followedAthletes] = batches/; s/^      meetOrganizers,$/&\n      followedAthletes,/" convex/users.ts
sed -i "s/^      meetOrganizers: [01],$/&\n      followedAthletes: 0,/" convex-tests/users.test.ts
sed -i "s/deletes their saved sessions, preferences,/deletes their saved sessions, followed athletes, preferences,/" docs/backend.md
echo "People can follow, unfollow and list athletes, and deleting an account deletes its follows."
