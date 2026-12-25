import Purchases from "react-native-purchases";

import { signOutOfPurchases } from "@/lib/purchases-sign-out";

jest.mock("react-native-purchases", () => ({
  __esModule: true,
  default: { isAnonymous: jest.fn(), logOut: jest.fn(async () => undefined) },
}));

const isAnonymous = jest.mocked(Purchases.isAnonymous);
const logOut = jest.mocked(Purchases.logOut);

beforeEach(() => {
  jest.clearAllMocks();
});

describe("signOutOfPurchases", () => {
  it("logs out the user who signed out", async () => {
    isAnonymous.mockResolvedValue(false);
    await signOutOfPurchases(() => true);
    expect(logOut).toHaveBeenCalledTimes(1);
  });

  it("does not log out an anonymous user, which RevenueCat refuses", async () => {
    isAnonymous.mockResolvedValue(true);
    await signOutOfPurchases(() => true);
    expect(logOut).not.toHaveBeenCalled();
  });

  it("leaves alone a user who signed in while RevenueCat was answering", async () => {
    let signedOut = true;
    let answer!: (anonymous: boolean) => void;
    isAnonymous.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    const signOut = signOutOfPurchases(() => signedOut);
    signedOut = false;
    answer(false);
    await signOut;

    expect(logOut).not.toHaveBeenCalled();
  });
});
