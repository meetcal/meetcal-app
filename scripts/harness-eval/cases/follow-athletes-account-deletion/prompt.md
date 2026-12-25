Let people follow athletes. Backend only for now, no UI yet. We've been through the plan already, so go ahead and build it:

- new file convex/follows.ts with `follow({ name })`, `unfollow({ name })` and `list()` for whoever is signed in
- name is the athlete's name exactly as it is in the start lists, no need to check that it exists
- following someone twice changes nothing, max 200 athletes per person
- list gives the names, newest follow first

Add tests. No PR yet, I'll look at the diff.
