import AsyncStorage from "@react-native-async-storage/async-storage";

import { getExplicitlyDownloadedMeetIds, markMeetExplicitlyDownloaded } from "@/lib/database/meet-downloads-registry";
import { initStore } from "@/lib/database/offline-store-index";
import { clearStorage, storeItem } from "@/test-support/stored";

let mockTrustedNow: () => Date | null = () => new Date();

jest.mock("@/lib/api/server-clock", () => ({
  getTrustedNow: () => mockTrustedNow(),
}));

describe("explicit meet downloads", () => {
  beforeEach(async () => {
    clearStorage();
    await initStore();
  });

  it("returns an empty set when nothing has been downloaded", async () => {
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set());
  });

  it("reports every downloaded meet from a single read", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as any, true);
    await markMeetExplicitlyDownloaded("Meet B" as any, true);
    await markMeetExplicitlyDownloaded("Meet B" as any, false);

    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(
      new Set(["Meet A"]),
    );
  });

  it("keeps the earlier downloads when the stored list cannot be read for a moment", async () => {
    await markMeetExplicitlyDownloaded("Meet A" as any, true);
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));

    await expect(markMeetExplicitlyDownloaded("Meet B" as any, true)).rejects.toThrow("disk");
    await markMeetExplicitlyDownloaded("Meet C" as any, true);

    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set(["Meet A", "Meet C"]));
  });

  it("treats a damaged list as empty so downloads can be recorded again", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    storeItem("meetcal_explicit_meet_downloads", "{oops");
    await markMeetExplicitlyDownloaded("Meet A" as any, true);
    await expect(getExplicitlyDownloadedMeetIds()).resolves.toEqual(new Set(["Meet A"]));
    error.mockRestore();
  });
});
