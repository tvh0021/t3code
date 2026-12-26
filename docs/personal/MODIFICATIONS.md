# Personal fork modifications

The detailed companion to [the changelog](./CHANGELOG.md). Each feature area
describes current behavior (**Now**), then the reasons behind each change
(**Decisions**), keyed by release and [issue tracker](./ISSUE_TRACKER.md) ID.
Search for a version or ID from a changelog line to find its reasoning. When a
decision and **Now** disagree, **Now** wins.

## Look and feel

**Now.** The sidebar title has two lines, `T3 Code` and italic `personal`. The
default font sizes are interface 20px, prompt 18px, code 18px and terminal 17px
(`packages/contracts/src/settings.ts`); saved preferences override them. Chat
renders inline and block math with KaTeX, including inside tables and bold or
italic text. HTML file links open in the system browser, with the integrated
browser in the context menu. Local chat images reload after the agent changes
the workspace, including images at absolute paths outside the project.

**Decisions.**

- 0.16.0: upstream moved PDF markdown links into the built-in file viewer
  and removed `shouldOpenMarkdownFileLinkInBrowserByDefault`. The helper stays
  for `.html` and `.htm` links so HTML files still open in the system browser
  while PDFs follow upstream.
- 0.14.0 (CHAT-IMAGE-001): upstream's `WorkspaceMutationIdContext` in
  `ChatMarkdownMedia.tsx` now refreshes local images after workspace changes,
  replacing the fork's duplicate context.
- 0.11.1 (CHAT-IMAGE-001): mounted images kept their cached URLs after file
  rewrites. Workspace changes now invalidate those URLs.
- Before 0.0.42: messages without math delimiters skip math preprocessing and
  plugins, so ordinary chat pays nothing for KaTeX.
- 0.3.1: KaTeX markup and stylesheet are pinned to the same version (0.18.7).
  A mismatch drew vector accents inside their letters.
- 0.9.0: upstream's shared math pipeline (`@t3tools/shared/markdownMath`,
  `MarkdownMath.tsx`, `MathTypeset.tsx`) replaces the fork's `chatMarkdownMath.ts`
  preprocessor and `rehype-katex`. It covers the same cases (`$skill` tokens,
  currency, `\( \)` and `\[ \]`, tables) and renders markup and stylesheet from
  one `katex` import, so the 0.18.7 pin is gone and upstream's `katex` range
  applies. The fork's KaTeX "clearance" CSS in `apps/web/src/index.css` (shifted
  fraction denominators and radical lines, hidden overflow on display math) is
  gone too: it compensated for that mismatch, and on correct markup it pushed
  the inner denominator of a nested fraction into the outer bar and clipped
  tall inline fractions. The fork keeps `mathRenderingEnabled` defaulting to on
  (`packages/contracts/src/settings.ts`); upstream defaults it to off.
- 0.3.1: HTML files are served by the environment that owns them, including
  files outside the workspace. PDFs are unchanged.
- 0.3.3: upstream's provider badge helpers are back. An earlier sync had
  silently reverted them. The temporary "Abacus" -> ChatLLM relabel was removed with the ChatLLM provider.

**Removed.** Single-instance provider badges were hidden before 0.0.42; 0.3.3
restored upstream's badges. Version 0.14.0 removed the fork's image refresh
context in favor of upstream's equivalent.

## ChatLLM provider (removed)

**Removed.** The `abacus` / ChatLLM (RouteLLM) provider, its adapter, MCP bridge,
model/limits probes, billing ledger scanner, turn usage writer, mobile usage
compatibility filter, PDF text-extraction worker changes (`DocumentText.ts`,
`documentTextWorker.ts`, server `pdfjs-dist`), and all UI/i18n wiring were removed
in 0.19.0 after the developer canceled the ChatLLM subscription.
`usageScanCache.ts` (now v23) keeps the fork's slot layout (slots 12..16 for
Codex credits and snapshot timestamps, slot 17 for `modelCalls`) so existing
caches decode cleanly and drop old `abacus` entries individually.

**Historical decisions (prior to removal).**

- 0.7.4 (CHATLLM-USAGE-001): `AbacusAdapterV2` overwrote usage after each
  request. It now sums every request's tokens.
- 0.7.5 (CHATLLM-USAGE-002): per-turn credits from account balance changes
  missed late charges and mixed concurrent turns. Turn logs now hold tokens only,
  and credits come from Abacus's billing ledger (`abacusLedger.ts`); see Usage.
- 0.6.1 (CHATLLM-STEPS-001): the old 20-call cap ended delegated runs with a
  silent `completed`. The cap now depends on the model, the batch that would
  exceed it is skipped so history has no unanswered calls, and the turn ends
  with a visible message that delegated tasks report as their summary.
- 0.6.4 (CHATLLM-WRITE-001): writes compared path text, so a symlink
  inside the project could redirect them outside it. They now check the real
  path (`resolveWorkspaceWritePath`). `execute_command` can still write
  anywhere, so this is not a sandbox.
- 0.10.0 (CHATLLM-CANCEL-001): `startTurn` ran the whole tool loop before
  returning, so the `provider-turn.start` effect held the thread's outbox lane
  and interrupts and steers queued behind it until the turn ended on its own.
  The loop now runs in a fiber forked into the session scope, as
  `ClaudeAdapterV2` does, and the turn ends with a final `provider_turn.updated`
  so the projection shows it finished.
- 0.14.1 (CHATLLM-MCP-001): the adapter offered only its five built-in
  tools, so a ChatLLM model asked to delegate ran `t3 thread start` and made an
  unlinked top-level thread. It now reaches T3's MCP tools as above.
- 0.14.1: `settingsSecrets.ts` omitted `abacus` from `providerSecretFields`, so
  `sessionCookie` stayed in `settings.json` and went unredacted over WebSocket.
  `providerSecretFields` now includes `AbacusSettings`, so the secret store
  holds the cookie and WebSocket snapshots redact it. `forkProviderSettings.ts`
  isolates the ChatLLM and Zed settings schemas from `settings.ts`.
