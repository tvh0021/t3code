# Issue tracker

Open issues, known limitations, and a short record of resolved issues to check
before diagnosing a new bug. Release history is in [CHANGELOG.md](./CHANGELOG.md).

## Open issues

### ZED-CONTEXT-001: Zed context meter gets no token usage

Open since 2026-10-12.
Problem: The context meter stays empty for Zed threads.
Cause: The companion Zed bridge never sends ACP `usage_update`; T3's adapter handles it when present.
Done when: the bridge reports context use and capacity for new and resumed sessions, and the meter shows it.
History: Native Zed session storage holds nonzero input and output token counts, but the captured ACP stream has no usage updates.
Status (2026-10-18): fixed in the `~/git_repos/zed-dev` checkout, not yet committed or released: the bridge forwards native `TokenUsageUpdated` as `usage_update` with `used` and `size` for top-level sessions. Close once a bridge release ships to `~/.local/bin` and the meter fills on a live Zed thread.

### ZED-USAGE-001: Zed per-model usage is unverified

Open since 2026-10-18.
Problem: `feat/zed-usage-tracking` (`0b0c98441b`) reads per-model daily totals from Zed's dashboard billing API, but has never run against a live account.
Cause: the monthly Zed allowance is exhausted until about 2026-11-15, so no real Zed turn or authenticated dashboard read was possible.
Done when: after the reset, dashboard auth works, model and category counts and raw costs match Orb invoices, accounts dedupe across environments, a real Zed turn triggers a refresh, and the Usage UI shows it. Then rebase on `main` and merge.
History: offline tests, typechecks and lint pass. The branch predates 0.7.4 and the USAGE-002 fix; its Zed buckets carry no credits, so they count as subscription cost in day and hour totals. `main` now adds the same `UsageRecord.billingDay` field and hourly skip for the ChatLLM ledger; keep one copy when rebasing.

### AG-BG-002: Resumed Antigravity reply runs two answers together

Open since 2026-11-20.
Problem: when a backgrounded command ends, the resumed turn shows two replies in one message with no separator, which can break a code fence.
Cause: Antigravity resumes the model itself when the task ends and holds that reply until the next prompt. The wake prompt flushes it into the same assistant message as the reply to the wake. A manual nudge does the same.
Done when: the held reply and the next reply render as separate messages, or the wake skips the duplicate answer.

### USAGE-010: Official rates missing for Claude Opus 5.6 and Sonnet 5.6

Open since 2026-12-26.
Problem: `apps/server/src/usage/usagePricing.ts` has no verified official rate entries for Claude Opus 5.6 or Sonnet 5.6 (only `gpt-5.6-*` and Claude 5.5 entries exist).
Cause: Not yet added from verified provider pricing during the 2026-12-26 upstream sync; usage falls back to LiteLLM rates when present.
Done when: Verified official API rates for Claude Opus 5.6 and Sonnet 5.6 are added to `OFFICIAL_MODEL_RATES` with unit tests in `usagePricing.test.ts`.

## Known limitations

- **Antigravity on eduroam** (WORKFLOW-003): Antigravity sign-in times out because eduroam's IPv6 path stalls and the native client has no IPv4 fallback. Hotspot and other networks work.
- **Zed organization billing**: Zed Limits reads personal billing only. Organization billing is not supported.
- **Malformed Zed updates** (ZED-UPDATES-001): since the 2026-10-17 sync, the shared ACP adapter drops session updates it can't decode instead of failing the turn. Watch for Zed turns that end with missing text or tool output.
- **Claude child threads keep child rules** (ORCH-CHILD-001): Claude Code saves a `prompt_snapshot` and reuses it on resume, so your direct messages in a delegated Claude thread get `AskUserQuestion` back but keep the child orchestration rules. Other providers switch to the top-level rules.
- **Zed effort tests** (ZED-TEST-001): the legacy Zed tests that checked per-model effort lists and rejected unsupported effort values were removed with the pre-v2 adapter. `ZedAdapterV2.test.ts` covers only model-then-effort ordering.

## Resolved

- **AG-QUOTA-003** (0.18.2): Antigravity limits stayed hidden on macOS 1.5.25. Cause: agy uses Keychain, not token files. Fix: link Keychains and re-read on version updates.
- **AG-BG-001** (0.16.1): Antigravity threads stalled after backgrounding a command. Cause: Antigravity holds the task's end until the next prompt. Fix: watch its database, resume once. Superseded in 0.16.2 by upstream's native background-work continuation (keeping the `stalled` DB lookup).
- **USAGE-009** (0.16.0): Codex credits disappeared or reached incorrect turns. Cause: lost snapshots and token-time ordering. Fix: preserve snapshots, order by snapshot time, refresh caches.

- **CHAT-IMAGE-001** (0.11.1): Rewritten chat images stayed stale. Cause: mounted images retained cached URLs. Fix: workspace changes refresh local image URLs, including outside-workspace files.

- **CHATLLM-CANCEL-001** (0.10.0): ChatLLM ignored Stop and stayed running after completion. Cause: inline execution blocked interrupts; completion updates were missing. Fix: fork execution and publish final status.

- **CHATLLM-USAGE-002** (0.7.5): ChatLLM credits diverged from Abacus's dashboard. Cause: balance changes missed delayed charges and mixed concurrent turns. Fix: use daily ledger credits.

- **USAGE-008** (0.7.5): Usage listed an unpriced `<synthetic>` Claude model. Cause: local errors and interruptions entered usage scans. Fix: aggregation skips synthetic messages, including cached records.

- **USAGE-002** (0.7.5): Day provider costs exceeded Total. Cause: provider columns included credit spend excluded from totals. Fix: periods consistently count subscription costs.

