import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ServerSettings } from "./settings.ts";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);

describe("ServerSettings preview tunnel", () => {
  it("is off by default but can still be turned on", () => {
    expect(decodeServerSettings({}).enablePreviewTunnel).toBe(false);
    expect(decodeServerSettings({ enablePreviewTunnel: true }).enablePreviewTunnel).toBe(true);
  });
});
