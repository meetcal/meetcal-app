import { existsSync } from "node:fs";
import { join } from "node:path";

const appConfig = require("../app.config.js").default({ config: {} });

function optionsOf(pluginName: string): Record<string, unknown> {
  const entry = appConfig.plugins.find(
    (plugin: unknown) => Array.isArray(plugin) && plugin[0] === pluginName,
  );
  return entry[1];
}

describe("Android notification icon", () => {
  it("is MeetCal's own for the app's reminders and for pushes", () => {
    const reminderIcon = optionsOf("expo-notifications")["icon"];
    expect(reminderIcon).toBe("./assets/images/ic_stat_meetcal_android.png");
    expect(existsSync(join(__dirname, "..", String(reminderIcon)))).toBe(true);
    expect(optionsOf("onesignal-expo-plugin")["smallIcons"]).toEqual([reminderIcon]);
  });
});
