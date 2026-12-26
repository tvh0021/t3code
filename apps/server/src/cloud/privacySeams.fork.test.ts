// oxlint-disable t3code/no-mock-soup-in-tests -- privacy seam test uses Layer.mock to verify CloudLink refusal without live cloud services
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { makeCli } from "../binCli.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CliTokenManager from "./CliTokenManager.ts";
import * as CloudLink from "./CloudLink.ts";
import {
  CLOUD_ENDPOINT_CONFIRMED_ORIGIN,
  CLOUD_ENDPOINT_RUNTIME_CONFIG,
  CLOUD_LINKED_USER_ID,
  CLOUD_MINT_PUBLIC_KEY,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_URL_SECRET,
} from "./config.ts";
import * as ConnectReachability from "./ConnectReachability.ts";
import * as EnvironmentKeys from "./environmentKeys.ts";
import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";
import * as RelayClientLedger from "./RelayClientLedger.ts";
import { hasCloudPublicConfig } from "./hasCloudPublicConfig.ts";
import * as ServerSelfUpdate from "./selfUpdate.ts";

// A regression that waits on removed Connect behavior must fail here, not hang for the suite timeout.
// The deadline runs on the live clock because the test clock never advances on its own.
const bounded = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.raceFirst(
    effect,
    TestClock.withLive(Effect.sleep("5 seconds")).pipe(
      Effect.andThen(Effect.die("Timed out waiting on removed T3 Connect behavior.")),
    ),
  );

const encode = (value: string) => new TextEncoder().encode(value);

const endpointConfig = {
  providerKind: "cloudflare_tunnel" as const,
  connectorToken: "connector-token",
  tunnelId: "tunnel-1",
};

const persistedLinkState = () =>
  new Map<string, Uint8Array>([
    [CLOUD_LINKED_USER_ID, encode("user-1")],
    [RELAY_URL_SECRET, encode("https://relay.test")],
    [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encode("credential")],
    [CLOUD_MINT_PUBLIC_KEY, encode("mint-public-key")],
    [CLOUD_ENDPOINT_RUNTIME_CONFIG, encode(JSON.stringify(endpointConfig))],
    [CLOUD_ENDPOINT_CONFIRMED_ORIGIN, encode("http://127.0.0.1:3773")],
  ]);

const recordingSecretStore = (stored: Map<string, Uint8Array>) =>
  Layer.mock(ServerSecretStore.ServerSecretStore)({
    get: (name) => Effect.succeed(Option.fromNullishOr(stored.get(name))),
    set: (name, value) => Effect.sync(() => void stored.set(name, value)),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });

describe("CloudLink with T3 Connect removed", () => {
  const withCloudLink = <A, E>(
    stored: Map<string, Uint8Array>,
    body: (input: {
      readonly link: CloudLink.CloudLink["Service"];
      readonly appliedConfigs: ReadonlyArray<unknown>;
    }) => Effect.Effect<A, E>,
  ) => {
    const appliedConfigs: Array<unknown> = [];
    const dependencies = Layer.mergeAll(
      ServerSettings.ServerSettingsService.layerTest(),
      recordingSecretStore(stored),
      Layer.mock(ServerEnvironment.ServerEnvironment)({}),
      Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({ forgetLink: Effect.void }),
      Layer.mock(ManagedEndpointRuntime.CloudManagedEndpointRuntime)({
        withLinkStateLock: (effect) => effect,
        applyConfig: (config) =>
          Effect.sync(() => {
            appliedConfigs.push(config);
            return { status: "disabled" as const };
          }),
      }),
      ManagedPolicy.layerTest(),
      Layer.mock(ConnectReachability.ConnectReachability)({ latest: () => Effect.succeedNone }),
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
      Layer.mock(CliTokenManager.CloudCliTokenManager)({}),
      Layer.mock(HttpServer.HttpServer)({
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
      }),
      Layer.mock(ServerConfig.ServerConfig)({} as ServerConfig.ServerConfig["Service"]),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("unused")),
      ),
      NodeServices.layer,
      NodePlatformCrypto.layer,
    );
    return Effect.gen(function* () {
      const link = yield* CloudLink.CloudLink;
      return yield* body({ link, appliedConfigs });
    }).pipe(
      Effect.provide(
        CloudLink.layer.pipe(
          // Nothing signs proofs here, and the mocked secret store cannot create a key pair.
          Layer.provide(Layer.mock(EnvironmentKeys.EnvironmentSigningKey)({ publicKey: "" })),
          Layer.provide(dependencies),
        ),
      ),
      bounded,
    );
  };

  it.effect("unlinks persisted link state at startup and stops the endpoint runtime", () => {
    const stored = persistedLinkState();
    return withCloudLink(stored, ({ link, appliedConfigs }) =>
      Effect.gen(function* () {
        expect([...stored.keys()]).toEqual([]);
        expect(appliedConfigs).toEqual([null]);
        const state = yield* link.linkState();
        expect(state.linked).toBe(false);
        expect(state.managedTunnelActive).toBe(false);
      }),
    );
  });

  it.effect("refuses linking, minting and preference updates", () =>
    withCloudLink(persistedLinkState(), ({ link }) =>
      Effect.gen(function* () {
        const errors = [
          yield* link.linkProof({} as never).pipe(Effect.flip),
          yield* link.applyRelayConfig({} as never).pipe(Effect.flip),
          yield* link.mintCredential({} as never).pipe(Effect.flip),
          yield* link
            .updatePreferences({ publishAgentActivity: true, holdWebhooksWhileOffline: true })
            .pipe(Effect.flip),
          yield* link.updateLiveActivityPreference(true).pipe(Effect.flip),
        ];
        for (const error of errors) {
          expect(error._tag).toBe("ManagedPolicyRefusedError");
          expect(error.message).toBe(
            "This personal build's policy does not allow T3 Connect, which is removed for privacy.",
          );
        }
      }),
    ),
  );

  it.effect("never reports a desired link or starts a managed tunnel", () =>
    withCloudLink(persistedLinkState(), ({ link, appliedConfigs }) =>
      Effect.gen(function* () {
        expect(yield* link.reconcileDesiredLinkIfStillDesired("http://127.0.0.1:3773")).toBe(null);
        expect(yield* link.startManagedTunnelIfOriginConfirmed("http://127.0.0.1:3773")).toBe(
          false,
        );
        expect(yield* link.recoverManagedTunnel("http://127.0.0.1:3773", endpointConfig)).toBe(
          false,
        );
        expect(appliedConfigs).toEqual([null]);
      }),
    ),
  );
});

