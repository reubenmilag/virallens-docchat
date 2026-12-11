import { config } from "../config.js";
import { FakeProvider } from "./fake.js";
import { GeminiProvider } from "./gemini.js";
import type { LlmProvider } from "./types.js";

export function createProvider(): LlmProvider {
  return config.llmProvider === "fake"
    ? new FakeProvider()
    : new GeminiProvider(config.geminiApiKey);
}

export type { LlmProvider } from "./types.js";
