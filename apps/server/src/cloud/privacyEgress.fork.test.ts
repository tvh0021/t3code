import { assert, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts/server";
import * as RelayTracing from "@t3tools/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { FORK_UPDATES_REMOVED_MESSAGE, managedUpdateRefusal } from "../policy/managedUpdates.ts";
import * as NpmRelease from "./npmRelease.ts";
import { relayLayer } from "./relayTracing.ts";

it.effect("the live npm layer never looks up releases, and every update is refused", () =>
  Effect.gen(function* () {
    const service = yield* NpmRelease.NpmRelease;
    const error = yield* Effect.flip(service.get({ spec: "latest" }));
    assert.instanceOf(error, ServerNpmReleaseError);
    assert.strictEqual(error.reason, FORK_UPDATES_REMOVED_MESSAGE);
    const allowsUpdates = {
      schemaVersion: 1 as const,
      organization: "Example Corp",
      limits: { updates: { mode: "auto" as const, allowNightly: true } },
    };
    assert.strictEqual(managedUpdateRefusal(undefined), FORK_UPDATES_REMOVED_MESSAGE);
    assert.strictEqual(
      managedUpdateRefusal(allowsUpdates, "nightly"),
      FORK_UPDATES_REMOVED_MESSAGE,
    );
  }).pipe(Effect.provide(NpmRelease.layer)),
);

it.effect("relay tracing stays off with an endpoint configured and no policy", () =>
  Effect.gen(function* () {
    const tracer = yield* Effect.service(RelayTracing.RelayClientTracer);
    assert.isTrue(Option.isNone(tracer));
  }).pipe(
    Effect.provide(
      relayLayer(
        { serviceName: "t3code-server", runtime: "node", client: "environment-server" },
        (set) => Effect.sync(() => set("full")),
        { tracesUrl: "https://traces.example.com", tracesDataset: "relay", tracesToken: "token" },
      ).pipe(Layer.provide(ManagedPolicy.layerTest()), Layer.provide(FetchHttpClient.layer)),
    ),
  ),
);
