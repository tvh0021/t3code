import { describe, expect, it } from "@effect/vitest";

import {
  decodeScanCache,
  makeScanCacheWriter,
  type CachedFile,
  type ScanCache,
} from "./usageScanCache.ts";
import type { CreditedUsageRecord as UsageRecord } from "./usageAggregation.ts";

import { TEST_FORMAT_MAP } from "./usageTestFormats.ts";
import { initialCodexScanState, parseCodexLine } from "../provider/Drivers/codexUsage.ts";

const parse = (parts: Iterable<string>) => JSON.parse([...parts].join(""));

function record(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    provider: "claude",
    timestampMs: 1_786_000_000_000,
    model: "claude-fable-5",
    sessionId: "session-a",
    totals: {
      uncachedInputTokens: 2,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    reportedCostUsd: null,
    speed: "standard",
    dedupeKey: "msg_1:",
    ...overrides,
  };
}

function position(overrides: Partial<CachedFile["position"]> = {}): CachedFile["position"] {
  return {
    resumeOffset: 120,
    guardLength: 64,
    guardHash: 0xdeadbeef,
    state: null,
    ...overrides,
  };
}

function cacheWith(entries: readonly [string, number, readonly UsageRecord[]][]): ScanCache {
  const cache: ScanCache = new Map();
  for (const [path, mtimeMs, records] of entries) {
    cache.set(path, {
      size: records.length * 10,
      mtimeMs,
      provider: "claude",
      records,
      tailRecords: [],
      malformedRecords: [],
      position: position(),
    });
  }
  return cache;
}

