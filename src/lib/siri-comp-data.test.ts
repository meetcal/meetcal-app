import fs from "fs";
import path from "path";

import { itemAt } from "@/test-support/checked-access";

const INTENTS = path.join(__dirname, "..", "..", "plugins", "ios-app-intents");
const read = (file: string) => fs.readFileSync(path.join(INTENTS, file), "utf8");

const DATA_SETS = /^enum CompDataDestination\b[\s\S]*?^\}/m.exec(read("Entities.swift"))?.[0] ?? "";
const CASES = Array.from(DATA_SETS.matchAll(/^ {4}case (\w+)$/gm), (match) => itemAt(match, 1));

const SHORTCUT_INTENTS: Readonly<Record<string, string>> = {
  qualifyingTotals: "GetQualifyingTotalsIntent",
  standards: "GetStandardsIntent",
  rankings: "GetRankingsIntent",
  records: "GetRecordsIntent",
};

function iconOf(dataSet: string): string | undefined {
  const icons = /var systemImage: String \{([\s\S]*?)\n {4}\}/.exec(DATA_SETS)?.[1] ?? "";
  return new RegExp(`case \\.${dataSet}: return "([^"]+)"`).exec(icons)?.[1];
}

function shortcutIconOf(intent: string): string | undefined {
  const shortcut = read("AppShortcuts.swift").split("AppShortcut(").find((text) => text.includes(`intent: ${intent}()`));
  return /systemImageName: "([^"]+)"/.exec(shortcut ?? "")?.[1];
}

describe("Siri's competition data sets", () => {
  it("keep the raw values saved Shortcuts store", () => {
    expect(CASES).toEqual(["qualifyingTotals", "standards", "rankings", "records"]);
    expect(DATA_SETS).toContain("enum CompDataDestination: String, AppEnum");
  });

  it.each(CASES)("name %s, which its title reads", (dataSet) => {
    expect(DATA_SETS).toMatch(new RegExp(`^ {8}\\.${dataSet}: "[^"]+",$`, "m"));
  });

  it.each(CASES)("give the %s shortcut the icon of its answer, since Apple takes only a literal there", (dataSet) => {
    expect(iconOf(dataSet)).toBeDefined();
    expect(shortcutIconOf(SHORTCUT_INTENTS[dataSet] ?? "")).toBe(iconOf(dataSet));
  });
});
