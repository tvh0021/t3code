import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSettings from "../serverSettings.ts";
import * as ModelManifest from "./ModelManifest.ts";

it.effect("the live layer never fetches, even with provider update checks on", () => {
  let fetchCount = 0;
  const client = HttpClient.make((request) => {
    fetchCount += 1;
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: 1 })));
  });
  return Effect.gen(function* () {
    const manifest = yield* ModelManifest.ModelManifest;
    assert.deepStrictEqual(yield* manifest.forceRefresh, ModelManifest.BUNDLED_MODEL_MANIFEST);
    assert.deepStrictEqual(yield* manifest.refreshOnDemand, ModelManifest.BUNDLED_MODEL_MANIFEST);
    yield* manifest.refreshInBackground;
    assert.strictEqual(fetchCount, 0);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        ModelManifest.layer,
        Layer.succeed(HttpClient.HttpClient, client),
        ServerSettings.layerTest({ enableProviderUpdateChecks: true }),
      ),
    ),
  );
});
