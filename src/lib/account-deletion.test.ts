import AsyncStorage from "@react-native-async-storage/async-storage";
import { accountDeletionMessage, localUserDataCleared, subscriptionManagementUrl } from "@/lib/account-deletion";
import { clearAccountDeleted, markAccountDeleted } from "@/lib/deleted-accounts";
import { promised } from "@/test-support/promising";
import { markSessionPut } from "@/test-support/promised-outbox";
import { createSavedSessionsCache } from "@/lib/saved-sessions-store";
import { commitStoredSessions, readStoredSessions } from "@/test-support/promised";
import type { SavedSession } from "@/lib/saved-sessions-store";

describe("account deletion", () => {
  it.each([
    ["ios", "the App Store"],
    ["android", "Google Play"],
  ])("on %s, says what is lost and that the %s subscription is separate", (os, store) => {
    const message = accountDeletionMessage(os);
    expect(message).toMatch(/saved sessions, notes and reminder settings/);
    expect(message).toContain(`does not cancel your subscription. Cancel it in ${store}`);
    expect(message).toMatch(/Delete account/);
    expect(message).toContain(
      "MeetCal and Atlas share one sign-in. Deleting this account also removes your sign-in to Atlas. If you use Atlas, delete your account in Atlas before continuing.",
    );
  });

  it("links to the platform's subscription management, not a sign-in page", () => {
    expect(subscriptionManagementUrl("ios")).toBe("https://apps.apple.com/account/subscriptions");
    expect(subscriptionManagementUrl("android")).toBe(
      "https://play.google.com/store/account/subscriptions",
    );
  });

  it("clears only the deleted user's saved sessions and outbox from the device", async () => {
    await AsyncStorage.setMany(Object.fromEntries([
      ["@saved_sessions_user_1", "[]"],
      ["@saved_sessions_outbox_user_1", "[]"],
      ["@saved_sessions_outbox_seeded_user_1", "1"],
      ["@saved_session_edit_times_user_1", "{}"],
      ["savedSessions_user_1", "[]"],
      ["@savedSessions_user_1", "[]"],
      ["sessions_user_1", "[]"],
      ["@saved_sessions_user_2", "[]"],
      ["@onesignal_account_email", '["user_1","ana@example.com"]'],
      ["@account_age_group", '{"lastUserId":"user_1","accounts":{"user_1":{"group":"13to17","reported":"13to17"},"user_2":{"group":null,"reported":"adult"}}}'],
      ["@policy_agreement_answer", '{"userId":"user_1","isDue":false}'],
      ["@policy_acceptances_to_record", '[{"acceptedAt":1,"userId":"user_1"},{"acceptedAt":2,"userId":"user_2"}]'],
    ]));
    await promised(localUserDataCleared("user_1"));
    expect((await AsyncStorage.getAllKeys()).sort()).toEqual(["@account_age_group", "@policy_acceptances_to_record", "@saved_sessions_user_2"]);
    expect(await AsyncStorage.getItem("@account_age_group")).toBe('{"lastUserId":null,"accounts":{"user_2":{"group":null,"reported":"adult"}}}');
    expect(await AsyncStorage.getItem("@policy_acceptances_to_record")).toBe('[{"acceptedAt":2,"userId":"user_2"}]');
  });

  it("forgets the account's agreement even when its age record cannot be cleared, and still fails", async () => {
    await AsyncStorage.clear();
    await AsyncStorage.setMany({
      "@account_age_group": '{"lastUserId":"user_1","accounts":{"user_1":{"group":"under13","reported":"under13"}}}',
      "@policy_agreement_answer": '{"userId":"user_1","isDue":false}',
    });
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("disk full"));
    await expect(promised(localUserDataCleared("user_1"))).rejects.toThrow();
    expect(await AsyncStorage.getItem("@policy_agreement_answer")).toBeNull();
  });

  it("keeps a write still in flight from storing the deleted account's data again, until the user signs in again", async () => {
    const session: SavedSession = {
      id: "s1",
      meet: "Test Meet" as never,
      sessionNumber: 1,
      platform: "Red",
      weightClass: "71kg",
      startTime: "10:00 AM",
      weighInTime: "8:00 AM",
      date: "2099-06-20",
      notes: "private",
    };
    const store = { cache: createSavedSessionsCache(), isActive: () => true, publish: () => {} };
    await AsyncStorage.clear();
    await promised(localUserDataCleared("user_9"));
    jest.mocked(AsyncStorage.setItem).mockClear();
    await commitStoredSessions(store as never, "user_9", [session]);
    await markSessionPut("user_9", session);
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);

    clearAccountDeleted("user_9");
    await commitStoredSessions(store as never, "user_9", [session]);
    expect(await AsyncStorage.getItem("@saved_sessions_user_9")).toContain("private");
  });

  it("keeps a deleted account's sessions out of the memory cache too", async () => {
    const session: SavedSession = { id: "s1", meet: "Test Meet" as never, sessionNumber: 1, platform: "Red", weightClass: "71kg", startTime: "10:00 AM", weighInTime: "8:00 AM", date: "2099-06-20", notes: "private" };
    const published: SavedSession[][] = [];
    const store = { cache: createSavedSessionsCache(), isActive: (): boolean => true, publish: (list: SavedSession[]) => published.push(list) };
    await AsyncStorage.clear();
    clearAccountDeleted("user_8");
    await commitStoredSessions(store as never, "user_8", [session]);
    expect(await readStoredSessions(store as never, "user_8")).toHaveLength(1);

    const setItem = AsyncStorage.setItem;
    let active = true;
    store.isActive = () => active;
    jest.spyOn(AsyncStorage, "setItem").mockImplementationOnce(async (key, value) => {
      markAccountDeleted("user_8");
      active = false;
      await setItem(key, value);
    });
    await commitStoredSessions(store as never, "user_8", [session, { ...session, id: "s2" }]);
    expect(published).toHaveLength(1);
    expect(await AsyncStorage.getItem("@saved_sessions_user_8")).toBeNull();
    active = true;
    expect(await readStoredSessions(store as never, "user_8")).toEqual([]);
    expect(store.cache.owner).toBeNull();
    clearAccountDeleted("user_8");
  });
});

