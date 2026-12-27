import { Linking } from "react-native";

import { showToast } from "@/lib/toast";
import { flushPromises } from "@/test-support/async";
import { openWebLink, WEB_LINK_FAILED_MESSAGE } from "./openWebLink";

jest.mock("@/lib/toast", () => ({ showToast: jest.fn() }));

describe("openWebLink", () => {
  let openURL: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.mocked(showToast).mockReset();
    openURL = jest.spyOn(Linking, "openURL");
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    openURL.mockRestore();
    warn.mockRestore();
  });

  it("opens the link and says nothing when it opens", async () => {
    openURL.mockResolvedValue(true);

    openWebLink("https://meetcal.app/privacy");
    await flushPromises();

    expect(openURL).toHaveBeenCalledWith("https://meetcal.app/privacy");
    expect(showToast).not.toHaveBeenCalled();
  });

  it("tells the user when the link cannot be opened", async () => {
    const refusal = new Error("no app can open this URL");
    openURL.mockRejectedValue(refusal);

    openWebLink("https://meetcal.app/terms");
    await flushPromises();

    expect(warn).toHaveBeenCalledWith("Could not open the link https://meetcal.app/terms", refusal);
    expect(showToast).toHaveBeenCalledWith({ type: "error", message: WEB_LINK_FAILED_MESSAGE });
  });
});
