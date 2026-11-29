import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";

describe("DesktopUpdatePolicy", () => {
  it.effect("keeps updates off even when the managed policy allows automatic updates", () =>
    Effect.gen(function* () {
      const policy = yield* DesktopUpdatePolicy.DesktopUpdatePolicy;
      assert.deepStrictEqual(policy, DesktopUpdatePolicy.forkUpdatePolicy);
      assert.strictEqual(policy.mode, "off");
    }).pipe(
      Effect.provide(
        DesktopUpdatePolicy.layer.pipe(
          Layer.provide(
            DesktopManagedPolicy.layerTest({
              schemaVersion: 1,
              organization: "Acme",
              limits: { updates: { mode: "auto", allowNightly: true } },
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("keeps updates off without a managed policy", () =>
    Effect.gen(function* () {
      const policy = yield* DesktopUpdatePolicy.DesktopUpdatePolicy;
      assert.strictEqual(policy.mode, "off");
      assert.isUndefined(policy.feedUrl);
    }).pipe(
      Effect.provide(
        DesktopUpdatePolicy.layer.pipe(Layer.provide(DesktopManagedPolicy.layerTest())),
      ),
    ),
  );
});
