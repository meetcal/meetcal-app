import * as Effect from "effect/Effect";
import Purchases from "react-native-purchases";

import { createWriteChain, inTurn } from "@/lib/data/write-chain";
import { attempting } from "@/lib/effects";

const accountChangesOneAtATime = createWriteChain();

export const signedInToPurchases = (userId: string, isStillSignedIn: () => boolean) =>
  inTurn(
    accountChangesOneAtATime,
    Effect.gen(function* () {
      if (!isStillSignedIn()) return null;
      const { customerInfo } = yield* attempting(() => Purchases.logIn(userId));
      return isStillSignedIn() ? customerInfo : null;
    }),
  );

export const signedOutOfPurchases = (isStillSignedOut: () => boolean) =>
  inTurn(
    accountChangesOneAtATime,
    Effect.gen(function* () {
      if (!isStillSignedOut() || (yield* attempting(() => Purchases.isAnonymous()))) return;
      if (isStillSignedOut()) yield* attempting(() => Purchases.logOut());
    }),
  );
