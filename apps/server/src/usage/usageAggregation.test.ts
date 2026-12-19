import { describe, expect, it } from "@effect/vitest";

import {
  mergeUsageCopies,
  preAggregateFileRecords,
  resolveModelAliases,
  UsageAggregator,
  type CreditedUsageRecord,
} from "./usageAggregation.ts";
import type { RateTable } from "./usagePricing.ts";
import type { UsageRecord } from "@t3tools/provider-core/server/usage";

const rates: RateTable = new Map([
  [
    "claude-fable-5",
    {
      inputCostPerToken: 1e-5,
      outputCostPerToken: 5e-5,
      cacheReadCostPerToken: 1e-6,
      cacheCreationCostPerToken: 1.25e-5,
      cacheCreation1hCostPerToken: 2e-5,
      fast: {
        inputCostPerToken: 2e-5,
        outputCostPerToken: 1e-4,
        cacheReadCostPerToken: 2e-6,
        cacheCreationCostPerToken: 2.5e-5,
        cacheCreation1hCostPerToken: 4e-5,
      },
      ultrafast: null,
      contextTiers: [],
    },
  ],
  [
    "gpt-5.6-luna",
    {
      inputCostPerToken: 1e-6,
      outputCostPerToken: 2e-6,
      cacheReadCostPerToken: 5e-7,
      cacheCreationCostPerToken: 1.25e-6,
      cacheCreation1hCostPerToken: 1.25e-6,
      fast: null,
      ultrafast: null,
      contextTiers: [],
    },
  ],
]);

function record(overrides: Partial<CreditedUsageRecord> = {}): CreditedUsageRecord {
  return {
    provider: "claude",
    timestampMs: Date.parse("2026-08-07T04:05:13.944Z"),
    model: "claude-fable-5",
    sessionId: "session-a",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: null,
    ...overrides,
  };
}

function aggregate(
  records: readonly UsageRecord[],
  timeZone = "UTC",
  resolution: "day" | "hour" = "day",
) {
  const hourlyBounds =
    resolution === "hour"
      ? {
          sinceTimeMs: Date.parse("2026-08-06T04:37:00.000Z"),
          untilTimeMs: Date.parse("2026-08-07T04:37:00.000Z"),
        }
      : {};
  const aggregator = new UsageAggregator({
    timeZone,
    sinceDay: "2026-08-01",
    untilDay: "2026-08-31",
    resolution,
    ...hourlyBounds,
    rates,
  });
  for (const item of records) aggregator.add(item);
  return aggregator.finish();
}

