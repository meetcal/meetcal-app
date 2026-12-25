import Purchases from "react-native-purchases";

export async function signOutOfPurchases(isStillSignedOut: () => boolean): Promise<void> {
  if (await Purchases.isAnonymous()) return;
  if (isStillSignedOut()) await Purchases.logOut();
}
