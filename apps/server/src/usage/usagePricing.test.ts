import { describe, expect, it } from "@effect/vitest";
import type { UsageSpeed } from "@t3tools/provider-core/server/usage";
import {
  createOverrideRateTable,
  lookupRate,
  parseRateTable,
  cacheSavingsUsd,
  priceUsage,
  priceUsageWithCacheSavings,
  sameRateTable,
} from "./usagePricing.ts";

const rate = (input: number, cacheRead?: number) => ({
  input_cost_per_token: input,
  output_cost_per_token: input * 5,
  ...(cacheRead === undefined ? {} : { cache_read_input_token_cost: cacheRead }),
});

describe("usage pricing", () => {
  const totals = {
    uncachedInputTokens: 1_000_000,
    cachedInputTokens: 1_000_000,
    cacheCreationTokens: 1_000_000,
    outputTokens: 1_000_000,
    reasoningTokens: 500_000,
  };
  const record = (
    model: string,
    reportedCostUsd: number | null = null,
    speed: UsageSpeed = "standard",
    timestampMs = Date.parse("2026-10-11T00:00:00Z"),
  ) => ({
    model,
    totals,
    reportedCostUsd,
    speed,
    timestampMs,
  });

  it.each([
    ["gpt-6-astra", 73.5],
    ["gpt-6.1-sol", 14.6],
    ["gpt-6-sol", 14.7],
    ["gpt-6-luna", 0.735],
    ["gpt-5.6-sol", 29.4],
    ["gpt-5.6-terra", 16.7],
    ["gpt-5.6-luna", 1.67],
    ["claude-opus-5-5", 29.2],
    ["claude-sonnet-5-5", 14.6],
    ["claude-opus-4.6", 36.75],
    ["gemini-3.8-flash", 5.325],
    ["gemini-pro-agent", 16.2],
    ["gemini-pro-default", 16.2],
    ["gemini-4-argon", 14.1],
    ["gemini-3.1-pro-preview", 16.2],
  ])("prices %s offline at official standard rates", (model, expected) => {
    const priced = priceUsage(new Map(), record(model));
    expect(priced.costSource).toBe("modelPriced");
    expect(priced.costUsd).toBeCloseTo(expected, 9);
  });

  it.each([
    ["gemini-4-argon", "2026-11-30T23:59:59Z", 14.1, "2026-12-01T00:00:00Z", 28.2],
    ["gemini-3.8-flash", "2026-12-31T23:59:59Z", 5.325, "2027-01-01T00:00:00Z", 10.65],
  ])(
    "prices %s by the record's date once its launch rate ends",
    (model, before, launchCost, after, standardCost) => {
      const at = (iso: string) => record(model, null, "standard", Date.parse(iso));
      expect(priceUsage(new Map(), at(before)).costUsd).toBeCloseTo(launchCost, 9);
      expect(priceUsage(new Map(), at(after)).costUsd).toBeCloseTo(standardCost, 9);
      expect(cacheSavingsUsd(new Map(), at(after))).toBeCloseTo(
        2 * cacheSavingsUsd(new Map(), at(before)),
        9,
      );
    },
  );

  it("uses verified rates ahead of stale public rates while honoring custom and reported costs", () => {
    const table = parseRateTable({ "claude-sonnet-5-5": rate(1) });
    expect(priceUsage(table, record("claude-sonnet-5-5-medium")).costUsd).toBeCloseTo(14.6);
    expect(priceUsage(table, record("claude-sonnet-5-5-low", 7)).costUsd).toBe(7);
    const overrides = createOverrideRateTable({
      "claude-sonnet-5-5": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 },
      "claude-sonnet-5-5-high": { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 4 },
    });
    expect(priceUsage(table, record("claude-sonnet-5-5-low", 7), overrides).costUsd).toBe(5);
    expect(priceUsage(table, record("claude-sonnet-5-5-high", 7), overrides).costUsd).toBe(10);
    const variantOnly = createOverrideRateTable({
      "claude-sonnet-5-5-high": { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 4 },
    });
    expect(priceUsage(table, record("claude-sonnet-5-5-low"), variantOnly).costUsd).toBeCloseTo(
      14.6,
    );
  });

  it("keeps cache savings unknown when the cache read price is unpublished", () => {
    const unpublished = parseRateTable({ "example-model": rate(1e-6) });
    const fullPrice = parseRateTable({ "example-model": rate(1e-6, 1e-6) });
    expect(priceUsageWithCacheSavings(unpublished, record("example-model", 2))).toMatchObject({
      costUsd: 2,
      cacheSavingsUsd: null,
    });
    expect(priceUsageWithCacheSavings(unpublished, record("example-model"))).toMatchObject({
      costUsd: 8,
      cacheSavingsUsd: null,
    });
    expect(priceUsageWithCacheSavings(fullPrice, record("example-model")).cacheSavingsUsd).toBe(0);
    expect(sameRateTable(unpublished, fullPrice)).toBe(false);
  });

  it("merges aliases that differ only in whether the cache read price is published", () => {
    for (const document of [
      { "provider-a/mixed": rate(1e-6), "provider-b/mixed": rate(1e-6, 1e-6) },
      { "provider-b/mixed": rate(1e-6, 1e-6), "provider-a/mixed": rate(1e-6) },
    ]) {
      expect(priceUsageWithCacheSavings(parseRateTable(document), record("mixed"))).toMatchObject({
        costUsd: 8,
        costSource: "modelPriced",
        cacheSavingsUsd: null,
      });
    }
  });

  it("uses custom token rates ahead of public and provider-reported costs", () => {
    const table = parseRateTable({ "example-model": rate(1) });
    const overrides = createOverrideRateTable({
      "example-model": {
        inputCostPerMillionTokens: 2,
        outputCostPerMillionTokens: 8,
        cacheReadCostPerMillionTokens: 0.5,
        cacheWriteCostPerMillionTokens: 3,
      },
    });

    for (const reportedCostUsd of [null, 99]) {
      expect(
        priceUsageWithCacheSavings(table, record("example-model", reportedCostUsd), overrides),
      ).toMatchObject({
        costUsd: 13.5,
        costSource: "modelPriced",
      });
    }
    expect(
      priceUsageWithCacheSavings(table, record("example-model"), overrides).cacheSavingsUsd,
    ).toBe(1.5);
  });

  it("falls back to estimates for negative costs but respects a reported zero", () => {
    const table = parseRateTable({ "example-model": rate(1e-6) });
    expect(priceUsageWithCacheSavings(table, record("example-model", -1))).toEqual(
      priceUsageWithCacheSavings(table, record("example-model")),
    );
    expect(priceUsageWithCacheSavings(table, record("unknown-model", -1))).toMatchObject({
      costUsd: 0,
      costSource: "unpriced",
    });
    expect(priceUsageWithCacheSavings(table, record("example-model", 0))).toMatchObject({
      costUsd: 0,
      costSource: "providerReported",
    });
  });

  it("splits cost by category and prices the speed premium", () => {
    const table = parseRateTable({
      "fast-model": {
        ...rate(4e-6, 4e-7),
        cache_creation_input_token_cost: 5e-6,
        provider_specific_entry: { fast: 2 },
      },
    });
    const split = (input: number, cacheRead: number, cacheWrite: number, output: number) => ({
      input: expect.closeTo(input),
      cacheRead: expect.closeTo(cacheRead),
      cacheWrite: expect.closeTo(cacheWrite),
      output: expect.closeTo(output),
    });

    expect(priceUsageWithCacheSavings(table, record("fast-model", null, "fast"))).toEqual({
      costUsd: expect.closeTo(58.8),
      costSource: "modelPriced",
      categoryCostUsd: split(8, 0.8, 10, 40),
      speedPremiumUsd: expect.closeTo(29.4),
      cacheSavingsUsd: expect.closeTo(7.2),
    });
    expect(priceUsageWithCacheSavings(table, record("fast-model", 29.4, "fast"))).toEqual({
      costUsd: 29.4,
      costSource: "providerReported",
      categoryCostUsd: split(4, 0.4, 5, 20),
      speedPremiumUsd: expect.closeTo(14.7),
      cacheSavingsUsd: expect.closeTo(7.2),
    });
    expect(priceUsageWithCacheSavings(table, record("unknown-model", 29.4, "fast"))).toMatchObject({
      costUsd: 29.4,
      categoryCostUsd: null,
      speedPremiumUsd: 0,
    });
  });

  it("prices Codex priority and ultrafast requests at their published tier rates", () => {
    const table = parseRateTable({
      "gpt-6-astra": {
        ...rate(1e-5, 1e-6),
        input_cost_per_token_priority: 2e-5,
        output_cost_per_token_priority: 1e-4,
        cache_read_input_token_cost_priority: 2e-6,
        input_cost_per_token_ultrafast: 6e-5,
        output_cost_per_token_ultrafast: 3e-4,
      },
      "gpt-6-sol": rate(2e-6, 2e-7),
    });
    const savings = (speed: UsageSpeed) =>
      priceUsageWithCacheSavings(table, record("gpt-6-astra", null, speed)).cacheSavingsUsd!;
    const cost = (model: string, speed: UsageSpeed) =>
      priceUsageWithCacheSavings(table, record(model, null, speed)).costUsd;
    const standard = cost("gpt-6-astra", "standard");

    expect(cost("gpt-6-astra", "fast")).toBeCloseTo(2 * standard);
    expect(cost("gpt-6-astra", "ultrafast")).toBeCloseTo(6 * standard);
    expect(savings("ultrafast")).toBeCloseTo(6 * savings("standard"));
    expect(cost("gpt-6-sol", "ultrafast")).toBe(cost("gpt-6-sol", "standard"));
  });

  it("prices a request above the model's long-context threshold at its above-tier rates", () => {
    const table = parseRateTable({
      "claude-haiku-5-5": {
        input_cost_per_token: 1e-6,
        output_cost_per_token: 5e-6,
        cache_read_input_token_cost: 1e-7,
        cache_creation_input_token_cost: 1.25e-6,
        input_cost_per_token_above_100k_tokens: 2e-6,
        output_cost_per_token_above_100k_tokens: 7.5e-6,
        cache_read_input_token_cost_above_100k_tokens: 2e-7,
        cache_creation_input_token_cost_above_100k_tokens: 2.5e-6,
      },
      "gpt-6-sol": {
        ...rate(2e-6, 2e-7),
        input_cost_per_token_priority: 4e-6,
        output_cost_per_token_priority: 2e-5,
        cache_read_input_token_cost_priority: 4e-7,
        input_cost_per_token_above_272k_tokens_priority: 8e-6,
        output_cost_per_token_above_272k_tokens_priority: 3e-5,
        cache_read_input_token_cost_above_272k_tokens_priority: 8e-7,
      },
    });
    const longRequest = (
      model: string,
      speed: UsageSpeed,
      totals: { uncached: number; cacheRead: number; cacheWrite: number; output: number },
    ) => ({
      model,
      speed,
      reportedCostUsd: null,
      totals: {
        uncachedInputTokens: totals.uncached,
        cachedInputTokens: totals.cacheRead,
        cacheCreationTokens: totals.cacheWrite,
        outputTokens: totals.output,
        reasoningTokens: 0,
      },
    });

    // The Claude prompt is input + cache read + cache write: 120K, above the 100K tier.
    expect
      .soft(
        priceUsageWithCacheSavings(
          table,
          longRequest("claude-haiku-5-5", "standard", {
            uncached: 10_000,
            cacheRead: 100_000,
            cacheWrite: 10_000,
            output: 1_000,
          }),
        ).costUsd,
      )
      .toBeCloseTo(10_000 * 2e-6 + 100_000 * 2e-7 + 10_000 * 2.5e-6 + 1_000 * 7.5e-6, 12);
    expect(
      priceUsageWithCacheSavings(
        table,
        longRequest("gpt-6-sol", "fast", {
          uncached: 20_000,
          cacheRead: 280_000,
          cacheWrite: 0,
          output: 1_000,
        }),
      ).costUsd,
    ).toBeCloseTo(20_000 * 8e-6 + 280_000 * 8e-7 + 1_000 * 3e-5, 12);
  });

  it("applies dated introductory launch rates to long-context tiers until the launch date ends", () => {
    const table = parseRateTable({
      "gemini-4-argon": {
        input_cost_per_token: 2e-6,
        output_cost_per_token: 10e-6,
        cache_read_input_token_cost: 0.1e-6,
        input_cost_per_token_above_200k_tokens: 4e-6,
        output_cost_per_token_above_200k_tokens: 20e-6,
        cache_read_input_token_cost_above_200k_tokens: 0.2e-6,
      },
    });
    const longArgon = (iso: string, cached = 0) => ({
      model: "gemini-4-argon",
      speed: "standard" as const,
      reportedCostUsd: null,
      timestampMs: Date.parse(iso),
      totals: {
        uncachedInputTokens: 300_000 - cached,
        cachedInputTokens: cached,
        cacheCreationTokens: 0,
        outputTokens: 1_000,
        reasoningTokens: 0,
      },
    });

    expect(priceUsage(table, longArgon("2026-11-15T00:00:00Z")).costUsd).toBeCloseTo(1.22, 9);
    expect(priceUsage(table, longArgon("2026-12-15T00:00:00Z")).costUsd).toBeCloseTo(2.44, 9);
    expect(cacheSavingsUsd(table, longArgon("2026-12-01T00:00:00Z", 100_000))).toBeCloseTo(
      2 * cacheSavingsUsd(table, longArgon("2026-11-30T23:59:59Z", 100_000)),
      9,
    );
  });

  it("treats tables as equal only when every key, alias, speed, cache rate and tier matches", () => {
    const opus = {
      ...rate(5e-6, 5e-7),
      cache_creation_input_token_cost: 6.25e-6,
      cache_creation_input_token_cost_above_1hr: 1e-5,
      input_cost_per_token_priority: 1e-5,
      output_cost_per_token_priority: 5e-5,
      input_cost_per_token_above_200k_tokens: 1e-5,
      output_cost_per_token_above_200k_tokens: 3.75e-5,
      input_cost_per_token_above_200k_tokens_priority: 2e-5,
      output_cost_per_token_above_200k_tokens_priority: 7.5e-5,
    };
    const shared = rate(2e-6, 2e-7);
    const base = {
      "anthropic/claude-opus-5-5": opus,
      "vertex_ai/claude-opus-5-5": opus,
      "vertex_ai/shared-model": shared,
      "bedrock/shared-model": shared,
      "gpt-6-sol": rate(2e-6),
    };
    const {
      input_cost_per_token_above_200k_tokens: _input,
      output_cost_per_token_above_200k_tokens: _output,
      input_cost_per_token_above_200k_tokens_priority: _priorityInput,
      output_cost_per_token_above_200k_tokens_priority: _priorityOutput,
      ...untiered
    } = opus;
    const { "vertex_ai/claude-opus-5-5": _vertex, ...withoutVertex } = base;
    const table = parseRateTable(base);

    expect(
      sameRateTable(table, parseRateTable(Object.fromEntries(Object.entries(base).toReversed()))),
    ).toBe(true);
    for (const changed of [
      withoutVertex,
      { ...base, "bedrock/shared-model": rate(2.5e-6, 2e-7) },
      {
        ...base,
        "anthropic/claude-opus-5-5": { ...opus, cache_creation_input_token_cost_above_1hr: 1.2e-5 },
      },
      { ...base, "gpt-6-sol": { ...rate(2e-6), cache_read_input_token_cost: 2e-7 } },
      { ...base, "anthropic/claude-opus-5-5": { ...opus, output_cost_per_token_priority: 6e-5 } },
      {
        ...base,
        "anthropic/claude-opus-5-5": {
          ...opus,
          input_cost_per_token_ultrafast: 3e-5,
          output_cost_per_token_ultrafast: 1.5e-4,
        },
      },
      {
        ...base,
        "anthropic/claude-opus-5-5": {
          ...opus,
          output_cost_per_token_above_200k_tokens_priority: 8e-5,
        },
      },
      {
        ...base,
        "anthropic/claude-opus-5-5": {
          ...untiered,
          input_cost_per_token_above_272k_tokens: 1e-5,
          output_cost_per_token_above_272k_tokens: 3.75e-5,
        },
      },
    ]) {
      expect(sameRateTable(table, parseRateTable(changed))).toBe(false);
    }
  });

  it("prices a bracketed context-tier variant at the base model's rate", () => {
    const table = parseRateTable({ "claude-fable-5-1": rate(1e-5, 2.5e-7) });

    expect(lookupRate(table, "claude-fable-5-1[1m]")).toEqual(
      lookupRate(table, "claude-fable-5-1"),
    );
    expect(lookupRate(table, "anthropic/Claude-Fable-5-1[1m]")).toBeNull();
  });

  it("adds a bare alias when every qualified entry has the same rate", () => {
    const table = parseRateTable({
      "provider-a/example-model": rate(1),
      "provider-b/example-model": rate(1),
    });

    expect(lookupRate(table, "example-model")).toEqual(
      lookupRate(table, "provider-a/example-model"),
    );
  });

  it("resolves rates for Antigravity reasoning tiers and provider models", () => {
    const table = parseRateTable({
      "gemini-3.8-flash": {
        input_cost_per_token: 0.75 / 1_000_000,
        output_cost_per_token: 3.75 / 1_000_000,
        cache_read_input_token_cost: 0.075 / 1_000_000,
        cache_creation_input_token_cost: 0.75 / 1_000_000,
      },
      "gemini-2.5-pro": {
        input_cost_per_token: 1.25 / 1_000_000,
        output_cost_per_token: 10 / 1_000_000,
        cache_read_input_token_cost: 0.3125 / 1_000_000,
        cache_creation_input_token_cost: 1.25 / 1_000_000,
      },
      "zai/glm-5.3-flash": {
        input_cost_per_token: 0.15 / 1_000_000,
        output_cost_per_token: 0.5 / 1_000_000,
        cache_read_input_token_cost: 0.03 / 1_000_000,
      },
      "claude-opus-4-6": {
        input_cost_per_token: 5.0 / 1_000_000,
        output_cost_per_token: 25.0 / 1_000_000,
        cache_read_input_token_cost: 0.5 / 1_000_000,
        cache_creation_input_token_cost: 6.25 / 1_000_000,
      },
    });

    // Reasoning effort tiers and tiered variant map to base gemini-3.8-flash,
    // whose standard rate outranks the table; the launch rate applies per record.
    expect(lookupRate(table, "gemini-3.8-flash-high")?.inputCostPerToken).toBe(1.5 / 1_000_000);
    expect(lookupRate(table, "gemini-3.8-flash-medium")?.outputCostPerToken).toBe(7.5 / 1_000_000);
    expect(lookupRate(table, "gemini-3.8-flash-low")?.cacheReadCostPerToken).toBe(0.15 / 1_000_000);
    expect(lookupRate(table, "gemini-3.8-flash-tiered")?.inputCostPerToken).toBe(1.5 / 1_000_000);

    // claude-opus-4-6-thinking maps to claude-opus-4-6
    expect(lookupRate(table, "claude-opus-4-6-thinking")?.inputCostPerToken).toBe(5.0 / 1_000_000);

    // Auto-review has no public API token rate; aggregation accounts for it at zero.
    expect(lookupRate(table, "codex-auto-review")).toBeNull();

    expect(lookupRate(table, "gemini-pro-agent")?.inputCostPerToken).toBe(2 / 1_000_000);

    // zai-org resolves to zai/glm-5.3-flash
    expect(lookupRate(table, "zai-org/GLM-5.3-Flash")?.inputCostPerToken).toBe(0.15 / 1_000_000);

    // DeepSeek and route-llm resolve via static fallbacks if not in table
    expect(lookupRate(table, "deepseek-ai/DeepSeek-V4.1-Flash")?.inputCostPerToken).toBe(
      0.15 / 1_000_000,
    );
    expect(lookupRate(table, "route-llm")?.outputCostPerToken).toBe(1.2 / 1_000_000);
  });

  it("prices a name LiteLLM lists only as alias_of at its target's rate", () => {
    const table = parseRateTable({
      "gemini/gemini-4-helium": { alias_of: "gemini/gemini-helium" },
      "gemini/gemini-helium": rate(1.5e-6, 1.5e-7),
    });

    const target = lookupRate(table, "gemini/gemini-helium");
    expect(target).not.toBeNull();
    expect(lookupRate(table, "gemini/gemini-4-helium")).toEqual(target);
    expect(lookupRate(table, "gemini-4-helium")).toEqual(target);
  });

  it("leaves a bare name unpriced when an alias points at one of its conflicting entries", () => {
    const table = parseRateTable({
      "provider-a/example-model": rate(1),
      "provider-b/example-model": rate(2),
      "provider-c/example-model": { alias_of: "provider-a/example-model" },
    });

    expect(lookupRate(table, "provider-c/example-model")).toEqual(
      lookupRate(table, "provider-a/example-model"),
    );
    expect(lookupRate(table, "example-model")).toBeNull();
  });

  it("keeps a priced entry's bare name when aliases of it point at other prices", () => {
    const table = parseRateTable({
      "fireworks_ai/routers/kimi-latest": rate(2e-6),
      "azure_ai/kimi-latest": { alias_of: "azure_ai/kimi-k3" },
      "azure_ai/kimi-k3": rate(3e-6),
      "together_ai/kimi-latest": { alias_of: "together_ai/kimi-k3" },
      "together_ai/kimi-k3": rate(4e-6),
    });

    expect(lookupRate(table, "kimi-latest")).toEqual(
      lookupRate(table, "fireworks_ai/routers/kimi-latest"),
    );
    expect(lookupRate(table, "azure_ai/kimi-latest")).toEqual(
      lookupRate(table, "azure_ai/kimi-k3"),
    );
  });

  it("prices a bare name at the maker's alias_of rate over a reseller's price", () => {
    const resellers = { "fireworks_ai/routers/kimi-latest": rate(2e-6, 2e-7) };
    const makers = {
      "moonshot/kimi-latest": { alias_of: "moonshot/kimi-k3" },
      "moonshot/kimi-k3": rate(3e-6, 3e-7),
      short: { alias_of: "kimi-latest" },
      "moonshot/direct-model": rate(5e-6),
      "zai/direct-model": { alias_of: "moonshot/kimi-k3" },
    };

    for (const document of [
      { ...resellers, ...makers },
      { ...makers, ...resellers },
    ]) {
      const table = parseRateTable(document);
      const maker = lookupRate(table, "moonshot/kimi-k3");
      expect(lookupRate(table, "kimi-latest")).toEqual(maker);
      expect(lookupRate(table, "short")).toEqual(maker);
      expect(lookupRate(table, "direct-model")?.inputCostPerToken).toBe(5e-6);
    }

    // kimi-k3 is corrected first, which makes the makers disagree on kimi-latest: the reseller's price stays.
    const disagreeing = parseRateTable({
      "fireworks_ai/kimi-latest": rate(5e-6),
      "fireworks_ai/kimi-k3": rate(2e-6),
      "moonshot/kimi-v3": rate(3e-6),
      "moonshot/kimi-k3": { alias_of: "moonshot/kimi-v3" },
      "moonshot/kimi-latest": { alias_of: "kimi-k3" },
      "zai/kimi-latest": { alias_of: "fireworks_ai/kimi-k3" },
      short: { alias_of: "kimi-latest" },
    });
    expect(lookupRate(disagreeing, "kimi-k3")?.inputCostPerToken).toBe(3e-6);
    expect(lookupRate(disagreeing, "kimi-latest")?.inputCostPerToken).toBe(5e-6);
    expect(lookupRate(disagreeing, "short")?.inputCostPerToken).toBe(5e-6);

    // Corrections that depend on each other keep the resellers' prices, whatever else the table holds.
    const circular = {
      "fireworks_ai/kimi-latest": rate(5e-6),
      "fireworks_ai/kimi-k3": rate(2e-6),
      "moonshot/kimi-k3": { alias_of: "kimi-latest" },
      "moonshot/kimi-latest": { alias_of: "kimi-k3" },
      "zai/kimi-latest": { alias_of: "fireworks_ai/kimi-k3" },
      short: { alias_of: "kimi-latest" },
    };
    for (const document of [circular, { ...circular, "reseller/unrelated": rate(7e-6) }]) {
      const table = parseRateTable(document);
      expect(lookupRate(table, "kimi-latest")?.inputCostPerToken).toBe(5e-6);
      expect(lookupRate(table, "kimi-k3")?.inputCostPerToken).toBe(2e-6);
      expect(lookupRate(table, "short")?.inputCostPerToken).toBe(5e-6);
    }
  });

  it("prices a bare name at the model maker's rate when a reseller marks it up", () => {
    const reseller = { "kyma/gemini-example-pro": rate(5.4e-6) };
    const makers = {
      "gemini/gemini-example-pro": rate(2e-6, 1e-7),
      "vertex_ai/gemini-example-pro": rate(2e-6, 1e-7),
    };

    for (const document of [
      { ...reseller, ...makers },
      { ...makers, ...reseller },
    ]) {
      const table = parseRateTable(document);
      expect(lookupRate(table, "gemini-example-pro")).toEqual(
        lookupRate(table, "gemini/gemini-example-pro"),
      );
    }
  });

  it("prices Z.AI, Moonshot and MiniMax bare names at the maker's rate when resellers disagree", () => {
    const resellers = {
      "kyma/glm-5.3": rate(1.178e-6),
      "together_ai/zai-org/GLM-5.3": rate(1.26e-6),
      "kyma/kimi-k3.1-pro": rate(2.7e-6),
      "azure_ai/kimi-k3.1-pro": rate(2.3e-6),
      "kyma/minimax-m3.1-flash": rate(2.025e-7),
      "refuseless/minimax-m3.1-flash": rate(5e-8),
    };
    const makers = {
      "zai/glm-5.3": rate(1.4e-6),
      "moonshot/kimi-k3.1-pro": rate(2e-6),
      "minimax/MiniMax-M3.1-Flash": rate(1.5e-7),
    };

    for (const document of [
      { ...resellers, ...makers },
      { ...makers, ...resellers },
    ]) {
      const table = parseRateTable(document);
      expect(lookupRate(table, "glm-5.3")).toEqual(lookupRate(table, "zai/glm-5.3"));
      expect(lookupRate(table, "kimi-k3.1-pro")).toEqual(
        lookupRate(table, "moonshot/kimi-k3.1-pro"),
      );
      expect(lookupRate(table, "minimax-m3.1-flash")).toEqual(
        lookupRate(table, "minimax/MiniMax-M3.1-Flash"),
      );
    }
  });
});