describe("UsageAggregator", () => {
  it("splits a bucket's cost by category and speed", () => {
    const [bucket] = aggregate([record(), record({ speed: "fast" })]).buckets;

    expect(bucket).toMatchObject({
      costUsd: expect.closeTo(0.016875),
      categoryCostUsd: {
        input: expect.closeTo(0.003),
        cacheRead: expect.closeTo(0.003),
        cacheWrite: expect.closeTo(0.000375),
        output: expect.closeTo(0.0075),
      },
      fastCostUsd: expect.closeTo(0.01125),
      speedPremiumUsd: expect.closeTo(0.005625),
    });
    expect(bucket).not.toHaveProperty("ultrafastCostUsd");
  });

  it("merges partial copies of a key by channel maximum in the first copy's bucket", () => {
    const zeroTotals = {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    };
    const partial = record({
      dedupeKey: "msg_1:",
      speed: "fast",
      reportedCostUsd: 1,
      totals: { ...record().totals, cachedInputTokens: 1200, outputTokens: 3, reasoningTokens: 5 },
    });
    const complete = record({
      dedupeKey: "msg_1:",
      model: "claude-fable-5[1m]",
      timestampMs: Date.parse("2026-08-08T12:00:00Z"),
      sessionId: "session-fork",
      reportedCostUsd: 2,
      totals: {
        uncachedInputTokens: 2,
        cachedInputTokens: 1000,
        cacheCreationTokens: 40,
        outputTokens: 264,
        reasoningTokens: 135,
      },
    });
    const zero = { ...partial, totals: zeroTotals, reportedCostUsd: null };
    const merged = {
      reportedCostUsd: 2,
      totals: { ...complete.totals, uncachedInputTokens: 100, cachedInputTokens: 1200 },
    };

    for (const copies of [
      [zero, partial, complete, complete],
      [complete, partial, zero, zero],
    ]) {
      const aggregator = new UsageAggregator({
        timeZone: "UTC",
        sinceDay: "2026-08-01",
        untilDay: "2026-08-31",
        rates,
      });
      copies.forEach((copy, index) => aggregator.add(copy, `${index}.jsonl`));
      const result = aggregator.finish();
      const expected = aggregate([{ ...copies[0]!, ...merged }]).buckets[0];

      expect(result.duplicatesDropped).toBe(3);
      expect(result.buckets).toEqual([{ ...expected, sourcePath: "0.jsonl" }]);
    }
  });

  it("still sums records that carry no dedupe key", () => {
    const result = aggregate([record(), record()]);

    expect(result.duplicatesDropped).toBe(0);
    expect(result.buckets[0]?.totals.outputTokens).toBe(100);
  });
  it("buckets by the day in the requested time zone", () => {
    const utc = aggregate([record()], "UTC");
    const losAngeles = aggregate([record()], "America/Los_Angeles");

    expect(utc.buckets[0]?.day).toBe("2026-08-07");
    expect(losAngeles.buckets[0]?.day).toBe("2026-08-06");
  });

  it("splits an hourly request into fixed buckets anchored to its exact start", () => {
    const result = aggregate(
      [
        record({ timestampMs: Date.parse("2026-08-07T02:40:13.944Z") }),
        record({ timestampMs: Date.parse("2026-08-07T03:40:13.944Z") }),
      ],
      "America/Los_Angeles",
      "hour",
    );

    expect(result.buckets.map((bucket) => [bucket.day, bucket.hourStart])).toEqual([
      ["2026-08-06", "2026-08-07T02:37:00.000Z"],
      ["2026-08-06", "2026-08-07T03:37:00.000Z"],
    ]);
  });

  it("counts tokens but not cost for a model with no rate", () => {
    const result = aggregate([record({ model: "kimi-k3" })]);

    expect(result.buckets[0]?.costUsd).toBe(0);
    expect(result.buckets[0]?.costSource).toBe("unpriced");
    expect(result.buckets[0]?.unpricedRecords).toBe(1);
    expect(result.buckets[0]?.totals.outputTokens).toBe(50);
  });

  it("folds a mapped model into its target and prices it there", () => {
    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-31",
      rates,
      modelAliases: resolveModelAliases({ "example-preview": "claude-fable-5" }),
      rateModel: () => "claude-fable",
    });
    aggregator.add(record());
    aggregator.add(record({ model: "example-preview", rateModel: "example-preview-high" }));
    const result = aggregator.finish();

    expect(result.buckets).toHaveLength(1);
    expect(result.buckets[0]?.model).toBe("claude-fable-5");
    expect(result.buckets[0]?.records).toBe(2);
    expect(result.buckets[0]?.costUsd).toBeCloseTo(0.00925, 9);
    expect(result.buckets[0]?.unpricedRecords).toBe(0);
  });

  it("merges gemini-3.8-flash tiers (high, medium, low, tiered) into unified gemini-3.8-flash accounting", () => {
    const result = aggregate([
      record({
        provider: "antigravity",
        model: "gemini-3.8-flash-high",
        totals: {
          uncachedInputTokens: 100,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 50,
          reasoningTokens: 0,
        },
      }),
      record({
        provider: "antigravity",
        model: "gemini-3.8-flash-medium",
        totals: {
          uncachedInputTokens: 200,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 100,
          reasoningTokens: 0,
        },
      }),
      record({
        provider: "antigravity",
        model: "gemini-3.8-flash-tiered",
        totals: {
          uncachedInputTokens: 300,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 150,
          reasoningTokens: 0,
        },
      }),
      record({
        provider: "antigravity",
        model: "gemini-3.8-flash-low",
        totals: {
          uncachedInputTokens: 400,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 200,
          reasoningTokens: 0,
        },
      }),
    ]);

    expect(result.buckets).toHaveLength(1);
    expect(result.buckets[0]?.model).toBe("gemini-3.8-flash");
    expect(result.buckets[0]?.totals.uncachedInputTokens).toBe(1000);
    expect(result.buckets[0]?.totals.outputTokens).toBe(500);
    expect(result.buckets[0]?.records).toBe(4);
  });

  it("pairs merged creditBalance with its snapshot timestamp instead of the ledger request time", () => {
    const ledger = record({
      provider: "codex",
      model: "gpt-6.1-sol",
      timestampMs: Date.parse("2026-08-01T00:01:00.000Z"),
      dedupeKey: '["codex","s1","resp-1"]',
    });
    const zeroTotals = {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    };
    const earlierSnapshot = record({
      provider: "codex",
      model: "gpt-6.1-sol",
      timestampMs: Date.parse("2026-08-01T00:01:02.000Z"),
      totals: zeroTotals,
      creditBalance: 95,
      creditBalanceTimestampMs: Date.parse("2026-08-01T00:01:02.000Z"),
      dedupeKey: '["codex","s1","resp-1"]',
    });
    const laterSnapshot = record({
      provider: "codex",
      model: "gpt-6.1-sol",
      timestampMs: Date.parse("2026-08-01T00:01:03.000Z"),
      totals: zeroTotals,
      creditBalance: 90,
      dedupeKey: '["codex","s1","resp-1"]',
    });

    const singleMerged = mergeUsageCopies(ledger, laterSnapshot);
    expect(singleMerged).toMatchObject({
      timestampMs: Date.parse("2026-08-01T00:01:00.000Z"),
      creditBalance: 90,
      creditBalanceTimestampMs: Date.parse("2026-08-01T00:01:03.000Z"),
    });

    for (const sequence of [
      [ledger, earlierSnapshot, laterSnapshot],
      [ledger, laterSnapshot, earlierSnapshot],
    ]) {
      const merged = sequence.reduce((acc, next) => mergeUsageCopies(acc, next));
      expect(merged).toMatchObject({
        timestampMs: Date.parse("2026-08-01T00:01:00.000Z"),
        creditBalance: 90,
        creditBalanceTimestampMs: Date.parse("2026-08-01T00:01:03.000Z"),
      });
    }
  });

  it("keeps sessions when a file switches model and then returns", () => {
    const rows = [
      record(),
      record({ sessionId: "s2" }),
      record({ model: "other" }),
      record({ sessionId: "s3" }),
    ];
    const { buckets } = preAggregateFileRecords(rows, { rates, timeZone: "UTC" });
    expect(buckets.map((b) => [b.model, b.records, b.sessionIds])).toEqual([
      ["claude-fable-5", 3, ["session-a", "s2", "s3"]],
      ["other", 1, ["session-a"]],
    ]);
  });
});
