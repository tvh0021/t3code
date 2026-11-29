import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as AnalyticsService from "./AnalyticsService.ts";

it.effect("the live layer sends nothing even when telemetry is turned on", () => {
  let requests = 0;
  const client = HttpClient.make((request) => {
    requests += 1;
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })));
  });
  return Effect.gen(function* () {
    const analytics = yield* AnalyticsService.AnalyticsService;
    const queued = yield* analytics.record("test.event", { index: 1 });
    yield* analytics.recordOwners([{ source: "connect", ownerId: "a".repeat(64) }], "server");
    yield* analytics.flush;
    yield* TestClock.adjust("10 minutes");
    assert.isFalse(queued);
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
