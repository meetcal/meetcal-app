People keep telling me an hour is too early or too late for the session reminder, it depends how far away they're staying. My plan is to let them pick:

1. The choices are 15, 30, 60 and 90 minutes before the session starts. 60 is the default, so nothing changes for people who never touch it.
2. Keep it on the device, in AsyncStorage under @reminder_lead_minutes. Anything stored there that isn't one of the four counts as 60.
3. readReminderLeadMinutes() and setReminderLeadMinutes(minutes) go in src/lib/reminder-preference.ts. Saving tells the same subscribers the on/off switch does, so reminders that are already scheduled move right away.
4. syncSessionReminders uses it for when the reminder fires and for the text: "starts in 15 minutes.", "starts in 30 minutes.", "starts in 1 hour.", "starts in 90 minutes."
5. In Profile, a "Reminder Time" row right under Session Reminders shows the current choice. Tapping it goes to the next one (15, 30, 60, 90, back to 15). No row when reminders are off. The switch's description becomes "Get notified before your sessions".
6. Same subscription rule as reminders have now. Not synced to the account, no Convex changes.
7. Tests for 2, 3 and 4.

No PR yet, I'll look at the diff when it's done.
