import React from "react";
import { Alert, AppState } from "react-native";
import { act, create } from "react-test-renderer";
import {
  resetOTADismissalForTests,
  shouldPromptForUpdate,
  useOTAUpdates,
} from "@/hooks/useOTAUpdates";
import { itemAt } from "@/test-support/checked-access";
import { deferred, flushEffects } from "@/test-support/async";
import { mockIsNetworkAvailable } from "@/test-support/mocked-network";

const mockCheckForUpdate = jest.fn();
const mockReload = jest.fn(async () => {});
const mockFetchUpdate = jest.fn(async () => ({ isNew: true }));
let mockIsUpdatePending = false;
let mockDownloadedUpdateId: string | null = null;
jest.mock("expo-updates", () => ({
  isEnabled: true,
  checkForUpdateAsync: () => mockCheckForUpdate(),
  fetchUpdateAsync: () => mockFetchUpdate(),
  reloadAsync: () => mockReload(),
  useUpdates: () => ({
    isUpdatePending: mockIsUpdatePending,
    downloadedUpdate: mockDownloadedUpdateId ? { updateId: mockDownloadedUpdateId } : undefined,
  }),
}));

jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));

type AppStateListener = (state: string) => void;
let appStateListener: AppStateListener | null = null;

function available(id: string) {
  return { isAvailable: true, manifest: { id }, isRollBackToEmbedded: false };
}

let rerender: () => Promise<void> = async () => {};
let unmount: () => void = () => {};

async function mount() {
  const ref = { current: null as unknown as ReturnType<typeof useOTAUpdates> };
  function Harness({ tick }: { tick: number }) {
    void tick;
    ref.current = useOTAUpdates();
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<Harness tick={0} />);
  });
  await flushEffects();
  unmount = () => {
    act(() => renderer.unmount());
  };
  let tick = 0;
  rerender = async () => {
    tick += 1;
    await act(async () => {
      renderer.update(<Harness tick={tick} />);
    });
    await flushEffects();
  };
  return ref;
}

async function finishBackgroundDownload(id: string): Promise<void> {
  mockIsUpdatePending = true;
  mockDownloadedUpdateId = id;
  await rerender();
}

async function foreground(): Promise<void> {
  await act(async () => {
    appStateListener?.("active");
  });
  await flushEffects();
}

type Ota = Awaited<ReturnType<typeof mount>>;

async function downloadUpdate(ota: Ota): Promise<void> {
  act(() => ota.current.downloadAndRestart());
  await flushEffects();
}

async function pressInAlert(alertSpy: jest.SpyInstance, label: string): Promise<void> {
  const buttons = itemAt(alertSpy.mock.calls, 0)[2] as { text: string; onPress: () => void }[];
  act(() => buttons.find((button) => button.text === label)!.onPress());
  await flushEffects();
}