describe("scan cache round trip", () => {
  it("restores cached history unchanged except for Claude local placeholders", () => {
    const original = cacheWith([
      [
        "/a.jsonl",
        100,
        [
          record(),
          record({
            dedupeKey: "msg_2:",
            model: "claude-opus-5-5",
            speed: "fast",
            cacheCreation1hTokens: 8,
          }),
        ],
      ],
      [
        "/b.jsonl",
        200,
        [
          record({
            sessionId: "session-b",
            reportedCostUsd: 1.5,
            credits: 0.25,
            unresolvedServiceTierTurnId: "turn-b",
          }),
        ],
      ],
    ]);
    original.set("/grok.jsonl", {
      size: 40,
      malformedRecords: [1, 2],
      mtimeMs: 300,
      provider: "grok",
      records: [
        record({
          provider: "grok",
          model: "grok-4.5-build",
          modelCalls: 8,
          dedupeKey: "s:p:grok-4.5-build",
        }),
        record({ provider: "grok", model: "<synthetic>", dedupeKey: "s:p:<synthetic>" }),
      ],
      tailRecords: [record({ provider: "grok", model: "<synthetic>", dedupeKey: null })],
      position: position({ fileId: "2049:131", resumeOffset: 30, guardLength: 30, guardHash: 123 }),
    });
    const state = initialCodexScanState();
    for (const line of [
      { type: "session_meta", payload: { id: "session-c", model_provider: "openai" } },
      { type: "turn_context", payload: { model: "gpt-6-astra", turn_id: "native-turn" } },
      {
        type: "event_msg",
        timestamp: "2026-08-01T10:00:00Z",
        payload: {
          type: "token_count",
          info: { last_token_usage: { input_tokens: 1, output_tokens: 2 } },
        },
      },
    ])
      parseCodexLine(JSON.stringify(line), state);
    const pending = {
      ...record({
        provider: "codex",
        model: "gpt-6-astra",
        sessionId: "session-c",
        dedupeKey: null,
      }),
      unresolvedServiceTierTurnId: "native-turn",
    };
    const pendingTail = { ...pending, unresolvedServiceTierTurnId: "native-tail" };
    original.set("/codex.jsonl", {
      size: 80,
      malformedRecords: [1, 2, 3],
      mtimeMs: 400,
      provider: "codex",
      records: [
        record({
          provider: "codex",
          model: "gpt-6-astra",
          rateModel: "gpt-6",
          dedupeKey: null,
          speed: "ultrafast",
        }),
        record({
          provider: "codex",
          model: "gpt-6-astra",
          dedupeKey: null,
          creditBalance: 1169.5,
          creditBalanceTimestampMs: 1_786_000_001_000,
        }),
        record({
          provider: "codex",
          model: "gpt-6-astra",
          dedupeKey: '["codex","session-c","resp-1"]',
          creditBalance: 1159.5,
          creditBalanceTimestampMs: 1_786_000_003_000,
        }),
        pending,
      ],
      tailRecords: [pendingTail],
      position: position({ state }),
    });

    original.set("/a.jsonl", {
      ...original.get("/a.jsonl")!,
      tailRecords: [record({ dedupeKey: "msg_tail:" })],
    });
    const claude = original.get("/a.jsonl")!;
    const cached = new Map(original);
    cached.set("/a.jsonl", {
      ...claude,
      records: [...claude.records, record({ model: "<synthetic>" })],
      tailRecords: [
        ...claude.tailRecords,
        record({ model: "<synthetic>", dedupeKey: "msg_tail:" }),
      ],
    });
    const restored = decodeScanCache(parse(makeScanCacheWriter()(cached, {})), TEST_FORMAT_MAP);

    expect(restored.size).toBe(4);
    expect(restored).toEqual(original);
    const encoded = parse(makeScanCacheWriter()(original, {}));
    const { mt: _dates, ...undated } = encoded.files["/codex.jsonl"]!;
    const reparsed = decodeScanCache(
      { ...encoded, files: { ...encoded.files, "/codex.jsonl": undated } },
      TEST_FORMAT_MAP,
    ).get("/codex.jsonl")!;
    expect(reparsed.size).toBe(-1);
    expect(reparsed.position.resumeOffset).toBe(0);
    expect(reparsed.records).toEqual(original.get("/codex.jsonl")!.records);
    expect(reparsed.malformedRecords).toEqual([]);
  });

  it.each([5, 6, 7, 8, 10, 11, 12, 13])(
    "retains v%s history and compatible positions but invalidates obsolete state",
    (version) => {
      const original = cacheWith([["/gone.jsonl", 100, [record({ speed: "fast" })]]]);
      original.set("/gone-codex.jsonl", {
        ...original.get("/gone.jsonl")!,
        provider: "codex",
        malformedRecords: [1],
        records: [record({ provider: "codex", speed: "fast", dedupeKey: null })],
        position: position({
          state: {
            ...(version >= 6 ? initialCodexScanState() : {}),
            model: "gpt-6-astra",
            speed: "fast",
            sessionId: "session-a",
            lastUsageSignature: null,
            sawSessionMeta: true,
            suppressingForkCopies: false,
            forkCopyAnchorMs: 0,
          },
        }),
      });
      original.set("/gone-pi.jsonl", {
        ...original.get("/gone.jsonl")!,
        size: 256,
        provider: "pi",
        records: [record({ provider: "pi", model: "anthropic/claude-fable-5" })],
        malformedRecords: [1, 2, 3],
        position: position({ state: { sessionId: "session-a" } }),
      });
      const cleanCodex = {
        ...original.get("/gone-codex.jsonl")!,
        malformedRecords: [],
      };
      original.set("/clean-codex.jsonl", cleanCodex);
      const encoded = parse(makeScanCacheWriter()(original, {}));
      const entry = encoded.files["/gone.jsonl"]!;
      const legacy = {
        ...encoded,
        version,
        files: {
          ...encoded.files,
          "/gone.jsonl": {
            s: entry.s,
            m: entry.m,
            p: entry.p,
            r: entry.r,
            t: entry.t,
            o: entry.o,
            gl: entry.gl,
            gh: entry.gh,
            cs: entry.cs,
          },
        },
      };

      const restored = decodeScanCache(JSON.parse(JSON.stringify(legacy)), TEST_FORMAT_MAP);
      expect(restored.get("/gone.jsonl")).toEqual(
        version >= 13
          ? original.get("/gone.jsonl")
          : {
              ...original.get("/gone.jsonl"),
              size: -1,
              position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
            },
      );
      expect(restored.get("/gone-codex.jsonl")).toEqual({
        ...original.get("/gone-codex.jsonl"),
        size: -1,
        position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
      });
      expect(restored.get("/clean-codex.jsonl")).toEqual({
        ...cleanCodex,
        size: -1,
        position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
      });
      expect(restored.get("/gone-pi.jsonl")).toEqual(
        version >= 6
          ? original.get("/gone-pi.jsonl")
          : {
              ...original.get("/gone-pi.jsonl"),
              size: -1,
              position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
            },
      );
    },
  );

  it("re-parses a v14 Codex entry that skipped records and restarts a clean one when it grows", () => {
    const codex = (malformedRecords: readonly number[]): CachedFile => ({
      size: 10,
      mtimeMs: 100,
      provider: "codex",
      records: [record({ provider: "codex", model: "gpt-6-astra", dedupeKey: null })],
      tailRecords: [],
      malformedRecords,
      position: position({
        state: { ...initialCodexScanState(), model: "gpt-6-astra", sessionId: "session-a" },
      }),
    });
    const original: ScanCache = new Map([
      ["/skipped-codex.jsonl", codex([1])],
      ["/clean-codex.jsonl", codex([])],
    ]);
    const v14 = { ...parse(makeScanCacheWriter()(original, {})), version: 14 };

    const restored = decodeScanCache(JSON.parse(JSON.stringify(v14)), TEST_FORMAT_MAP);
    expect(restored.get("/skipped-codex.jsonl")).toEqual({
      ...codex([1]),
      size: -1,
      position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
    });
    // Served while unchanged, but its state predates the latest snapshot time, so it cannot resume.
    expect(restored.get("/clean-codex.jsonl")).toEqual({
      ...codex([]),
      position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
    });
    // The migrated entries persist without a state and load again under the current version.
    expect(decodeScanCache(parse(makeScanCacheWriter()(restored, {})), TEST_FORMAT_MAP)).toEqual(
      restored,
    );
  });

  it("restarts a grown v15 Codex entry, whose baseline time can be older than its totals", () => {
    const request = {
      input_tokens: 100,
      cached_input_tokens: 0,
      cache_write_input_tokens: 0,
      output_tokens: 20,
      reasoning_output_tokens: 0,
      total_tokens: 120,
    };
    const entry: CachedFile = {
      size: 10,
      mtimeMs: 100,
      provider: "codex",
      records: [record({ provider: "codex", model: "gpt-6-astra", dedupeKey: null })],
      tailRecords: [],
      malformedRecords: [],
      position: position({
        state: {
          ...initialCodexScanState(),
          model: "gpt-6-astra",
          lastCumulativeUsage: request,
          latestCumulativeAtMs: 1_786_000_000_000,
        },
      }),
    };
    const current = parse(makeScanCacheWriter()(new Map([["/codex.jsonl", entry]]), {}));

    expect(
      decodeScanCache({ ...current, version: 15 }, TEST_FORMAT_MAP).get("/codex.jsonl"),
    ).toEqual({
      ...entry,
      position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
    });
    expect(decodeScanCache(current, TEST_FORMAT_MAP).get("/codex.jsonl")).toEqual(entry);
  });

  it("re-parses a Claude transcript cached before 1-hour cache writes were counted", () => {
    const original = cacheWith([["/claude.jsonl", 100, [record()]]]);
    const v12 = { ...parse(makeScanCacheWriter()(original, {})), version: 12 };

    const restored = decodeScanCache(JSON.parse(JSON.stringify(v12)), TEST_FORMAT_MAP);
    expect(restored.get("/claude.jsonl")).toEqual({
      ...original.get("/claude.jsonl"),
      size: -1,
      position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
    });
  });

  it.each(["s:p:grok-4.5", "s:p:1786000000000:grok-4.5"])(
    "re-parses v16 Grok transcripts with key %s",
    (dedupeKey) => {
      const original = cacheWith([
        ["/grok/updates.jsonl", 100, [record({ provider: "grok", model: "grok-4.5", dedupeKey })]],
      ]);
      original.set("/grok/updates.jsonl", {
        ...original.get("/grok/updates.jsonl")!,
        provider: "grok",
      });
      const encoded = parse(makeScanCacheWriter()(original, {}));
      const restored = decodeScanCache({ ...encoded, version: 16 }, TEST_FORMAT_MAP);
      expect(restored.get("/grok/updates.jsonl")).toEqual({
        ...original.get("/grok/updates.jsonl"),
        size: -1,
        position: { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null },
        records: [
          record({ provider: "grok", model: "grok-4.5", dedupeKey: "s:p:1786000000000:grok-4.5" }),
        ],
      });
    },
  );

  it("rewrites only changed entries and still restores the whole cache", () => {
    const write = makeScanCacheWriter();
    const cache = cacheWith([
      ["/a.jsonl", 100, [record()]],
      ["/b.jsonl", 200, [record({ sessionId: "session-b" })]],
    ]);
    cache.set("/b.jsonl", { ...cache.get("/b.jsonl")!, malformedRecords: [1, 2] });
    const sources = { "claude\u0000/projects": { dir: "/projects", volumeId: "1:2" } };
    expect(decodeScanCache(parse(write(cache, { sources })), TEST_FORMAT_MAP)).toEqual(cache);

    cache.set("/b.jsonl", {
      ...cache.get("/b.jsonl")!,
      size: 30,
      malformedRecords: [1, 2, 3, 4],
      records: [record({ sessionId: "session-c", model: "claude-opus-5-5", dedupeKey: "msg_3:" })],
    });
    const document = parse(write(cache, { sources }));
    expect(decodeScanCache(document, TEST_FORMAT_MAP)).toEqual(cache);
    expect(document.sources).toEqual(sources);
  });

  it("treats a corrupt or foreign document as an empty cache", () => {
    expect(decodeScanCache(null, TEST_FORMAT_MAP).size).toBe(0);
    expect(decodeScanCache("nonsense", TEST_FORMAT_MAP).size).toBe(0);
    expect(
      decodeScanCache({ version: 999, models: [], sessions: [], files: {} }, TEST_FORMAT_MAP).size,
    ).toBe(0);
  });

  it("skips malformed file entries but keeps good ones", () => {
    const encoded = parse(makeScanCacheWriter()(cacheWith([["/good.jsonl", 100, [record()]]]), {}));
    const withJunk = {
      ...encoded,
      files: { ...encoded.files, "/bad.jsonl": { s: "nope", m: 1, p: "claude", r: [] } },
    };

    const restored = decodeScanCache(JSON.parse(JSON.stringify(withJunk)), TEST_FORMAT_MAP);
    expect([...restored.keys()]).toEqual(["/good.jsonl"]);
  });

  it("decodes v6-v12 credit tuples, upstream 14-slot v13-v17 rows, and v18 snapshot timestamps while forcing whole-file reparse on undated Codex balances", () => {
    const baseRow = [1_786_000_000_000, 0, 0, 10, 0, 0, 5, 0, null, null, 0, null] as const;
    const savedState = { ...initialCodexScanState(), model: "gpt-6-astra", sessionId: "session-a" };
    const makeDoc = (
      version: number,
      provider: "claude" | "codex",
      row: readonly unknown[],
      tail: readonly (readonly unknown[])[] = [],
    ) => ({
      version,
      models: ["gpt-6-astra"],
      sessions: ["session-a"],
      files: {
        "/entry.jsonl": {
          s: 20,
          m: 100,
          p: provider,
          r: [row],
          t: tail,
          mr: 0,
          o: 10,
          gl: 10,
          gh: 42,
          cs: provider === "codex" ? savedState : null,
        },
      },
    });
    const resetPosition = { resumeOffset: 0, guardLength: 0, guardHash: 0, state: null };

    const v6 = decodeScanCache(makeDoc(6, "codex", [...baseRow, 5, 95]), TEST_FORMAT_MAP);
    expect(v6.get("/entry.jsonl")).toMatchObject({
      size: -1,
      position: resetPosition,
    });
    expect(v6.get("/entry.jsonl")?.records[0]).toMatchObject({
      credits: 5,
      creditBalance: 95,
    });
    expect(v6.get("/entry.jsonl")?.records[0]).not.toHaveProperty("creditBalanceTimestampMs");

    const v12 = decodeScanCache(
      makeDoc(12, "codex", [...baseRow, "turn-1", 5, 95]),
      TEST_FORMAT_MAP,
    );
    expect(v12.get("/entry.jsonl")).toMatchObject({
      size: -1,
      position: resetPosition,
    });
    expect(v12.get("/entry.jsonl")?.records[0]).toMatchObject({
      unresolvedServiceTierTurnId: "turn-1",
      credits: 5,
      creditBalance: 95,
    });

    const preFixV18 = decodeScanCache(
      makeDoc(18, "codex", [...baseRow, "turn-1", 5, 95]),
      TEST_FORMAT_MAP,
    );
    expect(preFixV18.get("/entry.jsonl")).toMatchObject({
      size: -1,
      position: resetPosition,
    });
    expect(preFixV18.get("/entry.jsonl")?.records[0]).toMatchObject({
      unresolvedServiceTierTurnId: "turn-1",
      credits: 5,
      creditBalance: 95,
    });
    expect(preFixV18.get("/entry.jsonl")?.records[0]).not.toHaveProperty(
      "creditBalanceTimestampMs",
    );

    const preFixV18Tail = decodeScanCache(
      makeDoc(18, "codex", [...baseRow], [[...baseRow, null, 5, 95]]),
      TEST_FORMAT_MAP,
    );
    expect(preFixV18Tail.get("/entry.jsonl")).toMatchObject({
      size: -1,
      position: resetPosition,
    });
    expect(preFixV18Tail.get("/entry.jsonl")?.tailRecords[0]).toMatchObject({
      credits: 5,
      creditBalance: 95,
    });

    const upstreamV17 = decodeScanCache(
      makeDoc(17, "claude", [...baseRow, null, 12]),
      TEST_FORMAT_MAP,
    );
    expect(upstreamV17.get("/entry.jsonl")?.records[0]).toMatchObject({
      cacheCreation1hTokens: 12,
    });
    expect(upstreamV17.get("/entry.jsonl")?.records[0]).not.toHaveProperty("credits");

    const v18WithSnapshotTs = decodeScanCache(
      makeDoc(18, "codex", [...baseRow, "turn-1", 5, 95, 0, 1_786_000_003_000]),
      TEST_FORMAT_MAP,
    );
    expect(v18WithSnapshotTs.get("/entry.jsonl")).toMatchObject({
      size: 20,
      position: { resumeOffset: 10, guardLength: 10, guardHash: 42, state: savedState },
    });
    expect(v18WithSnapshotTs.get("/entry.jsonl")?.records[0]).toMatchObject({
      unresolvedServiceTierTurnId: "turn-1",
      credits: 5,
      creditBalance: 95,
      creditBalanceTimestampMs: 1_786_000_003_000,
    });
    expect(v18WithSnapshotTs.get("/entry.jsonl")?.records[0]).not.toHaveProperty(
      "cacheCreation1hTokens",
    );

    const corruptV18 = decodeScanCache(
      makeDoc(18, "codex", [...baseRow, null, 5, 95, 0, "bad-ts"]),
      TEST_FORMAT_MAP,
    );
    expect(corruptV18.has("/entry.jsonl")).toBe(false);

    const forkV18NumericMalformed = makeDoc(18, "codex", [
      ...baseRow,
      "turn-1",
      5,
      95,
      4,
      1_786_000_003_000,
    ]);
    const migratedV18 = decodeScanCache(
      {
        ...forkV18NumericMalformed,
        files: {
          "/entry.jsonl": {
            ...forkV18NumericMalformed.files["/entry.jsonl"],
            mr: 2,
          },
        },
      },
      TEST_FORMAT_MAP,
    );
    expect(migratedV18.get("/entry.jsonl")).toMatchObject({
      size: -1,
      malformedRecords: [],
      position: resetPosition,
    });
    expect(migratedV18.get("/entry.jsonl")?.records[0]).toMatchObject({
      unresolvedServiceTierTurnId: "turn-1",
      credits: 5,
      creditBalance: 95,
      cacheCreation1hTokens: 4,
      creditBalanceTimestampMs: 1_786_000_003_000,
    });
    const reencodedV19 = parse(makeScanCacheWriter()(migratedV18, {}));
    expect(reencodedV19.version).toBe(19);
    expect(decodeScanCache(reencodedV19, TEST_FORMAT_MAP).get("/entry.jsonl")?.records[0]).toEqual(
      migratedV18.get("/entry.jsonl")?.records[0],
    );

    const v19WithModelCalls = decodeScanCache(
      makeDoc(19, "codex", [...baseRow, "turn-1", 5, 95, 4, 1_786_000_003_000, 3]),
      TEST_FORMAT_MAP,
    );
    expect(v19WithModelCalls.get("/entry.jsonl")?.records[0]).toMatchObject({
      unresolvedServiceTierTurnId: "turn-1",
      credits: 5,
      creditBalance: 95,
      cacheCreation1hTokens: 4,
      creditBalanceTimestampMs: 1_786_000_003_000,
      modelCalls: 3,
    });
  });

  it("drops the whole entry when any row is corrupt, forcing a cold re-parse", () => {
    const encoded = parse(
      makeScanCacheWriter()(
        cacheWith([["/a.jsonl", 100, [record(), record({ dedupeKey: "msg_2:" })]]]),
        {},
      ),
    );
    const rows = encoded.files["/a.jsonl"]!.r;
    const poisoned = {
      ...encoded,
      files: {
        "/a.jsonl": {
          ...encoded.files["/a.jsonl"]!,
          r: [rows[0]!, [...rows[1]!.slice(0, 3), "not-a-number", ...rows[1]!.slice(4)]],
        },
      },
    };

    const restored = decodeScanCache(JSON.parse(JSON.stringify(poisoned)), TEST_FORMAT_MAP);
    expect(restored.has("/a.jsonl")).toBe(false);
  });
});
