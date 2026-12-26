import {
  managedNightlyDeniedMessage,
  managedUpdatesMessage,
  type ManagedPolicyDocument,
} from "@t3tools/contracts/managedPolicy";
import type { CliReleaseChannel } from "@t3tools/shared/cliRelease";

/**
 * The update mirror the policy sends updates to, or `undefined` for the public releases. It wins
 * over the environment, which a user can set.
 */
export function managedUpdateMirror(document: ManagedPolicyDocument | undefined) {
  const feedUrl = document?.limits?.updates?.feedUrl;
  return feedUrl === undefined || document === undefined
    ? undefined
    : { organization: document.organization, feedUrl };
}

/**
 * Why the managed policy refuses an update a user or maintainer asked for, or `undefined` when it
 * allows it. Background downloads follow the same limits as explicit requests.
 * Pass `targetChannel` when the caller picks the release; the desktop app gates its own channel.
 */
export function managedUpdateRefusal(
  document: ManagedPolicyDocument | undefined,
  targetChannel?: CliReleaseChannel,
): string | undefined {
  // Personal fork: upstream releases would replace this build, so every update is refused.
  return forkUpdatesRefusal(upstreamUpdateRefusal(document, targetChannel));
}

export const FORK_UPDATES_REMOVED_MESSAGE =
  "Updates from upstream T3 Code are turned off in this personal build. Rebuild from the fork to update.";

const forkUpdatesRefusal = (_upstream: string | undefined): string | undefined =>
  FORK_UPDATES_REMOVED_MESSAGE;

function upstreamUpdateRefusal(
  document: ManagedPolicyDocument | undefined,
  targetChannel?: CliReleaseChannel,
): string | undefined {
  const updates = document?.limits?.updates;
  if (document === undefined || updates === undefined) return undefined;
  if (updates.mode === "off") return managedUpdatesMessage(document.organization);
  if (updates.allowNightly === false && targetChannel !== undefined && targetChannel !== "stable") {
    return managedNightlyDeniedMessage(document.organization);
  }
  return undefined;
}