describe("CloudManagedEndpointRuntime with T3 Connect removed", () => {
  const withRuntime = <A, E>(
    body: (input: {
      readonly runtime: ManagedEndpointRuntime.CloudManagedEndpointRuntime["Service"];
      readonly spawned: ReadonlyArray<unknown>;
      readonly relayClientCalls: ReadonlyArray<string>;
    }) => Effect.Effect<A, E>,
  ) => {
    const spawned: Array<unknown> = [];
    const relayClientCalls: Array<string> = [];
    const spawner = ChildProcessSpawner.make((command) => {
      spawned.push(command);
      return Effect.die("T3 Connect is removed; nothing may be spawned.");
    });
    const relayClient = RelayClient.RelayClient.of({
      resolve: Effect.sync(() => {
        relayClientCalls.push("resolve");
        return {
          status: "available" as const,
          executablePath: "cloudflared",
          source: "path" as const,
          version: RelayClient.CLOUDFLARED_VERSION,
        };
      }),
      install: Effect.die("unused"),
      installWithProgress: () => Effect.die("unused"),
      pruneManagedVersions: Effect.sync(() => void relayClientCalls.push("prune")),
    });
    const dependencies = Layer.mergeAll(
      ManagedPolicy.layerTest(),
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("unused")),
      ),
      Layer.succeed(RelayClient.RelayClient, relayClient),
      recordingSecretStore(persistedLinkState()),
      RelayClientLedger.layerTest,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-privacy-seams-" }),
    ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)));
    return Effect.gen(function* () {
      const runtime = yield* ManagedEndpointRuntime.CloudManagedEndpointRuntime;
      return yield* body({ runtime, spawned, relayClientCalls });
    }).pipe(
      Effect.provide(ManagedEndpointRuntime.layer.pipe(Layer.provide(dependencies))),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
      bounded,
    );
  };

  it.effect("never spawns the relay client, even when asked to run a tunnel", () =>
    withRuntime(({ runtime, spawned, relayClientCalls }) =>
      Effect.gen(function* () {
        expect(yield* runtime.applyConfig(endpointConfig)).toEqual({ status: "disabled" });
        expect(yield* runtime.inspectConnector).toBe(null);
        expect(spawned).toEqual([]);
        expect(relayClientCalls).toEqual([]);
      }),
    ),
  );
});

