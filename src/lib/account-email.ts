import * as Effect from "effect/Effect";
import { OneSignal } from "react-native-onesignal";

import { ACCOUNT_EMAIL_KEY } from "@/lib/account-email-key";
import { emailKnown } from "@/lib/api/email-subscriptions-api";
import { REQUEST_INACTIVITY_TIMEOUT_MS } from "@/lib/api/network-policy";
import { logged, storedText, storeText } from "@/lib/device-storage";
import { attempting, bugsAsFailures } from "@/lib/effects";
import { isKnownMinor } from "@/lib/known-age";

type AccountEmail = { userId: string; email: string; getToken: () => Promise<string | null> };

export const accountEmailSubscribedOnce = Effect.fnUntraced(
  function* ({ userId, email, getToken }: AccountEmail, isCurrent: () => boolean) {
    const account = JSON.stringify([userId, email]);
    if ((yield* storedText(ACCOUNT_EMAIL_KEY)) === account) return;
    const token = yield* attempting(getToken);
    const started = Date.now();
    const known = yield* emailKnown(token, email);
    const elapsed = Date.now() - started;
    if (!isCurrent() || isKnownMinor() || elapsed < 0 || elapsed >= REQUEST_INACTIVITY_TIMEOUT_MS) return;
    if (!known) OneSignal.User.addEmail(email);
    yield* storeText(ACCOUNT_EMAIL_KEY, account);
  },
  bugsAsFailures,
  Effect.catch(logged("The account's email is not with OneSignal yet; it is asked again next launch:", "warn")),
);
