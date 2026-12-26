export interface NoMeetState {
  title: string;
  message: string;
  action: "choose-meet" | "refresh";
  actionLabel: string;
}

export function noMeetState({ hasMeets }: { hasMeets: boolean }): NoMeetState {
  if (hasMeets) {
    return {
      title: "Choose a Meet",
      message: "Pick a meet to see its schedule.",
      action: "choose-meet",
      actionLabel: "Choose a Meet",
    };
  }
  return {
    title: "No Meets Available",
    message:
      "There are no upcoming meets to show right now. Pull down to refresh, or check back soon.",
    action: "refresh",
    actionLabel: "Try Again",
  };
}
