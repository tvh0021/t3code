import { describe, expect, it } from "@effect/vitest";
import { totalTokens } from "@t3tools/provider-core/server/usage";

import { UsageAggregator } from "../../usage/usageAggregation.ts";
import { OFFICIAL_MODEL_RATES } from "../../usage/usagePricing.ts";
import { dedupeWithinFile } from "../../usage/usageScanCache.ts";
import {
  type CodexScanState,
  codexUsageFormat,
  initialCodexScanState,
  parseCodexLine as parseCodexRecords,
  reconcileCodexCreditUsage,
  reconcileCodexCreditUsageByHome,
} from "./codexUsage.ts";

function parseCodexLine(line: string, state: CodexScanState) {
  const records = parseCodexRecords(line, state);
  expect(records.length).toBeLessThanOrEqual(1);
  return records[0] ?? null;
}

describe("parseCodexLine", () => {
  const sessionMeta = JSON.stringify({
    type: "session_meta",
    timestamp: "2026-08-01T05:17:41.289Z",
    payload: { type: "session_meta", id: "019fbbc1-b12c-7360-a685-28c181f0025f" },
  });
  const turnContext = JSON.stringify({
    type: "turn_context",
    timestamp: "2026-08-01T05:17:42.694Z",
    payload: { type: "turn_context", model: "gpt-5.6-sol" },
  });
  const tokenCount = (inputTokens: number, cached: number, output: number, reasoning: number) =>
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-08-01T05:17:49.919Z",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: {
            input_tokens: inputTokens,
            cached_input_tokens: cached,
            cache_write_input_tokens: 0,
            output_tokens: output,
            reasoning_output_tokens: reasoning,
          },
        },
      },
    });
  const counters = (input: number, output: number) => ({
    input_tokens: input,
    cached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: output,
    reasoning_output_tokens: 0,
    total_tokens: input + output,
  });
  const counted = (last: unknown, total?: unknown, extra = {}) =>
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-08-01T05:17:49.919Z",
      payload: {
        type: "token_count",
        info: { last_token_usage: last, total_token_usage: total, ...extra },
      },
    });

  it("attributes usage to the model from the preceding turn context", () => {
    const state = initialCodexScanState();
    parseCodexLine(sessionMeta, state);
    parseCodexLine(turnContext, state);
    const record = parseCodexLine(tokenCount(19239, 11008, 299, 116), state);

    expect(record?.provider).toBe("codex");
    expect(record?.model).toBe("gpt-5.6-sol");
    expect(record?.sessionId).toBe("019fbbc1-b12c-7360-a685-28c181f0025f");
    expect(record?.totals.uncachedInputTokens).toBe(19239 - 11008);
    expect(record?.totals.cachedInputTokens).toBe(11008);
    expect(record?.totals.reasoningTokens).toBe(116);
  });

  it("skips a repeated token_count so deltas are not double counted", () => {
    const state = initialCodexScanState();
    parseCodexLine(turnContext, state);
    const first = parseCodexLine(tokenCount(100, 0, 10, 0), state);
    const repeat = parseCodexLine(tokenCount(100, 0, 10, 0), state);

    expect(first).not.toBeNull();
    expect(repeat).toBeNull();
  });

  it.each(["continuation"])(
    "bills only the latest request when a %s has no initial counter baseline",
    (source) => {
      const state = initialCodexScanState();
      parseCodexLine(
        JSON.stringify({
          type: "session_meta",
          timestamp: "2026-08-01T05:17:41.000Z",
          payload: {
            id: "child",
            model_provider: "openai",
            ...(source === "fork" ? { forked_from_id: "parent" } : {}),
            ...(source === "subagent"
              ? { source: { subagent: { thread_spawn: { parent_thread_id: "parent" } } } }
              : { source: "vscode" }),
          },
        }),
        state,
      );
      parseCodexLine(turnContext, state);
      const request = {
        ...counters(100, 20),
        cached_input_tokens: 30,
        cache_write_input_tokens: 10,
        reasoning_output_tokens: 5,
      };
      const cumulative = {
        ...counters(500, 60),
        cached_input_tokens: 200,
        cache_write_input_tokens: 20,
        reasoning_output_tokens: 15,
      };
      const first = counted(request, cumulative);
      expect(parseCodexLine(first, state)).toMatchObject({
        sessionId: "child",
        totals: {
          uncachedInputTokens: 60,
          cachedInputTokens: 30,
          cacheCreationTokens: 10,
          outputTokens: 20,
          reasoningTokens: 5,
        },
      });
      expect(parseCodexLine(first, state)).toBeNull();
      expect(parseCodexLine(counted(counters(10, 2), cumulative), state)).toBeNull();
      expect(
        parseCodexLine(
          counted(counters(10, 2), {
            ...cumulative,
            input_tokens: 510,
            output_tokens: 62,
            total_tokens: 572,
          }),
          state,
        )?.totals.outputTokens,
      ).toBe(2);
      expect(codexUsageFormat.readMalformedRecords?.(state).length).toBe(0);
    },
  );

  it("bills each interrupted turn's request with the model, tier and time it was read under", () => {
    const state = initialCodexScanState();
    const line = (type: string, time: string, payload: Record<string, unknown>) =>
      JSON.stringify({ type, timestamp: `2026-11-0${time}Z`, payload });
    const context = (time: string, turn_id: string, model: string) =>
      line("turn_context", time, { turn_id, model });
    const tier = (time: string, service_tier: string) =>
      line("event_msg", time, {
        type: "thread_settings_applied",
        thread_settings: { service_tier },
      });
    const request = (time: string, usage: unknown) => line("token_usage_record", time, { usage });
    const snapshot = (time: string, last: unknown, total: unknown) =>
      line("event_msg", time, {
        type: "token_count",
        info: { last_token_usage: last, total_token_usage: total },
      });
    const parsed = [
      line("session_meta", "1T23:59:50", { id: "session-a", model_provider: "openai" }),
      context("1T23:59:50", "turn-1", "gpt-6-sol"),
      request("1T23:59:51", counters(100, 20)),
      snapshot("1T23:59:52", counters(100, 20), counters(100, 20)),
      // One interrupted turn whose requests straddle midnight.
      request("1T23:59:59", counters(150, 10)),
      request("2T00:00:01", counters(50, 5)),
      tier("2T00:00:02", "priority"),
      context("2T00:00:02", "turn-2", "gpt-6-astra"),
      request("2T00:00:03", counters(50, 5)),
      request("2T00:00:04", counters(30, 5)),
      tier("2T00:00:05", "default"),
      context("2T00:00:05", "turn-3", "gpt-6-sol"),
      request("2T00:00:06", counters(200, 30)),
      snapshot("2T00:00:07", counters(200, 30), counters(580, 75)),
    ].flatMap((value) => parseCodexRecords(value, state));

    const at = (time: string) => Date.parse(`2026-11-0${time}Z`);
    expect(
      parsed.map((record) => ({
        tokens: totalTokens(record.totals),
        model: record.model,
        speed: record.speed,
        timestampMs: record.timestampMs,
        unresolvedServiceTierTurnId: record.unresolvedServiceTierTurnId,
      })),
    ).toEqual([
      {
        tokens: 120,
        model: "gpt-6-sol",
        speed: "standard",
        timestampMs: at("1T23:59:52"),
        unresolvedServiceTierTurnId: "turn-1",
      },
      {
        tokens: 160,
        model: "gpt-6-sol",
        speed: "standard",
        timestampMs: at("1T23:59:59"),
        unresolvedServiceTierTurnId: "turn-1",
      },
      {
        tokens: 55,
        model: "gpt-6-sol",
        speed: "standard",
        timestampMs: at("2T00:00:01"),
        unresolvedServiceTierTurnId: "turn-1",
      },
      {
        tokens: 55,
        model: "gpt-6-astra",
        speed: "fast",
        timestampMs: at("2T00:00:03"),
        unresolvedServiceTierTurnId: undefined,
      },
      {
        tokens: 35,
        model: "gpt-6-astra",
        speed: "fast",
        timestampMs: at("2T00:00:04"),
        unresolvedServiceTierTurnId: undefined,
      },
      {
        tokens: 230,
        model: "gpt-6-sol",
        speed: "standard",
        timestampMs: at("2T00:00:07"),
        unresolvedServiceTierTurnId: undefined,
      },
    ]);
    expect(state.malformedRecords).toBe(0);
  });

  it("bills request-ledger usage through resumed context counters and compaction", () => {
    const state = initialCodexScanState();
    const request = (response_id: string, usage: unknown) =>
      JSON.stringify({
        type: "token_usage_record",
        timestamp: "2026-08-01T05:17:45.000Z",
        payload: { response_id, usage },
      });
    parseCodexLine(sessionMeta, state);
    parseCodexLine(turnContext, state);
    parseCodexLine(counted(counters(100, 20), counters(1000, 200)), state);
    // Resume restores older context counters, while the request ledger continues.
    expect(
      parseCodexLine(request("response-1", counters(80, 10)), state)?.totals.outputTokens,
    ).toBe(10);
    expect(parseCodexLine(counted(counters(80, 10), counters(580, 110)), state)).toBeNull();
    // Rate-limit refreshes repeat the snapshot without another request.
    expect(parseCodexLine(counted(counters(80, 10), counters(580, 110)), state)).toBeNull();
    expect(
      parseCodexLine(request("compaction", counters(90, 15)), state)?.totals.outputTokens,
    ).toBe(15);
    parseCodexLine(turnContext, state);
    expect(
      parseCodexLine(counted({ ...counters(0, 0), total_tokens: 40 }, counters(580, 110)), state),
    ).toBeNull();
    expect(parseCodexLine(request("response-2", counters(30, 5)), state)?.totals.outputTokens).toBe(
      5,
    );
    expect(parseCodexLine(counted(counters(30, 5), counters(610, 115)), state)).toBeNull();
    expect(state.malformedRecords).toBe(0);
    // A later turn from an older CLI can still report usage through snapshots alone.
    parseCodexLine(turnContext, state);
    expect(
      parseCodexLine(counted(counters(20, 2), counters(630, 117)), state)?.totals.outputTokens,
    ).toBe(2);
    expect(
      parseCodexLine(request("interrupted", counters(40, 4)), state)?.totals.outputTokens,
    ).toBe(4);
    parseCodexLine(turnContext, state);
    expect(
      parseCodexLine(counted(counters(10, 1), counters(680, 122)), state)?.totals.outputTokens,
    ).toBe(1);
    expect(parseCodexLine(request("", counters(15, 3)), state)).toBeNull();
    parseCodexLine(turnContext, state);
    const transition = parseCodexRecords(request("upgraded", counters(25, 5)), state);
    expect(transition.map((record) => record.totals.outputTokens)).toEqual([3, 5]);
    expect(parseCodexLine(counted(counters(25, 5), counters(720, 130)), state)).toBeNull();
    expect(parseCodexLine(request("", counters(10, 1)), state)).toBeNull();
    expect(
      parseCodexLine(counted(counters(10, 1), counters(730, 131)), state)?.totals.outputTokens,
    ).toBe(1);
    expect(parseCodexLine(counted(counters(10, 1), counters(730, 131)), state)).toBeNull();
    expect(state.malformedRecords).toBe(0);
  });

  it("bills the first request after a resume restarts the cumulative counters", () => {
    const state = initialCodexScanState();
    parseCodexLine(turnContext, state);
    parseCodexLine(counted(counters(100, 20), counters(100, 20)), state);
    expect(
      parseCodexLine(counted(counters(30, 5), counters(30, 5)), state)?.totals.outputTokens,
    ).toBe(5);
    expect(
      parseCodexLine(counted(counters(10, 2), counters(40, 7)), state)?.totals.outputTokens,
    ).toBe(2);
    expect(codexUsageFormat.readMalformedRecords?.(state).length).toBe(0);
  });


  it("carries the credit balance through to reconciliation, which prices the drop", () => {
    const state = initialCodexScanState();
    parseCodexLine(sessionMeta, state);
    parseCodexLine(turnContext, state);

    const tokenCountWithCredits = (inputTokens: number, outputTokens: number, balance: string) =>
      JSON.stringify({
        timestamp: "2026-08-01T05:00:00.000Z",
        payload: {
          type: "token_count",
          rate_limits: {
            credits: {
              hasCredits: true,
              unlimited: false,
              balance,
            },
          },
          info: {
            last_token_usage: {
              input_tokens: inputTokens,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: outputTokens,
              reasoning_output_tokens: 0,
            },
          },
        },
      });

    const first = parseCodexLine(tokenCountWithCredits(100, 10, "1175.3435"), state);
    const second = parseCodexLine(tokenCountWithCredits(200, 20, "1175.3083"), state);
    expect(first?.creditBalance).toBe(1175.3435);
    expect(second?.creditBalance).toBe(1175.3083);

    // The first balance is the baseline; the second turn consumed 0.0352 credits.
    const [file] = reconcileCodexCreditUsage([
      { path: "rollout.jsonl", records: [first!, second!] },
    ]);
    expect(file?.records.map((record) => record.credits)).toEqual([0, 0.0352]);
    expect(file?.records[0]?.reportedCostUsd).toBeNull();
    expect(file?.records[1]?.reportedCostUsd).toBeCloseTo(0.0352 * 0.04);
  });

  it("skips a repeated token payload even when its balance changed", () => {
    const state = initialCodexScanState();
    parseCodexLine(turnContext, state);
    const tokenCountWithCredits = (inputTokens: number, balance: string) =>
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-08-01T05:00:00.000Z",
        payload: {
          type: "token_count",
          rate_limits: { credits: { balance } },
          info: {
            last_token_usage: {
              input_tokens: inputTokens,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 10,
              reasoning_output_tokens: 0,
            },
          },
        },
      });

    expect(parseCodexLine(tokenCountWithCredits(100, "100"), state)).not.toBeNull();
    expect(parseCodexLine(tokenCountWithCredits(100, "90"), state)).toBeNull();
    expect(parseCodexLine(tokenCountWithCredits(200, "80"), state)?.creditBalance).toBe(80);
  });

  it("reconciles credit balances across request-ledger turns without double-billing tokens", () => {
    const state = initialCodexScanState();
    const request = (timestamp: string, response_id: string, usage: unknown) =>
      JSON.stringify({
        type: "token_usage_record",
        timestamp,
        payload: { response_id, usage },
      });
    const snapshot = (timestamp: string, last: unknown, total: unknown, balance: string) =>
      JSON.stringify({
        type: "event_msg",
        timestamp,
        payload: {
          type: "token_count",
          rate_limits: { credits: { hasCredits: true, unlimited: false, balance } },
          info: { last_token_usage: last, total_token_usage: total },
        },
      });

    const raw = [
      sessionMeta,
      turnContext,
      request("2026-08-01T05:17:45.000Z", "resp-1", counters(100, 10)),
      snapshot("2026-08-01T05:17:45.100Z", counters(100, 10), counters(100, 10), "100"),
      // Rate-limit refresh before the next request must not steal another rollout's spend.
      snapshot("2026-08-01T05:17:46.000Z", counters(100, 10), counters(100, 10), "95"),
      turnContext,
      request("2026-08-01T05:18:00.000Z", "resp-2", counters(200, 20)),
      snapshot("2026-08-01T05:18:00.100Z", counters(200, 20), counters(300, 30), "90"),
    ].flatMap((line) => parseCodexRecords(line, state));

    expect(raw.reduce((sum, rec) => sum + totalTokens(rec.totals), 0)).toBe(330);

    const deduped = dedupeWithinFile(raw);
    expect(deduped).toHaveLength(2);
    expect(deduped.map((rec) => rec.creditBalance)).toEqual([100, 90]);

    const [reconciled] = reconcileCodexCreditUsage([{ path: "rollout.jsonl", records: raw }]);
    expect(reconciled?.records).toHaveLength(2);
    expect(
      reconciled?.records.map((rec) => ({
        input: rec.totals.uncachedInputTokens,
        output: rec.totals.outputTokens,
        creditBalance: rec.creditBalance,
        credits: rec.credits,
        reportedCostUsd: rec.reportedCostUsd,
      })),
    ).toEqual([
      { input: 100, output: 10, creditBalance: 100, credits: 0, reportedCostUsd: null },
      {
        input: 200,
        output: 20,
        creditBalance: 90,
        credits: 10,
        reportedCostUsd: expect.closeTo(0.4, 9),
      },
    ]);

    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-01",
      rates: OFFICIAL_MODEL_RATES,
    });
    for (const rec of reconciled!.records) aggregator.add(rec, "/codex/sessions");
    const { buckets, duplicatesDropped } = aggregator.finish();
    expect(duplicatesDropped).toBe(0);
    expect(buckets.reduce((sum, bucket) => sum + bucket.records, 0)).toBe(2);
    expect(buckets.reduce((sum, bucket) => sum + totalTokens(bucket.totals), 0)).toBe(330);
    const creditBucket = buckets.find((bucket) => (bucket.credits ?? 0) > 0);
    expect(creditBucket).toMatchObject({
      records: 1,
      credits: 10,
      costUsd: expect.closeTo(0.4, 9),
      costSource: "providerReported",
    });
  });

  it("orders concurrent request-ledger credit reconciliation by snapshot time while bucketing by request time", () => {
    const request = (timestamp: string, response_id: string, usage: unknown) =>
      JSON.stringify({
        type: "token_usage_record",
        timestamp,
        payload: { response_id, usage },
      });
    const snapshot = (timestamp: string, last: unknown, total: unknown, balance: string) =>
      JSON.stringify({
        type: "event_msg",
        timestamp,
        payload: {
          type: "token_count",
          rate_limits: { credits: { hasCredits: true, unlimited: false, balance } },
          info: { last_token_usage: last, total_token_usage: total },
        },
      });
    const meta = (id: string) =>
      JSON.stringify({
        type: "session_meta",
        timestamp: "2026-08-01T00:00:00.000Z",
        payload: { type: "session_meta", id, model_provider: "openai" },
      });
    const parseRollout = (lines: readonly string[]) => {
      const state = initialCodexScanState();
      return lines.flatMap((line) => parseCodexRecords(line, state));
    };

    const rolloutA = parseRollout([
      meta("session-a"),
      turnContext,
      request("2026-08-01T00:00:30.000Z", "resp-base", counters(100, 10)),
      snapshot("2026-08-01T00:00:31.000Z", counters(100, 10), counters(100, 10), "100"),
      turnContext,
      // Interrupted request without a credit snapshot stays untouched between snapshots.
      request("2026-08-01T00:00:45.000Z", "resp-uncredited", counters(50, 5)),
      turnContext,
      request("2026-08-01T00:01:00.000Z", "resp-a", counters(1_000, 100)),
      snapshot("2026-08-01T00:01:03.000Z", counters(1_000, 100), counters(1_150, 115), "90"),
    ]);
    const rolloutB = parseRollout([
      meta("session-b"),
      turnContext,
      request("2026-08-01T00:01:01.000Z", "resp-b", counters(1_000, 100)),
      snapshot("2026-08-01T00:01:02.000Z", counters(1_000, 100), counters(1_000, 100), "95"),
    ]);

    const reconciled = reconcileCodexCreditUsage([
      { path: "rollout-a.jsonl", records: rolloutA },
      { path: "rollout-b.jsonl", records: rolloutB },
    ]);
    const [fileA, fileB] = reconciled;
    expect(fileA?.records).toHaveLength(3);
    expect(fileB?.records).toHaveLength(1);

    const uncredited = fileA?.records[1];
    expect(uncredited).toMatchObject({
      timestampMs: Date.parse("2026-08-01T00:00:45.000Z"),
      reportedCostUsd: null,
    });
    expect(uncredited?.credits).toBeUndefined();
    expect(uncredited?.creditBalance).toBeUndefined();

    const recordA = fileA?.records[2];
    const recordB = fileB?.records[0];
    expect(recordA).toMatchObject({
      timestampMs: Date.parse("2026-08-01T00:01:00.000Z"),
      creditBalance: 90,
      creditBalanceTimestampMs: Date.parse("2026-08-01T00:01:03.000Z"),
      credits: 5,
      reportedCostUsd: expect.closeTo(0.2, 9),
    });
    expect(recordB).toMatchObject({
      timestampMs: Date.parse("2026-08-01T00:01:01.000Z"),
      creditBalance: 95,
      creditBalanceTimestampMs: Date.parse("2026-08-01T00:01:02.000Z"),
      credits: 5,
      reportedCostUsd: expect.closeTo(0.2, 9),
    });

    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-01",
      resolution: "hour",
      sinceTimeMs: Date.parse("2026-08-01T00:00:50.000Z"),
      untilTimeMs: Date.parse("2026-08-01T00:01:02.000Z"),
      rates: OFFICIAL_MODEL_RATES,
    });
    for (const file of reconciled) {
      for (const rec of file.records) aggregator.add(rec, "/codex/sessions");
    }
    const { buckets } = aggregator.finish();
    // Both requests remain in [00:00:50, 00:01:02) via their ledger timestamps even though A's snapshot was 00:01:03.
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({
      records: 2,
      credits: 10,
      costUsd: expect.closeTo(0.4, 9),
      costSource: "providerReported",
    });
  });

  it("orders concurrent request-ledger credit reconciliation by snapshot time while bucketing by request time", () => {
    const request = (timestamp: string, response_id: string, usage: unknown) =>
      JSON.stringify({
        type: "token_usage_record",
        timestamp,
        payload: { response_id, usage },
      });
    const snapshot = (timestamp: string, last: unknown, total: unknown, balance: string) =>
      JSON.stringify({
        type: "event_msg",
        timestamp,
        payload: {
          type: "token_count",
          rate_limits: { credits: { hasCredits: true, unlimited: false, balance } },
          info: { last_token_usage: last, total_token_usage: total },
        },
      });
    const meta = (id: string) =>
      JSON.stringify({
        type: "session_meta",
        timestamp: "2026-08-01T00:00:00.000Z",
        payload: { type: "session_meta", id, model_provider: "openai" },
      });
    const parseRollout = (lines: readonly string[]) => {
      const state = initialCodexScanState();
      return lines.flatMap((line) => parseCodexRecords(line, state));
    };

    const rolloutA = parseRollout([
      meta("session-a"),
      turnContext,
      request("2026-08-01T00:00:30.000Z", "resp-base", counters(100, 10)),
      snapshot("2026-08-01T00:00:31.000Z", counters(100, 10), counters(100, 10), "100"),
      turnContext,
      // Interrupted request without a credit snapshot stays untouched between snapshots.
      request("2026-08-01T00:00:45.000Z", "resp-uncredited", counters(50, 5)),
      turnContext,
      request("2026-08-01T00:01:00.000Z", "resp-a", counters(1_000, 100)),
      snapshot("2026-08-01T00:01:03.000Z", counters(1_000, 100), counters(1_150, 115), "90"),
    ]);
    const rolloutB = parseRollout([
      meta("session-b"),
      turnContext,
      request("2026-08-01T00:01:01.000Z", "resp-b", counters(1_000, 100)),
      snapshot("2026-08-01T00:01:02.000Z", counters(1_000, 100), counters(1_000, 100), "95"),
    ]);

    const reconciled = reconcileCodexCreditUsage([
      { path: "rollout-a.jsonl", records: rolloutA },
      { path: "rollout-b.jsonl", records: rolloutB },
    ]);
    const [fileA, fileB] = reconciled;
    expect(fileA?.records).toHaveLength(3);
    expect(fileB?.records).toHaveLength(1);

    const uncredited = fileA?.records[1];
    expect(uncredited).toMatchObject({
      timestampMs: Date.parse("2026-08-01T00:00:45.000Z"),
      reportedCostUsd: null,
    });
    expect(uncredited?.credits).toBeUndefined();
    expect(uncredited?.creditBalance).toBeUndefined();

    const recordA = fileA?.records[2];
    const recordB = fileB?.records[0];
    expect(recordA).toMatchObject({
      timestampMs: Date.parse("2026-08-01T00:01:00.000Z"),
      creditBalance: 90,
      creditBalanceTimestampMs: Date.parse("2026-08-01T00:01:03.000Z"),
      credits: 5,
      reportedCostUsd: expect.closeTo(0.2, 9),
    });
    expect(recordB).toMatchObject({
      timestampMs: Date.parse("2026-08-01T00:01:01.000Z"),
      creditBalance: 95,
      creditBalanceTimestampMs: Date.parse("2026-08-01T00:01:02.000Z"),
      credits: 5,
      reportedCostUsd: expect.closeTo(0.2, 9),
    });

    const aggregator = new UsageAggregator({
      timeZone: "UTC",
      sinceDay: "2026-08-01",
      untilDay: "2026-08-01",
      resolution: "hour",
      sinceTimeMs: Date.parse("2026-08-01T00:00:50.000Z"),
      untilTimeMs: Date.parse("2026-08-01T00:01:02.000Z"),
      rates: OFFICIAL_MODEL_RATES,
    });
    for (const file of reconciled) {
      for (const rec of file.records) aggregator.add(rec, "/codex/sessions");
    }
    const { buckets } = aggregator.finish();
    // Both requests remain in [00:00:50, 00:01:02) 
  it("reconciles one account balance across concurrent rollouts and excludes auto-review", () => {
    const makeRecord = (model: string, timestampMs: number, creditBalance: number) => ({
      provider: "codex" as const,
      timestampMs,
      model,
      sessionId: model,
      totals: {
        uncachedInputTokens: 1,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
      },
      reportedCostUsd: null,
      credits: null,
      creditBalance,
      speed: "standard" as const,
      dedupeKey: null,
    });

    const reconciled = reconcileCodexCreditUsage([
      {
        path: "parent.jsonl",
        records: [makeRecord("gpt-5.6-sol", 1, 2500), makeRecord("gpt-5.6-sol", 2, 2000)],
      },
      {
        path: "child.jsonl",
        records: [
          makeRecord("gpt-5.6-sol", 2, 2000),
          makeRecord("codex-auto-review", 3, 2000),
          makeRecord("gpt-5.6-sol", 4, 1169),
        ],
      },
    ]);

    const records = reconciled.flatMap((file) => file.records);
    expect(records.map((record) => record.credits)).toEqual([0, 500, 0, 0, 831]);
    expect(records[0]?.reportedCostUsd).toBeNull();
    expect(records[2]?.reportedCostUsd).toBeNull();
    expect(records.find((record) => record.model === "codex-auto-review")).toMatchObject({
      credits: 0,
      reportedCostUsd: 0,
    });
    expect(records.reduce((sum, record) => sum + (record.credits ?? 0), 0)).toBe(1331);
    expect(records.reduce((sum, record) => sum + (record.reportedCostUsd ?? 0), 0)).toBeCloseTo(
      1331 * 0.04,
    );
  });

  it("reconciles a home's live and archived sessions as one balance timeline", () => {
    const makeRecord = (sessionId: string, timestampMs: number, creditBalance: number) => ({
      provider: "codex" as const,
      timestampMs,
      model: "gpt-6-sol",
      sessionId,
      totals: {
        uncachedInputTokens: 1,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
      },
      reportedCostUsd: null,
      credits: null,
      creditBalance,
      speed: "standard" as const,
      dedupeKey: null,
    });
    const dirs = [
      { provider: "codex", dir: "/home/a/.codex/sessions" },
      { provider: "codex", dir: "/home/a/.codex/archived_sessions" },
      { provider: "codex", dir: "/home/b/.codex/sessions" },
      { provider: "claude", dir: "/home/a/.claude/projects" },
    ];
    const claudeFiles = [{ path: "claude.jsonl", records: [] }];
    const reconciled = reconcileCodexCreditUsageByHome(dirs, [
      [{ path: "live.jsonl", records: [makeRecord("live", 2, 100), makeRecord("live", 4, 91)] }],
      [{ path: "old.jsonl", records: [makeRecord("old", 1, 100), makeRecord("old", 3, 91)] }],
      [{ path: "b.jsonl", records: [makeRecord("b", 1, 50), makeRecord("b", 2, 40)] }],
      claudeFiles,
    ]);

    const credits = (index: number) =>
      reconciled[index]!.flatMap((file) => file.records).reduce(
        (sum, record) => sum + (record.credits ?? 0),
        0,
      );
    // One 9-credit drop, seen from both directories of home a, counts once.
    expect(credits(0) + credits(1)).toBe(9);
    // Another home is another account with its own baseline.
    expect(credits(2)).toBe(10);
    expect(reconciled[3]).toBe(claudeFiles);
  });

  it("excludes codex-auto-review turns at parse time", () => {
    const state = initialCodexScanState();
    const autoReviewContext = JSON.stringify({
      type: "turn_context",
      timestamp: "2026-08-01T05:17:42.694Z",
      payload: { type: "turn_context", model: "codex-auto-review" },
    });
    parseCodexLine(autoReviewContext, state);
    const record = parseCodexLine(tokenCount(100, 0, 10, 0), state);
    expect(record).not.toBeNull();
    expect(record?.model).toBe("codex-auto-review");
    expect(record?.credits).toBe(0);
    expect(record?.reportedCostUsd).toBe(0);
  });
  // A forked/subagent rollout opens with the parent's history copied in and
  // every line re-stamped to the fork instant, then the ancestors' session
  // metas. Counting those again multiplied usage ~1.85x on real data.
  describe("forked rollouts", () => {
    const meta = (overrides: {
      id: string;
      timestamp: string;
      forkedFromId?: string;
      spawnParentId?: string;
    }) =>
      JSON.stringify({
        type: "session_meta",
        timestamp: overrides.timestamp,
        payload: {
          type: "session_meta",
          id: overrides.id,
          ...(overrides.forkedFromId === undefined
            ? {}
            : { forked_from_id: overrides.forkedFromId }),
          ...(overrides.spawnParentId === undefined
            ? {}
            : {
                source: {
                  subagent: { thread_spawn: { parent_thread_id: overrides.spawnParentId } },
                },
              }),
        },
      });
    const stamped = (timestamp: string, line: string) => {
      const parsed = JSON.parse(line) as { timestamp: string };
      parsed.timestamp = timestamp;
      return JSON.stringify(parsed);
    };

    it("drops the re-stamped copied burst and keeps the first real event", () => {
      const state = initialCodexScanState();
      const forkInstant = "2026-08-01T05:00:00.000Z";
      parseCodexLine(meta({ id: "child", timestamp: forkInstant, forkedFromId: "parent" }), state);
      parseCodexLine(meta({ id: "parent", timestamp: forkInstant }), state);
      parseCodexLine(stamped(forkInstant, turnContext), state);

      expect(
        parseCodexLine(
          stamped("2026-08-01T05:00:00.001Z", counted(counters(100, 10), counters(100, 10))),
          state,
        ),
      ).toBeNull();
      expect(
        parseCodexLine(
          stamped("2026-08-01T05:00:00.002Z", counted(counters(200, 20), counters(300, 30))),
          state,
        ),
      ).toBeNull();

      const real = parseCodexLine(
        stamped("2026-08-01T05:00:06.000Z", counted(counters(200, 20), counters(500, 50))),
        state,
      );
      expect(real).not.toBeNull();
      expect(real?.sessionId).toBe("child");
      expect(real?.totals.outputTokens).toBe(20);

      const next = parseCodexLine(
        stamped("2026-08-01T05:00:06.100Z", counted(counters(400, 40), counters(900, 90))),
        state,
      );
      expect(next).not.toBeNull();
      expect(codexUsageFormat.readMalformedRecords?.(state).length).toBe(0);
    });

    it("recognizes subagent spawns without forked_from_id", () => {
      const state = initialCodexScanState();
      const spawnInstant = "2026-08-01T05:00:00.000Z";
      parseCodexLine(
        meta({ id: "child", timestamp: spawnInstant, spawnParentId: "parent" }),
        state,
      );
      parseCodexLine(stamped(spawnInstant, turnContext), state);
      expect(
        parseCodexLine(stamped("2026-08-01T05:00:00.001Z", tokenCount(100, 0, 10, 0)), state),
      ).toBeNull();
    });
  });
});
