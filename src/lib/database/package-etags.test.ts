import AsyncStorage from "@react-native-async-storage/async-storage";
import type { MeetName } from "@/data/types/meet";
import { clearPackageEtag, getStoredPackageEtag, savePackageEtag } from "@/lib/database/package-etags";

const FIRST = "Meet A" as MeetName;
const SECOND = "Meet B" as MeetName;

describe("package etags that cannot be read", () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    jest.spyOn(console, "error").mockImplementation(() => {});
    await savePackageEtag(FIRST, "one");
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keep the other meets' tags when one is saved", async () => {
    await savePackageEtag(SECOND, "two");
    await expect(getStoredPackageEtag(FIRST)).resolves.toBe("one");
  });

  it("are all forgotten when one is cleared, so no cleared meet is answered as unchanged", async () => {
    await clearPackageEtag(FIRST);
    await expect(getStoredPackageEtag(FIRST)).resolves.toBeNull();
  });
});
