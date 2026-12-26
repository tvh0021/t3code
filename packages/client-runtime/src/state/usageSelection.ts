import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  USAGE_CONTRACT_VERSION,
  type UsageAccessRequest,
  type UsageBucket,
  type UsageProviderKind,
  type UsageSummary,
  type UsageSummaryInput,
} from "@t3tools/contracts/usage";
import * as DateTime from "effect/DateTime";
import { withoutUsageProviders } from "./usage.ts";
import {
  bucketsForSource,
  mergeUsage,
  type EnvironmentUsage,
  type MergedUsage,
} from "@t3tools/shared/usageMerge";

/** One environment's answer for a usage window, as a usage page lists it. */
export interface EnvironmentUsageStatus {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly pinned: boolean;
  readonly isPending: boolean;
  readonly canReadDiagnostics: boolean;
  /** Agents still waiting for a usage access answer that this session may save. */
  readonly accessRequests: readonly UsageAccessRequest[];
  readonly isConnected: boolean;
  readonly error: string | null;
  readonly summary: UsageSummary | null;
  /** When a disconnected environment's saved `summary` was read; null for a live answer. */
  readonly lastKnownAt: string | null;
}

const HOUR_MS = 60 * 60_000;

/** Narrows an all-time or past-24-hours answer read earlier to the window a page shows now. */
function cutUsageSummary(summary: UsageSummary, input: UsageSummaryInput): UsageSummary {
  const { sinceDay, untilDay } = input;
  let buckets: readonly UsageBucket[];
  if (input.resolution === "hour") {
    const since = Date.parse(input.sinceTime ?? "");
    const until = Date.parse(input.untilTime ?? "");
    // Servers count hours from the window's own start, so saved hours move onto this window's.
    // An hour that straddles the start counts whole, since its records carry no finer times.
    buckets = summary.buckets.flatMap((bucket) => {
      const start = Date.parse(bucket.hourStart ?? "");
      if (!(start + HOUR_MS > since && start < until)) return [];
      const slot = since + Math.max(0, Math.floor((start - since) / HOUR_MS)) * HOUR_MS;
      return [{ ...bucket, hourStart: DateTime.formatIso(DateTime.makeUnsafe(slot)) }];
    });
  } else {
    buckets = summary.buckets.filter(({ day }) => day >= sinceDay && day <= untilDay);
  }
  const cut = { ...summary, sinceDay, untilDay, buckets };
  return {
    ...cut,
    // Buckets carry no session ids, so a session spanning days or models counts more than once here.
    sources: summary.sources.map((source) => ({
      ...source,
      distinctSessions: Math.min(
        source.distinctSessions,
        bucketsForSource(cut, source).reduce((sum, bucket) => sum + bucket.sessions, 0),
      ),
    })),
  };
}

/** Lists a disconnected environment with the newest usage it reported before it went away. */
export function withLastKnownUsage(
  status: Omit<EnvironmentUsageStatus, "lastKnownAt">,
  lastKnown: UsageSummary | null,
  input: UsageSummaryInput,
): EnvironmentUsageStatus {
  if (status.isConnected) return { ...status, lastKnownAt: null };
  const summary =
    lastKnown !== null && (status.summary === null || lastKnown.readAt > status.summary.readAt)
      ? cutUsageSummary(lastKnown, input)
      : status.summary;
  if (summary === null) return { ...status, lastKnownAt: null };
  return { ...status, isPending: false, error: null, summary, lastKnownAt: summary.readAt };
}

/** Adds up the environments that answered; `keepBucket` narrows each answer first. */
export function mergeAnsweredUsage(
  environments: readonly EnvironmentUsageStatus[],
  keepBucket?: (bucket: UsageBucket) => boolean,
): MergedUsage {
  const answered: EnvironmentUsage[] = environments.flatMap(({ environmentId, label, summary }) =>
    summary === null
      ? []
      : [
          {
            environmentId,
            label,
            summary:
              keepBucket === undefined
                ? summary
                : { ...summary, buckets: summary.buckets.filter(keepBucket) },
          },
        ],
  );
  return mergeUsage(answered, USAGE_CONTRACT_VERSION);
}

const NO_HIDDEN_PROVIDERS: ReadonlySet<UsageProviderKind> = new Set();

/** The selected environments (all for `null`) and their merged usage without hidden providers. */
export function selectEnvironmentUsage(
  environments: readonly EnvironmentUsageStatus[],
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
  hiddenProviders: ReadonlySet<UsageProviderKind> = NO_HIDDEN_PROVIDERS,
) {
  const selectedEnvironments =
    selectedEnvironmentIds === null
      ? environments
      : environments.filter((environment) => selectedEnvironmentIds.has(environment.environmentId));
  return {
    environments,
    selectedEnvironmentIds,
    hiddenProviders,
    selectedEnvironments,
    merged: mergeAnsweredUsage(withoutUsageProviders(selectedEnvironments, hiddenProviders)),
  };
}
