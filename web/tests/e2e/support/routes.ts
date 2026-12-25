export const publicRoutes = [
  ["/", "Your Competition Schedule, Simplified"],
  ["/features", "Everything You Need Before the Bar Is Loaded"],
  ["/privacy", "Privacy Policy"],
  ["/terms", "Terms of Use"],
  ["/subscription", "Continue in the MeetCal App"],
  ["/wrapped", "Athlete Wrapped"],
  ["/schedule-builder", "Schedule Builder"],
] as const;

export const protectedDataRoutes = [
  "/comp-data",
  "/qualifying-totals",
  "/standards",
  "/results",
  "/rankings",
  "/national-rankings",
  "/records",
  "/wso-records",
  "/adaptive-records",
  "/meet-center",
  "/club-dashboard",
  "/wso-dashboard",
  "/wso-elite",
] as const;

export const signedInRoutes = [["/link", "Sign In to Continue"]] as const;
