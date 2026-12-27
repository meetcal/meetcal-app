import React from "react";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import * as DocumentPicker from "expo-document-picker";
import { getItemAsync } from "expo-secure-store";
import SubmitMeetScreen from "@/app/schedule-toolbar/submit-meet";
import { SubmitMeetForm } from "@/components/submit-meet/SubmitMeetForm";
import { MeetCalApiError } from "@/lib/api/meetcal-api";
import { deferred, flushEffects } from "@/test-support/async";
import { mockIsNetworkAvailable } from "@/test-support/mocked-network";
import { renderTree } from "@/test-support/render";

jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn() }));
const mockGetToken = jest.fn();
const coachToken = "header.eyJzdWIiOiJjb2FjaCJ9.sig";
const lifterToken = "header.eyJzdWIiOiJsaWZ0ZXIifQ.sig";
let mockAccount: string | null = "lifter";
let mockLoaded = true;
jest.mock("expo-router", () => ({ Stack: { Screen: () => null }, useRouter: () => ({}) }));
jest.mock("@/lib/networkUtils", () => jest.requireActual("@/test-support/mocked-network"));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => JSON.stringify({ userId: "lifter", isSignedIn: true, timestamp: Date.now() })),
}));
jest.mock("@clerk/expo", () => ({
  useAuth: () => ({ getToken: mockGetToken }),
  useUser: () => ({
    isLoaded: mockLoaded,
    user: mockAccount ? { id: mockAccount, primaryEmailAddress: { emailAddress: "lifter@example.com" } } : null,
  }),
}));
const mockSend = jest.fn(async (..._asked: unknown[]): Promise<void> => undefined);
jest.mock("@/lib/meet-submission", () => ({
  ...jest.requireActual("@/lib/meet-submission"),
  meetSubmissionSent: (...asked: unknown[]) => jest.requireActual<typeof import("@/lib/effects")>("@/lib/effects").attempting(() => mockSend(...asked)),
}));

const pickMock = DocumentPicker.getDocumentAsync as jest.Mock;

