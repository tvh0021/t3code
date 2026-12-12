// oxlint-disable t3code/no-mock-soup-in-tests -- privacy test mocks Constants.expoConfig to verify cloud config stays disabled
import { describe, expect, it, vi } from "vite-plus/test";

import { resolveCloudPublicConfig } from "./publicConfig";

vi.mock("expo-constants", () => ({
  default: { expoConfig: { extra: {} } },
}));

describe("resolveCloudPublicConfig", () => {
  it("returns no cloud config even when a build bakes it in", () => {
    expect(
      resolveCloudPublicConfig({
        clerk: { publishableKey: "pk_live_example", jwtTemplate: "t3-relay" },
        relay: { url: "https://relay.example.test" },
        observability: {
          tracesUrl: "https://traces.example.test",
          tracesDataset: "relay",
          tracesToken: "token",
        },
      }),
    ).toEqual({
      clerk: { publishableKey: null, jwtTemplate: null },
      relay: { url: null },
      observability: { tracesUrl: null, tracesDataset: null, tracesToken: null },
    });
  });
});
