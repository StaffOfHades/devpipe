import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function loadPromptFile(promptFileName: string): string {
  const promptFilePath = fileURLToPath(new URL(`../../prompts/${promptFileName}`, import.meta.url));
  try {
    return readFileSync(promptFilePath, "utf8").trim();
  } catch {
    throw new Error(`prompt file missing: ${promptFilePath}`);
  }
}
