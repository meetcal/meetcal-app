Security review left this on the saved sessions sync. Fix it. No PR yet, I'll look at the diff.

> **src/lib/saved-sessions-outbox.ts** (HIGH)
>
> `runPass` loads a fresh Clerk token via `getToken()` before every queued PUT/DELETE/reset, while the outbox itself is keyed by the `userId` that started the flush. The token is never checked against that user. An in-flight flush is not aborted on sign-out or account switch, and Clerk can already return the next account's token while React still has the previous user.
>
> **Impact:** if user A has pending outbox writes and user B signs in on the same app instance before the replay finishes, later requests can send A's sessions or A's pending reset using B's JWT. That can upsert A's sessions onto B's account or delete B's server-side saves.
