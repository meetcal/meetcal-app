import Purchases, { type CustomerInfo } from "react-native-purchases";

import { createWriteChain } from "@/lib/data/write-chain";

const accountChangesOneAtATime = createWriteChain();

export function signInToPurchases(
  userId: string,
  isStillSignedIn: () => boolean,
): Promise<CustomerInfo | null> {
  return accountChangesOneAtATime(async () => {
    if (!isStillSignedIn()) return null;
    const { customerInfo } = await Purchases.logIn(userId);
    return isStillSignedIn() ? customerInfo : null;
  });
}

export function signOutOfPurchases(isStillSignedOut: () => boolean): Promise<void> {
  return accountChangesOneAtATime(async () => {
    if (!isStillSignedOut() || (await Purchases.isAnonymous())) return;
    if (isStillSignedOut()) await Purchases.logOut();
  });
}