- 0.13.0 (CHATLLM-PDF-001): `read_file` decoded PDFs as UTF-8 and any
  attachment failed the turn. PDFs now go through upstream's document-text
  worker with a pdf.js branch. Uploaded PDFs still get no `.txt` sidecar, so
  Claude and Codex attachment prompts are unchanged. Scanned PDFs return an
  error naming that cause; there is no OCR.
- 0.10.0: moving ChatLLM onto Pi or OpenCode as a custom OpenAI-compatible
  provider was checked and rejected. RouteLLM handles their tool calling
  (parallel calls, tool results, streamed usage), but neither harness is in use
  here, and the usage, ledger and catalog code would remain. Keep this loop.

**Removed.** In the 0.4.0 sync: parent access to T3 coordination tools over the
HTTP MCP bridge, and the read-only tool set for review workers. Delegated
reviews now run in their own worktree instead (see Delegated tasks).

## Usage

**Now.** Usage prices every provider's tokens at API-equivalent rates. Codex
credits cost $0.04 (`packages/contracts/src/usage.ts`).
Effort and thinking variants of a model share one row. Credit-based usage is
shown separately from subscription usage. Day and hour columns, totals and charts
count subscription costs only. Locally generated Claude `<synthetic>` messages
do not count as usage. The period picker includes All time
(`Cmd+Option+5` on macOS, `Ctrl+Shift+5` elsewhere) and remembers the last period. Every provider is read from its native transcripts or database. Antigravity model aliases share a priced model row, and unnamed
steps inherit the nearest named model when available. Long-context tokens and
Claude 1-hour cache writes use their tier rates, including historical launch
rates. Codex credits follow balance snapshot timestamps across ledger entries
and rollouts; older cached entries missing those timestamps are reparsed.
On web and desktop, a disconnected machine keeps counting with the usage it last
reported, labelled with that time.

**Decisions.**

- 0.20.0: `usageLastKnown` (`packages/client-runtime/src/state/server.ts`)
  saves all-time and past-24-hours usage per remote machine under a key without
  dates, because upstream's `usageSummary` copies are keyed by exact window and
  miss the next day. `withLastKnownUsage` cuts the copy to the window on screen.
  Session counts for a cut copy are an upper bound (buckets carry no session
  ids). Mobile is not wired up. Added a `usage.period.all:mod+alt+5` keybinding
  migration in `apps/server/src/keybindings.ts` so saved macOS configs migrate
  All time from `mod+shift+5` alongside upstream's `3`/`4` migrations.
- 0.19.1: adopted upstream `usageScanCache.ts` v21 with a fork-v19
  migration reader (`Claude < 20` so fork-v19 Claude entries re-parse once for
  thinking tokens, `Grok < 21 || !grokTurnFallback`, `Codex < 18` with recorded
  parse errors, and any accepted Codex cache version with undated credit
  balances), preserving cached files and Codex credit/timestamp/modelCalls
  slots (12..17). Mirrored
  upstream's macOS screenshot workaround in `packages/shared/src/keybindings.ts`
  by binding `usage.period.all` to `mod+alt+5` on macOS
  (`usagePageOpen && isMac`) and `mod+shift+5` elsewhere
  (`usagePageOpen && !isMac`).
- 0.19.0: integrated upstream's daily pre-aggregated file rollup fast
  path (`preAggregateFileRecords` / `addPreAggregated`) with Codex credit
  reconciliation and historical launch-rate pricing (`record.timestampMs`).
  `PreAggregatedDayBucket` carries `credits` and `isCredit`, `accumulateRecord`
  keeps the `codex-auto-review` zero-cost rule, and `UsageService` guards
  `canUseRollup` with `file.records === cached.records` so files whose credits
  were synthesized by cross-file reconciliation fall through to exact
  per-record aggregation without losing summary caching.

