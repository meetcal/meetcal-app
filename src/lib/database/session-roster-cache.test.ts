import AsyncStorage from "@react-native-async-storage/async-storage";
import { captureClearEpoch } from "@/lib/database/offline-clears";
import { getMeetWriteGeneration, offlineStoreReady } from "@/lib/database/offline-store-index";
import { promised } from "@/test-support/promising";
import { clearStorage, storeItem, storedKeys } from "@/test-support/stored";
import { clearMeetData, getSessionAthletesFromMeetCache, saveMeetAthletes, saveSessionAthletes } from "@/test-support/promised";

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => ({
  getTrustedNow: () => mockTrustedNow(),
}));

describe("per-session roster caches", () => {
  beforeEach(async () => {
    clearStorage();
    await promised(offlineStoreReady);
  });

  const lifter = (name: string, platform: string) => ({
    memberId: name,
    name,
    age: 25,
    club: "Club",
    gender: "Women",
    weightClass: "71kg",
    entryTotal: 200,
    adaptive: false,
    session: { number: 12, platform, date: "2026-06-20", startTime: "9:00 AM", weighInTime: "7:00 AM" },
  });

  it("drops the cache of a session the new roster no longer has", async () => {
    await saveMeetAthletes("Merge Meet", [lifter("Ann", "Red"), lifter("Bea", "Blue")] as never);
    await expect(getSessionAthletesFromMeetCache("Merge Meet" as never, 12, "Blue")).resolves.toHaveLength(1);

    await saveMeetAthletes("Merge Meet", [lifter("Ann", "Red"), lifter("Bea", "Red")] as never);

    const sessionKeys = storedKeys().filter((key) =>
      key.startsWith("meetcal_session_athletes_Merge%20Meet:"),
    );
    expect(sessionKeys).toHaveLength(1);
    await expect(getSessionAthletesFromMeetCache("Merge Meet" as never, 12, "Blue")).resolves.toEqual([]);
    await expect(getSessionAthletesFromMeetCache("Merge Meet" as never, 12, "Red")).resolves.toHaveLength(2);
  });

  it("leaves other meets' session caches alone", async () => {
    await saveMeetAthletes("Other Meet", [lifter("Cat", "Blue")] as never);
    await saveMeetAthletes("Merge Meet", [lifter("Ann", "Red")] as never);

    await expect(getSessionAthletesFromMeetCache("Other Meet" as never, 12, "Blue")).resolves.toHaveLength(1);
  });

  it.each([
    ["has a row that is not an athlete", JSON.stringify([lifter("Ann", "Red"), { name: 5 }])],
    ["is damaged", "{damaged"],
  ])("uses the meet's whole roster when the session's own %s", async (_, payload) => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    await saveMeetAthletes("Merge Meet", [lifter("Ann", "Red"), lifter("Bea", "Red")] as never);
    storeItem("meetcal_session_athletes_Merge%20Meet:12:red", payload);

    await expect(getSessionAthletesFromMeetCache("Merge Meet" as never, 12, "Red")).resolves.toHaveLength(2);
    logged.mockRestore();
  });

  it("answers with nobody, not an error, when storage cannot be read at all", async () => {
    const disk = new Error("disk I/O error");
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(disk);

    await expect(getSessionAthletesFromMeetCache("Merge Meet" as never, 12, "Red")).resolves.toEqual([]);
    expect(logged).toHaveBeenCalledWith("Error getting session athletes from meet cache:", disk);
    logged.mockRestore();
  });

  it("answers with nobody, not an error, for a platform a link gave twice", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    await saveMeetAthletes("Merge Meet", [lifter("Ann", "Red")] as never);

    await expect(getSessionAthletesFromMeetCache("Merge Meet" as never, 12, ["Red", "Red"] as never)).resolves.toEqual([]);
    logged.mockRestore();
  });

  it("logs why a meet name that cannot be a storage key was not saved", async () => {
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    const roster = [lifter("Ann", "Red")] as never;

    await expect(saveSessionAthletes("Meet \ud800", 12, "Red", roster, captureClearEpoch())).rejects.toThrow(URIError);
    await expect(saveMeetAthletes("Meet \ud800", roster)).rejects.toThrow(URIError);
    expect(logged.mock.calls).toEqual([
      ["Error saving session athletes:", expect.any(URIError)],
      ["Error saving meet athletes:", expect.any(URIError)],
    ]);
    logged.mockRestore();
  });

  it("saves a session fetched after a clear that is still under way", async () => {
    await saveMeetAthletes("Cleared Meet", [lifter("Ann", "Red")] as never);
    const clearing = clearMeetData("Cleared Meet");
    const saving = saveSessionAthletes("Cleared Meet", 12, "Red", [lifter("Bea", "Red")] as never, captureClearEpoch());
    await Promise.all([clearing, saving]);
    await expect(getSessionAthletesFromMeetCache("Cleared Meet", 12, "Red")).resolves.toMatchObject([{ name: "Bea" }]);
  });

  it("saves one session's athletes in the meet's turn, so a clear under way cannot be undone", async () => {
    const before = getMeetWriteGeneration("Merge Meet");
    const saving = saveSessionAthletes("Merge Meet", 12, "Red", [lifter("Ann", "Red")] as never, captureClearEpoch());

    expect(getMeetWriteGeneration("Merge Meet")).not.toBe(before);
    await saving;
  });
});
