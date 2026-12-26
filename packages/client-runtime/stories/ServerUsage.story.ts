import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  UsageDay,
  UsageSummary,
  type UsagePricing,
  type UsageSummaryInput,
} from "@t3tools/contracts/usage";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { createServerEnvironmentAtoms } from "../src/state/server.ts";
import { createEnvironmentSessionAtoms } from "../src/state/session.ts";
import * as EnvironmentServers from "../src/state/environmentServers.ts";
import { withLastKnownUsage } from "../src/state/usageSelection.ts";
import {
  atomRegistry,
  awaitAtomSuccess,
  makeAtomRuntime,
  type ClientStoryState,
} from "../testkit/story/Runner.ts";
import * as Story from "../testkit/story/Story.ts";

const { Server } = Story;

const encodeUsageSummary = Schema.encodeSync(UsageSummary);

const FRESH_PRICING: UsagePricing = {
  status: "fresh",
  source: "litellm",
  fetchedAt: "2026-08-01T09:00:00.000Z",
  knownModels: 1,
};

describe("Spec: Server Usage Summary", () => {
  it.effect(
    "deduplicates usage summary reads with ifRevision across provisional, warm, and forced refreshes",
    () => {
      const host = Server.host("env-usage-if-revision", {
        label: "Usage Revision Host",
        httpBaseUrl: "https://usage-rev.example.test",
      });
      const revInput: UsageSummaryInput = {
        timeZone: "UTC",
        sinceDay: UsageDay.make("2026-08-01"),
        untilDay: UsageDay.make("2026-08-01"),
      };
      const baseSource = Server.cursorSource(false);
      const baseSummary = Server.usageSummary(revInput, 0.01, {
        readAt: "2026-08-01T10:00:00.000Z",
        sources: [Server.cursorSource(true)],
        pricing: FRESH_PRICING,
        scanDurationMs: 12,
        revision: "rev-1",
      });
      const baseBucket = baseSummary.buckets[0]!;

      return Story.make({ name: "usage-if-revision-dedup", hosts: [host] })(
        Server.connect(host),
        Server.mountUsageSummary(host, revInput, {
          respond: (input, requestIndex) => {
            if (input.provisional === true) return baseSummary;
            if (input.awaitRefresh === true) {
              return {
                ...baseSummary,
                readAt: "2026-08-01T10:00:02.000Z",
                buckets: [],
                sources: [baseSource],
                notModified: true,
              };
            }
            if (requestIndex === 2) {
              return {
                ...baseSummary,
                readAt: "2026-08-01T10:00:01.000Z",
                buckets: [],
                notModified: true,
              };
            }
            if (requestIndex === 4) {
              return {
                ...baseSummary,
                readAt: "2026-08-01T10:05:00.000Z",
                buckets: [{ ...baseBucket, records: 2 }],
                sources: [baseSource],
                revision: "rev-2",
              };
            }
            return {
              ...baseSummary,
              readAt: "2026-08-01T10:06:00.000Z",
              buckets: [],
              sources: [baseSource],
              revision: "rev-2",
              notModified: true,
            };
          },
        }),
        Server.expectUsageSummary(
          host,
          "hydrates provisional -> notModified -> awaitRefresh cleanly",
          (settled, { requests }) => {
            expect(requests).toEqual([
              { ...revInput, provisional: true },
              { ...revInput, maxStaleMs: 60_000, ifRevision: "rev-1" },
              { ...revInput, awaitRefresh: true, maxStaleMs: 60_000, ifRevision: "rev-1" },
            ]);
            expect(settled.revision).toBe("rev-1");
            expect(settled.notModified).toBeUndefined();
            expect(settled.buckets).toEqual([baseBucket]);
            expect(settled.sources[0]?.refreshing).toBeUndefined();
          },
        ),

        Server.refreshUsageSummary(host),
        Server.expectUsageSummary(
          host,
          "warm refresh advances revision to rev-2",
          (refreshed, { requests }) => {
            expect(requests[3]).toEqual({
              ...revInput,
              maxStaleMs: 60_000,
              ifRevision: "rev-1",
            });
            expect(refreshed.revision).toBe("rev-2");
            expect(refreshed.buckets).toEqual([{ ...baseBucket, records: 2 }]);
          },
          { awaitMinRequests: 4 },
        ),

        Server.refreshUsageSummary(host, { refreshRates: FRESH_PRICING }),
        Server.expectUsageSummary(
          host,
          "forced refresh omits maxStaleMs and hydrates notModified rev-2",
          (forced, { requests }) => {
            expect(requests[4]).toEqual({ ...revInput, ifRevision: "rev-2" });
            expect(forced.revision).toBe("rev-2");
            expect(forced.notModified).toBeUndefined();
            expect(forced.buckets).toEqual([{ ...baseBucket, records: 2 }]);
          },
          { awaitMinRequests: 5 },
        ),
      );
    },
  );

  it.effect(
    "a rolled-over window mounted during a manual refresh reads once, after new rates, without touching other windows",
    () => {
      const host = Server.host("env-usage-rollover", {
        label: "Usage Rollover Host",
        httpBaseUrl: "https://usage-rollover.example.test",
      });
      const hourly = (sinceTime: string, untilTime: string) =>
        Server.usageInput({ resolution: "hour", sinceTime, untilTime });
      const next = hourly("2026-09-03T12:01:00.000Z", "2026-09-04T12:01:00.000Z");
      const other = Server.usageInput({ untilDay: UsageDay.make("2026-09-04") });

      return Story.make({ name: "usage-rollover-refresh", hosts: [host] })(
        Server.connect(host),
        Server.mountUsageSummary(
          host,
          hourly("2026-09-03T12:00:00.000Z", "2026-09-04T12:00:00.000Z"),
        ),
        Server.expectUsageSummary(host, "previous window settles", () => {}),
        Server.rollOverUsageSummary(host, next, {
          refreshRates: FRESH_PRICING,
          concurrentWindow: other,
        }),
        Server.expectUsageSummary(
          host,
          "other window stays automatic while rolled-over window makes one forced read",
          (_summary, { newRequests }) => {
            expect(newRequests).toEqual([{ ...other, provisional: true }, next]);
          },
        ),
      );
    },
  );

  it.effect("interrupts an in-flight usage summary RPC when price overrides change", () => {
    const host = Server.host("env-usage-interrupt", {
      label: "Usage Interrupt Host",
      httpBaseUrl: "https://usage-interrupt.example.test",
    });

    return Story.make({ name: "usage-price-override-interrupts-rpc", hosts: [host] })(
      Server.connect(host),
      Server.mountUsageSummary(host, Server.usageInput({ untilDay: UsageDay.make("2026-09-02") }), {
        interruptFirst: true,
      }),
      Server.awaitUsageRequestStarted(host),
      Server.pushSettings(host, {
        ...DEFAULT_SERVER_SETTINGS,
        usagePriceOverrides: {
          "custom-model": { inputCostPerMillionTokens: 5, outputCostPerMillionTokens: 10 },
        },
      }),
      Server.expectUsageSummary(
        host,
        "re-reads with updated price override",
        (summary) => {
          expect(summary.buckets[0]?.costUsd).toBe(5);
        },
        { awaitPredicate: (v) => v.buckets[0]?.costUsd === 5 },
      ),
      Server.awaitUsageInterrupted(host, { expectedRequests: 2 }),
    );
  });

  it.effect(
    "preserves the prior usage summary after an awaitRefresh UsageReadError and skips provisional on price refresh",
    () => {
      const host = Server.host("env-usage-fail-refresh", {
        label: "Usage Fail Refresh Host",
        httpBaseUrl: "https://usage-fail-refresh.example.test",
      });

      return Story.make({ name: "usage-failed-await-refresh-fallback", hosts: [host] })(
        Server.connect(host),
        Server.mountUsageSummary(
          host,
          Server.usageInput({ untilDay: UsageDay.make("2026-09-03") }),
          { failAwaitRefresh: true, refreshingSource: "always" },
        ),
        Server.expectUsageSummary(
          host,
          "preserves prior summary after awaitRefresh UsageReadError",
          (summary, { requests, isSuccess }) => {
            expect(summary.sources).toEqual([Server.cursorSource(true)]);
            expect(isSuccess).toBe(true);
            expect(
              requests.map(({ provisional, awaitRefresh }) => ({ provisional, awaitRefresh })),
            ).toEqual([
              { provisional: true, awaitRefresh: undefined },
              { provisional: undefined, awaitRefresh: undefined },
              { provisional: undefined, awaitRefresh: true },
            ]);
          },
        ),
        Server.pushSettings(host, {
          ...DEFAULT_SERVER_SETTINGS,
          usagePriceOverrides: {
            "custom-model": { inputCostPerMillionTokens: 8, outputCostPerMillionTokens: 16 },
          },
        }),
        Server.expectUsageSummary(
          host,
          "skips provisional on subsequent price-override refresh",
          (_summary, { requests }) => {
            expect(requests[3]?.provisional).toBeUndefined();
          },
          { awaitPredicate: (v) => v.buckets[0]?.costUsd === 8 },
        ),
      );
    },
  );

  it.effect(
    "persists daily usage summaries across restart, hydrates immediately from cache, and skips provisional reads",
    () => {
      const host = Server.host("env-usage-daily-cache", {
        label: "Usage Daily Cache Host",
        httpBaseUrl: "https://usage-cache.example.test",
      });
      const usageInput = Server.usageInput();

      return Story.make({ name: "usage-daily-persistence-across-restart", hosts: [host] })(
        Server.connect(host),
        Server.mountUsageSummary(host, usageInput),
        Server.expectUsageSummary(
          host,
          "persists daily summary to queryCache",
          (_summary, { queryCacheDelta }) => {
            expect(queryCacheDelta).toBe(1);
          },
          { yieldAfter: true },
        ),

        // Restart against persisted storage: hydrates daily cache immediately and skips provisional.
        Server.restart(host),
        Server.mountUsageSummary(host, usageInput, { gateFirst: true }),
        Server.expectUsageSummary(
          host,
          "hydrates persisted daily summary immediately from cache",
          (cached) => {
            expect(cached.sinceDay).toBe(usageInput.sinceDay);
          },
          { awaitCached: true },
        ),
        Server.awaitUsageRequestStarted(host, (reqs) => {
          expect(reqs.map(({ provisional, maxStaleMs }) => ({ provisional, maxStaleMs }))).toEqual([
            { provisional: undefined, maxStaleMs: 60_000 },
          ]);
        }),
        Server.releaseUsageRequest(host),
        Server.expectUsageSummary(host, "live refresh settles", () => {}),
      );
    },
  );

  it.effect("does not persist hourly usage summary windows to query cache", () => {
    const host = Server.host("env-usage-hourly", {
      label: "Usage Hourly Host",
      httpBaseUrl: "https://usage-hourly.example.test",
    });

    return Story.make({ name: "usage-hourly-not-persisted", hosts: [host] })(
      Server.connect(host),
      Server.mountUsageSummary(
        host,
        Server.usageInput({
          resolution: "hour",
          sinceTime: "2026-09-03T12:00:00.000Z",
          untilTime: "2026-09-04T12:00:00.000Z",
        }),
      ),
      Server.expectUsageSummary(
        host,
        "hourly window does not write to queryCache",
        (_summary, { queryCacheDelta }) => {
          expect(queryCacheDelta).toBe(0);
        },
        { yieldAfter: true },
      ),
    );
  });

  it.effect(
    "clears maxStaleMs on both initial and awaitRefresh reads during a forced refresh",
    () => {
      const host = Server.host("env-usage-forced-refresh", {
        label: "Usage Forced Refresh Host",
        httpBaseUrl: "https://usage-forced.example.test",
      });

      return Story.make({ name: "usage-forced-refresh-clears-max-stale", hosts: [host] })(
        Server.connect(host),
        Server.mountUsageSummary(host, Server.usageInput({ maxStaleMs: 30_000 }), {
          refreshingSource: true,
        }),
        Server.expectUsageSummary(host, "initial refreshing summary settles", () => {}),
        Server.refreshUsageSummary(host, { refreshRates: FRESH_PRICING }),
        Server.expectUsageSummary(
          host,
          "forced refresh clears maxStaleMs on both read and awaitRefresh",
          (_summary, { newRequests }) => {
            expect(
              newRequests.map(({ awaitRefresh, maxStaleMs }) => ({ awaitRefresh, maxStaleMs })),
            ).toEqual([
              { awaitRefresh: undefined, maxStaleMs: undefined },
              { awaitRefresh: true, maxStaleMs: undefined },
            ]);
          },
          { awaitAdditionalRequests: 2 },
        ),
      );
    },
  );

  it.effect(
    "a machine offline since yesterday still answers today's window from its saved copy",
    () => {
      const host = Server.host("env-usage-last-known", {
        label: "Sleeping Laptop",
        httpBaseUrl: "https://usage-last-known.example.test",
      });
      const window = (sinceDay: string, untilDay: string) =>
        Server.usageInput({ sinceDay: UsageDay.make(sinceDay), untilDay: UsageDay.make(untilDay) });
      const allTime = Server.usageSummary(window("2000-01-01", "2026-08-10"), 0.01, {
        readAt: "2026-08-10T10:00:00.000Z",
      });
      const bucket = allTime.buckets[0]!;
      const answer: UsageSummary = {
        ...allTime,
        buckets: ["2026-07-01", "2026-08-09"].map((day) => ({
          ...bucket,
          day: UsageDay.make(day),
        })),
      };
      const readLastKnown = Effect.fn("readLastKnown")(function* (state: ClientStoryState) {
        const runtime = yield* makeAtomRuntime(state, EnvironmentServers.layer({}));
        const atoms = createServerEnvironmentAtoms(runtime, {
          initialConfigValueAtom: createEnvironmentSessionAtoms(runtime).initialConfigValueAtom,
        });
        const registry = yield* atomRegistry();
        const atom = atoms.usageLastKnown({
          environmentId: host.environmentId,
          input: { timeZone: "UTC", resolution: "day" },
        });
        registry.mount(atom);
        return yield* awaitAtomSuccess(registry, atom);
      });

      return Story.make({ name: "usage-last-known-offline", hosts: [host] })(
        Server.connect(host),
        Story.do("save all-time usage while connected", (state) =>
          Effect.gen(function* () {
            state
              .host(host)
              .setRpcHandler(WS_METHODS.serverGetUsageSummary, ({ socket, request }) =>
                Effect.sync(() => socket.sendExitSuccess(request.id, encodeUsageSummary(answer))),
              );
            expect((yield* readLastKnown(state)).buckets).toHaveLength(2);
          }),
        ),
        Story.Network.setStatus("offline"),
        Story.Client.restart(),
        Story.do("read a later window while offline", (state) =>
          Effect.gen(function* () {
            const saved = yield* readLastKnown(state);
            const status = withLastKnownUsage(
              {
                environmentId: host.environmentId,
                label: "Sleeping Laptop",
                pinned: false,
                isPending: false,
                canReadDiagnostics: false,
                accessRequests: [],
                isConnected: false,
                error: "This environment is not connected.",
                summary: null,
              },
              saved,
              window("2026-08-05", "2026-08-11"),
            );
            expect(status).toMatchObject({ error: null, lastKnownAt: "2026-08-10T10:00:00.000Z" });
            expect(status.summary?.buckets.map(({ day }) => day)).toEqual(["2026-08-09"]);
          }),
        ),
      );
    },
  );
});
