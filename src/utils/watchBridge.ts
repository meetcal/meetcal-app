import * as Effect from "effect/Effect";
import { NativeEventEmitter, NativeModules, Platform } from "react-native";

import { attempting } from "@/lib/effects";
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

export const receivedWatchChanges = Effect.suspend(() =>
  hasWatchBridge() ? attempting<unknown>(() => watchModule().receivedChanges()) : Effect.succeed(null),
);

export function subscribeToWatchChanges(listener: () => void): () => void {
  if (!hasWatchBridge()) return () => {};
  const subscription = new NativeEventEmitter(watchModule()).addListener(WATCH_CHANGES_EVENT, listener);
  return () => subscription.remove();
}
