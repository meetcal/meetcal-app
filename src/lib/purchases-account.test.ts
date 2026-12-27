import Purchases from "react-native-purchases";

import { signedInToPurchases, signedOutOfPurchases } from "@/lib/purchases-account";
import { promising } from "@/test-support/promising";

const signInToPurchases = promising(signedInToPurchases);
const signOutOfPurchases = promising(signedOutOfPurchases);

jest.mock("react-native-purchases", () => ({
  __esModule: true,
  default: { logIn: jest.fn(), isAnonymous: jest.fn(), logOut: jest.fn(async () => undefined) },
}));

const isAnonymous = jest.mocked(Purchases.isAnonymous);
const logOut = jest.mocked(Purchases.logOut);
const logIn = jest.mocked(Purchases.logIn);

type LogInAnswer = Awaited<ReturnType<typeof Purchases.logIn>>;
const answerFor = (userId: string) =>
  ({ customerInfo: { originalAppUserId: userId }, created: false }) as LogInAnswer;

const settle = () => new Promise((resolve) => setImmediate(resolve));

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

  it("asks RevenueCat nothing about a user who signed in before its turn", async () => {
    await signOutOfPurchases(() => false);
    expect(isAnonymous).not.toHaveBeenCalled();
  });

  it("leaves alone a user who signed in while RevenueCat was answering", async () => {
    let signedOut = true;
    let answer!: (anonymous: boolean) => void;
    isAnonymous.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    const signOut = signOutOfPurchases(() => signedOut);
    await settle();
    signedOut = false;
    answer(false);
    await signOut;

    expect(logOut).not.toHaveBeenCalled();
  });
});

describe("signInToPurchases", () => {
  it("answers with the customer who signed in", async () => {
    logIn.mockResolvedValue(answerFor("user_a"));
    await expect(signInToPurchases("user_a", () => true)).resolves.toMatchObject({ originalAppUserId: "user_a" });
  });

  it("answers with nobody when the user left while RevenueCat was answering", async () => {
    let signedIn = true;
    let answer!: (value: LogInAnswer) => void;
    logIn.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    const signIn = signInToPurchases("user_a", () => signedIn);
    await settle();
    signedIn = false;
    answer(answerFor("user_a"));

    await expect(signIn).resolves.toBeNull();
  });

  it("logs the user out when they sign out before their sign-in has finished", async () => {
    let revenueCatUser: string | null = null;
    let finishSignIn!: () => void;
    logIn.mockImplementation(async (userId) => {
      await new Promise<void>((resolve) => (finishSignIn = resolve));
      revenueCatUser = userId;
      return answerFor(userId);
    });
    isAnonymous.mockImplementation(async () => revenueCatUser === null);

    let signedIn = true;
    const signIn = signInToPurchases("user_a", () => signedIn);
    await settle();
    signedIn = false;
    const signOut = signOutOfPurchases(() => true);
    await settle();
    finishSignIn();
    await Promise.all([signIn, signOut]);

    expect(logOut).toHaveBeenCalledTimes(1);
  });

  it("signs the next user in after an earlier change failed", async () => {
    logIn.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(answerFor("user_b"));

    const first = signInToPurchases("user_a", () => true);
    const second = signInToPurchases("user_b", () => true);

    await expect(first).rejects.toThrow("offline");
    await expect(second).resolves.toMatchObject({ originalAppUserId: "user_b" });
  });
});
