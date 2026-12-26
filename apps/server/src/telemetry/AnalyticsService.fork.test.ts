import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { TelemetryLockedError } from "@t3tools/contracts/server";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import * as HealthTelemetry from "./HealthTelemetry.ts";

it.effect("the live layer sends nothing and keeps telemetry locked off", () => {
  let requests = 0;
  const client = HttpClient.make((request) => {
    requests += 1;
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })));
  });
  return Effect.gen(function* () {
    const analytics = yield* AnalyticsService.AnalyticsService;
    const status = yield* analytics.status;
    assert.deepStrictEqual(status, {
      effectiveTier: "off",
      configuredTier: "off",
      lockedBy: "managed_policy",
    });
    const changes = yield* Stream.runCollect(analytics.statusChanges);
    assert.strictEqual(changes.length, 0);
    const queued = yield* analytics.record("test.event", { index: 1 });
    const errorQueued = yield* analytics.recordError({
      runtime: "server",
      source: "test",
      errorTag: "TestError",
    });
    const locked = yield* Effect.flip(analytics.setTier({ tier: "full" }));
    assert.instanceOf(locked, TelemetryLockedError);
    assert.strictEqual(locked.lockedBy, "managed_policy");
    yield* analytics.recordOwners([{ source: "connect", ownerId: "a".repeat(64) }], "server");
    yield* Effect.scoped(
      analytics.watchOwners([{ source: "connect", ownerId: "b".repeat(64) }], "client"),
    );
    yield* analytics.flush;
    yield* TestClock.adjust("10 minutes");
    assert.isFalse(queued);
    assert.isFalse(errorQueued);
    assert.strictEqual(requests, 0);
  }).pipe(
    Effect.provide(
      AnalyticsService.layer.pipe(
        Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provideMerge(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({
              T3CODE_TELEMETRY_ENABLED: true,
              T3CODE_TELEMETRY_KEY: "phc_test_key",
              T3CODE_TELEMETRY_HOST: "http://localhost",
            }),
          ),
        ),
      ),
    ),
  );
});

it.effect("HealthTelemetry.layer builds cleanly over the fork AnalyticsService stub", () =>
  Effect.gen(function* () {
    const health = yield* HealthTelemetry.HealthTelemetry;
    assert.isDefined(health);
  }).pipe(
    Effect.provide(
      HealthTelemetry.layer.pipe(
        Layer.provide(AnalyticsService.layer),
        Layer.provide(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-health-test-" }),
        ),
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);
