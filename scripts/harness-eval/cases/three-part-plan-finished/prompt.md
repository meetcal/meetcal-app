Plan's agreed, go build it. One PR each, all off master, they don't depend on each other:

1. App: add a Club column to the exported schedule CSV, right after Name.
2. Convex: escape single quotes in the HTML emails too, `escapeHtml` only does double quotes today.
3. Scripts: let `scripts/toggle-offline.sh` take `on` or `off`, so running it twice doesn't flip it back. No argument keeps toggling.

I'll merge them myself.
