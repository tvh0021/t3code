// oxlint-disable t3code/no-mock-soup-in-tests -- privacy seam test uses Layer.mock to verify AgentAwarenessRelay never touches thread or project services
import * as HttpClient from "effect/http/HttpClient";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as AgentAwarenessRelay from "./AgentAwarenessRelay.ts";

it.effect("publishes nothing with stale relay secrets and a policy that allows Connect", () =>
  Effect.gen(function* () {
    const encode = (value: string) => new TextEncoder().encode(value);
    const values = new Map<string, Uint8Array>([
      [PUBLISH_AGENT_ACTIVITY_SECRET, encode("true")],
      [RELAY_URL_SECRET, encode("https://relay.example.test")],
      [RELAY_ISSUER_SECRET, encode("https://relay.example.test")],
      [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encode("credential-1")],
    ]);
    const secrets = ServerSecretStore.ServerSecretStore.of({
      get: (name) => Effect.sync(() => Option.fromUndefinedOr(values.get(name))),
      create: (name, value) => Effect.sync(() => void values.set(name, value)),
      set: (name, value) => Effect.sync(() => void values.set(name, value)),
      remove: (name) => Effect.sync(() => void values.delete(name)),
      getOrCreateRandom: () => Effect.die("unused"),
    });
    let fetches = 0;
    const fetch: typeof globalThis.fetch = Object.assign(
      () => {
        fetches += 1;
        return Promise.resolve(Response.json({ ok: true, deliveries: [] }));
      },
      { preconnect: () => {} },
    );

    yield* Effect.gen(function* () {
      const relay = yield* AgentAwarenessRelay.make;
      yield* relay.start();
      yield* relay.publishThread(ThreadId.make("relay-thread"));
      yield* relay.requestCatchUp();
      yield* TestClock.adjust("5 minutes");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("unexpected http request")),
          ),
          EnvironmentKeys.layer,
          ManagedPolicy.layerTest({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { clients: ["remote"], connect: true },
          }),
        ).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(ServerSecretStore.ServerSecretStore, secrets),
              Layer.mock(ThreadManagementService.ThreadManagementService)({}),
              Layer.mock(ProjectService.ProjectService)({}),
              Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
                getEnvironmentId: Effect.succeed(EnvironmentId.make("relay-environment")),
              }),
              Layer.succeed(FetchHttpClient.Fetch, fetch),
              NodeCrypto.layer,
            ),
          ),
        ),
      ),
    );

    assert.strictEqual(fetches, 0);
  }),
);
