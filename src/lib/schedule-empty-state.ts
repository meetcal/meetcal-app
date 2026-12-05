export interface NoMeetState {
  title: string;
  message: string;
  action: "choose-meet" | "refresh";
  actionLabel: string;
}

export function noMeetState({
  isOffline,
  hasMeets,
}: {
  isOffline: boolean;
  hasMeets: boolean;
}): NoMeetState {
  if (hasMeets) {
    return {
      title: "Choose a meet",
      message: "Pick a meet to see its schedule.",
      action: "choose-meet",
      actionLabel: "Choose a Meet",
    };
  }
  if (isOffline) {
    return {
      title: "You're offline",
      message:
        "No meets are saved on this device yet. Connect to the internet, then pull down to refresh or tap Try Again.",
      action: "refresh",
      actionLabel: "Try Again",
    };
  }
  return {
    title: "No meets available",
    message:
      "There are no upcoming meets to show right now. Pull down to refresh, or check back soon.",
    action: "refresh",
    actionLabel: "Try Again",
  };
}
