import fs from "fs";
import path from "path";

import { itemAt } from "@/test-support/checked-access";

const INTENTS = path.join(__dirname, "..", "..", "plugins", "ios-app-intents");

export function readIntentSource(file: string): string {
  return fs.readFileSync(path.join(INTENTS, file), "utf8");
}

export function intentSourceFiles(): string[] {
  return fs.readdirSync(INTENTS).filter((file) => file.endsWith(".swift"));
}

export function capture(source: string, pattern: RegExp): string {
  const match = pattern.exec(source);
  if (!match) throw new Error(`${pattern} not found`);
  return itemAt(match, 1);
}
