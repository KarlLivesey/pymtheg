// SPDX-License-Identifier: MIT
import { readdirSync } from "node:fs";

export function unitFiles(): string[] {
  return readdirSync("test")
    .filter((name) => /\.test\.(mjs|ts)$/.test(name))
    .map((name) => `test/${name}`)
    .sort();
}

export function isBrowserJourney(file: string): boolean {
  return /^test\/[^/]+\.browser\.(mjs|ts)$/.test(file) && !file.includes("..");
}

export function browserJourneys(): string[] {
  return readdirSync("test")
    .map((name) => `test/${name}`)
    .filter(isBrowserJourney)
    .sort();
}
