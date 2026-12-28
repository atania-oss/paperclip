import { describe, expect, it } from "vitest";
import type { AdapterUsageCheckpoint } from "@paperclipai/adapter-utils";
import { priceCopilotReceipt } from "./copilot-pricing.js";
import { nativeInputIncludesCacheReads, normalizeNativeUsage } from "./native-runtime/native-usage-accounting.js";

const copilot = { kind: "acpx" as const, agent: "copilot", model: "claude-opus-5.5" } as never;
// One observed Copilot call: GitHub reported totalNanoAiu=43449280000 (43.4492800 AI credits).
const runDelta = { inputTokens: 152056, cacheReadTokens: 68009, cacheWriteTokens: 84043, outputTokens: 33 };
const receipt = (usage: AdapterUsageCheckpoint["usage"]): AdapterUsageCheckpoint => ({ complete: true, usageBasis: "per_run",
  provider: "github", biller: "github", billingType: "metered_api", model: "claude-opus-5.5", costUsd: null, costStatus: "unpriced", usage });

describe("Copilot usage accounting", () => {
  it("treats Copilot prompt totals as including cache reads and writes", () => {
    expect(nativeInputIncludesCacheReads(copilot)).toBe(true);
    expect(nativeInputIncludesCacheReads({ kind: "acpx", agent: "claude", model: "claude-sonnet-5" } as never)).toBe(false);
    expect(normalizeNativeUsage({ runDelta }, { inputIncludesCacheReads: nativeInputIncludesCacheReads(copilot) }))
      .toEqual({ inputTokens: 84047, cachedInputTokens: 68009, cacheWriteTokens: 84043, outputTokens: 33 });
  });

  it("matches GitHub's reported AI credits for a normalized call", () => {
    const usage = normalizeNativeUsage({ runDelta }, { inputIncludesCacheReads: true })!;
    const priced = priceCopilotReceipt(receipt(usage));
    expect(priced.costUsdExact).toBe("0.434492800");
    expect(priced.costStatus).toBe("estimated");
    expect(priced.pricingProvenance).toMatchObject({ source: "rate_card", version: "github-copilot-2026-12-09", contextTier: "short" });
  });

  it("bills cache writes at the input rate for models without a cache-write price", () => {
    const priced = priceCopilotReceipt({ ...receipt({ inputTokens: 1_000_000, cacheWriteTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 }), model: "gemini-4-neon" });
    expect(priced.costUsdExact).toBe("3.000000000");
  });

  it("uses the long-context tier only when the receipt names it", () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0 };
    expect(priceCopilotReceipt({ ...receipt(usage), model: "gpt-6.1-sol" }).costUsdExact).toBe("2.000000000");
    expect(priceCopilotReceipt({ ...receipt(usage), model: "gpt-6.1-sol", pricingContext: { contextTier: "long" } }).costUsdExact).toBe("4.000000000");
  });

  it.each([
    { complete: false }, { provider: "anthropic" }, { biller: "anthropic" }, { billingType: "subscription_included" },
    { model: "unlisted-model" }, { model: "__proto__" }, { usageBasis: "session_cumulative" }, { costUsd: 0.1 }, { usage: undefined },
  ] as Partial<AdapterUsageCheckpoint>[])("preserves incompatible or already priced receipts: %j", override => {
    const original = { ...receipt({ inputTokens: 10, outputTokens: 1 }), ...override };
    expect(priceCopilotReceipt(original)).toBe(original);
  });
});