describe("useOTAUpdates", () => {
  const realDev = (global as { __DEV__?: boolean }).__DEV__;

  beforeEach(() => {
    (global as { __DEV__?: boolean }).__DEV__ = false;
    jest.clearAllMocks();
    resetOTADismissalForTests();
    mockIsUpdatePending = false;
    mockDownloadedUpdateId = null;
    appStateListener = null;
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(AppState, "addEventListener").mockImplementation(((
      _type: string,
      listener: AppStateListener,
    ) => {
      appStateListener = listener;
      return { remove: () => {} };
    }) as never);
    let now = 0;
    jest.spyOn(Date, "now").mockImplementation(() => {
      now += 10 * 60 * 1000;
      return now;
    });
  });

  afterEach(() => {
    (global as { __DEV__?: boolean }).__DEV__ = realDev;
    jest.restoreAllMocks();
  });

  it("does not raise the prompt again for an update the user put off", async () => {
    mockCheckForUpdate.mockResolvedValue(available("update-1"));
    const ota = await mount();
    expect(ota.current.isUpdateAvailable).toBe(true);

    act(() => ota.current.dismissUpdate());
    expect(ota.current.isUpdateAvailable).toBe(false);

    await foreground();
    expect(mockCheckForUpdate).toHaveBeenCalledTimes(2);
    expect(ota.current.isUpdateAvailable).toBe(false);

    mockCheckForUpdate.mockResolvedValue(available("update-2"));
    await foreground();
    expect(ota.current.isUpdateAvailable).toBe(true);
  });

  it("takes the modal down on Later in the restart alert", async () => {
    mockCheckForUpdate.mockResolvedValue(available("update-1"));
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const ota = await mount();

    await downloadUpdate(ota);
    await pressInAlert(alertSpy, "Later");

    expect(ota.current.isUpdateAvailable).toBe(false);
    expect(ota.current.isDownloading).toBe(false);

    await foreground();
    expect(ota.current.isUpdateAvailable).toBe(false);
  });

  it("explains a failed download in plain words, never the error's own text", async () => {
    mockCheckForUpdate.mockResolvedValue(available("update-1"));
    mockFetchUpdate.mockRejectedValueOnce(new Error("ERR_UPDATES_FETCH: NSURLErrorDomain -1001"));
    jest.spyOn(console, "error").mockImplementation(() => {});
    const ota = await mount();

    await downloadUpdate(ota);

    expect(ota.current.error).toBe("Couldn't download the update. Check your connection and try again.");

    mockCheckForUpdate.mockRejectedValueOnce(new Error("ERR_UPDATES_CHECK"));
    await foreground();
    expect(ota.current.error).toBeNull();
  });

  it("restarts on Restart Now, and says so when the restart fails", async () => {
    mockCheckForUpdate.mockResolvedValue(available("update-1"));
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
    const refusal = new Error("ERR_UPDATES_RELOAD");
    mockReload.mockRejectedValueOnce(refusal);
    const ota = await mount();

    await downloadUpdate(ota);
    await pressInAlert(alertSpy, "Restart Now");
    expect(mockReload).toHaveBeenCalledTimes(1);
    expect(ota.current).toMatchObject({ isDownloading: false, error: "Failed to restart app" });
    expect(errorLog).toHaveBeenCalledWith("[OTA] Error restarting app:", refusal);
  });

  it("asks again on the next return to the app after a check that failed", async () => {
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
    const refusal = new Error("ERR_UPDATES_CHECK");
    mockCheckForUpdate.mockRejectedValueOnce(refusal).mockResolvedValue(available("update-1"));
    const ota = await mount();
    expect(ota.current).toMatchObject({ isUpdateAvailable: false, error: null });
    expect(errorLog).toHaveBeenCalledWith("[OTA] Error checking for updates:", refusal);

    await foreground();
    expect(ota.current.isUpdateAvailable).toBe(true);
  });

  it("reports a check that answers nothing at all", async () => {
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
    mockCheckForUpdate.mockResolvedValueOnce(undefined);
    await mount();
    expect(errorLog).toHaveBeenCalledWith("[OTA] Error checking for updates:", expect.any(TypeError));
  });

  it("ends the download when the restart question cannot be shown", async () => {
    mockCheckForUpdate.mockResolvedValue(available("update-1"));
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(Alert, "alert").mockImplementation(() => {
      throw new Error("no window");
    });
    const ota = await mount();
    await downloadUpdate(ota);
    expect(ota.current.isDownloading).toBe(false);
    expect(ota.current.error).toMatch(/^Couldn't download the update/);
  });

  it("does not ask for an update while offline", async () => {
    mockIsNetworkAvailable.mockResolvedValueOnce(false);
    await mount();
    expect(mockCheckForUpdate).not.toHaveBeenCalled();
  });

  it("stops a check that was still waiting when it unmounts", async () => {
    const network = deferred<boolean>();
    mockIsNetworkAvailable.mockReturnValueOnce(network.promise);
    await mount();
    unmount();
    network.resolve(true);
    await flushEffects();
    expect(mockCheckForUpdate).not.toHaveBeenCalled();
  });

  it("does not prompt for an update already downloaded in the background", async () => {
    mockIsUpdatePending = true;
    mockCheckForUpdate.mockResolvedValue(available("update-1"));
    const ota = await mount();
    expect(mockCheckForUpdate).toHaveBeenCalledTimes(1);
    expect(ota.current.isUpdateAvailable).toBe(false);
  });

  it("takes the prompt down when the background download finishes while it is up", async () => {
    mockCheckForUpdate.mockResolvedValue(available("update-1"));
    const ota = await mount();
    expect(ota.current.isUpdateAvailable).toBe(true);

    await finishBackgroundDownload("update-1");
    expect(ota.current.isUpdateAvailable).toBe(false);

    await foreground();
    expect(ota.current.isUpdateAvailable).toBe(false);
  });

  it("keeps the prompt for a different update than the one downloaded", async () => {
    mockCheckForUpdate.mockResolvedValue(available("update-2"));
    const ota = await mount();
    await finishBackgroundDownload("update-1");
    expect(ota.current.isUpdateAvailable).toBe(true);

    await foreground();
    expect(ota.current.isUpdateAvailable).toBe(true);
  });

  it("leaves the modal to the restart alert when the user's own download finishes", async () => {
    mockCheckForUpdate.mockResolvedValue(available("update-1"));
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const ota = await mount();

    await downloadUpdate(ota);
    await finishBackgroundDownload("update-1");
    expect(ota.current.isDownloading).toBe(true);
    expect(ota.current.isUpdateAvailable).toBe(true);

    await pressInAlert(alertSpy, "Later");
    expect(ota.current.isUpdateAvailable).toBe(false);
  });
});

describe("shouldPromptForUpdate", () => {
  const base = { isAvailable: true, updateId: "a", isUpdatePending: false, dismissed: null };

  it("does not prompt when nothing is available", () => {
    expect(shouldPromptForUpdate({ ...base, isAvailable: false })).toBe(false);
  });

  it("respects a dismissal of an unidentified update", () => {
    expect(shouldPromptForUpdate({ ...base, dismissed: { id: null } })).toBe(false);
  });
});