- **CHATLLM-USAGE-001** (0.7.4): ChatLLM undercounted first-turn credits and tool-loop tokens. Cause: missing starting balance and overwritten usage. Fix: share an initial baseline and sum requests.

- **USAGE-007** (0.7.4): Antigravity usage had unknown models and missing prices. Cause: incomplete model attribution and pricing. Fix: recover names, normalize aliases and price Argon.

- **AG-QUOTA-002** (0.7.3): Gemini quotas showed incorrect balances and omitted Argon. Cause: an outdated client version selected incomplete quotas. Fix: request current quotas and hide unused-window countdowns.

- **ZED-CREDITS-001** (0.7.3): Zed failures hid credit errors. Cause: the adapter discarded bridge error text. Fix: preserve the reason and classify exhausted credits as usage limits.

- **ZED-RESUME-001** (0.7.2): Zed continuation failed after restart. Cause: the unsupported-resume error bypassed recovery. Fix: identify the failed method so context recovery runs.

- **ZED-RESET-001** (0.7.2): Zed showed "resets now" after rollover. Cause: stale billing period and cached spend. Fix: advance the period and reread spend once.
- **ZED-VERSION-001** (0.7.1): Zed always showed version 0.1.0. Cause: T3 and the bridge both hardcoded it. Fix: T3 reads the bridge's `--version`, which comes from its Cargo version.
- **ZED-CATALOG-001** (0.7.0): A restart after failed Zed discovery restored retired models. Cause: failed discovery reported ready. Fix: it reports a warning, and the registry keeps the last catalog.
- **ZED-MODELS-001** (0.7.0): Hidden Zed `customModels` weren't wired to the picker. Cause: discovery kept only two hosted models. Fix: refresh lists every hosted model, so custom entries aren't needed.
- **USAGE-005** (0.6.4): Antigravity tokens counted about 3×. Cause: id-less Gemini usage repeated in step, generation and retry records. Fix: identical id-less totals within a database count once.
- **USAGE-006** (0.6.4): Codex credits counted twice. Cause: `sessions` and `archived_sessions` reconciled separately. Fix: each Codex home reconciles as one balance timeline.
- **CHATLLM-WRITE-001** (0.6.4): ChatLLM `write_file`/`edit_file` followed symlinks outside the project. Cause: writes compared path text. Fix: writes check the real path, as Antigravity's file tools do.
- **ZED-001** (0.5.0): Zed Limits needed real account spend. Cause: native credential can't read billing. Fix: dashboard cookie session; user confirmed spend matches the dashboard.
- **CODEX-CREDIT-001** (closed 2026-10-16, no fix): Parser skips a repeated `token_count` payload with a newer credit balance. Never observed; totals unaffected.
- **MOBILE-002** (0.6.3): Phone Usage empty on App Store 2.0.0. Cause: unknown abacus provider fails the whole RPC decode. Fix: host drops ChatLLM entries for mobile.
- **AG-QUOTA-001** (0.6.2): Antigravity Limits missing the Gemini pool. Cause: `antigravity/hub/1.0.0` made the daily endpoint omit Gemini. Superseded by AG-QUOTA-002.
- **CHATLLM-STEPS-001** (0.6.1): Delegated ChatLLM runs ended silently after 20 tool calls. Cause: hidden cap message. Fix: 200/50 per-model cap, visible stop message, per-request timeout.
- **USAGE-004** (0.6.1): Claude Fast spend never appeared in Usage. Cause: extra usage off, so Claude Code silently ran standard speed. Fix: thread notice with the reason.
- **USAGE-003** (0.6.0): Older Codex costs missing from Usage. Cause: scanner skipped compressed `.jsonl.zst` rollouts and `archived_sessions`. Fix: read both, dedupe sessions, keep saved usage.
- **USAGE-001** (0.3.2): Effort variants showed as separate unpriced Usage rows. Cause: no model normalization or official rates. Fix: combine variants and add verified rates.
- **QUALITY-001** (`1bdb2510a7`): Abacus driver-registry test failed. Cause: expectation listed seven drivers and missed Zed. Fix: test expects the full registry.
- **ZED-003** (0.3.1): Zed Full access still asked approval for `pwd`. Fix: Full access runs commands without a prompt; Supervised shows an approval card.
- **PERMISSION-001** (Oct 13 sync): macOS asked for Downloads, Documents, Desktop and Music access during orchestration. Cause unknown. Obsolete: not seen since orchestration-v2 replaced the layers.
- **ACP-REVIEW-001** (Oct 13 sync): Read-only Antigravity review children could write through ACP `fs/write_text_file`. Obsolete: roles removed; delegated reviews run in upstream worktrees, `isolation: "worktree"` with `reviewRef` choosing the commit.
- **DOC-PERMISSIONS-001** (Oct 13 sync): Docs said model-name permission overrides were gone while a helper still chose GPT and Claude modes. Obsolete: helper deleted.
- **AG-TURN-001** (Oct 13 sync): Native Antigravity turns wrote no per-turn usage logs because ACP responses carry no usage. Obsolete: usage comes from the native database scan.
- **QUOTA-RESET-001** (Oct 13 sync): An automatic interrupt cancelled reset-based continuation. Obsolete: fork reactor removed; upstream usage-limit recovery handles reset retries.
- **COORD-001** (Oct 13 sync): Reparenting, settle and worktree-reuse edge cases in the fork's coordination planner. Obsolete: planner removed with the orchestration layers.
- **WORKFLOW-001, WORKFLOW-002** (Oct 13 sync): Orchestration-layer verification gaps and strict Antigravity workflows. Obsolete: layer tools replaced by upstream `delegate_task`.
- **AG-QUOTA-001, earlier** (Oct 13 sync): The fork's quota converter dropped Antigravity Claude windows. Obsolete: upstream's probe reports one shared Claude & GPT bucket.