beforeEach(() => {
  mockAccount = "lifter";
  mockLoaded = true;
  mockIsNetworkAvailable.mockResolvedValue(false);
  pickMock.mockReset();
  mockSend.mockReset().mockResolvedValue(undefined);
  mockGetToken.mockReset().mockResolvedValue("clerk-token");
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const input = (tree: ReactTestRenderer, testID: string): ReactTestInstance =>
  tree.root.find((node) => node.props.testID === testID && typeof node.props.onChangeText === "function");
const pressable = (tree: ReactTestRenderer, testID: string): ReactTestInstance =>
  tree.root.find((node) => node.props.testID === testID && typeof node.props.onPress === "function");
const text = (tree: ReactTestRenderer) =>
  tree.root
    .findAll((node) => typeof node.props.children === "string")
    .map((node) => node.props.children as string)
    .join("\n");

async function render(onDone = jest.fn(), canSend = () => true) {
  const tree = renderTree(<SubmitMeetForm onDone={onDone} canSend={canSend} bottomInset={0} />);
  await flushEffects();
  return tree;
}

async function fill(tree: ReactTestRenderer, fields: { name?: string; start?: string; end?: string }) {
  await act(async () => {
    if (fields.name !== undefined) input(tree, "submit-meet-name").props.onChangeText(fields.name);
    if (fields.start !== undefined) input(tree, "submit-meet-start-date").props.onChangeText(fields.start);
    if (fields.end !== undefined) input(tree, "submit-meet-end-date").props.onChangeText(fields.end);
  });
}

async function addFile(tree: ReactTestRenderer, name = "schedule.pdf") {
  pickMock.mockResolvedValueOnce({
    canceled: false,
    assets: [{ uri: `file:///cache/${name}`, name, mimeType: "application/pdf", size: 2048 }],
  });
  await act(async () => {
    await pressable(tree, "submit-meet-add-files").props.onPress();
  });
}

async function press(tree: ReactTestRenderer, testID: string) {
  await act(async () => {
    await pressable(tree, testID).props.onPress();
  });
}

describe("SubmitMeetForm", () => {
  it.each(["lifter", "coach"])("hides a live draft until the keychain resolves to %s", async (owner) => {
    const tree = renderTree(<SubmitMeetScreen />);
    await flushEffects();
    await fill(tree, { name: "Winter Classic" });
    await addFile(tree);
    const hint = deferred<string>();
    jest.mocked(getItemAsync).mockReturnValueOnce(hint.promise);
    mockAccount = null;
    mockLoaded = false;
    await act(async () => tree.update(<SubmitMeetScreen />));
    expect(tree.root.findAllByProps({ testID: "submit-meet-form" })).toHaveLength(0);
    expect(text(tree)).not.toContain("schedule.pdf");
    await act(async () => hint.resolve(JSON.stringify({ userId: owner, isSignedIn: true, timestamp: Date.now() })));
    const same = owner === "lifter";
    expect(input(tree, "submit-meet-name").props.value).toBe(same ? "Winter Classic" : "");
    expect(text(tree).includes("schedule.pdf")).toBe(same);
  });

  it("keeps a cached draft when connectivity is lost while Clerk finishes loading", async () => {
    mockLoaded = false;
    mockAccount = null;
    mockIsNetworkAvailable.mockResolvedValue(true);
    const tree = renderTree(<SubmitMeetScreen />);
    await flushEffects();
    await fill(tree, { name: "Winter Classic" });
    await addFile(tree);
    mockIsNetworkAvailable.mockResolvedValue(false);
    mockLoaded = true;
    await act(async () => tree.update(<SubmitMeetScreen />));
    expect(input(tree, "submit-meet-name").props.value).toBe("Winter Classic");
    expect(text(tree)).toContain("schedule.pdf");
  });

  it.each(["switch", "close", "different token"])("does not start an upload after a %s during token lookup", async (change) => {
    const token = deferred<string>();
    mockGetToken.mockReturnValue(token.promise);
    const tree = renderTree(<SubmitMeetScreen />);
    await flushEffects();
    await fill(tree, { name: "Winter Classic", start: "01052027" });
    await addFile(tree);
    await act(async () => pressable(tree, "submit-meet-send").props.onPress());
    expect(mockGetToken).toHaveBeenCalledTimes(1);
    if (change === "switch") {
      mockAccount = "coach";
      await act(async () => tree.update(<SubmitMeetScreen />));
    }
    if (change === "close") await act(async () => tree.unmount());
    await act(async () => {
      token.resolve(change === "different token" ? coachToken : lifterToken);
    });
    await flushEffects();
    expect(mockSend).not.toHaveBeenCalled();
    if (change === "different token") {
      expect(text(tree)).toContain("Sign in again");
      mockGetToken.mockResolvedValue(lifterToken);
      await press(tree, "submit-meet-send");
      expect(mockSend).toHaveBeenCalledTimes(1);
    }
  });

  it("retains the offline draft for the returning account and clears it for a different one", async () => {
    mockAccount = null;
    const tree = renderTree(<SubmitMeetScreen />);
    await flushEffects();
    await fill(tree, { name: "Winter Classic", start: "01052027" });
    await addFile(tree);
    mockAccount = "lifter";
    await act(async () => tree.update(<SubmitMeetScreen />));
    expect(input(tree, "submit-meet-name").props.value).toBe("Winter Classic");
    expect(text(tree)).toContain("schedule.pdf");
    mockAccount = "coach";
    await act(async () => tree.update(<SubmitMeetScreen />));
    expect(input(tree, "submit-meet-name").props.value).toBe("");
    expect(text(tree)).not.toContain("schedule.pdf");
    expect(mockGetToken).not.toHaveBeenCalled();
  });

  it("keeps the draft and selected file while the account is being checked, then allows a retry", async () => {
    const canSend = jest.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const tree = await render(jest.fn(), canSend);
    await fill(tree, { name: "Winter Classic", start: "01052027" });
    await addFile(tree);
    await press(tree, "submit-meet-send");
    expect(mockGetToken).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
    expect(input(tree, "submit-meet-name").props.value).toBe("Winter Classic");
    expect(text(tree)).toContain("schedule.pdf");
    await press(tree, "submit-meet-send");
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it("formats the dates as typed and says what to fix before sending anything", async () => {
    const tree = await render();
    await fill(tree, { name: "Example Open", start: "03062027" });
    expect(input(tree, "submit-meet-start-date").props.value).toBe("03/06/2027");
    await press(tree, "submit-meet-send");
    expect(text(tree)).toContain("Add at least one file.");
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("sends the checked meet with the user's email, then thanks them", async () => {
    const onDone = jest.fn();
    const tree = await render(onDone);
    await fill(tree, { name: " Example Open ", start: "03062027", end: "03072027" });
    await addFile(tree, "schedule.pdf");
    await addFile(tree, "start-list.xlsx");
    expect(text(tree)).toContain("start-list.xlsx");
    mockSend.mockResolvedValue(undefined);
    await press(tree, "submit-meet-send");
    expect(mockSend).toHaveBeenCalledWith(
      "clerk-token",
      {
        meetName: "Example Open",
        startDate: "2027-03-06",
        endDate: "2027-03-07",
        files: [
          expect.objectContaining({ name: "schedule.pdf", uri: "file:///cache/schedule.pdf" }),
          expect.objectContaining({ name: "start-list.xlsx" }),
        ],
      },
      "lifter@example.com",
      { unsentUploads: new Map(), lastSent: null },
      expect.any(Function),
      expect.objectContaining({ canSend: expect.any(Function) }),
    );
    expect(text(tree)).toContain("Thanks!");
    await press(tree, "submit-meet-done");
    expect(onDone).toHaveBeenCalled();
  });

  it("scrolls clear of the number pad, which has no key to close it (#932)", async () => {
    const tree = await render();
    const form = tree.root.find((node) => node.props.testID === "submit-meet-form" && node.props.contentContainerStyle !== undefined);
    expect(form.props).toMatchObject({ automaticallyAdjustKeyboardInsets: true, keyboardDismissMode: "on-drag" });
  });

  it("keeps the form filled and shows why when sending fails", async () => {
    const tree = await render();
    await fill(tree, { name: "Example Open", start: "03062027" });
    await addFile(tree);
    mockSend.mockRejectedValue(new MeetCalApiError("failed", 429, JSON.stringify({ status: 429, error: "at most 5 meet submissions a day" })));
    await press(tree, "submit-meet-send");
    expect(text(tree)).toContain("At most 5 meet submissions a day. Try again tomorrow.");
    expect(input(tree, "submit-meet-name").props.value).toBe("Example Open");
    expect(text(tree)).toContain("schedule.pdf");
  });

  it("hands a second try what the first one learned", async () => {
    const tree = await render();
    await fill(tree, { name: "Example Open", start: "03062027" });
    await addFile(tree);
    mockSend.mockRejectedValueOnce(new Error("the answer was lost")).mockResolvedValueOnce(undefined);
    await press(tree, "submit-meet-send");
    await fill(tree, { start: "03072027" });
    await press(tree, "submit-meet-send");
    expect(text(tree)).toContain("Thanks!");
    const [firstTries, secondTries] = mockSend.mock.calls.map(([, , , tries]) => tries);
    expect(firstTries).toBeDefined();
    expect(secondTries).toBe(firstTries);
  });

  it("asks the user to sign in again when Clerk has no token, without sending", async () => {
    mockGetToken.mockResolvedValue(null);
    const tree = await render();
    await fill(tree, { name: "Example Open", start: "03062027" });
    await addFile(tree);
    await press(tree, "submit-meet-send");
    expect(text(tree)).toContain("Sign in again to send this meet.");
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("shows which file is uploading, and stops before the next request once the screen closes", async () => {
    const upload = deferred();
    mockSend.mockReturnValueOnce(upload.promise);
    const tree = await render();
    await fill(tree, { name: "Example Open", start: "03062027" });
    await addFile(tree);
    await press(tree, "submit-meet-send");
    await flushEffects();
    const [onProgress, requests] = (mockSend.mock.lastCall ?? []).slice(4) as [(file: number, total: number) => void, { canSend: () => boolean }];
    await act(async () => onProgress(2, 3));
    expect(tree.root.findAll((node) => node.props.title === "Uploading 2 of 3…").length).toBeGreaterThan(0);
    expect(requests.canSend()).toBe(true);
    await act(async () => tree.unmount());
    expect(requests.canSend()).toBe(false);
    upload.resolve();
    await flushEffects();
  });

  it.each([
    ["cannot be opened", () => Promise.reject(new Error("no provider"))],
    ["hit a bug", async () => ({ canceled: false })],
  ])("says when the files %s, and keeps the ones already added", async (_why, picked) => {
    const tree = await render();
    await addFile(tree);
    pickMock.mockImplementationOnce(picked);
    await press(tree, "submit-meet-add-files");
    await flushEffects();
    expect(text(tree)).toContain("Couldn't open your files. Try again.");
    expect(console.warn).toHaveBeenCalledWith("Failed to pick meet files:", expect.any(Error));
    expect(text(tree)).toContain("schedule.pdf");
  });

  it("shows a failure and can send again after a bug in the account check", async () => {
    const bug = new Error("bug");
    let checks = 0;
    const tree = await render(jest.fn(), () => {
      checks += 1;
      if (checks === 2) throw bug;
      return true;
    });
    await fill(tree, { name: "Example Open", start: "03062027" });
    await addFile(tree);
    await press(tree, "submit-meet-send");
    await flushEffects();
    expect(console.warn).toHaveBeenCalledWith("Failed to send meet submission:", bug);
    expect(text(tree)).toContain("Couldn't send the meet. Check your connection and try again.");
    await press(tree, "submit-meet-send");
    await flushEffects();
    expect(text(tree)).toContain("Thanks!");
  });
});
