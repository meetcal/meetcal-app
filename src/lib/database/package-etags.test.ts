import AsyncStorage from "@react-native-async-storage/async-storage";
import type { MeetName } from "@/data/types/meet";
import { allPackageEtagsCleared, PACKAGE_ETAG_STORAGE_KEY } from "@/lib/database/package-etags";
import { promised } from "@/test-support/promising";
import { clearStorage, failNextWriteOf, isStored, whileFirstReads } from "@/test-support/stored";
import { clearPackageEtag, getStoredPackageEtag, savePackageEtag } from "@/test-support/promised";

const FIRST = "Meet A" as MeetName;
const SECOND = "Meet B" as MeetName;

describe("package etags changed at once", () => {
  beforeEach(clearStorage);

  it("keep both meets' tags", async () => {
    await whileFirstReads(() => savePackageEtag(FIRST, "one"), () => savePackageEtag(SECOND, "two"));
    await expect(getStoredPackageEtag(FIRST)).resolves.toBe("one");
    await expect(getStoredPackageEtag(SECOND)).resolves.toBe("two");
  });

  it("are all cleared, along with one being saved", async () => {
    await whileFirstReads(() => savePackageEtag(FIRST, "one"), () => promised(allPackageEtagsCleared));
    expect(isStored(PACKAGE_ETAG_STORAGE_KEY)).toBe(false);
  });
});

it("logs a tag it could not save and goes on, so the package is only downloaded again", async () => {
  clearStorage();
  const logged = jest.spyOn(console, "error").mockImplementation(() => {});
  failNextWriteOf(PACKAGE_ETAG_STORAGE_KEY);
  await expect(savePackageEtag(FIRST, "one")).resolves.toBeUndefined();
  await expect(getStoredPackageEtag(FIRST)).resolves.toBeNull();
  expect(logged).toHaveBeenCalledWith("Error saving package etags:", expect.objectContaining({ message: "SQLITE_FULL" }));
  jest.restoreAllMocks();
});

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

  it("read as no tag, so the package is downloaded", async () => {
    await expect(getStoredPackageEtag(FIRST)).resolves.toBeNull();
    await expect(getStoredPackageEtag(FIRST)).resolves.toBe("one");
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
