import { centsToUsd, unitsToCents, usdToUnits } from "@paperclipai/shared";
import type { AdapterUsageCheckpoint } from "@paperclipai/adapter-utils";

// GitHub Copilot usage-based billing rates in USD per 1M tokens:
// [input, cached input, cache write, output]. A null cache write is billed as input.
// https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing (retrieved 2026-12-09)
const VERSION = "github-copilot-2026-12-09";
type Rates = readonly [string, string, string | null, string];
const RATES: Record<string, { short: Rates; long?: Rates }> = {
  "gpt-5.3-codex": { short: ["1.75", "0.175", null, "14"] },
  "gpt-5.4-nano": { short: ["0.2", "0.02", null, "1.25"] },
  "gpt-5.6-luna": { short: ["0.2", "0.02", "0.25", "1.2"], long: ["0.4", "0.04", "0.5", "1.8"] },
  "gpt-5.6-sol": { short: ["4", "0.4", "5", "20"], long: ["8", "0.8", "10", "30"] },
  "gpt-6-astra": { short: ["10", "1", "12.5", "50"], long: ["20", "2", "25", "75"] },
  "gpt-6-luna": { short: ["0.1", "0.01", "0.125", "0.5"], long: ["0.2", "0.02", "0.25", "0.75"] },
  "gpt-6-sol": { short: ["2", "0.2", "2.5", "10"], long: ["4", "0.4", "5", "15"] },
  "gpt-6.1-sol": { short: ["2", "0.1", "2.5", "10"], long: ["4", "0.2", "5", "15"] },
  "gpt-6.1-terra": { short: ["1", "0.05", "1.25", "5"], long: ["2", "0.1", "2.5", "7.5"] },
  "gpt-6.2-astra": { short: ["8", "0.4", "10", "40"], long: ["16", "0.8", "20", "60"] },
  "gpt-6.2-sol": { short: ["2", "0.1", "2.5", "10"], long: ["4", "0.2", "5", "15"] },
  "claude-haiku-4.5": { short: ["1", "0.1", "1.25", "5"] },
  "claude-haiku-5.5": { short: ["0.1", "0.01", "0.125", "0.5"], long: ["0.5", "0.05", "0.625", "2.5"] },
  "claude-sonnet-4": { short: ["3", "0.3", "3.75", "15"] },
  "claude-sonnet-4.6": { short: ["3", "0.3", "3.75", "15"] },
  "claude-opus-4.8": { short: ["5", "0.5", "6.25", "25"] },
  "claude-opus-5.5": { short: ["4", "0.2", "5", "20"] },
  "claude-sonnet-5": { short: ["2", "0.2", "2.5", "10"] },
  "claude-sonnet-5.5": { short: ["2", "0.1", "2.5", "10"] },
  "claude-fable-5": { short: ["10", "1", "12.5", "50"] },
  "claude-fable-5.1": { short: ["10", "0.25", "12.5", "50"] },
  "claude-fable-5.2": { short: ["8", "0.2", "10", "40"] },
  "gemini-3.8-flash": { short: ["0.75", "0.075", null, "3.75"] },
  "gemini-4-argon": { short: ["4", "0.2", null, "20"] },
  "gemini-4-carbon": { short: ["4", "0.2", null, "20"] },
  "gemini-4-hydrogen": { short: ["1.5", "0.075", null, "7.5"] },
  "gemini-4-neon": { short: ["3", "0.15", null, "15"] },
  "mai-code-1.1-flash": { short: ["0.2", "0.02", null, "1.2"] },
  "mai-code-2": { short: ["0.5", "0.025", null, "2.5"] },
  "mai-code-2-flash": { short: ["0.05", "0.005", null, "0.25"] },
  "grok-4.5": { short: ["2", "0.5", null, "6"], long: ["4", "1", null, "12"] },
  "grok-4.6": { short: ["2", "0.5", null, "6"], long: ["4", "1", null, "12"] },
  "grok-4.7": { short: ["2", "0.5", null, "6"], long: ["4", "1", null, "12"] },
  "kimi-k3": { short: ["3", "0.3", null, "15"] },
};

/** Estimate Copilot AI-credit spend from complete per-run token counters.
 * GitHub bills these list rates per call; run totals cannot reveal a single
 * call's context length, so the short-context tier is assumed unless the
 * receipt names the long tier. Included plan credits are not deducted. */
export function priceCopilotReceipt(receipt: AdapterUsageCheckpoint): AdapterUsageCheckpoint {
  if (!receipt.complete || !receipt.usage || receipt.usageBasis !== "per_run"
    || receipt.provider !== "github" || receipt.biller !== "github"
    || !["api", "metered_api"].includes(receipt.billingType ?? "")
    || receipt.usageByModel?.length
    || receipt.costUsd != null || receipt.costUsdExact != null || receipt.cacheAdjustedCostUsd != null) return receipt;
  const card = receipt.model && Object.hasOwn(RATES, receipt.model) ? RATES[receipt.model] : undefined;
  if (!card) return receipt;
  const longContext = receipt.pricingContext?.contextTier === "long" && card.long !== undefined;
  const rates = longContext ? card.long! : card.short;
  const usage = receipt.usage;
  const cacheWriteTokens = usage.cacheWriteTokens ?? 0;
  const counts = [usage.inputTokens - cacheWriteTokens, usage.cachedInputTokens ?? 0, cacheWriteTokens, usage.outputTokens];
  if (counts.some(count => !Number.isSafeInteger(count) || count < 0)) return receipt;
  const priced = [rates[0], rates[1], rates[2] ?? rates[0], rates[3]];
  const numerator = counts.reduce((total, count, index) => total + BigInt(count) * usdToUnits(priced[index]), 0n);
  const assumptions = [
    longContext ? "long per-call context" : card.long ? "short per-call context assumed" : "single context tier",
    usage.cacheWriteTokens === undefined ? "cache writes not separately reported" : "cache writes reported",
    "included plan credits not deducted; not an invoice",
  ];
  return { ...receipt, costUsdExact: centsToUsd(unitsToCents((numerator + 500_000n) / 1_000_000n)), costStatus: "estimated",
    pricingProvenance: {
      source: "rate_card", version: VERSION,
      evidence: `https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing; ${assumptions.join("; ")}`
        + (receipt.pricingProvenance?.evidence ? `; ${receipt.pricingProvenance.evidence}` : ""),
      inputCentsPerMillion: unitsToCents(usdToUnits(priced[0])),
      cachedInputCentsPerMillion: unitsToCents(usdToUnits(priced[1])),
      cacheWriteCentsPerMillion: unitsToCents(usdToUnits(priced[2])),
      outputCentsPerMillion: unitsToCents(usdToUnits(priced[3])),
      contextTier: longContext ? "long" : "short",
    },
  };
}