describe("pruning runtimes on start", () => {
  const staleVersion = "0.0.1";
  const otherProcesses = ProcessRunner.ProcessRunner.of({
    run: () =>
      Effect.succeed({
        stdout: "p42\nftxt\nn/bin/sh\n",
        stderr: "",
        code: ChildProcessSpawner.ExitCode(0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      }),
  });

  const pruneOnStart = Effect.fn("test.prune_on_start")(function* (input: {
    readonly executable: "own runtime" | "elsewhere";
    readonly managed?: boolean;
    readonly symlinkedHome?: boolean;
    readonly servicePlistStarts?: string;
    readonly servicePlistThroughLink?: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prune-on-start-" });
    const realHome = path.join(tempDir, "home");
    const baseDir = input.symlinkedHome ? path.join(tempDir, "linked-home") : realHome;
    const versionsDir = path.join(baseDir, "runtime", "versions");
    yield* TestClock.setTime(24 * 60 * 60 * 1000);
    for (const version of [staleVersion, packageJson.version]) {
      const directory = path.join(realHome, "runtime", "versions", version);
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* fs.writeFileString(path.join(directory, "t3"), "");
      const sentinel = path.join(directory, ".install-complete");
      yield* fs.writeFileString(sentinel, `${version}\n`);
      yield* fs.utimes(sentinel, 0, 0);
    }
    if (input.symlinkedHome) yield* fs.symlink(realHome, baseDir);
    const userHome = path.join(tempDir, "user");
    if (input.servicePlistStarts !== undefined) {
      const agentsDir = path.join(userHome, "Library", "LaunchAgents");
      yield* fs.makeDirectory(agentsDir, { recursive: true });
      const programHome = input.servicePlistThroughLink
        ? path.join(tempDir, "alias-home")
        : baseDir;
      if (input.servicePlistThroughLink) yield* fs.symlink(realHome, programHome);
      const program = path.join(programHome, "runtime", "versions", input.servicePlistStarts, "t3");
      yield* fs.writeFileString(
        path.join(agentsDir, "com.t3tools.t3code.service.plist"),
        `<plist><dict>\n<key>ProgramArguments</key>\n<array>\n<string>${program}</string>\n<string>__service-launcher</string>\n</array>\n</dict></plist>\n`,
      );
    }
    // Like `process.execPath`, the running runtime is reported by its real path.
    const executablePath =
      input.executable === "own runtime"
        ? yield* fs.realPath(path.join(versionsDir, packageJson.version, "t3"))
        : "/usr/local/bin/node";
    const removed = yield* ServerSelfUpdate.pruneRuntimes({
      baseDir,
      managed: input.managed ?? false,
    }).pipe(
      Effect.provideService(HostProcess.ExecutablePath, executablePath),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(HostProcess.HomeDirectory, userHome),
      Effect.provideService(ProcessRunner.ProcessRunner, otherProcesses),
      bounded,
    );
    return { removed, remaining: (yield* fs.readDirectory(versionsDir)).toSorted() };
  }, Effect.provide(NodeServices.layer));

  // The SSH launcher runs `t3 serve` straight from the pinned runtime, with no boot service.
  it.effect("prunes for a server started from its home's pinned runtime", () =>
    Effect.gen(function* () {
      const { removed, remaining } = yield* pruneOnStart({ executable: "own runtime" });
      expect(removed).toEqual([staleVersion]);
      expect(remaining).toEqual([packageJson.version]);
    }),
  );

  it.effect("recognizes its runtime through a symlinked T3 home", () =>
    Effect.gen(function* () {
      const { removed } = yield* pruneOnStart({ executable: "own runtime", symlinkedHome: true });
      expect(removed).toEqual([staleVersion]);
    }),
  );

  it.effect("prunes for a boot-service server wherever it runs from", () =>
    Effect.gen(function* () {
      const { removed } = yield* pruneOnStart({ executable: "elsewhere", managed: true });
      expect(removed).toEqual([staleVersion]);
    }),
  );

  // In-place updates move the active version but leave the launch agent on the launcher's runtime.
  it.effect.each([
    { name: "", throughLink: false },
    { name: " through a symlinked T3 home", throughLink: true },
  ])("keeps the runtime a stopped service's launch agent starts$name", ({ throughLink }) =>
    Effect.gen(function* () {
      const { removed, remaining } = yield* pruneOnStart({
        executable: "own runtime",
        servicePlistStarts: staleVersion,
        servicePlistThroughLink: throughLink,
      });
      expect(removed).toEqual([]);
      expect(remaining).toEqual([staleVersion, packageJson.version].toSorted());
    }),
  );

  it.effect("leaves runtimes alone for an unmanaged server started elsewhere", () =>
    Effect.gen(function* () {
      const { removed, remaining } = yield* pruneOnStart({ executable: "elsewhere" });
      expect(removed).toEqual([]);
      expect(remaining).toEqual([staleVersion, packageJson.version].toSorted());
    }),
  );
});

describe("CLI with T3 Connect removed", () => {
  it.effect("defaults cloudEnabled to false and registers the unavailable connect stub", () =>
    Effect.gen(function* () {
      expect(hasCloudPublicConfig).toBe(false);
      const findConnect = (
        cli: Awaited<
          ReturnType<
            typeof makeCli extends (...a: never) => Effect.Effect<infer A>
              ? () => Promise<A>
              : never
          >
        >,
      ) =>
        cli.subcommands
          .flatMap((group) => group.commands)
          .find((command) => command.name === "connect");
      const defaultConnect = findConnect(yield* makeCli());
      const disabledConnect = findConnect(yield* makeCli({ cloudEnabled: false }));
      expect(defaultConnect).toBe(disabledConnect);
      expect(defaultConnect?.description ?? "").not.toContain("Set up T3 Connect");
    }),
  );
});
