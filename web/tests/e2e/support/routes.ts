export const publicRoutes = [
  ["/", "Your Competition Schedule, Simplified"],
  ["/features", "Everything You Need Before the Bar Is Loaded"],
  ["/pricing", "Plans and Prices"],
  ["/weightlifting-rankings", "Weightlifting Rankings Explained"],
  ["/weightlifting-records", "Weightlifting Records Explained"],
  ["/weightlifting-meets", "Weightlifting Meets Explained"],
  ["/privacy", "Privacy Policy"],
  ["/terms", "Terms of Use"],
  ["/subscription", "Continue in the MeetCal App"],
  ["/wrapped", "Athlete Wrapped"],
  ["/schedule-builder", "Schedule Builder"],
] as const;

export const protectedDataRoutes = [
  ["/comp-data", "Competition Data"],
  ["/qualifying-totals", "Qualifying Totals"],
  ["/standards", "Standards"],
  ["/results", "Results"],
  ["/rankings", "International Rankings"],
  ["/national-rankings", "National Rankings"],
  ["/records", "Records"],
  ["/wso-records", "WSO Records"],
  ["/adaptive-records", "Adaptive Records"],
  ["/meet-center", "Meets"],
  ["/club-dashboard", "Club Meet Dashboard"],
  ["/wso-dashboard", "WSO Meet Dashboard"],
  ["/wso-elite", "WSO Elite"],
] as const;

export const signedInRoutes = [["/link", "MeetCal CLI"]] as const;
