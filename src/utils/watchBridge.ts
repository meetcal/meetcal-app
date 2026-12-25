import { NativeEventEmitter, NativeModules, Platform } from "react-native";

import { WATCH_CHANGES_EVENT, type WatchSnapshot } from "@/utils/watchContract";

function watchModule() {
  return Platform.OS === "ios" ? NativeModules.WatchSync : undefined;
}

export function hasWatchBridge(): boolean {
  return typeof watchModule()?.updateSnapshot === "function";
}

export function sendWatchSnapshot(snapshot: WatchSnapshot): void {
  if (!hasWatchBridge()) return;
  try {
    watchModule().updateSnapshot(JSON.stringify(snapshot));
  } catch (error) {
    console.warn("[Watch] Could not send saved sessions to the watch", error);
  }
}

export async function readReceivedWatchChanges(): Promise<unknown> {
  if (!hasWatchBridge()) return null;
  const received: unknown = await watchModule().receivedChanges();
  return received;
}

export function subscribeToWatchChanges(listener: () => void): () => void {
  if (!hasWatchBridge()) return () => {};
  const subscription = new NativeEventEmitter(watchModule()).addListener(WATCH_CHANGES_EVENT, listener);
  return () => subscription.remove();
}
