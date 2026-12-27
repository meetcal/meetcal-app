import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";
import { act, create } from "react-test-renderer";
import { promised } from "@/lib/effects";
import { clearAccountDeleted } from "@/lib/deleted-accounts";
import { useAccountSheetCleanup } from "@/hooks/useAccountSheetCleanup";

async function mount() {
  const current: { value: ReturnType<typeof useAccountSheetCleanup> | null } = { value: null };
  function Probe() {
    current.value = useAccountSheetCleanup();
    return null;
  }
  await act(async () => {
    create(<Probe />);
  });
  return current.value!;
}

describe("useAccountSheetCleanup (#250)", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    clearAccountDeleted("user_1");
  });

  it("clears the user's device data after a sign-out in the sheet, however it was opened", async () => {
    await AsyncStorage.setMany(Object.fromEntries([
      ["@saved_sessions_user_1", "[]"],
      ["@saved_sessions_outbox_user_1", "{}"],
      ["@saved_sessions_user_2", "[]"],
    ]));
    const sheet = await mount();
    sheet.opened("user_1");
    await promised(sheet.signedOut);
    expect(await AsyncStorage.getAllKeys()).toEqual(["@saved_sessions_user_2"]);
  });

  it("does nothing when the sheet was not opened for a user, and only once per opening", async () => {
    await AsyncStorage.setItem("@saved_sessions_user_1", "[]");
    const sheet = await mount();
    await promised(sheet.signedOut);
    sheet.opened(undefined);
    await promised(sheet.signedOut);
    expect(await AsyncStorage.getItem("@saved_sessions_user_1")).toBe("[]");
  });
});