- 0.16.3: bumped `usageScanCache.ts`
  to v19 with a one-way fork-v18 -> v19 migration reader. Fork credit and
  timestamp columns stay at slots 12..16, upstream's `modelCalls` sits at slot
  17, legacy numeric `malformedRecords` counts convert to `[]` on load (while
  newly scanned files keep upstream's dated `mt` array), and pre-v19 Grok
  entries re-parse for per-call context tiers.
- 0.16.2: adopted upstream's `usageHistoryRetentionDays` setting and
  scan-cache pruning (`pruneScanCache`, `retentionCutoffMs`) in
  `UsageService.ts` while keeping the fork's `"unlimited"` default in
  `packages/contracts/src/settings.ts`.
- 0.16.0 (USAGE-009): ledger records lost balance snapshots, and token-time
  ordering misplaced charges. `codexUsage.ts` preserves snapshots,
  `usageAggregation.ts` reconciles by snapshot time, and `UsageService.ts`
  reparses cached files missing timestamps through `usageScanCache.ts`.
- 0.16.0: upstream added long-context tier pricing and 1-hour Anthropic
  cache-write rates in `usagePricing.ts`. Official Claude rates now include 2x
  input for 1-hour cache writes, `withTableSpeedTiers` scales LiteLLM
  long-context multiples onto official base and launch rates, Codex
  `token_count` credit snapshots merge onto `token_usage_record` ledger entries
  with their snapshot timestamps, and `usageScanCache.ts` v18 stores fork credit
  columns, snapshot timestamps, and 1-hour cache tokens while keeping saved
  history past 92 days.
- 0.16.0: upstream added Antigravity model ID learning, rate-model
  mapping, and model quality ranking in `antigravityUsageReader.ts`. The fork
  keeps ID 1401, `-trial` and `-n` suffix stripping, nearest-model compaction
  fallback at quality 0, and id-less duplicate suppression scoped to
  within-generation duplicates and compatible step model IDs.
- 0.6.3 (MOBILE-002): newer phone apps reject the whole Usage reply when it
  contains ChatLLM. `ForwardCompatibleArray` doesn't drop unknown entries inside
  RPC replies, so the host removes ChatLLM for every mobile client
  (`usageClientCompatibility.ts`). app.t3.codes is not projected. Since the
  0.12.0 sync the host reads the client from the connection's
  `clientSurface` parameter, because upstream removed the stored client origin.
- 0.3.2 (USAGE-001): price precedence is custom prices, then provider-reported
  cost, then verified official rates, then LiteLLM (`usagePricing.ts`).
  Estimates leave out Gemini cache storage.
- 0.3.2: `gemini-pro-agent` maps to Gemini 3.1 Pro and the Gemini Flash tiers
  combine, matching Antigravity's own labels. `codex-auto-review` costs nothing
  and doesn't move the credit baseline.
- 0.3.3, 0.4.0: Codex credits come from balance snapshots ordered by time
  across every rollout, so a forked or duplicated session doesn't charge the
  same balance drop twice. The scan cache (v6) stores each record's balance.
- 0.6.0 (USAGE-003): Codex compresses old rollouts to `.jsonl.zst` and moves
  some to `archived_sessions`. The scanner reads both and counts duplicate
  sessions once. Saved usage no longer expires after 92 days, so it outlives
  provider cleanup; usage deleted before its first scan is still lost. Since
  the 0.12.0 sync, upstream's transcript reader handles `.jsonl.zst`, and
  the fork dropped its copy.
- 0.6.1 (USAGE-004): speed comes from the provider's reported `usage.speed`,
  not the selected option. Claude Code silently drops Fast when the account
  can't serve it, so the Claude adapter adds one thread notice with the reason.
- 0.6.4 (USAGE-006): Codex balances are account-wide, so each Codex home
  reconciles `sessions` and `archived_sessions` as one timeline. Reconciling
  each directory alone charged the same drop once per directory.
- 0.6.4 (USAGE-005): Gemini usage in Antigravity databases has no
  response id, and each call appears in its step, its generation and the
  generation's retry list. Identical id-less totals within one database count
  once (`antigravityUsageReader.ts`, upstream's file).
- 0.7.4 (USAGE-007): Antigravity step rows often carry only a numeric
  model ID, while their generation rows carry names such as
  `claude-opus-5-5-medium`. A real name beats an `antigravity-model-<id>`
  placeholder when the two merge, and IDs 1318, 1322 and 1401 are mapped.
  Steps with no model at all (context compaction) take the nearest named
  step's model, then the nearest generation's. Gemini access-tier suffixes
  `-trial` and `-n` bill as the base model, and `gemini-pro-default` joins
  `gemini-pro-agent` as Gemini 3.1 Pro.
- 0.7.4 (USAGE-007): Gemini 4 Argon uses Google's introductory rate of $2
  input, $10 output and $0.10 cached per 1M tokens, valid through 2026-11-30.
  The shared rate also prices ChatLLM Argon usage without changing its reported credits.
- 0.10.0: launch rates carry their end date (`introductoryUntil` in
  `usagePricing.ts`) and each record is priced by its own timestamp, so Argon
  doubles on 2026-12-01 and Gemini 3.8 Flash on 2027-01-01 without an edit, and
  history before the change keeps its launch price. GPT-5.6 Sol's promotional
  rate has no published successor, so its row is undated.
- 0.7.5 (CHATLLM-USAGE-002): the ledger is the undocumented
  `_getOrganizationComputePointLog` endpoint behind the Abacus billing page.
  It returns 30 UTC days per model, so `usage-abacus-ledger.json` keeps older
  days. It refreshes during Usage scans, at most once a minute, and charges post
  within minutes. Token pricing supplies estimates when daily ledger data is
  unavailable or the view needs hourly timestamps.
- 0.7.5 (USAGE-002): `mergeUsage` included credit spend in period provider
  columns but omitted it from Total. Both now use subscription costs.
- 0.7.5 (USAGE-008): Claude's local errors and interruptions appeared as an
  unpriced model. The fork skipped `<synthetic>` records in aggregation; since
  0.10.0 upstream drops them in the Claude parser and the scan cache instead.
- 0.14.1: Codex logs only a turn's last request, and a forked rollout's copied
  history can stop short of its parent's totals, so `parseCodexRecord` in
  `codexUsage.ts` counted whole-request gaps as malformed and dropped the
  reported request. Positive input and output gaps now bill the reported
  request without marking the record malformed.
- A 20,000-bucket merge has a 1,000 ms test budget (`usageMerge.test.ts`).

**Removed.** In the 0.4.0 sync, the fork's Antigravity per-turn logs and its
protobuf trace decoder gave way to upstream's SQLite scanner. In 0.10.0, the
v5 Usage contract for App Store 1.2.x and 1.3.x (MOBILE-001); those builds are
gone, and every mobile client now gets v6 without ChatLLM.

## Limits

**Now.** Limits shows reset countdowns for Zed besides upstream's providers.
Antigravity limits come from upstream's `agy usage --json` probe (requires
`agy >= 1.5.22`): per-instance file-token probes copy either
`antigravity-oauth-token-unified` (when `antigravity-oauth-token-unified-session`
is present and `AGY_UNIFIED_LOGIN` is enabled) or `antigravity-oauth-token`
into a scoped `t3-agy-usage-*` temp directory and delete any legacy
`usage-home` token copy. Upstream (`e701838484`) removed the personal OAuth
macOS Keychain fallback, so Keychain-only Macs need to sign in again to write
a profile token file. Windows use Gemini-first,
shortest-window-first ordering (`sortUsageWindows`). Zed shows
`$X of $Y spent`, or `$X spent, no limit`. After rollover, T3 advances an ended
billing period by calendar months and rereads spend once.

**Decisions.**

- 0.19.1: upstream removed the Antigravity Keychain fallback
  (`e701838484`), so Keychain-only Macs need to sign in again. Keep the
  anonymous Antigravity Mac merge in `collectLimitAccounts`
  (`packages/shared/src/usageLimits.ts` — matching identity-less Antigravity
  native rows against identified rows first, then other anonymous rows, when
  every used window resets within a minute of the other's while ignoring rolling
  unused windows) for one more release until every paired Mac runs this build
  and `agy >= 1.5.30`, then drop it.
- 0.18.2 (AG-QUOTA-003): on macOS, `agy 1.5.x` authenticates through the login
  Keychain even under `SSH_CONNECTION`, leaving `antigravity-acp/antigravity-oauth-token`
  absent while `usage-home` hid `$HOME/Library/Keychains`. Fork 0.18.2 probed
  Keychain metadata with `security` and symlinked `usage-home/Library/Keychains`
  to `$HOME/Library/Keychains`. 0.19.0 adopted upstream's fallback
  that preserves real `HOME` for personal OAuth without a file token (while
  returning `unsupported` for business OAuth without a file token), and kept
  symlink-only cleanup of legacy `usage-home/Library/Keychains` symlinks before
  file-token probes and on sign-out. `AntigravityProvider.ts` still bypasses
  the 5-minute usage refresh throttle when the observed runtime version changes.
- 0.18.1: adopted upstream's `agy usage --json` probe in
  `antigravityUsageLimits.ts` (requires `agy >= 1.5.22`). Server normalization
  in `makeUsageLimits` sorts windows by window kind then ID, while the Limits
  view applies fork Gemini-first grouping through `displayLimitWindows`. Dropped
  the fork's direct `v1internal` HTTP probe, CLIProxyAPI Antigravity hub quota
  reads (`cliproxyApi.ts` and its tests), and `@napi-rs/keyring` from
  `apps/server/package.json`. Adopted upstream's `gemini-`/`3p-` matching in
  `exhaustedUsageWindow` (`packages/shared/src/usageLimits.ts`) while keeping
  `displayLimitWindows` and `antigravityWindowLimitsModel`.
- 0.16.3: upstream #43026 removed
  direct `v1internal` Antigravity quota reads (`96423cb5e2`) due to Google
  account-flagging warnings. The fork retains `antigravityUsageLimits.ts` and
  its restored wiring (`AntigravityProvider`, `AntigravityDriver`,
  `cliproxyApi`, `UsageLimitSources`, `usageLimits.ts`,
  `ThreadDetailsUsage.logic.ts`, `@napi-rs/keyring`) as fork-owned for now;
  track upstream for official ACP/CLI quota support on future syncs.
- 0.4.0: the fork adopted upstream's Antigravity quota probe and its shared
  Claude & GPT bucket instead of keeping its own converter.
- 0.7.3 (AG-QUOTA-002): Google's daily quota endpoint omits both
  the Gemini and Gemini 4 Argon groups when the request identifies as
  `antigravity/hub/1.0.0`. Personal 0.6.2 merged the non-daily endpoint to fill
  in Gemini, but that endpoint reports a separate unused Gemini quota (98%
  weekly and 100% five-hour). Identifying as `antigravity/hub/2.24.0` returns
  the real Gemini and Argon pools in `makeAntigravityUsageProbe`. The probe retains
  upstream's merge of both quota endpoints, keeping the higher used percentage
  when both report a bucket, so a missing group on one endpoint stays visible.
  Unspent rolling windows omit their synthetic `now + 5h` reset timestamp.
  Since the 0.12.0 sync, upstream handles this in `summaryResetTime`, and
  the fork keeps only the shortest-window-first sort.
- 0.5.0 (ZED-001): Zed's own credential can't read billing, so spend comes from
  `cloud.zed.dev` with a dashboard sign-in. Desktop signs in with **Connect** in
  Zed provider settings; other clients paste the dashboard Cookie header. The
  session lives in the host's secret store. Spend is read at provider start,
  after each Zed turn, and once when the cached period ends. A missing or expired session shows a
  notice, not an empty bar. Only personal billing is read.
- 0.7.2 (ZED-RESET-001): Zed's `subscriptions/current` keeps reporting the
  ended billing period for hours after the monthly rollover, so
  `zedSpendToUsageLimits` rolls an ended period forward by calendar months.
  When the cached period ends, the next status probe also rereads spend once
  per period end (`endedZedPeriod` in `ZedDriver`), which is still not polling.

**Removed.** In 0.18.1, the fork's direct `v1internal` Antigravity quota probe,
CLIProxyAPI Antigravity hub quota reads, and server `@napi-rs/keyring`
dependency gave way to upstream's `agy usage --json` probe.

## Antigravity

**Now.** Antigravity always runs over ACP with the `t3-code` client identity
and refuses `agy 1.5.0` (upstream #43087). Accounts can offer Claude
Opus 5.5 and Sonnet 5.5 at low, medium, and high effort next to Gemini.
Built-in seeds fill the picker until live discovery answers.
Native task results appear in the work trace without ending the prompt. ACP
errors keep the native operation and error text.
Work rows can lead with a per-step description, but current runtimes never send
one (see Decisions). A turn that sends
nothing for 15 minutes ends with the last native error, when there is one.
Upstream's native background-work continuation resumes backgrounded commands
and uses upstream's retired-prompt lookup in `AntigravityTurnOutcome.ts`. Upstream's
`linkAntigravityUserConfig` links `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`,
and `~/.gemini/config/skills.json` into the profile (it does not link
`~/.gemini/config/AGENTS.md`). Conversational sessions
omit the terminal `ACP fallback:` prompt line, disable `generate_image` (plus
`ask_question` on delegated subagent runs), and expose a short `ag/<12-hex>`
`GEMINI_HOME` symlink on Unix so skill and artifact paths stay compact in
prompts. The instance setting **Auto-compact after** (`autoCompactThreshold` in
`AntigravitySettings`) sets `AGY_CLI_AUTO_COMPACT_OVERRIDE` (agy 1.5.15+) on
every ACP launch in `AntigravityDriver`'s `makeRuntime`. When it is empty, any
inherited value stays.

**Decisions.**

- 0.18.0: the threshold is a validated instance setting, not only a free-form
  environment variable, so a value `agy` cannot read fails at decode time
  (`ANTIGRAVITY_AUTO_COMPACT_PATTERN` in `settings.ts`). `makeRuntime` applies it
  after thread variables, so a thread cannot override it.
- 0.16.3: adopted upstream's
  retired-prompt lookup in `AntigravityTurnOutcome.ts`, dropping the fork's
  `doneOrErrorOnly` filter and custom stall wording, and adopted upstream #43087
  (always identify as `t3-code`, refuse `agy 1.5.0`).
- 0.16.2: dropped the fork's `<user_rules>` /
  `~/.gemini/config/AGENTS.md` prompt injection (`AntigravityDriver.ts`,
  `readAntigravityUserRules`, `withAntigravityUserRules`) in favor of
  upstream's `linkAntigravityUserConfig`. Path change: upstream links
  `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`, and `~/.gemini/config/skills.json`,
  never `~/.gemini/config/AGENTS.md`; move or symlink `config/AGENTS.md` to
  `~/.gemini/AGENTS.md` and verify agy 1.5.x loads it.
- 0.16.2: replaced the fork's AG-BG-001 background-task watcher with
  upstream's native background-work continuation, keeping the fork's `stalled`
  native conversation-DB error lookup.
- 0.16.1 (AG-BG-001): Antigravity 1.5.9 ends turns while a backgrounded command runs and
  resumes the model natively when it ends, but sends nothing until the next
  prompt opens, so the thread stalled with the result unseen. The runtime
  only records the end as a `Task id "…" finished with result:` message step
  in its conversation database. While any `execute` tool call from a settled
  turn is still running, `watchAntigravityBackgroundTaskEnds` watches that
  database (file events, no polling) and offers one continuation through the
  shared ACP adapter's `watchBackgroundTaskEnds`. Upstream replaced `holdsIdleRelease` with `hasPendingBackgroundWork` and
  listening-agent-server checks (dropped dead `holdsIdleRelease` in
  0.19.0). The held `tool_call_update` flushed at the next
  prompt, or the watch ending, retires the call. Stop, even after the turn
  settled, a new native session, and the next turn cancel the watch. Known
  gap: a second task that ends during the continuation prompt is missed,
  since the next watch starts from a fresh baseline, and costs one manual
  nudge. A wait instruction was dropped: the 1.5.9 ACP tool set has no
  blocking wait, and `run_command` tells the model to end the turn.
- 0.16.0: upstream replaced the managed 1.4.5 bundle pin with the managed
  `agy` CLI at 1.5.1 or newer in `antigravityCliRelease.ts`, so the fork
  dropped `antigravityRelease.test.ts`.
- 0.20.0: dropped `extractBackgroundTaskId`,
  `extractBackgroundToolMutation`, and `parseAntigravityTaskNotification` after
  upstream #62970 removed those hooks from `AcpAdapterFlavor` as dead code.
- 0.15.0: the canonical profile path under `providers/antigravity/<sha256>`
  repeated in every skill and artifact path the runtime puts in prompts.
  `prepareAntigravityProfile` links a short `ag/<12-hex>` alias to it and falls
  back to the canonical path on Windows or if linking fails.
- 0.14.1 (superseded by 0.16.2): T3's private `GEMINI_HOME` hides `~/.gemini/config/AGENTS.md`, and
  the 1.4.5 runtime ignores rule files even inside its profile (probed at
  `config/AGENTS.md`, `config/rules/AGENTS.md`, and `GEMINI.md` at the root and
  in `config/`). The driver reads the real file at each runtime start and puts
  it in `<user_rules>` ahead of T3's `systemPrompt.append`. Helpers and text
  generation send no append, so they stay rule-free. Older runtimes cannot
  append and get no rules.
- 0.14.1: Antigravity's protocol has a per-step description in
  `rawInput.toolAction` or `toolSummary` for built-in tools and in
  `_meta.prompt` for MCP tools.
  `antigravityToolLabel` reads it into the turn item's `intent`, which web and
  mobile rows show first. Browser tests on 1.1.1 and 1.4.5, under both client
  identities, found that the ACP server strips `toolAction` and `toolSummary`
  from `rawInput` and sends MCP calls without `_meta.prompt`, so rows still show
  only the tool or path. Only the unit fixtures carry those fields. The
  progress lines the Antigravity app shows come from the user's global rules,
  now appended to the system prompt. The prompt watchdog reads the native
  conversation database for the last step, so a silent Gemini 502 retry loop
  reports the backend error instead of a generic timeout.
- 0.14.0: newer Antigravity runtimes support the `t3-code` identity.
  `AntigravityAcpSupport.ts` adopts upstream's 1.5.1 version gate and keeps the
  Zed identity for older runtimes, including the pinned 1.4.5 release.
- 0.3.0: the Claude variants depend on the Google account and Google's
  undocumented client allowlist. Catalog refreshes keep them only when account
  discovery reports them.
- 0.3.1: incomplete task notifications followed by whitespace caused quadratic
  regex backtracking; the parser no longer backtracks.
- 0.5.0: new files in new directories failed when the workspace path ran
  through a symlink, such as macOS `/var`. Retired in the 0.12.0 sync:
  upstream resolves linked ancestors and no longer lets Antigravity write
  through the client file system.

**Removed.** In the 0.4.0 sync: the Full-access lock from 0.1.2 (Antigravity now
follows the thread's permission mode), and the four-thread provider command
queue from 0.3.1, which kept a slow sign-in from blocking other threads at
startup.

## Zed

**Now.** Zed runs through a companion bridge, `zed-acp-server`, from
[tvh0021/zed](https://github.com/tvh0021/zed) (`main`, released as
`personal-vX.Y.Z`) and set as the Zed provider's binary path. Desktop updates don't include it. It
uses the existing Zed sign-in. Refresh lists every hosted model on the account
through `--list-models`, labeled by upstream provider, and keeps custom models.
A failed refresh keeps the last list and shows a warning. Answers, tools, child
agents and approvals stream into the thread. Thinking effort uses Zed's native
values. After an app restart, a bridge without session resume support starts
a fresh provider session with saved conversation context. A failed prompt
shows Zed's reason, and running out of credits shows as a usage limit.

**Decisions.**

- 0.20.0: switched `ZedAdapterV2` from deleted
  `supportsCompaction: true` to `compactViaAdvertisedCommand: true`, and
  re-mounted `ZedDashboardSection` in `ProviderSettingsPanel`'s redesigned
  `account` slot.
- 0.19.1: upstream's gt-i18n dropped `mFallback`, and `mSource` needs GT
  initialized. The Zed badge therefore threw whenever code imported
  `@t3tools/client-runtime/platform` before GT started, which broke the
  desktop unit tests. The badge in `providerClients.ts` is now a plain
  `"Early Access"` like Kiro's, so non-English locales show it in English.
- 0.16.2: replaced the fork's `isZed` special-case in
  `ProviderRegistry.ts` with upstream's generic `isIncompleteInstalledProbe`
  check, which preserves the cached catalog on incomplete installed probes.
- 0.7.2 (ZED-RESUME-001): the bridge lacks load and resume support.
  `AcpSessionRuntime` now identifies the unsupported restore method so the
  existing ACP adapter fallback can start a fresh session and carry context
  forward through `ProviderTurnStartService`.
- 0.7.3 (ZED-CREDITS-001): prompt failures showed only "Provider turn failed."
  The bridge sends Zed's error as the text of a generic `-32000`, losing Zed's
  payment-required category, so `zedPromptFailure` passes the text through and
  matches credit wording to classify a usage limit. It sets no reset time, so
  limit recovery doesn't auto-resume Zed threads.
- Before 0.0.42: identical completed tool snapshots are dropped; repeating them
  split answers mid-word and flooded the activity list.
- 0.1.3: web search, child-agent forwarding and streaming tool updates need
  bridge commit `317b394ae4` or later. Child tool IDs stay distinct, and child
  text never replaces the parent answer.
- 0.2.0: effort needs bridge commit `11708bd472` or later. Model switches keep
  only compatible effort values.
- 0.5.1: after the 0.4.0 sync Zed turns failed with `Model not available`. The
  thread's model now reaches the bridge's startup `--model` argument, and the
  model is sent before effort even when the bridge advertises no model setting.
- 0.7.0: `parseZedModels` keeps the bridge's whole hosted catalog instead of
  the newest Sonnet and Luna, which hid every other model on the account.
  Provider labels and the account default need bridge commit `aa2e090c03` or
  later, which also leaves out models Zed has disabled. Older bridges list the
  same models without labels, with the first as default.
- 0.7.0 (ZED-CATALOG-001): failed discovery reported ready, so a restart
  replaced the cached catalog with retired seed models. `checkZedProviderStatus`
  now reports a warning, and `shouldRetainMissingProviderModels` keeps the last
  catalog for an installed Zed provider in that state.
- 0.7.1 (ZED-VERSION-001): `checkZedProviderStatus` showed a hardcoded 0.1.0,
  and the bridge's `initialize` reply hardcoded the same. The probe now runs
  `--version` instead of `--help` and parses its output, so it needs bridge
  0.2.1 or later; older bridges fail the probe.
- Open (ZED-CONTEXT-001): the bridge sends no context usage.

## Delegated tasks

**Now.** Agents delegate through upstream's `delegate_task`. The fork adds two
things:

- **Review worktrees.** A `reviewRef` is resolved to a commit and passed to
  upstream's `isolation: "worktree"` as its base, so the child reviews that
  commit instead of the parent's current one (`OrchestratorMcpService.ts`).
  `reviewRef` is only supported on local worktrees and is not forwarded across
  linked environments, so the server rejects `reviewRef` with a remote
  `target.environmentId`.
- **User orchestration rules.** Top-level turns receive T3's full orchestration
  sections plus `~/.agents/ORCHESTRATION.md` (or `T3_USER_ORCHESTRATION_INSTRUCTIONS`).
  Delegated subagent turns (`isDelegatedSubagentTurn`, except direct human
  follow-ups) receive the compact `T3_CODE_CHILD_ORCHESTRATION_SECTIONS` block
  plus `~/.agents/ORCHESTRATION-CHILD.md` (or `T3_USER_CHILD_ORCHESTRATION_INSTRUCTIONS`),
  following an anti-pass-through rule that lets children fan out independent
  parallel sub-work or specialists/reviewers with small nested fan-out (<=2-3
  concurrent) instead of passing the whole task off unchanged, while still
  disallowing `AskUserQuestion` (Claude) and `ask_question` (Antigravity).
  Claude Code reuses a session's first system prompt on resume, so a human
  follow-up in a Claude child thread regains `AskUserQuestion` but keeps the
  child rules; when T3 MCP is configured, native Claude subagents also receive
  the child orchestration block via Claude's `SubagentStart` hook, which rereads
  the child rules at each native subagent start even within an existing session.
  Both files are reread on each session start, and on every turn for Codex, and split under Codex's 4,000-byte cap
  (`userOrchestrationInstructions.ts`). Pi bakes its instructions into its
  extension at build time and doesn't get either file.

**Decisions.**

- 0.19.1: gated the `SubagentStart` child orchestration block
  (`t3OrchestrationInstructions({ subagent: true })`) behind a fork-only
  `subagentOrchestrationInstructions` option on `makeClaudeQueryOptions`
  (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`) — default off
  in direct unit calls so upstream's `"gives native subagents browser and
  device blocks"` test passes unchanged, and enabled on the live adapter path.
  Kept rejecting remote `reviewRef` in `OrchestratorMcpService.ts` and reworded
  the comment and error message to explain that `reviewRef` is only supported on
  local worktrees and not forwarded across linked environments (rather than
  claiming linked environments cannot use worktrees).
- 0.16.3: replaced the blanket child-delegation ban in
  `orchestrationInstructions.ts` with an anti-pass-through rule so delegated
  children can fan out independent parallel pieces or specialists/reviewers with
  small nested fan-out while still keeping `AskUserQuestion` / `ask_question`
  disabled.
- 0.15.0: children received the full top-level rules, so they re-delegated
  unnecessarily and asked the user questions. `isDelegatedSubagentTurn` in
  `orchestrationInstructions.ts` picks the child block for agent-sent turns in
  subagent or delegated threads; a human message there counts as top-level.
  Claude keys its live query on that state (`claudeEffectiveQueryPolicyKey`), so
  switching reopens the process.

- 0.11.0: personal routing rules lived in each provider's own instruction
  files, so ACP and Cursor agents never saw them and every file needed its own
  copy. `readUserOrchestrationSections` in `userOrchestrationInstructions.ts`
  appends one shared file after the built-in orchestration sections, and reads
  it on each call so an edit reaches the next session without a rebuild.

- 0.4.0: upstream's `delegate_task` replaced the fork's orchestration layers.
- 0.6.5: upstream added worktree isolation for delegated tasks, so the fork's
  clone snapshots and their cleanup were dropped in favor of it. The fork's
  remaining change is one revision argument, which keeps weekly syncs small.

**Removed.** Per-task attempt limits (`DelegationGuards`, `CoordinationPolicy`,
`CoordinationPolicySettings`, `coordinationModelLimits`) were removed because
they conflicted with multi-round review/retry workflows and relied on stale
model pricing and family tables; user rules in `ORCHESTRATION.md` govern
retries and caps instead. The legacy SQLite migration shim
(`reconcileForkCoordinationMigration.ts`) stays for older personal databases.
In the 0.4.0 sync: orchestration layers, their UI and coordination
state, thread handoff MCP tools, and worker restrictions (0.0.42.2 to 0.1.1).
Threads from old layers import as ordinary threads. In 0.10.0: the mobile
limits editor, which duplicated the web screen for a server-wide setting on a
surface this fork doesn't verify, and quota handoff. Quota handoff let the
usage-limit recovery worker resume a limited thread on a mapped fallback model
whose quota was below a threshold. It was rebuilt on upstream's recovery worker
in 0.4.0 and never exercised live after that, and it patched the recovery
worker on every sync, so usage limits now follow upstream's reset-based retry.

## Desktop and macOS

**Now.** Personal builds are signed with one persistent local identity
(`scripts/lib/personal-mac-signing.ts`). Automatic Keychain reads that would
need a password are skipped (`apps/desktop/src/electron/MacKeychain.ts`).

**Decisions.**

- 0.16.3: upstream renamed
  `docs/operations/development.md` to `docs/operations/00_development.md`; the
  `T3CODE_PERSONAL_SIGNING_DIR` note lives outside the removed file.
- 0.1.4: macOS tied folder grants to the executable hash, so each update asked
  for Documents access again. A stable signing identity keeps the grants.
- 0.1.4: launch no longer shows Keychain dialogs for old or locked credentials.
  Encryption stays on; explicit cookie imports can still ask.
- 0.20.0: on macOS, `packages/tailscale` reads status, Serve routes, and
  prefs from the Tailscale app's LocalAPI, not the `tailscale` CLI. The CLI is
  the app itself. On 2026-12-22 the 30-second Serve check launched it while
  macOS was reloading VPN settings; the VPN profile was replaced and Tailscale
  stayed stopped. When the LocalAPI does not answer, reads fail and retry; they
  never fall back to the CLI. Publishing and removing a route still use it.

## Privacy hardening

**Now.** Nothing in this build reports usage to, or takes control from, Ping or
T3 infrastructure. Each capability is turned off at one seam, and its UI entry
points are hidden. Settings, env vars, and managed policies cannot turn a seam
back on. LAN, Tailscale, and linked environments over those routes still work.

| Capability           | Seam                                                                                                                                                                         | Effect                                                                                                                                                                                                                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product analytics    | `AnalyticsService.layer` (`apps/server/src/telemetry/AnalyticsService.ts`)                                                                                                   | Records nothing. There is no default ingest key or host. Telemetry notices say no data is sent (`managedTelemetryOffMessage`).                                                                                                                                                          |
| Relay OTLP tracing   | `layer` in `packages/shared/src/relayTracing.ts` (`relayExportRemoved`)                                                                                                      | Always yields no tracer, so relay spans never leave the machine.                                                                                                                                                                                                                        |
| Mobile crash reports | `crashReportingAvailable` (`apps/mobile/src/features/observability/observe.ts`)                                                                                              | Always false. The setting is hidden and dispatching stays off.                                                                                                                                                                                                                          |
| T3 Connect           | `allowsConnect` (`apps/server/src/policy/managedLimits.ts`)                                                                                                                  | Always false. Covers linking, mint-credential, the managed tunnel, guest links, the hosted MCP OAuth approval, and agent activity publishing (`AgentAwarenessRelay` `start` and `publishThread` fail closed even if stale relay secrets survive). `refuseConnect` explains the removal. |
| Connect UI and CLI   | `hasCloudPublicConfig` on the server and `resolveCloudPublicConfig` on web and mobile (`cloud/publicConfig.ts` in each)                                                      | The Clerk shell, sign-in, onboarding, settings rows, and mobile linking never render. Guest links and "Share with guest" stay hidden (`canShareWithGuestAtom`); the Labs row appears only to turn an enabled beta off. `t3 connect` and `t3 up --connect` refuse with a message.        |
| Model manifest       | `ModelManifest.layer` (`apps/server/src/provider/ModelManifest.ts`)                                                                                                          | Bundled copy only, no GitHub fetch. Provider CLI version checks are unchanged.                                                                                                                                                                                                          |
| Server self-update   | `managedUpdateRefusal` (`apps/server/src/policy/managedUpdates.ts`), `resolveServerSelfUpdateCapability` (`cloud/selfUpdate.ts`), `NpmRelease.layer` (`cloud/npmRelease.ts`) | Refused as if `updates.mode` were `off`. Self-update is never offered. The `npmReleaseLookup` capability is false, so clients never ask for npm releases.                                                                                                                               |
| Desktop updater      | `DesktopUpdatePolicy.layer` (`apps/desktop/src/updates/DesktopUpdatePolicy.ts`)                                                                                              | Policy mode is always `off`, so the UI shows updates as disabled.                                                                                                                                                                                                                       |
| Remote app updates   | `resolveServerConfigVersionMismatch` (`apps/web/src/versionSkew.ts`), `withoutRemoteAppUpdates` (`apps/web/src/components/sidebar/useUpdateEverything.ts`)                   | Fork version numbers are unrelated to upstream ones, so every upstream server looked outdated and its desktop app refused the update. No version-mismatch notices appear, and Update Everything offers only provider updates for other machines.                                        |
| Mobile OTA updates   | `updates` in `apps/mobile/app.config.ts`                                                                                                                                     | Turned off, with no Expo update URL.                                                                                                                                                                                                                                                    |
| Inbound webhooks     | `inboundWebhooksRemoved` (`apps/server/src/scheduledTasks/webhookRoute.ts`)                                                                                                  | Every delivery gets a 403 before the body is read. The settings form and the `schedule_task` description no longer offer webhooks. An existing webhook task shows a notice without URL controls until it switches to a time-based schedule. Time-based tasks are unchanged.             |
| Preview tunnel       | `enablePreviewTunnel` default (`packages/contracts/src/settings.ts`)                                                                                                         | Off by default. It can still be turned on.                                                                                                                                                                                                                                              |

**Decisions.**

- 0.20.0: `AnalyticsService.layer` now implements `status` (locked
  `"off"` via `managed_policy`), empty `statusChanges`, no-op `recordError` and
  `watchOwners`, and `setTier` failing with `TelemetryLockedError` so
  `HealthTelemetry.layer` and startup build cleanly. `agentFeedback.mode` stays
  `"off"` by default in `packages/contracts/src/settings.ts` while the privacy
  stub blocks sending.
- 0.17.0: each seam is a fork helper or layer swap that wraps upstream
  code, not a deletion. Weekly merges keep applying upstream changes to the
  wrapped code, so conflicts stay small.
- 0.17.0: the `schedule_task` schema still accepts `{type:'webhook'}`, so
  upstream contracts and stored tasks stay valid. Such tasks are inert because
  the route refuses every delivery. Existing webhook tasks keep the form
  option so they can switch to a time-based schedule.
- 0.17.0: `ManagedPolicy.deniedBy` is unchanged. Hard-off there broke
  upstream scheduled-task and analytics tests, while the route seam gives the
  same guarantee.
- 0.17.0: the Clerk key and the desktop Clerk bridge still compile in but
  are never used. A linked environment paired through T3 Connect stops working;
  pair it over LAN or Tailscale instead.

## Upstream sync

**Decisions.**

- 0.20.0: `usageScanCache.ts` adopted v23 with `piCacheWrite1h` legacy
  invalidation and `sessionId` passed to `decodeRecords` for both `records` and
  `tailRecords`; `packages/provider-copilot/src/server/adapter.ts` passes
  `isDelegatedSubagentTurn(turnInput)` to `t3OrchestrationSystemPrompt`.
- 0.16.3: `AgentSessionScanner`
  adopted upstream's startup-only symlink resolution, replacing the fork's
  per-operation managed-root resolution from 0.8.0.

Run the `blast-radius` skill before merging (see `AGENTS.md`). Then:

- Merge the latest upstream nightly release tag, `*-nightly.*`, not
  `upstream/main`. Don't rebase. Merges keep the fork's history and resolve
  conflicts once.
- After resolving, diff each conflicted file against that tag. Syncs
  have silently undone upstream work before: the provider badge helpers
  (`providerInstanceDisplay.ts`) and the Runbooks section of `docs/README.md`.
- Fork-only services (such as the recovery worker's
  `ProviderRegistry`) are read with `Effect.serviceOption`, so upstream tests
  need no edits. Put new fork dependencies behind the same kind of optional
  seam.
- Upstream lint rules apply to fork code. Run targeted lint on every fork file
  the merge touches, not only the conflicted ones.
- Keep the [privacy seams](#privacy-hardening) when upstream edits those
  files. Upstream suites that cover removed behavior stay unchanged and are
  excluded in the server, web, and mobile `vite.config.ts`; fork-owned
  `*.fork.test.ts` files next to them prove each seam. Check that new upstream
  Connect, telemetry, or update paths still route through a seam.
- Official rates outrank LiteLLM, so an upstream Usage test that sets a custom
  rate on an officially priced model fails. Change the test's model; don't
  weaken the rule.

## Native Claude subagent text

**Now.** Native Claude Code `Agent` child threads recover assistant text from
Claude's local transcripts on task progress and completion, and before child
tool frames. Reads resume at a byte offset and skip text already received
through the SDK. Tool-only handbacks remain task results.

**Decisions.**

- 0.12.1: the SDK often streams native child tools without their preceding
  text. Reuse the workflow transcript reader with the configured Claude home;
  reserve item ordinals before tools for transcript writes that arrive late.
- 0.12.1: Claude writes a child's text to its transcript after the SDK
  has delivered that message's tool, and `TurnItemPositionStore` used to
  assign positions in commit order, so recovered text always sorted below its
  tool. `EventSink.normalizeEvents` now keeps the adapter's ordinal when it is
  free, but only for run-less `claudeAgent` items on subagent threads; Codex
  child ordinals can collide across turns. A resumed child restores its
  ordinal counter from the persisted maximum.
- 0.12.1: Claude Code prefixes native subagent summaries with a
  `<tools-used-before-summary>` tag. `updateClaudeSubagentNode` strips it so
  the child's final report doesn't start with a tool list.
