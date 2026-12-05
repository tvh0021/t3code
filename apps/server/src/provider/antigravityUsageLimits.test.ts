import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";

// Recorded from `agy usage --json` 1.5.22 (descriptions trimmed).
const USAGE_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.4327886402606964,
              reset_time: "2026-12-08T06:54:52Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-02T20:37:12Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const probeWith = Effect.fn("probeWith")(function* (input: {
  readonly script: string;
  readonly version?: string | null;
  readonly signedIn?: boolean;
  readonly environment?: NodeJS.ProcessEnv;
  readonly profileDirectory?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
  const profileDirectory = input.profileDirectory ?? path.join(root, "profile");
  if (input.signedIn !== false) {
    yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
    yield* fs.writeFileString(
      path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
      "instance-token",
    );
  }
  const executablePath = path.join(root, "agy");
  yield* fs.writeFileString(executablePath, `#!/bin/sh\n${input.script}\n`);
  yield* fs.chmod(executablePath, 0o755);
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: "oauth-personal",
    environment: input.environment ?? { PATH: "/usr/bin:/bin" },
    executable: Effect.succeed({
      executablePath,
      version: input.version === undefined ? "1.5.22" : input.version,
    }),
  });
  return yield* usage.probe;
});

// The fake agy is a POSIX shell script.
describe("Antigravity usage limits", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect("reads `agy usage --json` with the instance's sign-in", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({
          script: [
            `[ "$1 $2" = "usage --json" ] || exit 9`,
            `[ "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = instance-token ] || exit 8`,
            `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
          ].join("\n"),
        });
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows).toEqual([
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT models · 5-hour",
            usedPercent: 0,
            windowDurationMins: 300,
          },
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 100,
            resetsAt: "2026-12-02T20:37:12.000Z",
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini Models · Weekly",
            usedPercent: expect.closeTo(56.72, 2),
            resetsAt: "2026-12-08T06:54:52.000Z",
            windowDurationMins: 10080,
          },
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "a runtime older than 1.5.22",
        version: "1.5.21",
        script: "exit 9",
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "an unversioned runtime without the subcommand",
        version: null,
        script: `echo 'Error: unexpected argument "usage".' >&2; exit 1`,
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "a signed-out CLI",
        script: "echo 'Error: Please sign in to view account usage.' >&2; exit 1",
        expected: { reason: "unsupported", message: expect.stringContaining("Sign in") },
      },
      {
        name: "a failed read",
        script: "echo 'Error: network unreachable' >&2; exit 1",
        expected: { reason: "probeFailed" },
      },
      {
        name: "an unexpected payload",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{}}}'`,
        expected: { reason: "probeFailed" },
      },
    ])("reports $name as unavailable", ({ script, version, expected }) =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({ script, ...(version === undefined ? {} : { version }) });
        expect(limits.windows).toEqual([]);
        expect(limits.unavailable).toMatchObject(expected);
      }).pipe(Effect.scoped),
    );

    it.effect("asks for sign-in without running agy when the instance has no token", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({ script: "exit 9", signedIn: false });
        expect(limits.unavailable).toEqual({
          reason: "unsupported",
          message: "Sign in with Google to see Antigravity limits.",
        });
      }).pipe(Effect.scoped),
    );

    it.effect(
      "reads macOS Keychain sign-in when no file token exists and isolates file tokens",
      () =>
        Effect.gen(function* () {
          if ((yield* HostProcess.Platform) !== "darwin") return;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-keychain-" });
          const profileDirectory = path.join(root, "profile");
          const fakeHome = path.join(root, "user-home");
          const fakeKeychains = path.join(fakeHome, "Library", "Keychains");
          const fakeBin = path.join(root, "bin");
          yield* fs.makeDirectory(fakeKeychains, { recursive: true });
          yield* fs.makeDirectory(fakeBin, { recursive: true });
          yield* fs.writeFileString(path.join(fakeKeychains, "marker"), "keychain-db");
          const securityPath = path.join(fakeBin, "security");
          yield* fs.writeFileString(
            securityPath,
            [
              "#!/bin/sh",
              `[ "$1 $2 $3 $4 $5" = "find-generic-password -s gemini -a antigravity" ] || exit 2`,
              `[ "$HOME" = ${shellQuote(fakeHome)} ] || exit 3`,
              `[ -f "$HOME/Library/Keychains/marker" ] || exit 44`,
            ].join("\n") + "\n",
          );
          yield* fs.chmod(securityPath, 0o755);
          const env = { HOME: fakeHome, PATH: `${fakeBin}:/usr/bin:/bin` };

          const keychainLimits = yield* probeWith({
            profileDirectory,
            signedIn: false,
            environment: env,
            script: [
              `[ "$1 $2" = "usage --json" ] || exit 9`,
              `[ ! -e "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" ] || exit 7`,
              `[ "$(cat "$HOME/Library/Keychains/marker")" = keychain-db ] || exit 6`,
              `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
            ].join("\n"),
          });
          expect(keychainLimits.unavailable).toBeUndefined();
          expect(keychainLimits.windows.map((window) => window.id)).toEqual([
            "3p-5h",
            "gemini-5h",
            "gemini-weekly",
          ]);
          const usageKeychains = path.join(profileDirectory, "usage-home", "Library", "Keychains");
          expect(yield* fs.readLink(usageKeychains)).toBe(fakeKeychains);

          // Switching to a file-stored token unlinks Keychains so the OS keychain cannot shadow it.
          const fileLimits = yield* probeWith({
            profileDirectory,
            signedIn: true,
            environment: env,
            script: [
              `[ ! -e "$HOME/Library/Keychains" ] || exit 5`,
              `[ "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = instance-token ] || exit 8`,
              `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
            ].join("\n"),
          });
          expect(fileLimits.unavailable).toBeUndefined();
          // Unlinking never touches the user's real Keychains directory.
          expect(yield* fs.exists(path.join(fakeKeychains, "marker"))).toBe(true);
        }).pipe(Effect.scoped),
    );

    it.effect("skips agy on macOS when neither file token nor Keychain item exists", () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) !== "darwin") return;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-no-keychain-" });
        const fakeHome = path.join(root, "user-home");
        const fakeBin = path.join(root, "bin");
        yield* fs.makeDirectory(path.join(fakeHome, "Library", "Keychains"), { recursive: true });
        yield* fs.makeDirectory(fakeBin, { recursive: true });
        const securityPath = path.join(fakeBin, "security");
        yield* fs.writeFileString(securityPath, "#!/bin/sh\nexit 44\n");
        yield* fs.chmod(securityPath, 0o755);

        const limits = yield* probeWith({
          signedIn: false,
          environment: { HOME: fakeHome, PATH: `${fakeBin}:/usr/bin:/bin` },
          script: "exit 9",
        });
        expect(limits.unavailable).toEqual({
          reason: "unsupported",
          message: "Sign in with Google to see Antigravity limits.",
        });
      }).pipe(Effect.scoped),
    );
  });
});
