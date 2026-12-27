import * as Effect from "effect/Effect";
import { Linking } from "react-native";

import { attempting } from "@/lib/effects";
import { failureToasted } from "@/lib/failure-toast";

export const WEB_LINK_FAILED_MESSAGE = "Couldn't open that link. Please try again.";

export const webLinkOpened = (url: string) =>
  attempting(() => Linking.openURL(url)).pipe(
    Effect.catch(failureToasted(`Could not open the link ${url}`, WEB_LINK_FAILED_MESSAGE, "warn")),
  );

export function openWebLink(url: string): void {
  Effect.runFork(webLinkOpened(url));
}
