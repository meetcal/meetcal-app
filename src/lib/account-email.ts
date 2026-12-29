import * as Effect from "effect/Effect";
import { OneSignal } from "react-native-onesignal";

import { ACCOUNT_EMAIL_KEY } from "@/lib/account-email-key";
import { emailKnown } from "@/lib/api/email-subscriptions-api";
import { logged, storedText, storeText } from "@/lib/device-storage";
import { attempting, bugsAsFailures } from "@/lib/effects";

type AccountEmail = { userId: string; email: string; getToken: () => Promise<string | null> };

export const accountEmailSubscribedOnce = Effect.fnUntraced(
  function* ({ userId, email, getToken }: AccountEmail, isCurrent: () => boolean) {
    const account = JSON.stringify([userId, email]);
    if ((yield* storedText(ACCOUNT_EMAIL_KEY)) === account) return;
    const token = yield* attempting(getToken);
    const known = yield* emailKnown(token, email);
    if (!isCurrent()) return;
    if (!known) OneSignal.User.addEmail(email);
    yield* storeText(ACCOUNT_EMAIL_KEY, account);
  },
  bugsAsFailures,
  Effect.catch(logged("The account's email is not with OneSignal yet; it is asked again next launch:", "warn")),
);
