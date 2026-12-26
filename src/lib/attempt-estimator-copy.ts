import { SUBSCRIPTION_UNCHECKED_MESSAGE, SUBSCRIPTION_UNCHECKED_TITLE } from "@/lib/subscription-unchecked";

export type EstimatesLoadIssue = "offline" | "unchecked" | "failed" | null;

export type NoEstimatesCopy = { title: string; message: string };

export function noEstimatesCopy(loadIssue: EstimatesLoadIssue): NoEstimatesCopy {
  if (loadIssue === "offline") {
    return {
      title: "You're Offline",
      message: "This session isn't downloaded. Connect to the internet and try again.",
    };
  }
  if (loadIssue === "unchecked") return { title: SUBSCRIPTION_UNCHECKED_TITLE, message: SUBSCRIPTION_UNCHECKED_MESSAGE };
  if (loadIssue === "failed") {
    return {
      title: "Couldn't Load Estimates",
      message: "Check your connection and try again.",
    };
  }
  return {
    title: "No Athletes in This Session",
    message: "The start list has no athletes for this session and platform yet.",
  };
}

export function staleEstimatesNote(loadIssue: Exclude<EstimatesLoadIssue, null>): string {
  return loadIssue === "offline"
    ? "Offline. Showing downloaded data."
    : "Couldn't refresh. Showing downloaded data.";
}
