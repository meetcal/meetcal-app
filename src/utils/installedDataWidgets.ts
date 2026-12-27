import * as Effect from "effect/Effect";
import { NativeModules, Platform } from "react-native";
import { attempting, thrownError, type AttemptFailed } from "@/lib/effects";
import { devLog } from "@/lib/logger";
import { DATA_WIDGET_KINDS } from "@/utils/widgetContract";

export type InstalledDataWidgets = "some" | "none" | "unknown";

export const installedDataWidgets = Effect.gen(function* (): Effect.fn.Return<InstalledDataWidgets, AttemptFailed> {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return "unknown";
  const listKinds = NativeModules.SavedWidget?.installedWidgetKinds;
  if (typeof listKinds !== "function") return "unknown";
  const kinds = yield* attempting<unknown>(() => listKinds());
  if (!Array.isArray(kinds)) return "unknown";
  const dataKinds: readonly string[] = DATA_WIDGET_KINDS;
  return kinds.some((kind) => typeof kind === "string" && dataKinds.includes(kind)) ? "some" : "none";
}).pipe(
  Effect.catch((failure) =>
    Effect.sync((): InstalledDataWidgets => {
      devLog("[Widget] Could not list the installed widgets", thrownError(failure));
      return "unknown";
    }),
  ),
);
