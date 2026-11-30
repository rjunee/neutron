import { completedNativeParentTermination, prepareNativeParentTermination, consumeNativeParentTermination } from './wiring/native-parent-termination.ts'
import { completedConversationQuarantine } from './wiring/never-admitted-planner-retirement.ts'
import { publishedRetrySettlement } from './wiring/published-retry-settlement.ts'
import { createProjectLauncher } from '@neutronai/trident/project-launcher.ts'
import { TridentAttemptLedger } from '@neutronai/trident/attempt-ledger.ts'
import { buildSubstrateWorkflowFire, buildWorkflowFirer } from '@neutronai/trident/inner-loop.ts'
import { prepareProjectBuild } from './wiring/project-build.ts'
import { buildProjectLiveness } from './wiring/project-liveness.ts'
import { buildProjectMaintenance } from './wiring/project-maintenance.ts'
import type { WorkerPlacementHost } from '@neutronai/runtime/workers/worker-placement.ts'
import { createProjectScopeLifecycle, isInstanceGrantApproval, projectSleepIdleMs } from './wiring/project-scope-lifecycle.ts'
import type { ProjectLivenessSurface } from './wiring/project-liveness.ts'
import { createConversationTerminal, createWorkerTerminalHost, ownerWorkspaceLaunch, workerPlacementScope } from './wiring/project-build-terminal.ts'
import { CodexOwnerBindings } from './wiring/codex-owner-binding.ts'
import { HerdrHost } from '@neutronai/runtime/adapters/claude-code/persistent/herdr-host.ts'
import { nativeOwnerQuestionText } from './wiring/codex-owner-controls.ts'
import {
  PROJECT_BUILD_STATE_REAP_INTERVAL_MS,
  reapProjectBuildState,
} from './wiring/project-build-state-reaper.ts'
import { projectModelTier } from '@neutronai/runtime/configured-models.ts'
/**
 * @neutronai/open — single-owner graph composer (Sprint D boot shell).
 *
 * This is the IGNITION the Open public mirror was missing. The Open tree
 * already ships every engine part — the onboarding interview machine
 * (`onboarding/`), the landing chat UI + WebSocket (`landing/`), the
 * realmode wiring helpers (`gateway/wiring/*`), and the
 * `boot()` shell (`gateway/index.ts`). But the only thing that wired them
 * into a live HTTP server was the Managed provisioning composer, which is
 * Managed-only and never carves to Open. So a fresh clone of Open booted
 * `/healthz` and nothing else.
 *
 * `buildOpenGraphComposer()` returns a `GraphComposer` — the SINGLE-OWNER
 * subset of the Managed composer:
 *   - reads single-owner config (NEUTRON_HOME, owner identity) — NO
 *     per-project routing, NO subdomain routing, NO provisioning, NO Caddy,
 *     NO registry;
 *   - mounts the onboarding interview phase machine + the landing chat UI
 *     shell + the chat WebSocket via `buildLandingStack`, mirroring the
 *     Managed composer's landing-stack contract;
 *   - LLM turns spawn Claude Code subprocesses (`buildLlmCallSubstrate` →
 *     `createClaudeCodeSubstrateAuto`) — NEVER `api.anthropic.com`. When no
 *     credentials are configured the box still boots and serves onboarding
 *     with the engine's static phase prompts (the LLM-less fallback);
 *   - single-owner session: a host-bound HMAC session cookie (the same
 *     primitive `landing/session-cookie.ts` uses), plus a self-contained
 *     local start-token (`open/local-start-token.ts`) so a fresh owner gets
 *     the first onboarding prompt the moment the chat socket connects.
 *
 * `/healthz` is seeded by `boot()` itself (it owns `bootedAt` + slug) — the
 * composer leaves `default_handler` unset and `boot()` fills it.
 */

import type { CredentialPool } from '@neutronai/runtime/credential-pool.ts'
import { asOwnerHandle, emitSystemEvent, resolveSystemEventSink } from '@neutronai/persistence/index.ts'
import {
  resolveEnvOAuthTier,
  resolveApiKeyEnvTier,
  resolveAmbientTier,
} from '@neutronai/gateway/wiring/resolve-llm-credentials.ts'
import {
  assertConversationalProviderWired,
  normalizeProvider,
  type Provider,
} from '@neutronai/runtime/adapters/select-substrate.ts'
import { LoopRegistry, SupervisedLoop } from '@neutronai/loop'
import type { McpToolResolver } from '@neutronai/contracts/mcp-tool-resolver.ts'
import { replToolBridgeRef } from '@neutronai/runtime/adapters/claude-code/persistent/pool-state.ts'
import { detectAmbientClaudeAuthCached } from './ambient-claude-auth.ts'
import { buildOpenInstallTokenHandler, buildReconnectHandoff } from './install-token-handoff.ts'
import { persistOauthTokenToEnv, requestSupervisorRestart } from './install-token-env.ts'
import { buildLocalPlatformAdapter } from '@neutronai/runtime/platform-adapter-local.ts'
import { buildTridentLauncherLivenessProbe } from './wiring/trident-launcher-liveness.ts'
import type { PlatformAdapter } from '@neutronai/runtime/platform-adapter.ts'
import { CronJobRegistry } from '@neutronai/cron/jobs.ts'
import { resolveLandingStaticDir } from '@neutronai/gateway/wiring/build-landing-stack.ts'
import { DEFAULT_LISTEN_PORT } from '@neutronai/gateway/boot-listener-registry.ts'
import {
  buildLiveAgentTurn,
  LIVE_AGENT_TOOL_NAMES,
  PROJECT_REPL_TOOL_DEFS,
} from '@neutronai/gateway/wiring/build-live-agent-turn.ts'
import type { LiveAgentOnboardingSeam } from '@neutronai/gateway/wiring/build-live-agent-turn.ts'
import { ProjectAdmission } from '@neutronai/gateway/project-admission.ts'
import { setNativeChildLiveness } from '@neutronai/runtime/adapters/claude-code/persistent/native-child-liveness.ts'
import { reconcileBuildLeases } from '@neutronai/gateway/project-admission-reconcile.ts'
import { reconcileClaudeNativeDispatches } from './wiring/claude-native-dispatch-reconcile.ts'
import { reconcileClaudeNativeUsage } from './wiring/claude-native-usage-reconcile.ts'
import { reconcileNativeHostTerminations } from './wiring/native-host-termination.ts'
import type { NativeHostRecoveryAuthority } from '@neutronai/runtime/workers/native-host-termination.ts'
import { buildAdmissionReleaseObserver } from '@neutronai/gateway/proactive/admission-release.ts'
import { buildProjectDocComposer } from '@neutronai/gateway/wiring/build-project-doc-composer.ts'
import { buildProjectKickoffComposer } from '@neutronai/gateway/wiring/build-project-kickoff-composer.ts'
import { buildProjectKickoff } from '@neutronai/gateway/wiring/build-project-kickoff.ts'
import { buildProjectPageIndexer } from '@neutronai/gateway/wiring/build-project-page-indexer.ts'
import { buildOnboardingFinalize } from '@neutronai/gateway/wiring/build-onboarding-finalize.ts'
import { buildPostTurnExtractor } from '@neutronai/onboarding/interview/post-turn-extractor.ts'
import { auditRequiredFields } from '@neutronai/onboarding/interview/required-fields-audit.ts'
import { captureButtonBackedRequiredField } from '@neutronai/onboarding/interview/button-backed-answer.ts'
import {
  buildImportAnalysisContextFragment,
  buildImportInFlightSteerFragment,
  buildOnboardingPreamble,
  buildOnboardingStepGuardFragment,
} from '@neutronai/onboarding/interview/onboarding-preamble.ts'
import type { ImportResult } from '@neutronai/onboarding/history-import/types.ts'
import { sweepOrphanedImportJobsOnBoot } from '@neutronai/onboarding/history-import/import-job-boot-sweep.ts'
import {
  buildLlmCallSubstrate,
  collectTokensToString,
} from '@neutronai/gateway/wiring/build-llm-call-substrate.ts'
import {
  PROFILE_ARBITER,
  PROFILE_LEAK_FIXER,
  PROFILE_UNTRUSTED_IMPORT,
} from '@neutronai/gateway/wiring/substrate-profiles.ts'
import { getBestModel } from '@neutronai/runtime/models.ts'
import { FAST_MODEL } from '@neutronai/runtime/models.ts'
import {
  FIRST_CONVERSATIONAL_TIMEOUT_MS_DEFAULT,
  PREWARM_AWAIT_CAP_MS_DEFAULT,
} from '@neutronai/onboarding/interview/llm-timeouts.ts'
import type { AgentSpec, Substrate } from '@neutronai/runtime/substrate.ts'
import {
  deriveReplSupervisionPaths,
  injectPersistentReplActiveTurn,
} from '@neutronai/runtime/adapters/claude-code/index.ts'
import { respawnSupervisedSession } from '@neutronai/runtime/adapters/claude-code/persistent/persistent-repl-substrate.ts'
import { SubagentRegistry } from '@neutronai/runtime/subagent/registry.ts'
import { SubagentRegistryStore } from '@neutronai/runtime/subagent/store.ts'
import { sweepOrphanedDispatchesOnBoot } from '@neutronai/runtime/subagent/boot-sweep.ts'
import { newControlState } from '@neutronai/runtime/subagent/control.ts'
import { HeartbeatPulse } from '@neutronai/watchdog/heartbeat.ts'
import type { WatchdogAlert, WatchdogNotifier } from '@neutronai/watchdog/types.ts'
import {
  DispatchService,
  buildBootSweepReport,
  buildCancellableDispatchTurn,
  buildDispatchStuckAlertSink,
  createBoardResearchStarter,
  selectDispatchAlertTopics,
  scheduleDispatchLifecycleWatchdog,
  defaultPersonaLoader,
  type DispatchBoardBinder,
  type DispatchReporter,
  type DispatchSuspectedStuckSink,
  type DispatchToolSurfaceOptions,
} from '@neutronai/agent-dispatch/index.ts'
import {
  buildAnthropicLlmCall,
  buildPhaseSpecResolver,
} from '@neutronai/gateway/wiring/build-phase-spec-resolver.ts'
import { buildGatewayAnthropicMessagesClient } from '@neutronai/gateway/wiring/build-anthropic-messages-client.ts'
import type { AnthropicMessagesClient } from '@neutronai/onboarding/interview/anthropic-client.ts'
import { buildProjectOpeningMessageComposer } from '@neutronai/gateway/wiring/build-project-opening-message.ts'
import { mkdirSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { randomUUID } from 'node:crypto'
import { constantTimeEqual } from '@neutronai/runtime/constant-time-equal.ts'
import { formatMemoryIndexFragment } from '@neutronai/runtime/memory-index.ts'
import { DocSearchIndex } from '@neutronai/doc-search/store.ts'
import { DocSearchRuntime } from '@neutronai/doc-search/runtime.ts'
import { buildLiveProjectEnumerator } from './doc-search-live-enumerator.ts'
import { buildButtonStoreMessageSearchRuntime } from '@neutronai/gateway/composition/message-search-wiring.ts'
import { mountOpenCores } from '@neutronai/gateway/cores/mount-open-cores.ts'
import { createOAuthReconnectNotifier } from '@neutronai/gateway/cores/oauth-reconnect-notice.ts'
import { readGrantMeta } from '@neutronai/gateway/cores/oauth-token-manager.ts'
import { InMemoryTasksCoreOwnerRegistry } from '@neutronai/gateway/cores/tasks-chat-router.ts'
import { wireSubstrates } from './wiring/substrates.ts'
import { wireMemory } from './wiring/memory.ts'
import { wireLandingStack } from './wiring/landing.ts'
import { wireUploads } from './wiring/uploads.ts'
import { buildOpenOwnerGate } from './wiring/owner-gate.ts'
import { ApprovalManager } from '@neutronai/tools/approval.ts'
import { buildAppWsApprovalNotifier } from './wiring/approval-notifier.ts'
import { buildAppWsReminderTopicResolver } from './wiring/reminder-topic.ts'
import { buildWatchdogAlertEnvelope, wireAppWs, type OnboardingMsgEmit } from './wiring/app-ws.ts'
import { MIN_COOKIE_SECRET_LEN } from './session-cookie-secret.ts'
import { selectAppWsToken, isValidThreadedBearer } from './owner-bearer.ts'
import { late } from './wiring/late.ts'
import type { OpenWiringContext } from './wiring/context.ts'
import {
  buildChainedChatCommandFilter,
  buildStatusChatCommandFilter,
  buildResetChatCommandFilter,
  buildTridentCodeChatCommandFilter,
  type StatusSnapshot,
} from '@neutronai/gateway/boot-helpers.ts'
import {
  createPooledContextResetSweep,
  resetPooledSessionContext,
} from '@neutronai/runtime/adapters/claude-code/persistent/context-reset.ts'
import { startContextResetPolicy } from '@neutronai/gateway/wiring/context-reset-policy.ts'
import {
  SkillForge,
  SkillForgeProposalsStore,
  buildSkillForgeBackend,
  buildSkillForgeChatCommandFilter,
  buildSkillForgeProposalCapture,
  buildSkillForgeProposalOptions,
  completedWorkflowFromTridentRun,
} from '@neutronai/skill-forge/index.ts'
import {
  provisionAgentSkills,
  resolveAgentSkillsDir,
} from '@neutronai/runtime/adapters/claude-code/persistent/agent-skills.ts'
import { TridentRunStore, type TridentRun, type PendingAgentWakeCursor } from '@neutronai/trident/store.ts'
import { TridentUsageAnalytics } from '@neutronai/trident/usage-analytics.ts'
import { TranscriptUsageIngestor } from '@neutronai/trident/transcript-usage.ts'
import { findNewestRollout } from '@neutronai/trident/codex-rotation-io.ts'
import { probeBuildFleet } from '@neutronai/trident/active-runs.ts'
import { DispatchHoldStore, buildDispatchHoldSweep } from '@neutronai/trident/dispatch-holds.ts'
import {
  ensureKimiKeyExported,
  resolveKimiApiKey,
  KIMI_CREDENTIAL_SERVICE,
} from '@neutronai/trident/kimi-key.ts'
import { runProgressForItem } from '@neutronai/trident/run-progress.ts'
import { SecretsStore } from '@neutronai/auth/secrets-store.ts'
import { buildPersonalityCharacterSuggester } from '@neutronai/onboarding/interview/personality-character-suggester.ts'
import { buildLivePersonalitySuggestionCoordinator } from '@neutronai/onboarding/interview/live-personality-suggestions.ts'
import { buildPersonaSummarizer } from '@neutronai/onboarding/persona-gen/summarize.ts'
import { PersonaPromptLoader } from '@neutronai/gateway/wiring/persona-loader.ts'
import { stampExistingUserTimezone } from './wiring/user-timezone-stamp.ts'
import {
  USAGE_POOLS,
  UsageSamplesStore,
  type UsagePool,
  type UsagePoolConnection,
} from '@neutronai/persistence/usage-samples-store.ts'
import {
  readTridentPhaseModels,
  readTridentPhaseModelsWithRejected,
  writeTridentPhaseModels,
} from '@neutronai/gateway/storage/owner-metadata.ts'
import type { GraphComposer } from '@neutronai/gateway/boot-helpers.ts'
import type { CompositionInput } from '@neutronai/gateway/composition.ts'
// The OVERNIGHT-WORK report (`onboarding/overnight/morning-brief.ts`). It used to
// share this repo with a second, unrelated `morning-brief.ts` under
// `gateway/proactive/`; ISSUES #504 deleted that one, so the name is no longer a
// collision. This is the overnight Trident reporter, NOT the daily brief — the
// daily brief is the `morning-brief` RITUAL, fired as an ordinary reminder.
import type { MorningBriefDeliverInput } from '@neutronai/onboarding/overnight/morning-brief.ts'
import { createAdminRespawnSurface } from '@neutronai/gateway/http/admin-respawn-surface.ts'

/**
 * C3d — the Open composition's return type. `CompositionInput` with the surfaces
 * Open UNCONDITIONALLY sets marked REQUIRED, so a DROPPED slice fails at COMPILE
 * (a missing property on the return literal) instead of 404-ing at runtime.
 *
 * The required-pick set is derived from the field-key characterization snapshot
 * (`open/__tests__/open-composition-fields-characterization.test.ts`) MINUS the
 * CONDITIONALLY-omitted surfaces — `doc_search`, `import_resume_handler`,
 * `trident`, `trident_build_dispatch`, `agent_dispatch` — which the composer
 * spreads only when their doc-index / import-runner / live-credential gate holds
 * (marking THEM required would break an LLM-less boot). Everything else is set on
 * every code path, so it is safe (and useful) to require.
 */
export type OpenComposition = CompositionInput &
  Required<
    Pick<
      CompositionInput,
      | 'db'
      | 'project_admission'
      | 'project_liveness'
      | 'project_maintenance'
      | 'project_scope_lifecycle'
      | 'project_slug'
      | 'chat_topics_surface'
      | 'chat_history_surface'
      | 'topic_handler'
      | 'approval_notifier'
      | 'watchdog_notifier'
      | 'reminder_dispatcher'
      | 'tasks'
      | 'heartbeat_tracker'
      | 'platform'
      | 'cron_jobs'
      | 'cores'
      | 'memory_search'
      | 'work_board'
      | 'create_project'
      | 'message_search'
      | 'import_upload_handler'
      | 'chunked_upload_handler'
      | 'onboarding_import_running_cron'
      | 'onboarding_overnight_cron'
      | 'skill_forge'
      | 'realmode_cleanups'
      | 'on_shutdown_start'
      | 'landing_server'
      | 'app_ws_surface'
      | 'app_docs_surface'
      | 'app_tabs_surface'
      | 'app_repl_model_surface'
      | 'app_projects_surface'
      | 'app_work_board_surface'
      | 'app_activity_surface'
      | 'app_usage_surface'
      | 'app_system_notice_surface'
      | 'app_project_credentials_surface'
      | 'app_codex_credential_surface'
      | 'codex_credential'
      | 'app_tasks_surface'
      | 'app_upload_surface'
      | 'app_voice_transcription_surface'
      | 'app_email_digest_surface'
      | 'app_trident_phase_models_surface'
      | 'admin_respawn_handler'
      | 'app_mcp_servers_surface'
    >
  >

/**
 * ISSUES #306 — resolve the owner's onboarding preamble against the LIVE
 * `instance_metadata` row.
 *
 * This exists as a named export rather than an inline closure so the wiring
 * itself is testable: the bug it closes was not "the preamble text is wrong",
 * it was "the composer never read the timezone it already had". A test that
 * hand-built a `known_timezone` input would have passed throughout the bug.
 * Exercising THIS function against a real migrated DB proves the reader, the
 * schema and the rendering together.
 *
 * The `?tz=` capture path (`app-ws-surface` → `on_client_timezone` →
 * `persistOwnerTimezoneIfChanged`) always worked; nothing read it back.
 */
export function buildOwnerOnboardingPreamble(
  db: CompositionInput['db'],
  project_slug: string,
  import_offered: boolean,
): string {
  return buildOnboardingPreamble({
    import_offered,
    known_timezone: readOwnerTimezone(db, project_slug),
  })
}

import { buildLlmNudgeRater } from '@neutronai/gateway/proactive/idle-nudge-sweep.ts'
import { buildButtonStoreProactiveSink } from '@neutronai/gateway/proactive/button-store-sink.ts'
import { buildOwnerIdleTopicEnumerator } from '@neutronai/gateway/proactive/idle-topic-enumeration.ts'
import { webTopicId } from '@neutronai/gateway/http/web-topic-id.ts'
import { buildTerminalBuildWakeObserver, TERMINAL_BUILD_WAKE_TURN_TIMEOUT_MS } from '@neutronai/gateway/proactive/terminal-build-wake.ts'
import { buildTerminalDeployWakeObserver, TERMINAL_DEPLOY_WAKE_TURN_TIMEOUT_MS } from '@neutronai/gateway/proactive/terminal-deploy-wake.ts'
import {
  buildWorkWakeupLoop,
  type WakeupProjectWork,
  type WakeupReadiness,
} from '@neutronai/gateway/proactive/work-wakeup.ts'
import { selectWakeupWork } from '@neutronai/gateway/proactive/work-wakeup-selection.ts'
import { resolveLocalTimezone } from '@neutronai/gateway/proactive/local-timezone.ts'
import { readSessionCookie } from '@neutronai/landing/session-cookie.ts'

import {
  buildReminderDispatcher,
  buildSubstrateReminderLlm,
  isBackgroundComposeInFlight,
  buildStatusMdContextSource,
  createRitualRegistry,
  buildRitualFirePlanner,
  createRitualRunStore,
  createRitualRegistrationService,
  enableBundledRitualsAtBoot,
  loadPersistedRitualDefs,
  reapOrphanRitualRuns,
  seedBundledRituals,
  registerBundledRituals,
  ReminderStore,
  REMINDER_FALLBACK_TIME_ZONE,
  RITUAL_RUN_RETENTION_MS,
  ritualApprovalToolName,
  ritualEgressApprovalToolName,
} from '@neutronai/reminders/index.ts'
import type { RitualFirePlanner, RitualRegistrationService } from '@neutronai/reminders/index.ts'
// L3 (2026-07) — the reminder delivery impl moved UP into the gateway
// composition band (it reaches the WebChatSenderRegistry + landing protocol).
import { buildButtonStoreReminderOutbound } from '@neutronai/gateway/proactive/reminder-outbound.ts'

import { buildLocalStartTokenAuth } from './local-start-token.ts'
import { buildProjectPersonaResolver } from './project-persona-resolver.ts'
import { createOpenChatTopicsSurface } from './chat-topics-surface.ts'
import { createChatHistorySurface } from '@neutronai/gateway/http/chat-history-surface.ts'
import { OWNER_USER_ID, resolveNeutronHome, resolveOpenInstanceInfo } from './owner-identity.ts'
// ISSUES #421 — Neutron Connect, wired for a self-hosted install. `connect/` has
// always shipped in this repo and no composer ever mounted it, so a self-hoster
// carried the source of a cross-instance API they could never serve. These three
// modules are the missing assembly: this install's own signing identity, the
// cross-boundary node, and the owner-side invite/member surface.
import { resolveConnectNodeIdentity } from './connect-node-identity.ts'
import { buildConnectNodeWiring } from './wiring/connect-node.ts'
import { buildConnectOwnerSurfaceDeps } from './wiring/connect-owner-surface.ts'
import {
  CONNECT_BASE_URL_ENV,
  connectHostFromBaseUrl,
  resolveConnectBaseUrlWithSource,
} from './connect-base-url.ts'
// WHICH Cores-OAuth broker this instance uses, and whether it serves it itself.
import {
  CORES_BROKER_BASE_URL_ENV,
  CORES_BROKER_SECRET_ENV,
  resolveCoresBrokerBinding,
} from './cores-broker-binding.ts'
// L3 (2026-07) — build the Open agent-profile backend HERE (composition root)
// and inject it into `mountOpenCores`, so the gateway core no longer imports the
// `open` band.
import { buildOpenAgentProfileBackend } from './agent-profile-backend.ts'
// P1b (2026-06-26) — wire the per-project Documents backend + the cores
// integrations/api-keys surface into the single-owner Open boot. Both authorize
// against ONE single-owner localhost-trust resolver (Path A): the owner is the
// only user and is already authed at the HTTP start-token/cookie layer, so the
// app-bearer (`dev:<owner>`) is accepted directly. No feature flag, single path.
import { createAppWsAuthResolver } from '@neutronai/channels/adapters/app-ws/auth.ts'
import { isLoopbackBindHost, assertOwnerCredentialPolicy } from '@neutronai/gateway/boot-bind-policy.ts'
import type { AppWsAuthResolver } from '@neutronai/channels/adapters/app-ws/auth.ts'
import { DocStore } from '@neutronai/gateway/http/doc-store.ts'
import { migrateGeneralDocsScope } from '@neutronai/gateway/docs-general-scope-migration.ts'
import { DocVersionStore } from '@neutronai/gateway/git/doc-version-store.ts'
import { createAppDocsSurface } from '@neutronai/gateway/http/app-docs-surface.ts'
import { CommentStore } from '@neutronai/gateway/comments/comment-store.ts'
import { AnchorWalker } from '@neutronai/gateway/comments/anchor-walker.ts'
import { AgentWatcher } from '@neutronai/gateway/comments/agent-watcher.ts'
import { buildAgentWatcherLlmCall } from '@neutronai/gateway/wiring/build-agent-watcher-llm-call.ts'
import { InMemoryWebChatSessionProjectRegistry } from '@neutronai/gateway/http/chat-bridge.ts'
import { createAppTabsSurface } from '@neutronai/gateway/http/app-tabs-surface.ts'
import { composeReplModelSurface } from '@neutronai/gateway/composition/repl-model.ts'
import { createAppNativeOwnerControlSurface } from '@neutronai/gateway/http/app-native-owner-control-surface.ts'
import { getPersistentReplModel, switchPersistentReplModel } from '@neutronai/runtime/adapters/claude-code/persistent/model-control.ts'
import {
  BROKER_CALLBACK_PATH,
  createCoresOAuthBroker,
  deriveColocatedBrokerSecret,
} from '@neutronai/gateway/http/cores-oauth-broker-surface.ts'
import {
  GOOGLE_CLIENT_ID_ENV,
  GOOGLE_CLIENT_SECRET_ENV,
  buildOneShotSubstrateLlm,
} from '@neutronai/gateway/cores/mount-open-cores.ts'
import { ensureKey } from '@neutronai/auth/secrets-store.ts'
import { createAppLauncherSurface } from '@neutronai/gateway/http/app-launcher-surface.ts'
import { SqliteProjectLauncherStore } from '@neutronai/gateway/http/sqlite-project-launcher-store.ts'
import {
  DEFAULT_LAUNCHER_SEED,
  deriveLauncherSeedFromBundledCores,
} from '@neutronai/gateway/http/project-launcher-store.ts'
import { CoreInstallationsStore } from '@neutronai/cores-runtime/installations-store.ts'
import type { CoresModuleState } from '@neutronai/gateway/cores/composer-state.ts'
import { createAppProjectsSurface } from '@neutronai/gateway/http/app-projects-surface.ts'
import { createModelProviderResolver } from '@neutronai/gateway/wiring/model-provider-resolution.ts'
import { SqliteProjectSettingsStore } from '@neutronai/gateway/projects/sqlite-store.ts'
import { resolveProjectEmoji } from '@neutronai/contracts/default-emoji.ts'
import {
  createProjectRow,
  materializeProjectScaffold,
  ensureProjectRow,
  buildScaffoldMaterializer,
  type ProjectScaffoldDeps,
} from '@neutronai/gateway/wiring/project-create.ts'
import type { CreateProjectToolService } from '@neutronai/gateway/wiring/create-project-tool.ts'
import { APPROVAL_DEFAULT_TTL_MS } from '@neutronai/tools/approval.ts'
import {
  createHostDeployService,
  HOST_DEPLOY_APPROVAL_SWEEP_INTERVAL_MS,
  HOST_DEPLOY_APPROVAL_TOOL_NAME,
  HOST_DEPLOY_TOKEN_SERVICE,
  HOST_DEPLOY_URL_SERVICE,
  resolveHostDeployConfig,
  type HostDeployService,
} from './host-deploy.ts'
import { createHostDeployDispatch, createHostDeployRemoteGit } from './host-deploy-runtime.ts'
import { createDeployMigrationPreflight } from './deploy-migration-preflight.ts'
import { buildHostDeployPromptRetirer } from './wiring/host-deploy-prompt-retirer.ts'
import { startProjectChatRecovery } from './wiring/project-chat-recovery.ts'
import { verifyCapRearmAuthorization } from './operator-cap-rearm-authorization.ts'
import { createAppTasksSurface } from '@neutronai/gateway/http/app-tasks-surface.ts'
import { createAppRemindersSurface } from '@neutronai/gateway/http/app-reminders-surface.ts'
import { createAppDevicesSurface } from '@neutronai/gateway/http/app-devices-surface.ts'
import { createAppAdminSurface } from '@neutronai/gateway/http/app-admin-surface.ts'
import { createAdminPersonalitySurface } from '@neutronai/gateway/http/admin-personality-surface.ts'
import { createAppBackupsSurface } from '@neutronai/gateway/http/app-backups-surface.ts'
import { buildTelegramWebhookSurface } from '@neutronai/gateway/wiring/build-telegram-webhook.ts'
import { TelegramAccess, telegramAccessPath } from '@neutronai/channels/adapters/telegram/access.ts'
import { buildTelegramChatBridge, type TelegramChatBridge } from './wiring/telegram-chat.ts'
import { ProjectBackupStore } from '@neutronai/gateway/git/project-backup-store.ts'
import { ProjectBackupScheduler } from '@neutronai/gateway/git/project-backup-scheduler.ts'
import { enumerateVaultProjects } from '@neutronai/gateway/git/vault-snapshot.ts'
import { DevicePushTokenStore } from '@neutronai/gateway/push/store.ts'
import { createPushDispatcher } from '@neutronai/gateway/push/dispatcher.ts'
import { parseAppWsSendMarker, shouldNotifyForSend } from './wiring/app-ws-marker.ts'
import { createExpoPushClient } from '@neutronai/gateway/push/expo-push-client.ts'
import { buildChatMessagePushSink } from '@neutronai/gateway/push/chat-message-push.ts'
import {
  createWebPresenceTracker,
  suppressPushWhileWebForeground,
} from '@neutronai/gateway/push/web-presence.ts'
import {
  createAppUploadSurface,
  resolveChatAttachmentLocalPath,
} from '@neutronai/gateway/http/app-upload-surface.ts'
import { resolveTranscriber } from '@neutronai/gateway/transcription/resolve-transcriber.ts'
import { OpenAiKeyStore } from '@neutronai/gateway/transcription/openai-key-store.ts'
import { resolveOnboardingOpenAiKey } from '@neutronai/gateway/wiring/resolve-onboarding-openai-key.ts'
import {
  isValidIanaTimezone,
  readOwnerTimezone,
  readEmailDigestEnabled,
  initializeInstanceModelProvider,
  readTranscriptionBackend,
  writeTranscriptionBackend,
  writeEmailDigestEnabled,
} from '@neutronai/gateway/storage/owner-metadata.ts'
import {
  WhisperInstaller,
  freeBytesAt,
} from '@neutronai/gateway/transcription/whisper-install.ts'
import { createVoiceTranscriptionSurface } from '@neutronai/gateway/http/voice-transcription-surface.ts'
import { createEmailDigestSettingsSurface } from '@neutronai/gateway/http/email-digest-settings-surface.ts'
import { createAppMcpServersSurface } from '@neutronai/gateway/http/app-mcp-servers-surface.ts'
import { OwnerMcpServerStore, mcpServerApprovalToolName } from '@neutronai/gateway/mcp-servers/store.ts'
import type { ResolvedOwnerMcpServer } from '@neutronai/runtime/mcp-servers.ts'
import { createTridentPhaseModelsSurface } from '@neutronai/gateway/http/trident-phase-models-surface.ts'
import { createAppDiagnosticsSurface } from '@neutronai/gateway/http/app-diagnostics-surface.ts'
import { composeDiagnostics } from '@neutronai/gateway/diagnostics/diagnostics-report.ts'
import { buildInstanceDiagnosticsSources } from '@neutronai/gateway/diagnostics/instance-sources.ts'
import { FileClientReportStore } from '@neutronai/gateway/diagnostics/client-report-store.ts'
import { TaskStore } from '@neutronai/tasks/store.ts'
import { AppWsAdapter, optionsToInlineChoices } from '@neutronai/channels/adapters/app-ws/adapter.ts'
import { InMemoryAppWsSessionRegistry } from '@neutronai/channels/adapters/app-ws/session-registry.ts'
import {
  appWsTopicId,
  appWsProjectTopicId,
  type AppWsOutboundAgentMessage,
  type AppWsOutboundAgentTyping,
  type AppWsOutboundImportProgress,
  type AppWsOutboundOnboardingCompleted,
  type AppWsOutboundProjectsChanged,
  type AppWsOutboundWorkBoardChanged,
} from '@neutronai/channels/adapters/app-ws/envelope.ts'
import { createWorkBoardSurface } from '@neutronai/gateway/http/work-board-surface.ts'
// ACTIVITY INSPECTOR (SPEC § WAVE 3.5) — the live-only per-scope event ring, its
// read surface, and the late-bound runtime tap the Pre/PostToolUse hook reaches.
import { createActivitySurface } from '@neutronai/gateway/http/activity-surface.ts'
import { createAppUsageSurface } from '@neutronai/gateway/http/app-usage-surface.ts'
import { createSystemNoticeSurface } from '@neutronai/gateway/http/system-notice-surface.ts'
import { CredentialUsageMonitor } from './credential-usage-monitor.ts'
import { KimiUsageMonitor } from './kimi-usage-monitor.ts'
import { resolveActiveCredential } from './active-credential.ts'
import { createCredentialLapseNotifier } from './credential-lapse-notice.ts'
import {
  ActivityInspector,
  activityRowFromSubstrateEvent,
  activityRowFromToolTap,
  inspectorScopeKey,
} from './activity-inspector.ts'
import type { AppWsOutboundActivityEvent } from '@neutronai/wire-types'
import {
  parseSinkPortOverride,
  setReplActivityTap,
  setReplSinkPortOverride,
  type ReplActivityTap,
  evictWarmReplsForMcpSurfaceChange,
} from '@neutronai/runtime/adapters/claude-code/persistent/persistent-repl-substrate.ts'
import { classifyWorkBoardTaskType } from '@neutronai/work-board/task-type-classifier.ts'
import { buildWorkBoardChatAck } from '@neutronai/work-board/chat-ack.ts'
import { createProjectCredentialsSurface } from '@neutronai/gateway/http/project-credentials-surface.ts'
import { createCodexCredentialSurface } from '@neutronai/gateway/http/codex-credential-surface.ts'
import { createGitHubConnectSurface } from '@neutronai/gateway/http/github-connect-surface.ts'
import { ProjectCredentialStore } from '@neutronai/project-credentials/store.ts'
import { ProjectAccountSelectionStore } from '@neutronai/project-credentials/account-selection-store.ts'
import {
  buildRunCodexHomeResolver,
  CodexCredentialService,
  codexExecutorAvailability,
} from '@neutronai/trident/codex-credential.ts'
import { codexDispatchPreflight } from '@neutronai/trident/codex-dispatch-preflight.ts'
import { SqliteCodexRotationStore } from '@neutronai/trident/codex-rotation-store.ts'
import {
  defaultGitModeProbe,
  detectMergeMode,
  makeLazyCredentialedHostRunner,
  type PublisherCredentialSource,
} from '@neutronai/trident/git-mode.ts'
import { githubProcessEnv, readGitHubToken } from '@neutronai/github/credential.ts'
import { setGithubSpawnEnvResolver } from '@neutronai/gateway/wiring/substrate-profiles.ts'
import { resolveCodexHome } from '@neutronai/trident/codex-auth.ts'
import { formatAvailableServicesFragment } from '@neutronai/project-credentials/fragment.ts'
import {
  WorkBoardStore,
  workBoardProjectIdForKey,
  workBoardScopeKey,
  type WorkBoardItem,
} from '@neutronai/work-board/store.ts'
import { isTerminalPhase } from '@neutronai/trident/state-machine.ts'
import { isRunLiveForCompletion } from '@neutronai/trident/run-driving.ts'
import { observeWorkers } from '@neutronai/runtime/adapters/claude-code/persistent/observe-workers.ts'
import { runWorktreePath } from '@neutronai/trident/merge.ts'
import { deriveRunProgress } from '@neutronai/trident/run-progress.ts'
import {
  deriveProjectActivity,
  scanItemsForRailSignals,
  truncatePreview,
  type ProjectActivity,
  type PreviewFrom,
} from './project-rail.ts'
import { turnIsActive } from './wiring/typing-catchup.ts'
import { WorkBoardSpecDocService } from '@neutronai/work-board/spec-doc-service.ts'
import { WorkBoardRemovalService } from '@neutronai/work-board/removal.ts'
import {
  dispatchBoardBoundBuild,
  makeDispatchLandedProbe,
  type TridentBoardBinder,
} from '@neutronai/trident/board-dispatch.ts'
import { buildForgeConflictResolver } from '@neutronai/trident/conflict-resolver.ts'
import { buildFableArbiter } from '@neutronai/trident/arbiter.ts'
import { buildLeakPreflightFixer } from '@neutronai/trident/leak-fixer.ts'
import { buildTridentDelivery } from '@neutronai/trident/delivery.ts'
import { buildTridentTerminalObserver } from './wiring/trident-nexus-observer.ts'
import { composeTerminalHook } from '@neutronai/trident/terminal-observer.ts'
import { buildBoardReconcileObserver } from '@neutronai/trident/board-reconcile.ts'
import { buildTridentTerminator, type TridentTerminator } from '@neutronai/trident/terminate.ts'
import type { WorkBoardStartResult } from '@neutronai/gateway/http/work-board-surface.ts'
import { formatWorkBoardFragment } from '@neutronai/work-board/fragment.ts'
import {
  isInlineEvidenceEdge,
  makeInlineActivityDeriver,
  type InlineEvidenceReader,
} from '@neutronai/work-board/inline-activity.ts'
import { buildNexusReaderSeam } from './wiring/nexus-reader-seam.ts'
import { InMemoryConsumedTokens } from '@neutronai/runtime/consumed-tokens-in-memory.ts'
import type {
  AppSocketButtonPromptRouter,
  AppSocketImportProgressRouter,
} from '@neutronai/gateway/http/chat-bridge.ts'
import { createDeliver, type Deliver } from '@neutronai/gateway/http/deliver.ts'
import { makeSubstrateNoticeSinks } from '@neutronai/gateway/http/substrate-notice-sink.ts'
import {
  InMemoryRecoveredReplyStore,
  makeRecoveredReplySink,
  drainRecoveredReplies,
  assertRecoveredReplyPersisted,
  type RecoveredReplyDelivery,
} from '@neutronai/gateway/http/recovered-reply-store.ts'
import type { OutgoingMessage } from '@neutronai/channels/types.ts'
import type { ChatOutbound } from '@neutronai/landing/chat-protocol.ts'
import { fireAndForget } from '@neutronai/logger/fire-and-forget.ts'
import { createLogger } from '@neutronai/logger'

const log = createLogger('open-composer')

/** #1226 sleep: the instance capability grants (`isInstanceGrantApproval`), named by
 * their owners' own tool-name functions so a rename cannot drift from this list. */
export const INSTANCE_GRANT_APPROVALS = {
  exact: [HOST_DEPLOY_APPROVAL_TOOL_NAME],
  prefixes: [ritualApprovalToolName(''), ritualEgressApprovalToolName(''), mcpServerApprovalToolName('')],
} as const

/** The production `/code` board boundary. Resolve lazily because the canonical
 * board store is composed after the chat-command filter that consumes it. */
export function buildTridentCodeBoardBinder(
  resolve: () => TridentBoardBinder | undefined,
): TridentBoardBinder {
  return {
    get: (slug, id) => resolve()?.get(slug, id) ?? null,
    attachRun: async (slug, id, run_id) => {
      await resolve()?.attachRun(slug, id, run_id)
    },
    detachRun: async (slug, run_id, outcome, pr_info) => {
      await resolve()?.detachRun?.(slug, run_id, outcome, pr_info)
    },
  }
}

export interface BuildOpenGraphComposerOptions {
  /** Independent host/operator trust pin and challenged boot attestation. This
   * capability must not be constructed from installation-writable keys or receipts. */
  nativeHostRecoveryAuthority?: NativeHostRecoveryAuthority | undefined
  /** Override the process env (tests). Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv
  /**
   * S1 — the pre-resolved, VALIDATED per-install owner bearer from the Open
   * entrypoint (`open/server.ts`: operator `NEUTRON_OWNER_BEARER` or a persisted
   * random bearer; already length-checked + guarded fail-closed). Threaded as an
   * EXPLICIT value rather than via `process.env` so the entrypoint never mutates
   * the shared environment — a minted value can't later be misread as an
   * operator-set `NEUTRON_OWNER_BEARER` by a second in-process start under a
   * different NEUTRON_HOME (Codex r3). When omitted, the composer reads
   * `env['NEUTRON_OWNER_BEARER']` (composer-direct / embed) and applies the same
   * length floor + fail-closed wide-bind check itself.
   */
  ownerBearer?: string
  /**
   * C1 — the frozen, validated {@link BootConfig} the entrypoint resolved. The
   * Open entrypoint threads it here so the composer shares boot()'s single env
   * resolution. Sub-builders still read `env` (kept in lockstep by the
   * `open/server.ts` process.env write-back shim) until a later unit migrates
   * them to read `config` directly; passing it now closes the entrypoint→
   * composer half of the "boot re-reads env independently" hazard.
   */
  config?: import('@neutronai/config/index.ts').BootConfig
  /**
   * Substrate-construction seam, threaded verbatim into BOTH the onboarding
   * phase-spec substrate AND the live-chat substrate via
   * `buildLlmCallSubstrate({ substrateFactory })`. Defaults to undefined →
   * `createClaudeCodeSubstrateAuto` (the real persistent interactive-REPL
   * substrate — the SOLE production path; a fresh `bun start` NEVER sets this).
   *
   * The single-owner E2E (`tests/e2e/`) injects a deterministic fake
   * `Substrate` here so the served signup→onboarding→chat flow can be walked
   * end-to-end with a MOCKED LLM — no real `claude` REPL, no
   * `api.anthropic.com`, no Max token (synthetic-auth, per
   * `feedback_e2e_synthetic_auth`). The fake receives the fully-composed
   * `ClaudeCodeSubstrateOptions` (scrubbed auth env + credential identity), so
   * the test still exercises the real composer's credential-pool wiring.
   */
  substrateFactory?: (
    opts: import('@neutronai/runtime/adapters/claude-code/index.ts').ClaudeCodeSubstrateOptions,
  ) => import('@neutronai/runtime/substrate.ts').Substrate
  /** Test-only cadence override for production-composition watcher reachability. */
  agentWatcherPollIntervalMs?: number
  /** Controlled scheduler timers for real composition backup tests. */
  projectBackupScheduler?: Omit<import('@neutronai/gateway/git/project-backup-scheduler.ts').ProjectBackupSchedulerOptions, 'store' | 'enumerateProjects'>
  /** Drive the real reminder loop with a controlled timer in composition tests. */
  reminderScheduler?: import('@neutronai/reminders/tick.ts').ReminderScheduler
  /**
   * Install-token handoff seam (E2E). Production leaves this undefined →
   * `buildOpenInstallTokenHandler` with the real `.env`-persist + supervisor-
   * restart side effects. The single-owner E2E injects a handler whose
   * `persistToken`/`requestRestart` are spies so the no-token → handoff →
   * activate flow can be walked without writing `.env` or exiting the runner.
   */
  installTokenHandler?: (req: Request) => Promise<Response | null>
}

/**
 * Resolve the single-owner LLM credential pool from the environment, honoring
 * BOTH subscription OAuth and API-billing auth. C6 (2026-07-09): this now walks
 * the SHARED credential precedence table
 * (`gateway/wiring/resolve-llm-credentials.ts` —
 * `resolveEnvOAuthTier` → `resolveApiKeyEnvTier` → `resolveAmbientTier`) rather
 * than re-implementing the env-OAuth / API-key pool construction by hand. The
 * Managed resolver (`resolveLlmCredentials`) consumes the SAME tier helpers, so
 * the two paths can no longer drift; the pre-C6 "mirroring the Managed resolver
 * by comment" note is retired. Open resolves the anthropic-only sync tiers
 * (2 / 4 / 5) — it wires NO Max OAuth source (tier 1) and NO BYO ApiKeyStore
 * (tier 3), and it uniquely enables the ambient tier (`allowAmbient: true`).
 *
 * This is the credential the `claude` subprocess substrate runs on (NEVER a
 * direct api.anthropic.com call):
 *
 *   - `CLAUDE_CODE_OAUTH_TOKEN` (what `claude setup-token` prints — the
 *     self-host subscription path) → `kind: 'oauth'`, threaded to the
 *     subprocess as a `Authorization: Bearer …` token by
 *     `build-llm-call-substrate`. (tier 2 — `resolveEnvOAuthTier`)
 *   - else `ANTHROPIC_API_KEY` (API-billing) → `kind: 'api_key'`. Passed as a
 *     single-entry `env_vars` list so the shared-tier gate never classifies it
 *     as a cross-instance shared key — it is the per-owner box key.
 *     (tier 4 — `resolveApiKeyEnvTier`)
 *   - else, if `claude` is already AMBIENT-authed → `kind: 'ambient'`. The
 *     substrate spawns `claude` threading NO token (the ambient pool's secret is
 *     the empty string), so the child auths from its own ambient credential. This
 *     closes the fresh-install 503: a self-hoster with `claude` already logged in
 *     no longer hits a Day-1 "Authenticate Claude" wall even though `claude -p`
 *     works headlessly. The probe is fast + cached + never-hanging
 *     (`detectAmbientClaudeAuthCached`); a timeout/failure → not-authed → the gate
 *     stays up. (tier 5 — `resolveAmbientTier`)
 *
 *     WHERE THE CREDENTIAL ACTUALLY LIVES DEPENDS ON THE PLATFORM, and the previous
 *     wording here said "the macOS Keychain item" and "the box owner's own" as
 *     though only a Mac self-hoster could reach this. That is wrong, and being
 *     wrong about it cost an investigation (ISSUES #517): the probe branches on
 *     platform, and on every non-macOS host it reads
 *     `$HOME/.claude/.credentials.json`. On a hosted Linux deployment that file is
 *     written by the credential rotator, so this tier is a NORMAL production path
 *     there — measured on a live hosted install as the ONLY tier that resolved, because
 *     tiers 2 and 4 were unset. A reader who believed the old comment would
 *     conclude the install was misconfigured and "fix" it by disabling ambient,
 *     which would leave that deployment with no credential at all.
 *
 *     `allowAmbient: true` is set only here, which is a statement about which
 *     COMPOSER enables the tier — not about which deployment runs that composer.
 *   - else `null` → the box boots LLM-less and onboarding walks its static
 *     phase prompts.
 *
 * BEFORE the OAuth tier existed the Open composer gated the entire substrate on
 * `ANTHROPIC_API_KEY` alone, so a self-hoster who authed via `claude
 * setup-token` (subscription OAuth, the headline `curl | sh` flow) booted
 * LLM-less while the installer reported success — a false-success no-op.
 * Consuming the OAuth token is what makes the install.sh "✓ Claude auth
 * detected" honest: install.sh's notion of "authed" now matches what the
 * Open server actually consumes.
 *
 * Open threads NO `log_slug` into the tier helpers, so it stays silent (no
 * INFO/WARN lines) exactly as before C6.
 *
 * `opts.probeAmbientAuth` is a test seam — production defaults to the cached
 * Keychain/creds-file probe. It is consulted ONLY on the no-explicit-token
 * branch, so a configured token short-circuits with zero subprocess cost.
 */
export function resolveOpenLlmPool(
  env: NodeJS.ProcessEnv,
  opts?: { probeAmbientAuth?: () => boolean },
): CredentialPool | null {
  // Tier 2 — subscription OAuth token.
  const envOAuth = resolveEnvOAuthTier({ provider: 'anthropic', env })
  if (envOAuth !== null) return envOAuth
  // Tier 4 — API-billing key. Single-entry env_vars ⇒ never the "shared" tier;
  // Open is always deployment-mode 'open' ⇒ allowSharedEnvTier is moot but true.
  const envKey = resolveApiKeyEnvTier({
    provider: 'anthropic',
    env,
    env_vars: ['ANTHROPIC_API_KEY'],
    allowSharedEnvTier: true,
  })
  if (envKey !== null) return envKey
  // Tier 5 — ambient/Keychain `claude` (Open-only). No secret threaded; the
  // spawned `claude` child auths via its own Keychain.
  const probeAmbientAuth = opts?.probeAmbientAuth ?? (() => detectAmbientClaudeAuthCached(env))
  return resolveAmbientTier({ provider: 'anthropic', allowAmbient: true, probeAmbientAuth })
}

/**
 * SWAPPABLE PROVIDER — resolve the single-owner OpenAI credential pool for a box
 * that opted into `provider:'openai'`. BYO `OPENAI_API_KEY` ONLY (no
 * subscription OAuth — per the openai-responses adapter's ToS). Single-entry
 * `env_vars` ⇒ never classified as a cross-instance shared key. Returns null
 * when no OpenAI key is present (the composer then degrades to Claude Code).
 */
export function resolveOpenOpenAiPool(env: NodeJS.ProcessEnv): CredentialPool | null {
  return resolveApiKeyEnvTier({
    provider: 'openai',
    env,
    env_vars: ['OPENAI_API_KEY'],
    allowSharedEnvTier: true,
  })
}

/**
 * The conversational model provider this box booted with, from
 * `NEUTRON_MODEL_PROVIDER` (Managed-open-contract: env read stays under `open/`).
 * Absent ⇒ `'anthropic'` (Claude Code — the default); unknown values throw.
 */
export function resolveOpenModelProvider(env: NodeJS.ProcessEnv): Provider {
  return normalizeProvider(env['NEUTRON_MODEL_PROVIDER'])
}

/**
 * Late-bound MCP tool resolver for the OpenAI-family conversational substrate.
 * Dispatches against the SAME in-process McpServer the Claude tool bridge uses
 * (`replToolBridgeRef`, wired by `composeProductionGraph` once the graph exists,
 * AFTER substrates are built — hence late-bound). NB: full tool PARITY for the
 * openai path also needs `AgentSpec.tools` populated from the bridge manifest;
 * that + a live-key smoke are the documented follow-up. For pure-text turns this
 * resolver is never invoked (GPT emits no tool calls without `spec.tools`).
 */
export function buildOpenAiMcpResolver(): (bind: { project_id?: string }) => McpToolResolver {
  // PROJECT SCOPING (audit High) — a project-BOUND factory. The composer calls it
  // per turn with the active `project_id`; the returned resolver closes over it and
  // forwards it to `ReplToolBridge.dispatch`, so project-scoped tools (work_board_*,
  // dispatch, …) bind to the correct project — exactly like the Claude path threads
  // ReplSession.projectId → McpServer.dispatch({project_id}). Absent project → null
  // (the General/default scope), matching the CC sink's fallback.
  return (bind: { project_id?: string }): McpToolResolver =>
    async (call: { call_id: string; tool_name: string; args: unknown }): Promise<unknown> => {
      const bridge = replToolBridgeRef.current
      if (bridge === undefined) {
        throw new Error(
          'openai provider: MCP tool bridge not wired yet (graph not composed) — tool call cannot be resolved',
        )
      }
      return bridge.dispatch({
        tool_name: call.tool_name,
        args: call.args,
        call_id: call.call_id,
        project_id: bind.project_id ?? null,
      })
    }
}

/**
 * HONEST TOOL MANIFEST (audit BLOCKER 1) for the OpenAI conversational path.
 * Returns ONLY the tools the in-process McpServer actually has registered (the
 * SAME `listToolSchemas` the Claude tool bridge advertises), so the GPT adapter
 * advertises exclusively tools its `mcpResolver` can execute — never the
 * Claude-native `Read`/`Bash`/`Skill`/`Workflow` built-ins. Empty until the graph
 * composes the bridge (late-bound), so early GPT turns run tool-free rather than
 * with a false manifest.
 */
export function buildOpenAiToolManifest(): () => ReadonlyArray<{
  name: string
  description: string
  input_schema: unknown
}> {
  return () => replToolBridgeRef.current?.listToolSchemas() ?? []
}

/** Explicit conversation scope (including General) must not inherit a docs
 * escalation's active-project pointer. Unscoped legacy callers still do. */
export function createOpenConversationProviderResolver(
  resolve: ReturnType<typeof createModelProviderResolver>,
  activeProject: () => string | null | undefined,
): NonNullable<OpenWiringContext['providerResolver']> {
  return (projectId, scope) => resolve(
    scope === 'conversation' ? projectId : projectId ?? activeProject() ?? undefined,
  )
}

/** Deps for {@link resolveOpenConversationalProvider} (injected for testing). */
export interface OpenConversationalProviderDeps {
  resolveOpenAiPool: (env: NodeJS.ProcessEnv) => CredentialPool | null
  buildMcpResolver: () => (bind: { project_id?: string }) => McpToolResolver
  buildToolManifest: () => () => ReadonlyArray<{ name: string; description: string; input_schema: unknown }>
}

/**
 * COHERENT PROVIDER RESOLUTION (audit High) — decide the conversational-provider
 * slice of the wiring context for EVERY declared provider value, so no value can
 * silently degrade to Claude Code:
 *
 *   - `anthropic` (default / unset)  → `{}` (Claude Code, byte-identical).
 *   - `openai` + OPENAI_API_KEY      → fully wired GPT ctx.
 *   - `openai` WITHOUT a key         → `{ provider:'openai' }` — honored, so
 *                                      conversational turns FAIL LOUDLY per turn
 *                                      (never a silent Anthropic fallback).
 *   - ANY OTHER declared value       → THROW a loud boot error. A declared-but-not-
 *     (`pi` today)                     production-wired provider must refuse to boot
 *                                      rather than silently dispatch Claude Code.
 *
 * The exhaustive final `throw` is the invariant: adding a new `Provider` union
 * member that production hasn't wired will loudly reject at boot, not silently
 * route the operator's data to Claude.
 */
export function resolveOpenConversationalProvider(
  env: NodeJS.ProcessEnv,
  deps: OpenConversationalProviderDeps,
): Pick<OpenWiringContext, 'provider' | 'openaiLlmPool' | 'bindMcpResolver' | 'toolManifest'> {
  const provider = resolveOpenModelProvider(env)
  projectModelTier(env) // Validate project routes at boot, before accepting chat.
  assertConversationalProviderWired(provider)
  // Configured chat uses its own credential references, independent of an OpenAI key.
  const configuredTools = env['NEUTRON_PROJECT_MODELS'] === undefined ? {} : {
    bindMcpResolver: deps.buildMcpResolver(), toolManifest: deps.buildToolManifest(),
  }
  const pool = deps.resolveOpenAiPool(env)
  if (pool !== null) {
    if (provider !== 'anthropic') {
      log.info('provider_openai_selected', {
        note: 'selected turns route to the configured OpenAI-family adapter',
      })
    }
    return {
      provider,
      openaiLlmPool: pool,
      bindMcpResolver: deps.buildMcpResolver(),
      toolManifest: deps.buildToolManifest(),
    }
  }
  if (provider === 'openai' || provider === 'openai-codex') {
    // Honor the explicit selection with NO key: fail loudly per turn (below),
    // never silently fall back to Anthropic.
    log.error('provider_openai_no_key', {
      note: 'NEUTRON_MODEL_PROVIDER=openai but no OPENAI_API_KEY resolved — conversational turns will FAIL LOUDLY (no silent Anthropic fallback). Set OPENAI_API_KEY.',
    })
    return { provider, ...configuredTools }
  }
  return { provider: 'anthropic', ...configuredTools }
}

// C3d — the two pure Open-mode app-ws routing helpers MOVED to
// `open/wiring/app-ws.ts` (they are app-ws-only). Re-exported here so the
// existing `open/__tests__/open-import-analysis-delivery.test.ts` import path
// (`../composer.ts`) keeps working.
export {
  resolveOpenImportPromptEmission,
  resolveImportRunningStatusDelivery,
  type ImportRunningStatusDelivery,
} from './wiring/app-ws.ts'

/**
 * Round-13 — the app-ws delivery-target resolver injected into `dispatch_agent`.
 * Stamps the ORIGINATING binding on an agent-initiated dispatch so its later
 * stuck-alert / report routes back to exactly the surface it came from, never
 * fanned to sibling projects. The active project maps to its per-project topic
 * (`app:owner:<project_id>`); General (no active project) → the owner-root topic
 * (`app:owner`). Module-level (no per-instance state): pure `(ctx) → DeliveryTarget`.
 */
const resolveDispatchDeliveryTarget: NonNullable<
  DispatchToolSurfaceOptions['resolve_delivery_target']
> = (ctx) => ({
  channel: 'app_socket',
  binding_id:
    ctx.project_id !== null
      ? appWsProjectTopicId(OWNER_USER_ID, ctx.project_id)
      : appWsTopicId(OWNER_USER_ID),
})

/**
 * Build the single-owner Open graph composer. The returned closure is what
 * `boot({ composer })` invokes after migrations — it receives the live
 * `ProjectDb` + the boot-frozen `project_slug` and returns the
 * `CompositionInput` describing the onboarding + chat surface.
 */
export function buildOpenGraphComposer(
  options: BuildOpenGraphComposerOptions = {},
): GraphComposer {
  const env = options.env ?? process.env

  return async ({ db, project_slug, slug_is_fallback }): Promise<OpenComposition> => {
    const owner_home = resolveNeutronHome(env)
    const static_dir = resolveLandingStaticDir(env)
    // Single-owner: the frozen instance handle IS the boot slug.
    const owner_handle = project_slug
    const instanceInfo = resolveOpenInstanceInfo({ project_slug, owner_home, env })

    // S2 (b) — the BIND HOST decides whether the predictable dev-bypass bearer
    // (`dev:owner`) is honored. A LOOPBACK bind (127.0.0.1 dogfood) keeps today's
    // ergonomics byte-for-byte (dev:owner + bypass + Origin-less native clients).
    // A WIDE (non-loopback) bind REFUSES the predictable bearer — the ONLY owner
    // credential it then accepts is the random per-boot `appWsToken`, and
    // Origin-less clients must present it too (no `dev:owner` from the network).
    // Resolved from the SAME source as the gateway bind (config.host, env fallback
    // for composer-direct tests — both default 127.0.0.1).
    const bindHost = options.config?.host ?? env['NEUTRON_HOST'] ?? '127.0.0.1'
    const bindIsLoopback = isLoopbackBindHost(bindHost)

    // ISSUES #421 — Neutron Connect. Resolved HERE (early) so both halves share
    // one origin: the owner-side invite link the app renders, and the
    // data-locality disclosure the invitee sees before accepting.
    //
    // THE PORT COMES FROM THE VALIDATED CONFIG AND NOWHERE ELSE. This was
    // `options.config?.port ?? Number(env['NEUTRON_PORT'] ?? 8787)`, which
    // re-read the raw environment BELOW the one place that validates it and then
    // ran `Number()` over the result. `??` falls through on `undefined` but not
    // on `''`, so a blank `NEUTRON_PORT` reached `Number('')` — which is **0**,
    // not `NaN` — and the invite advertised `http://127.0.0.1:0` while the
    // listener bound 7800 (`gateway/index.ts` maps an unset config port to an
    // absent env and takes `DEFAULT_LISTEN_PORT`). Measured on the pre-fix tree:
    // `NEUTRON_PORT=''` -> `connectBase=http://127.0.0.1:0`. One variable, two
    // answers, in one boot — and the answer the OWNER hands to somebody else was
    // the wrong one, which is the half that cannot be discovered by looking at
    // this box.
    //
    // The fallback default moves 8787 -> `DEFAULT_LISTEN_PORT` in the same
    // breath, because 8787 is a port nothing in this tree ever listens on: with
    // `NEUTRON_PORT` absent the listener binds 7800 and the invite said 8787.
    // The sibling site in THIS FILE that answers the same question already reads
    // `options.config?.port ?? DEFAULT_LISTEN_PORT` (the reconnect handoff), so
    // this is two sites in one file agreeing rather than a new convention.
    const connectBaseUrlResolved = resolveConnectBaseUrlWithSource({
      env,
      bindHost,
      port: options.config?.port ?? DEFAULT_LISTEN_PORT,
    })
    const connectBaseUrl = connectBaseUrlResolved.base_url
    // This install's OWN Ed25519 identity: it signs the collaborator bearers it
    // issues and trusts no key but its own. First boot mints + persists it.
    const connectIdentity = await resolveConnectNodeIdentity(owner_home)

    // P1-5 (lift audit § P1-5) — native Claude Code SKILL.md discovery. Materialize
    // the bundled skill packs (`impeccable` + design sub-skills, `agent-browser`,
    // `remind`) into the live agent's PROJECT skills dir (`<owner_home>/.claude/skills`)
    // so the spawned interactive REPL (cwd = owner_home) discovers + invokes them
    // NATIVELY via the built-in `Skill` mechanism — the same loader the legacy harness's
    // `~/.claude/skills` rides on. Idempotent + best-effort: refreshes bundled packs
    // on every boot, never deletes a forged pack. Skill-forge re-points its approved
    // output at this SAME dir (below), so a forged skill lands here as a loadable
    // `SKILL.md` pack too.
    const agentSkillsDir = resolveAgentSkillsDir(owner_home)
    try {
      const provisioned = provisionAgentSkills({ skillsDir: agentSkillsDir })
      log.info('skills_provisioned', {
        bundled: provisioned.bundled.length,
        dir: agentSkillsDir,
        discoverable: provisioned.present.length,
      })
    } catch (err) {
      // Never block boot on skill provisioning — the agent just lacks the packs.
      log.warn('skills_provisioning_failed', {
        dir: agentSkillsDir,
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // Shared per-owner persona loader — splices <owner_home>/persona/*.md
    // into every onboarding + chat system prompt.
    const personaLoader = new PersonaPromptLoader({ owner_home })
    // These two live stores feed both substrate dispatch and the later HTTP
    // surfaces. Construct them before substrate wiring so provider resolution is
    // live per turn, never frozen at composition.
    const projectSettingsStore = new SqliteProjectSettingsStore(db)
    const chatSessionProjects = new InMemoryWebChatSessionProjectRegistry()

    // Shared cron registry — threaded into BOTH the wow-dispatcher (via the
    // landing stack) AND CompositionInput.cron_jobs so the scheduler and the
    // dispatcher share one registry (Managed composer does the same).
    const cronJobs = new CronJobRegistry()

    // ── CC-spawn LLM substrate (gated on credentials) ──────────────────────
    // Resolve the single-owner credential pool from the environment, honoring
    // BOTH the subscription OAuth token (`CLAUDE_CODE_OAUTH_TOKEN`, what
    // `claude setup-token` yields — the self-host default) AND an API-billing
    // key (`ANTHROPIC_API_KEY`). The substrate spawns the `claude` subprocess
    // (NEVER a direct api.anthropic.com call — buildLlmCallSubstrate dispatches
    // through createClaudeCodeSubstrateAuto and threads an oauth-kind pool to
    // the child as CLAUDE_CODE_OAUTH_TOKEN). When NEITHER credential is present
    // the box boots LLM-less and the onboarding engine walks its static phase
    // prompts.
    const llmPool = resolveOpenLlmPool(env)

    // Optional test-only substrate factory seam (E2E mocked-LLM). Undefined in
    // production → buildLlmCallSubstrate falls through to its
    // createClaudeCodeSubstrateAuto default.
    const substrateFactory = options.substrateFactory

    // ── CC-spawn substrates (C3a: carved to open/wiring/substrates.ts) ──────
    // The warm onboarding phase-spec (`cc-llm-*`) substrate + its pre-warm, the
    // warm live-chat (`cc-agent-*`, the ONLY tool-bridge substrate), the
    // per-worktree ephemeral factory, and the warm per-repo-cwd trident-fire
    // factory. Built once from the narrow wiring context and consumed downstream
    // verbatim. Setup starts only when onboarding needs an LLM turn.
    // Import the former boot setting once; later dispatches read only stored settings.
    await initializeInstanceModelProvider(db, project_slug,
      env['NEUTRON_MODEL_PROVIDER']?.trim() ? normalizeProvider(env['NEUTRON_MODEL_PROVIDER']) : null)
    // Build provider capabilities once; resolve the stored project/instance choice per turn.
    const conversationalProviderCtx = resolveOpenConversationalProvider({ ...env, NEUTRON_MODEL_PROVIDER: undefined }, {
      resolveOpenAiPool: resolveOpenOpenAiPool,
      buildMcpResolver: buildOpenAiMcpResolver,
      buildToolManifest: buildOpenAiToolManifest,
    })
    const resolveModelProvider = createModelProviderResolver(db, project_slug, projectSettingsStore)
    const providerResolver = createOpenConversationProviderResolver(
      resolveModelProvider, () => chatSessionProjects.getActive(OWNER_USER_ID),
    )
    const projectBuildStateRoot = joinPath(owner_home, '.trident', 'project-builds')
    const codexWorkspaceFor = (projectId: string | null) => ownerWorkspaceLaunch(projectBuildStateRoot, {
      instanceId: owner_handle, projectId,
      projectLabel: projectId === null ? 'Neutron General' : db.prepare<{ name: string }, [string]>(
        'SELECT name FROM projects WHERE id = ? AND deleted_at IS NULL').get(projectId)?.name?.trim() || projectId,
    })
    const codexOwnerBindings = new CodexOwnerBindings(async projectId => {
      if (!(await projectSettingsStore.list(project_slug)).some(project => project.id === projectId)) {
        throw new Error('Codex owner project is unavailable')
      }
      const credential = codexCredentialService.resolveProjectOwnerCredential(asOwnerHandle(owner_handle), projectId)
      return { cwd: joinPath(owner_home, 'Projects', projectId), ...credential, env,
        projectWorkspace: codexWorkspaceFor(projectId) }
    }, undefined, undefined, async retainedHome => ({ cwd: owner_home,
      generalAuthorityPath: joinPath(owner_home, '.neutron-general-codex-owner.json'),
      ...codexCredentialService.resolveGeneralOwnerCredential(asOwnerHandle(owner_handle), retainedHome), env,
      projectWorkspace: codexWorkspaceFor(null) }))
    codexOwnerBindings.orchestratorRecovery = {
      projectScopeFor: projectId => workBoardScopeKey(project_slug, projectId),
      dispatch: input => {
        const bridge = replToolBridgeRef.current
        if (!bridge) throw new Error('Project-chat recovery tool bridge is unavailable')
        return bridge.dispatch(input)
      },
    }
    // O6 — NOTICE-FAMILY + RECOVERED-REPLY sinks for the owner's WARM conversational
    // substrate (`cc-agent-*`). The persistent REPL fires four DI seams on the
    // rising edge of otherwise-invisible states — a mid-turn API 5xx dead turn, a
    // size-band crossing, a rate-limit/usage-cap banner, and a crash-recovered
    // reply — that were UNWIRED in Open (stderr-only). Build the sinks HERE, before
    // wireSubstrates consumes them, over a LAZY deliver holder: the ONE F5
    // `deliver` seam (`gateway/http/deliver.ts`) is constructed far below, so the
    // holder is populated once it exists (the same forward-reference pattern the
    // recovered-reply sink's `deliver: () => …` seam was designed for). Delivery
    // rides the owner's bare `app:<owner>` topic — the ONE topic the live
    // React/Expo client binds + hydrates (the legacy `web:` registry reaches NO
    // client; see the reminder/brief delivery note below). Skipped LLM-less (no
    // conversational REPL).
    //
    // SECOND CONSUMER — the skill-forge proposal notifier (below) reads this same
    // holder. It is NOT llmPool-gated the way the notice sinks are (skill-forge is
    // built unconditionally), which is fine: the holder itself is populated
    // unconditionally, and an LLM-less box never produces a proposal anyway
    // because the auto-propose trigger hangs off the Trident terminal hook.
    const noticeDeliverHolder: { deliver?: Deliver } = {}
    codexOwnerBindings.onOwnerQuestion = async (projectId, question) => {
      const deliver = noticeDeliverHolder.deliver
      if (!deliver) throw new Error('Native owner question delivery is unavailable')
      const receipt = await deliver(projectId === null ? appWsTopicId(OWNER_USER_ID) : appWsProjectTopicId(OWNER_USER_ID, projectId), {
        body: nativeOwnerQuestionText(question), durability: 'reply',
        idempotency_key: `codex-question:${JSON.stringify(projectId)}:${String(question.params.turnId)}:${String(question.requestId)}`,
      })
      if (!receipt.persisted) throw new Error('Native owner question was not durably delivered')
    }
    // O6 — the recovered-reply sink/drain need the REAL (async) app-ws delivery
    // result, not the fire-and-forget bridge's unconditional `true`. Bound after
    // the adapter exists (below); resolved lazily at call time.
    const recoveredReplyDeliverHolder: { send?: RecoveredReplyDelivery } = {}
    const ownerNoticeTopic = appWsTopicId(OWNER_USER_ID)
    const recoveredReplyStore = new InMemoryRecoveredReplyStore()
    const liveAgentNoticeSinks =
      llmPool !== null
        ? makeSubstrateNoticeSinks({
            deliver: () => noticeDeliverHolder.deliver,
            owner_topic_id: ownerNoticeTopic,
            project_slug,
          })
        : undefined
    // THE SAME JOURNAL, NO CHAT SEAM — for the timer-driven nudge substrate. It
    // shares `PROFILE_WARM_CHAT`, so it carries `frontier_model_floor` and its
    // clamp was landing on stderr only. `deliver: () => undefined` is the sink's
    // documented no-bubble path (`makeSubstrateNoticeSinks`'s `bubble` returns on
    // an unresolved deliver), so the clamp is journalled to `system_events` — a
    // best-effort write, as everywhere else this sink is used — while the lane keeps
    // its promise not to interrupt his chat from a timer.
    const backgroundNoticeSinks =
      llmPool !== null
        ? makeSubstrateNoticeSinks({
            deliver: () => undefined,
            owner_topic_id: ownerNoticeTopic,
            project_slug,
          })
        : undefined
    const liveAgentRecoveredReplySink =
      llmPool !== null
        ? makeRecoveredReplySink({
            deliver: () => recoveredReplyDeliverHolder.send,
            store: recoveredReplyStore,
          })
        : undefined
    // THE INSTANCE'S GITHUB CREDENTIAL, REGISTERED ONCE. Which substrates get it
    // is decided on the PROFILES (`substrate-profiles.ts` `github_credential`),
    // not here and not at the nine construction sites — so a new substrate
    // inherits the trust decision of the profile it picks instead of silently
    // getting nothing, which is how an agent came to answer a live GitHub
    // question out of documentation (`ISSUES.md` #576) and how a private-repo
    // trident build came to die at `fatal: could not read Username`.
    //
    // Resolved PER SPAWN: a credential connected after boot works, and a rotated
    // one is never stale. ⚠️ `secretsStore` is constructed further down this same
    // scope — safe only because this closure runs at spawn time, long after
    // composition returns. Pinned by a test.
    setGithubSpawnEnvResolver(async () =>
      githubProcessEnv(await readGitHubToken(secretsStore, asOwnerHandle(owner_handle))),
    )
    // OWNER-INSTALLED MCP SERVERS — a two-phase holder, because the store needs the
    // credential store and the app-ws approval registry, both built far below this
    // line, while the live-chat substrate that CONSUMES it is built here.
    //
    // A plain holder rather than a `late<T>` seam: unbound has a correct, meaningful
    // answer here (no store yet ⇒ no installed servers ⇒ nothing wired), which is
    // fail-closed. `late<T>` exists for seams where a skipped call LOSES a write and
    // must therefore be loud; a resolver that answers "none" during boot is not that.
    const mcpServerStoreHolder: { store?: OwnerMcpServerStore } = {}
    const resolveMcpServers = async (): Promise<ReadonlyArray<ResolvedOwnerMcpServer>> =>
      mcpServerStoreHolder.store === undefined ? [] : await mcpServerStoreHolder.store.resolveApproved()
    codexOwnerBindings.resolveApprovedServers = () => resolveMcpServers()
    // #1237 — ONE project admission service per boot. Every conversation producer
    // admits through it before queueing; the per-boot id stamps each durable lease
    // so a later reconciler can tell this process's leases from a dead one's.
    // Nothing here fences or replaces anything: no trigger exists in this build.
    // Constructed HERE — ahead of the substrates and every terminal chain — because
    // the project parents' spawn-time generation stamp (`admissionGenerationFor`
    // below), the native-child lease of every bounded build step, and the
    // build-lease release composed into all three terminal chains all read it. It
    // needs only the database and the owner handle.
    const projectAdmission = new ProjectAdmission({ db, ownerHandle: owner_handle, bootId: randomUUID() })
    // #1476 — the ONE host settlement witness for an owned published retry (the
    // live trailer validator and every admission lease), consumed by outer launch
    // and by project preparation's retained-checkout hand-off alike.
    const publishedRetrySettled = publishedRetrySettlement({ admission: projectAdmission, runs: new TridentRunStore(db) })
    // This must finish before substrates, workflow replay, or chat reconstruction
    // can act. Without authority, prepared recovery gates and child leases survive.
    const hostTerminations = await reconcileNativeHostTerminations({
      authority: options.nativeHostRecoveryAuthority, admission: projectAdmission,
      runs: new TridentRunStore(db), attempts: new TridentAttemptLedger(db),
      projectIdForRun: run => workBoardProjectIdForKey(project_slug, run.project_slug) ?? null,
      listProjectIds: () => db.all<{ id: string }>('SELECT id FROM projects WHERE deleted_at IS NULL').map(row => row.id),
    })
    if (hostTerminations.status === 'unavailable') log.warn('native_host_termination_recovery_unavailable')
    else if (hostTerminations.released > 0) log.info('native_host_terminations_reconciled', hostTerminations)
    setNativeChildLiveness(OWNER_USER_ID,
      projectId => projectAdmission.listLeases('liveChild').some(lease => lease.scope.projectId === projectId),
      projectId => projectAdmission.hasUnresolvedNativeChildForChat(projectId))
    // #1226 — ONE strict project-workspace host for the whole composition: every
    // dispatch's cross-provider workers AND every owner conversation (Claude REPL,
    // Codex native owner) are placed through its one `ProjectWorkspaceManager`, so
    // placements serialize per scope and a Chat is tab zero of its own workspace.
    // Null off Herdr (e.g. tests), where nothing is placed. Built BEFORE the
    // substrates, which consume it.
    const projectTerminalHost = createWorkerTerminalHost(projectBuildStateRoot, { env })
    const projectNameFor = (projectId: string): string | undefined => db.prepare<{ name: string }, [string]>(
      'SELECT name FROM projects WHERE id = ? AND deleted_at IS NULL').get(projectId)?.name
    const conversationTerminal = createConversationTerminal({
      host: projectTerminalHost, instanceId: owner_handle, projectName: projectNameFor,
    })
    if (conversationTerminal !== undefined) {
      // The gateway-side helper-tab placement shares the composition's ONE strict host,
      // so it serializes per scope with every other placement (#1226).
      if (conversationTerminal.host instanceof HerdrHost) codexOwnerBindings.projectWorkspaceHost = conversationTerminal.host
    }
    // #1226 — the ONE project-scope lifecycle owner. The live-chat substrate consults it
    // per dispatch (Chat credential pin + verified handoff through the pool's exact
    // retirement); sleep/wake reuses this instance. Built beside admission, before the
    // substrates; the liveness census is built much later, so it is late-bound and
    // the owner answers without it (never a closure licence) until then.
    const livenessHolder: { surface?: ProjectLivenessSurface } = {}
    // #1226 sleep: the owner's two chat topic roots. `<root>` is General and
    // `<root>:<project>` is that project; any other topic cannot be attributed.
    const ownerTopicRoots = [webTopicId(OWNER_USER_ID), appWsTopicId(OWNER_USER_ID)]
    const projectScopeLifecycle = createProjectScopeLifecycle({
      admission: projectAdmission,
      completedConversationQuarantine: (scope, sessionId) => completedNativeParentTermination(
        { authority: options.nativeHostRecoveryAuthority, admission: projectAdmission }, scope, sessionId) ?? completedConversationQuarantine(
        { authority: options.nativeHostRecoveryAuthority, admission: projectAdmission }, scope, sessionId),
      isConversationQuarantined: sessionId => projectAdmission.maintenance.isConversationQuarantined(sessionId),
      liveness: () => livenessHolder.surface,
      // Read-only awake evidence beyond the leases: pending tool approvals (no
      // producer admits an `approval` lease yet) and the owner's foreground activity
      // (the same person-only watermark the wakeup sweep trusts). Instance grants
      // (ritual, host deploy, MCP server; or no topic at all) hold no scope's work.
      pendingApprovals: () => db.prepare<{ topic_id: string | null; tool_name: string }, [string]>(
        `SELECT topic_id, tool_name FROM tool_approvals WHERE project_slug = ? AND status = 'pending'`,
      ).all(project_slug).map(row => ({
        topicId: row.topic_id,
        instanceGrant: isInstanceGrantApproval({ topicId: row.topic_id, toolName: row.tool_name }, INSTANCE_GRANT_APPROVALS),
      })),
      // The durable REPL registry the live-chat substrate spawns against: the wake pin.
      registryPath: deriveReplSupervisionPaths(owner_home).replRegistryPath,
      topicScope: topicId => {
        if (topicId === null) return undefined
        for (const root of ownerTopicRoots) {
          if (topicId === root) return { scope: null }
          if (topicId.startsWith(`${root}:`)) return { scope: topicId.slice(root.length + 1) }
        }
        return undefined
      },
      foregroundMs: async scope => {
        // `landing` is built later in this composer; the lifecycle only asks once a
        // turn has settled, long after composition finished.
        const rows = await landing.buttonStore.listTopicsByUser({ user_id_prefix: ownerTopicRoots, now: Date.now() })
        let max: number | null = null
        for (const row of rows) {
          if (row.project_id !== scope || row.last_user_activity_at === null) continue
          if (max === null || row.last_user_activity_at > max) max = row.last_user_activity_at
        }
        return max
      },
      ...(conversationTerminal === undefined ? {} : { conversationTerminal }),
      providerFor: scope => resolveModelProvider(scope ?? undefined).provider,
      idleMs: projectSleepIdleMs(env),
      log: {
        info: (event, fields) => log.info(event, fields),
        warn: (event, fields) => log.warn(event, fields),
      },
    })
    const wiringCtx: OpenWiringContext = {
      llmPool,
      ...(conversationTerminal === undefined ? {} : { conversationTerminal }),
      conversationLifecycle: projectScopeLifecycle,
      owner_handle,
      owner_home,
      project_slug,
      env,
      db,
      prewarmSubstrate,
      ...conversationalProviderCtx,
      providerResolver,
      startCodexOwner: (projectId, spec) => codexOwnerBindings.start(projectId, spec),
      hasCodexOwnerProject: () => db.all<{ id: string }>('SELECT id FROM projects WHERE deleted_at IS NULL')
        .some(project => resolveModelProvider(project.id).provider === 'openai-codex'),
      ...(liveAgentNoticeSinks !== undefined ? { liveAgentNoticeSinks } : {}),
      ...(backgroundNoticeSinks !== undefined ? { backgroundNoticeSinks } : {}),
      ...(liveAgentRecoveredReplySink !== undefined
        ? {
            liveAgentRecoveredReplySink,
            liveAgentDeliveryTopicId: ownerNoticeTopic,
          }
        : {}),
      ...(substrateFactory !== undefined ? { substrateFactory } : {}),
      // Wired onto the owner's live-chat substrate ONLY (`open/wiring/substrates.ts`),
      // which is what confines an owner-installed subprocess to the owner's own
      // session.
      resolveMcpServers,
      // #1237 — the admission generation a project PARENT is spawned under, stamped
      // into its registry row by the spawn that made it. The pool names General
      // `'general'` (or leaves it absent) — see `ReplSession.projectId` — so that is
      // mapped to admission's null here; the conflation is the pool's existing
      // boundary, not a new one. A real project whose id is literally `general`
      // shares that pool value today, and so shares this answer.
      admissionGenerationFor: (id) =>
        projectAdmission.generationFor(id === undefined || id === 'general' ? null : id),
      isConversationQuarantined: sessionId => projectAdmission.maintenance.isConversationQuarantined(sessionId),
    }
    const {
      llmCallSubstrate,
      utilitySubstrate,
      retireSetup,
      retireLegacyBackground,
      liveAgentSubstrate,
      canDispatchLiveAgent,
      ephemeralSubstrateAvailable,
      makeProjectLiveAgentSubstrate,
      adoptLiveAgentRepls,
      rearmLiveAgentCap,
      reconcileTerminatedChat,
      recoverLiveAgentRepls,
      makeComposeSubstrate,
      reminderComposeSubstrate,
      makeEphemeralSubstrate,
      makeWarmFireSubstrate,
      cleanups: substrateCleanups,
    } = wireSubstrates(wiringCtx)
    const tridentFireInnerWorkflow =
      liveAgentSubstrate !== null
        ? createProjectLauncher({
            get store() { return boardRunStore },
            prepare: (input, signal) => {
              const id = workBoardProjectIdForKey(project_slug, input.run.project_slug) ?? 'general'
              const providerSelection = resolveModelProvider(id)
              return prepareProjectBuild(input, {
                store: boardRunStore, attempts: new TridentAttemptLedger(db), runHost: tridentHostRunner,
                stateRoot: projectBuildStateRoot,
                projectDir: joinPath(owner_home, 'Projects', input.run.project_slug),
                projectId: id, provider: providerSelection.provider, providerSource: providerSelection.source, env,
                codexOwnerBindings,
                // The placement scope is the run's OWN scope key: General stays null
                // (`Neutron General`), never the literal id the line above falls back to.
                workerTerminal: { host: projectTerminalHost, scope: workerPlacementScope({
                  instanceId: owner_handle, ownerSlug: project_slug, runScopeKey: input.run.project_slug,
                  projectName: projectNameFor,
                }) },
                // #1237 — every native child of this run's project REPL holds a
                // lease, for the run's OWN scope computed from the board key (as
                // `dispatchAdmissionForKey` does) — never by reversing the pool's
                // `'general'` sentinel on the line above.
                nativeChildAdmission: projectAdmission.forNativeChild(
                  workBoardProjectIdForKey(project_slug, input.run.project_slug) ?? null),
                // #1476 — the same witness outer launch consumed; preparation re-reads it.
                publishedRetrySettled,
                spawnProjectSession: async projectId => {
                  const projectSubstrate = makeProjectLiveAgentSubstrate(projectId)
                  if (projectSubstrate === null) throw new Error('Project conversation substrate is unavailable')
                  // Match the acting turn's surface (`project-build.ts`), or the
                  // first dispatch evicts this child and lands in a respawn.
                  await prewarmSubstrate(projectSubstrate, PROJECT_REPL_TOOL_DEFS)
                },
              }, signal)
            },
            onError: error => log.error('project_build_outcome_write_failed', { error: String(error) }),
          })
        : null
    // A bound review deliberately writes a throwaway panel database
    // (`review-run.ts`), so it cannot use the project launcher whose durable
    // reservation belongs to the composition store. This is the retained
    // review-only executor; ordinary build runs have no alternate launcher.
    // Bound panels supply their stable launcher_repo_path so this warm cache
    // never retains disposable review worktrees; workflow args keep those paths.
    const tridentFireReviewPanel =
      ephemeralSubstrateAvailable
        ? buildWorkflowFirer({ fire: buildSubstrateWorkflowFire({ build_substrate: makeWarmFireSubstrate }) })
        : null

    // Agent-dispatch family (parity gap #3) — the general named-specialist +
    // ad-hoc background-agent surface (research → Atlas, review → Sentinel,
    // adhoc → a one-shot agent) that mirrors the legacy harness's `spawn-agent.sh`. It is
    // built ON the same `runtime/subagent/` registry + watchdog the Trident
    // loop uses (one registry, one concurrency cap, one supervisor), and it
    // spawns a fresh `cc-dispatch-*` REPL per turn via the SAME factory. The
    // turn is CANCELLABLE (`buildCancellableDispatchTurn`): a `/dispatch stop` or
    // a watchdog reap actually terminates the subprocess. Gated on the same
    // Claude credential availability (no credential → unregistered; no flag).
    // Work Board Phase 2b — the dispatch board binder. The canonical
    // `workBoardStore` is constructed later (it needs `appWsRegistry`), so the
    // dispatch service reaches it through this late-bound holder (same pattern
    // as the onboarding routers above). Set once below, after the store exists;
    // every runtime dispatch happens long after composition, so the store is
    // always populated by the time `dispatch()` runs.
    // C3d — a `late<T>` two-phase seam. The canonical `workBoardStore` is
    // constructed later (it needs `appWsRegistry`), so the dispatch binder reads
    // it through this holder; `bind` fires once below, after the store exists.
    const dispatchBoardHolder = late<WorkBoardStore>('dispatch_board_store')
    const dispatchBoardBinder: DispatchBoardBinder = {
      get: (slug, id) => dispatchBoardHolder.deref((s) => s.get(slug, id)) ?? null,
      attachRun: async (slug, id, run_id) => {
        await dispatchBoardHolder.deref((s) => s.attachRun(slug, id, run_id))
      },
      clearRun: async (slug, id, run_id) => {
        await dispatchBoardHolder.deref((s) => s.clearRun(slug, id, run_id))
      },
    }
    // Report-back sink — HOISTED (plan §P7) so the live dispatch terminal report
    // AND the boot-reap of a prior process's orphaned dispatch surface the SAME
    // way. First-cut: log the announcement. The live WS `agent_message` splice is
    // the documented follow-up (Open is WS-native + single-owner, no Telegram).
    // Uses the `agent-dispatch` subsystem tag so the announcement line stays
    // `[agent-dispatch] …` — the shape the boot-reap wiring test pins. `header`
    // carries the truncated id + kind/agent/status; `markdown` carries the full
    // run_id + failure_reason.
    const dispatchLog = createLogger('agent-dispatch')
    const dispatchReport: DispatchReporter = async (r) => {
      dispatchLog.info(`${r.kind} (${r.agent_kind}) ${r.run_id.slice(0, 8)} → ${r.status}`, {
        markdown: r.markdown,
      })
    }
    // S4 (plan §P7 / D-6) — the registry's durable mirror (`code_subagent_registry`,
    // migration 0100). Wiring it as the registry's write-through persistence makes
    // a dispatched sub-agent SURVIVE a gateway restart, so the boot reap below can
    // surface an in-flight dispatch a prior process left behind instead of
    // silently orphaning it. Persists the REGISTRY only — never the Trident
    // orchestrator's volatile `fired`/`redispatched` orphan-detection sets. Writes
    // route through the mutex-serialized async `ProjectDb.run`/`transaction` (see
    // `store.ts`), so a registry write is never absorbed into — nor rolled back
    // by — another store's in-flight transaction on this same shared connection.
    const subagentRegistryStore = new SubagentRegistryStore(db)
    // F4 — HOISTED out of the dispatchService IIFE (was scoped inside) so the
    // scheduled lifecycle watchdog tick (below) supervises the SAME registry +
    // control the dispatcher spawns into. Constructed unconditionally: the
    // in-memory registry is harmless on an LLM-less box (it stays empty, and the
    // tick is only scheduled when a dispatcher exists).
    const subagentRegistry = new SubagentRegistry(subagentRegistryStore)
    const subagentControl = newControlState(subagentRegistry)
    const dispatchService = ((): DispatchService | null => {
      if (llmPool === null) return null
      return new DispatchService({
        registry: subagentRegistry,
        control: subagentControl,
        dispatch: buildCancellableDispatchTurn({
          build_substrate: makeEphemeralSubstrate('cc-dispatch'),
        }),
        report: dispatchReport,
        instance_key: owner_handle,
        // Phase 2b — the board-binding chokepoint: every dispatch must carry a
        // valid, sufficiently-specified board_item_id (else rejected) and is
        // bound to its Plan item for the duration of the run.
        board: dispatchBoardBinder,
        project_slug,
        repo_path: owner_home,
        // Pass the dynamic accessor (thunk) so each dispatch resolves the live
        // best model — the watchdog's adopted id reaches new agent-dispatch runs.
        default_model: getBestModel,
        persona_loader: defaultPersonaLoader,
      })
    })()

    // BOOT REAP (plan §P7 / D-6). Every persisted registry row still LIVE
    // (`pending`|`running`) AND owned by a PRIOR process boot (`boot_id`) was left
    // in-flight by a process that has since died — an orphaned dispatch. Atomically
    // claim each `crashed` (the durable, queryable surfacing that never vanishes)
    // and fire the SAME report-back sink a clean completion uses, instead of
    // letting it vanish from `live()`. CRITICAL: the sweep shares the SAME
    // `subagentRegistryStore` instance (hence the SAME `CURRENT_BOOT_ID`) that
    // backs the registry above, so `loadReapable()` reaps ONLY prior-boot rows and
    // never a dispatch THIS boot creates and is legitimately running — a repeat
    // composer build in this process cannot crash its own live dispatches. The
    // report surface is TODAY the structured `[agent-dispatch]` log (identical to
    // the live dispatch terminal path — this reuses `dispatchReport` verbatim);
    // the live WS `agent_message` splice is the documented follow-up for BOTH
    // paths, not a P7-specific gap. The boot-reap report reuses the dispatch
    // watchdog notifier's SubagentRecord→report mapping — incl. its forge/argus
    // skip (those belong to the Trident loop's own supervision) AND its
    // swallow-on-failure best-effort contract, which is exactly why the sweep
    // treats the durable row (not the notification) as the record. Fire-and-forget:
    // never block boot. Runs UNCONDITIONALLY (not gated on `llmPool`): if this
    // boot has no dispatcher but a prior one did, its orphans still deserve reaping.
    fireAndForget('composer.sweepOrphanedDispatchesOnBoot', sweepOrphanedDispatchesOnBoot({
      store: subagentRegistryStore,
      report: buildBootSweepReport(dispatchReport),
    }), (err: unknown) => {
      log.warn('boot_reap_failed', { error: err instanceof Error ? err.message : String(err) })
    })

    // ── Skill-forge → Open boot (the legacy harness parity gap #5) ──────────────────────
    // Auto-skillify: audit a COMPLETED Trident workflow and, gated by the
    // propose-then-approve step, distill it into a saved, re-invokable skill
    // under `<owner_home>/skills/conventions/` — the dir the realmode composer
    // splices into every LLM turn (`registrar.ts`), so an approved skill is
    // immediately agent-discoverable and survives a fresh session.
    //
    // Built UNCONDITIONALLY (no `llmPool` gate, no feature flag): the
    // approve/decline/list surface — the `skill_forge_*` MCP tools (agent-native)
    // AND the `/skills` chat command, sharing ONE `SkillForgeBackend` — must work
    // even on an LLM-less box (a persisted proposal can still be approved). The
    // auto-propose TRIGGER is wired separately, into the Trident terminal hook
    // (`trident.on_run_terminal` below) — it only fires on a `done` run, which
    // itself only advances when `tridentDispatch !== null` (i.e. llmPool exists),
    // so an LLM-less box simply never produces a proposal.
    //
    // NOTIFIER — THE PROPOSAL IS DELIVERED, NOT JUST LOGGED.
    //
    // This notifier's body used to be a lone `log.info('skill_forge_proposal')`,
    // justified by a comment reading "Open is WS-native + single-owner, no
    // Telegram channel … so `/skills list` surfaces it even if the notify is a
    // no-op log." That premise WAS true and is now FALSE, which is the whole
    // reason this changed. Open has had one canonical out-of-turn delivery seam
    // since F5 — `deliver(topic_id, envelope)` (`gateway/http/deliver.ts`, "the
    // ONE out-of-turn delivery seam") — already carrying fired reminders, the
    // morning brief, the substrate notice bubbles, the recovered-reply store and
    // the external `/api/app/system-notice` route. There was a channel; the
    // notifier just wasn't on it.
    //
    // The consequence of the log-only sink was that the system watched the owner
    // work, noticed a repeated pattern, drafted an offer, persisted it — and told
    // nobody. The only way to see a proposal was to type `/skills`, i.e. to
    // already suspect one existed. An offer nobody is told about is not an offer.
    //
    // WHY DURABLE `reply` AND NOT `'none'`. A proposal is produced by the
    // Trident terminal hook — it fires when a run FINISHES, which is precisely
    // when the owner is not watching (that is what made the run worth automating).
    // `'none'` is the transient live-only pill the substrate notice sink uses
    // (`gateway/http/substrate-notice-sink.ts`): it writes no row, so a client
    // that isn't connected at that instant never learns the notice happened — the
    // bubble would be gone by the time he opened the app, the one moment it needed
    // to exist. `reply` persists the resolvable button prompt, so the proposal and
    // its controls hydrate together and the next explicit tap can be captured.
    //
    // This is a durable `reply` with opaque Approve / Edit / Decline options.
    // Their deterministic capture routes through the SAME `SkillForgeBackend` as
    // `/skills` and the agent tools, while the proposal row remains pending until
    // an explicit approve or decline reaches that backend.
    //
    // ONE MESSAGE PER PROPOSAL, AND A RUN YIELDS AT MOST ONE. No batching is
    // needed and no burst is possible: `SkillForge.onWorkflowCompleted` audits a
    // single completed workflow and creates AT MOST ONE proposal (`skill-forge/
    // forge.ts`), and it returns early when `getActiveBySignature` already has a
    // live proposal for that workflow signature — so a repeated workflow re-notifies
    // zero times, not once per run.
    //
    // DELIVERY IS ADDITIVE — THE STORE ROW REMAINS THE SOURCE OF TRUTH. The
    // proposal is persisted BEFORE `notify` is called, and `forge.ts` wraps the
    // notify in try/catch (`proposal_persisted_but_notify_failed`), so a delivery
    // failure can never cost the proposal. `/skills list` keeps working exactly as
    // it did. The `log.info` is KEPT alongside the delivery for operators.
    //
    // The deliver seam is constructed far below (it needs the landing stack), so
    // this reads it through the SAME lazy `noticeDeliverHolder` the substrate
    // notice sinks use — populated unconditionally once `deliver` exists, and
    // dereferenced only when a proposal actually fires, long after boot.
    const skillForgeStore = new SkillForgeProposalsStore({ db })
    const skillForge = new SkillForge({
      store: skillForgeStore,
      notifier: {
        async notify(proposal, message): Promise<void> {
          log.info('skill_forge_proposal', {
            id: proposal.id,
            proposed_name: proposal.proposed_name,
            message,
          })
          const deliverNow = noticeDeliverHolder.deliver
          if (deliverNow === undefined) {
            // Only reachable if a proposal somehow fires before the seam exists
            // (composition-time). The row is already persisted; `/skills` has it.
            log.warn('skill_forge_proposal_undelivered', {
              id: proposal.id,
              reason: 'deliver_seam_not_ready',
            })
            return
          }
          const result = await deliverNow(ownerNoticeTopic, {
            body: message,
            durability: 'reply',
            options: buildSkillForgeProposalOptions(proposal.id),
            idempotency_key: `skill-forge-proposal:${proposal.id}`,
            metadata: { kind: 'skill-forge-proposal', proposal_id: proposal.id },
          })
          log.info('skill_forge_proposal_delivered', {
            id: proposal.id,
            persisted: result.persisted,
            delivered_live: result.delivered_live,
          })
        },
      },
      // P1-5 — write approved skills as native `SKILL.md` packs into the SAME
      // project skills dir the live REPL discovers natively (`<owner_home>/.claude/
      // skills/<name>/SKILL.md`), instead of the legacy convention-injection path
      // (`<owner_home>/skills/conventions/*.md`). Closes the loop: a forged skill
      // becomes an actually-loadable native skill, not just injected prose.
      skillsDir: agentSkillsDir,
    })
    const skillForgeBackend = buildSkillForgeBackend(skillForge, skillForgeStore)
    const skillForgeProposalCapture = buildSkillForgeProposalCapture({
      backend: skillForgeBackend,
      owner_user_id: OWNER_USER_ID,
    })
    // The Trident-terminal trigger: on every terminal run, audit a `done`
    // workflow for skill-worthiness (the audit itself drops non-`done` runs).
    // Fire-and-forget by the trident module (it wraps this in try/catch).
    const skillForgeOnRunTerminal = async (run: TridentRun): Promise<void> => {
      if (run.phase !== 'done') return
      await skillForge.onWorkflowCompleted(completedWorkflowFromTridentRun(run))
    }

    // Dedicated WARM history-import / synthesis substrate (2026-06-17 Step 2b —
    // single-session synthesis cut-over). The live onboarding import now runs
    // through the ONE accumulating synthesis session (`onboarding/synthesis/*`
    // via `buildSynthesisSession` → `buildSynthesisImportJobRunner`, wired in
    // `buildLandingStack`): a deterministic pre-pass organizes the export, then
    // this ONE warm `claude` REPL reads it in a handful of passes, holding a
    // running user-model in its working context across passes and routing
    // conversations into per-project buckets.
    //
    // CRITICAL: this substrate ACCUMULATES — NO `reset_context_per_turn`, NO
    // `/clear`. Clearing context between passes is the exact anti-pattern the
    // 2026-06-17 rework removes (it destroys the accumulating model). This
    // RETIRES the per-chunk `reset_context_per_turn` import mode (#79), where
    // each chunk was a self-contained LLM call that `/clear`'d the prior
    // chunk's context — ~170 round-trips that built no model of the user.
    //
    // A distinct `cc-synthesis-*` instance id keeps this REPL isolated from the
    // conversational (`cc-agent-*`) and phase-spec (`cc-llm-*`) warm pools.
    const importSubstrate =
      llmPool !== null
        ? buildLlmCallSubstrate({
            pool: llmPool,
            substrate_instance_id: `cc-synthesis-${owner_handle}`,
            repl_pane_label: `import · ${project_slug}`,
            cwd: owner_home,
            owner_handle,
            user_id: OWNER_USER_ID,
            project_slug,
            // Untrusted-input caller (imported chat history = prompt-injection
            // surface). Security knobs live on the profile — see substrate-profiles.ts.
            profile: PROFILE_UNTRUSTED_IMPORT,
            ...(substrateFactory !== undefined ? { substrateFactory } : {}),
          })
        : null

    // Realmode teardown sinks (upload sweeper + the scribe GBrain child below).
    // Declared here so the scribe wiring — which is constructed BEFORE
    // `buildLandingStack` (it needs `scribeOnUserTurn`) — can register the
    // `gbrain serve` close hook. Returned on `realmode_cleanups`.
    // §F1 — a cleanup may be async (e.g. the upload sweeper's quiescing
    // `stop()`); the gateway shutdown runner awaits each before `db.close()`.
    const realmodeCleanups: Array<() => void | Promise<void>> = []
    let stopChatRecovery: (() => Promise<void>) | undefined
    // Set once the Telegram bridge exists (below). Drained right after recovery
    // stops and before the persistent REPLs do: an album still in its window
    // becomes a turn, and running turns get a bounded wait.
    let drainTelegramBridge: (() => Promise<void>) | undefined
    const quiesceChatRecovery = async (): Promise<void> => {
      projectScopeLifecycle.close()
      await stopChatRecovery?.()
      await drainTelegramBridge?.()
    }
    // Boot invokes this before its first shutdown await, including listener drain.
    // Retain idempotent disposal for callers that compose without boot().
    realmodeCleanups.push(quiesceChatRecovery)
    realmodeCleanups.push(() => codexOwnerBindings.close())
    // §F2 — the SINGLE loop inventory for this Open boot. The Open composer
    // starts long-lived loops OUTSIDE `composeProductionGraph` (the
    // `ChunkedUploadSweeper` in `wireUploads`, the `dispatch-lifecycle-watchdog`
    // when the dispatch service is wired); each registers here, and the registry
    // is threaded onto `composition.loop_registry` so `composeProductionGraph`
    // adds ITS loops (reminders/trident/cron/watchdog) to the SAME instance and
    // the ONE boot line inventories the COMPLETE running set.
    const loopRegistry = new LoopRegistry()
    // Substrate teardown hooks (C3a): registered here — the point at which the
    // substrate wiring's inline cleanups previously ran. None exist today (the
    // array is empty), but the contract stays wired for the C3b-d carves.
    for (const cleanup of substrateCleanups) realmodeCleanups.push(cleanup)
    realmodeCleanups.push(() => projectScopeLifecycle.close())

    // ── Doc search (QMD-equivalent) — index + agent tools ──────────────────
    // gap-audit P1 #9 / cat 13: Neutron agents could read a KNOWN doc path
    // but had no corpus search over the owner's project folders, so the
    // "research before asking" discipline couldn't function. This builds a
    // local BM25 (SQLite FTS5) index over every project's markdown
    // (`<owner_home>/Projects/<id>/`) and registers the `doc_search` +
    // `doc_read` agent tools so the live chat agent can search docs
    // mid-conversation. OSS-friendly: no external embedding provider; the
    // index opens synchronously and refreshes lazily (incremental, mtime-
    // diffed) on the first tool call. Failure-isolated: a doc-search open
    // failure must never sink the whole boot.
    let docSearchRuntime: DocSearchRuntime | null = null
    try {
      const docIndexPath = joinPath(owner_home, 'cache', 'doc-search', 'index.db')
      mkdirSync(joinPath(owner_home, 'cache', 'doc-search'), { recursive: true })
      const docIndex = DocSearchIndex.open(docIndexPath)
      docSearchRuntime = new DocSearchRuntime({
        ownerHome: owner_home,
        index: docIndex,
        // Exclude SOFT-DELETED projects from the corpus: `delete_project` only
        // sets `projects.deleted_at` and never removes the on-disk folder, so
        // without this the indexer keeps the folder and `doc_search` keeps
        // surfacing a deleted project's docs (M1 E2E Round 4, bug E).
        enumerateProjects: buildLiveProjectEnumerator(db),
      })
      realmodeCleanups.push(() => {
        try {
          docIndex.close()
        } catch {
          // best-effort on shutdown
        }
      })
    } catch (err) {
      log.warn('doc_search_index_unavailable', {
        note: 'doc_search tools disabled',
        error: err instanceof Error ? (err.stack ?? err.message) : String(err),
      })
      docSearchRuntime = null
    }

    // ── Scribe / GBrain / reflection (C3a: carved to open/wiring/memory.ts) ──
    // The dedicated `cc-scribe-*` extraction substrate, the lazy fail-soft
    // GBrain memory + its `syncHook`, the `cc-reflection-*` correction judge +
    // `reflection`, the `scribeOnUserTurn` chat-bridge hook, and the Cores→scribe
    // phase-2 fan-out. Self-contained given the wiring context. Its teardown
    // hooks (GBrain close, fan-out stop) append onto `realmodeCleanups` HERE, at
    // the carve site, so SIGTERM ordering stays byte-identical.
    const {
      gbrainMemory,
      gbrainSyncHook,
      scribe,
      reflection,
      scribeOnUserTurn,
      nexus: nexusStore,
      memoryIndexRead,
      setMemoryIndexWorkHandles,
      reflectLoop,
      coresScribeFanOut,
      cleanups: memoryCleanups,
    } = wireMemory(wiringCtx)

    // RB3 ([BEHAVIOR]) — the scheduled reflect-consolidation loop, always armed
    // now that memory consolidation is ON by default (managed SPEC Decisions Log
    // 2026-07-20, P0-4). `wireMemory` always returns a live loop.
    //
    // Its quiescing `stop()` cleanup is registered HERE, BEFORE the memory
    // cleanups, so shutdown (forward-order drain) QUIESCES an in-flight reflect
    // tick before `gbrainMemory.close()` begins — otherwise a tick mid-`syncHook`
    // / `deletePage` could run against a closing GBrain (Codex RB3). But the loop
    // is NOT started here: the actual `register`+`start` is DEFERRED to the very
    // end of the composition (see `reflectLoop.start()` below), so a later
    // composition failure (e.g. a validation throw) can't leave a running interval
    // that boot() never receives a cleanup for. `stop()` on a not-yet-started loop
    // is a safe no-op, so registering the cleanup early is harmless.
    realmodeCleanups.push(async () => {
      try {
        await reflectLoop.stop()
      } catch {
        // best-effort shutdown cleanup — stop() never rejects
      }
    })
    for (const cleanup of memoryCleanups) realmodeCleanups.push(cleanup)

    // RC2 ([BEHAVIOR]) — the tick loop's `on_run_terminal` = the skill-forge audit
    // + the RC2 nexus producer (always live), each ISOLATED (see
    // `buildTridentTerminalObserver`). The nexus producer fires from the tick's
    // POST-COMMIT `on_terminal` seam (AFTER `saveIfActive` commits) rather than
    // inside the harvest, so a discarded (concurrent-terminate) or retried
    // transition can neither orphan nor duplicate events; it reconstructs
    // the inner→outer `handoff` + the SERVER-GATED Argus `decision` from the
    // committed row, gated on a GENUINE outer harvest (`isTridentHarvestTerminal`),
    // so a stopped/garbled/reaped row or a pre-verdict Forge failure never
    // fabricates an authenticated verdict. Reuses the SAME `NexusStore`
    // `wireMemory` built (reflection's `learning` emitter rides it), always live
    // now that the agent-nexus is the base behavior.
    // The dispatch chokepoint's admission for a BOARD SCOPE KEY — the trident
    // `project_slug` IS that key (owner slug = General, otherwise the project id),
    // and `workBoardProjectIdForKey` inverts it to the exact admission scope.
    const dispatchAdmissionForKey = (key: string, producer: 'work-board' | 'hold-drain') =>
      projectAdmission.forDispatch(workBoardProjectIdForKey(project_slug, key) ?? null, producer)
    // A TERMINAL run's build lease is released FIRST in every terminal chain —
    // before the board reconcile and the hold sweep — so a dependent card the sweep
    // re-dispatches observes it gone. Idempotent; never throws.
    const releaseBuildLeaseOnTerminal = buildAdmissionReleaseObserver({
      releaseBuild: (run) =>
        projectAdmission.releaseBuild(workBoardProjectIdForKey(project_slug, run.project_slug) ?? null, run.id),
    })
    const tridentOnRunTerminal = buildTridentTerminalObserver({
      nexus: nexusStore,
      observers: [releaseBuildLeaseOnTerminal, skillForgeOnRunTerminal],
    })

    // RC3 ([BEHAVIOR]) — the live-agent turn's agent-nexus READER seam, always
    // wired + scope-composed in `buildNexusReaderSeam`. Reuses the SAME
    // `NexusStore` `wireMemory` built, so the reader reads what RC2 wrote (a
    // reader over an empty log returns null → no block injected).
    const nexusReaderSeam = buildNexusReaderSeam(nexusStore)

    // ── Free Cores → Open boot (the legacy harness parity gap #2) ───────────────────────
    // Compose the bundled free Cores (Calendar / Email / Google-Workspace /
    // Notes / Reminders / Research) into the single-owner daily-driver, REUSING
    // the Managed mechanism (`buildCoresBackendFactories` + the chained
    // chat-command filter — `gateway/cores/mount-open-cores.ts`):
    //   - `cores.backends` (below) drives `installBundledCores` so each Core's
    //     `buildTools(deps)` MCP surface registers (agent-native parity).
    //   - `coresWiring.chatCommandFilter` is threaded into `buildLandingStack`
    //     so a typed `/cal` / `/email` / `/note` / `/remind` / `/research` is
    //     routed to its Core BEFORE the LLM turn (the repo-wide chat-filter gap).
    // Optional-until-credentialed: a per-instance OAuthTokenManager over the
    // shared SecretsStore. With no `NEUTRON_CORES_GOOGLE_CLIENT_ID` (the
    // zero-creds Open default) the Calendar/Gmail/Workspace backends fall back to
    // in-memory clients — `/cal`/`/email` show an empty calendar/inbox, never a
    // hard error, never a boot block. The LLM-driven Core calls run on a DEDICATED
    // ephemeral `cc-cores-*` substrate (isolated from the chat REPL), or degrade
    // gracefully when LLM-less. Built unconditionally — Cores compose with zero
    // creds; only the LLM-backed sub-paths gate on `llmPool`.
    const secretsStore = new SecretsStore({ data_dir: owner_home, db })
    // Per-project credential store (Settings tab + D2 Cores resolver) — ONE
    // canonical instance shared by the CRUD surface (createProjectCredentialsSurface
    // below), the per-project→global→unset resolver the Cores resolve their
    // credential through (mountOpenCores), and the per-turn "available services"
    // awareness injection. Reuses the SecretsStore AES-256-GCM crypto (shared
    // `.neutron-aes-key` keyfile). Constructed HERE (before mountOpenCores) so the
    // Cores' credential accessors can bind to it.
    const projectCredentialStore = new ProjectCredentialStore(db, { crypto: secretsStore })
    // Per-project connected-account SELECTION (#500) — the ONE instance shared by
    // the Cores' credential resolver (which FILTERS through it) and the Settings
    // surface (which WRITES it). Holds no secret material: connecting stays
    // global, only which of the already-connected accounts a project reads is
    // per-project. Rows are DISABLES, so an install that never touches Settings
    // behaves exactly as it did before this store existed.
    const projectAccountSelectionStore = new ProjectAccountSelectionStore(db)

    // ── Cores Google OAuth: the grant flow, and this instance as its own broker ─
    // ISSUES #448. Both halves are gated on the SAME per-deployment client pair,
    // because neither half is useful alone: a broker with no client has nothing
    // to route for, and the instance surface with no client cannot redeem a code.
    // Unset (the zero-creds default) leaves both unmounted and the Google-backed
    // Cores uninstalled — which is the honest state, and is why the boot line
    // below reports it rather than failing silently.
    const coresGoogleClientId = (env[GOOGLE_CLIENT_ID_ENV] ?? '').trim()
    const coresGoogleClientSecret = (env[GOOGLE_CLIENT_SECRET_ENV] ?? '').trim()
    // The origin handed to Google MUST be one the owner declared. A fallback
    // origin is a GUESS derived from the bind address, and the guess fails as far
    // from here as a failure can: Google rejects the mismatch on its OWN error
    // page, minutes later, with nothing naming this env var. Refusing to arm is
    // the difference between a confusing `redirect_uri_mismatch` and a line in
    // this instance's own boot log that says exactly what to set.
    //
    // Keyed on WHETHER IT WAS DECLARED, not on whether it looks like localhost.
    // Google permits loopback redirect URIs for desktop-style clients, so a local
    // self-hoster who DECLARES `http://localhost:8787` is legitimate and must not
    // be blocked. A malformed value counts as undeclared — the owner believes
    // they set it, which makes silently substituting a guess the worse failure.
    const coresOAuthOriginDeclared = connectBaseUrlResolved.source === 'configured'
    const coresOAuthClientPresent =
      coresGoogleClientId.length > 0 && coresGoogleClientSecret.length > 0
    if (coresOAuthClientPresent && !coresOAuthOriginDeclared) {
      log.error('cores_oauth_base_url_undeclared', {
        detail:
          `A Google client is configured but ${CONNECT_BASE_URL_ENV} is unset or malformed, ` +
          `so the redirect URI would be derived from the bind address (${connectBaseUrl}) — ` +
          'an origin Google cannot reach. The Cores OAuth surface is NOT being served. ' +
          `Set ${CONNECT_BASE_URL_ENV}=https://<your-host> and register ` +
          '<origin>/oauth/cores/google/callback on the OAuth client.',
        derived_origin: connectBaseUrl,
      })
    }
    const coresOAuthConfigured = coresOAuthClientPresent && coresOAuthOriginDeclared
    // WHICH broker, and is it this process? One binding answers both, resolved
    // from configuration (`open/cores-broker-binding.ts`). Declare nothing and
    // it resolves CO-LOCATED — this origin, a self-to-self HMAC derived from the
    // instance's existing AES keyfile (no NEW secret to generate, store, back up
    // or leak; if that keyfile is gone the instance already cannot read any
    // stored credential), broker served here. Declare a broker origin + the
    // deployment-wide secret and it resolves REMOTE — that origin, that secret,
    // and the local broker surface stays unmounted, which is the
    // `cores_oauth_broker_surface` field `cores-input.ts:111-113` has always
    // said those instances leave unset. Same code, two configurations.
    const coresBrokerResolved = coresOAuthConfigured
      ? resolveCoresBrokerBinding({
          env,
          ownBaseUrl: connectBaseUrl,
          colocatedSecret: () =>
            deriveColocatedBrokerSecret(ensureKey(owner_home, () => false).toString('hex')),
        })
      : null
    if (coresBrokerResolved !== null && !coresBrokerResolved.ok) {
      // Half a declaration is the worst state to guess about: silently arming as
      // its own broker against an origin the operator believes is central fails
      // on Google's error page minutes later, naming nothing here. Refusing is
      // the same trade the undeclared-origin guard above makes. Never log the
      // secret — `detail` names envs only.
      log.error('cores_oauth_broker_misconfigured', {
        detail:
          `${coresBrokerResolved.detail}. The Cores OAuth surface is NOT being served. ` +
          `Set BOTH ${CORES_BROKER_BASE_URL_ENV} and ${CORES_BROKER_SECRET_ENV} to use a ` +
          'central broker, or NEITHER to serve the broker from this instance.',
      })
    }
    const coresBroker =
      coresBrokerResolved !== null && coresBrokerResolved.ok ? coresBrokerResolved.binding : null
    const coresGoogleOAuth =
      coresBroker !== null
        ? {
            clientId: coresGoogleClientId,
            clientSecret: coresGoogleClientSecret,
            identityBaseUrl: coresBroker.origin,
            // NOT the broker origin, in either configuration. This becomes the
            // `dispatch_url` the broker relays the code BACK to
            // (`cores-oauth-surface.ts:381`), so it must stay the address of the
            // instance that holds the PKCE verifier and the client secret.
            ownerBaseUrl: connectBaseUrl,
            redirectUri: `${coresBroker.origin}${BROKER_CALLBACK_PATH}`,
            internalSharedSecret: coresBroker.shared_secret,
          }
        : undefined
    const coresOAuthBroker =
      coresBroker !== null && coresBroker.serve_locally
        ? createCoresOAuthBroker({ db, internalSharedSecret: coresBroker.shared_secret })
        : undefined
    // A Google grant that Google has expired now SAYS SO, in chat. Built ONCE
    // here and shared by both `OAuthTokenManager`s on the box, because the two
    // edges land on different managers: a grant dies on the Cores' runtime
    // manager (`mountOpenCores`, below) and comes back on the surface manager
    // `wireCoresSurfaces` builds (the OAuth ingest re-grants through it). One
    // instance is what lets the once-per-death latch and its reset arm agree.
    //
    // `deliver` is read LAZILY: the ONE F5 seam is constructed far below, so
    // this takes the same forward-reference holder the substrate notice sinks
    // take and derefs it at fire time, long after boot.
    const oauthGrantNotifier = createOAuthReconnectNotifier({
      deliver: () => noticeDeliverHolder.deliver,
      owner_topic_id: ownerNoticeTopic,
      readAccountEmail: async (label: string): Promise<string | null> =>
        (
          await readGrantMeta({
            secretsStore,
            owner_handle: asOwnerHandle(project_slug),
            label,
          })
        )?.email ?? null,
      // Absent the OAuth client there is no grant to expire, so the null branch
      // is unreachable in practice — it is the honest degrade (name the page
      // instead of linking to it) rather than a fabricated origin.
      owner_base_url: coresGoogleOAuth?.ownerBaseUrl ?? null,
    })
    // Codex subscription credential (trident cross-model review). Codex is a
    // GLOBAL, trident-wide credential (trident runs across ANY project), so the
    // PRIMARY connect surface is the account-wide General admin UI; the store
    // scope defaults to `global`. A per-project OVERRIDE (that project's Settings
    // tab) wins over the global default for that project (store resolver:
    // project → global → unset). The admin-panel Connect Codex surface + the
    // `codex_connect`/`codex_status` agent tools dispatch this ONE service:
    // validate a pasted ChatGPT-subscription auth.json (metered OPENAI_API_KEY
    // rejected), store it encrypted in the #149 credential store (service `codex`),
    // and materialize it to the CODEX_HOME `trident/codex-review.sh` AND
    // `trident/codex-build.sh` read — the GLOBAL dir (`resolveCodexHome`) for the
    // default, or a nested per-project dir (`codexProjectHome`) for an override.
    // The trident loop resolves PER RUN — the run's project override first, the
    // global default second (`buildRunCodexHomeResolver` → `resolveActiveCodexHome`
    // → the #149 store resolver) — NOT the global dir unconditionally, which is
    // what this comment used to claim and what the wiring below used to do.
    // `ensureMaterialized` self-heals the global file if a stored credential
    // exists but the on-disk auth.json is missing (fresh process / wiped tmp).
    // The owner may connect more than one ChatGPT seat. Each seat owns ONE
    // directory for its whole life (`.codex` for the first, `.codex/accounts/<slot>`
    // for the rest) and selection is a pointer at one of them, resolved per run —
    // never a copy of a bundle between dirs, because the codex CLI rotates the
    // refresh token on refresh and two live copies of one account revoke each
    // other. With a single seat this selects the same credential in the same place
    // it has always been, which is why there is no flag and nothing to migrate.
    const codexHome = resolveCodexHome({ owner_home })
    const codexCredentialService = new CodexCredentialService({
      store: projectCredentialStore,
      codexHome,
      rotation: new SqliteCodexRotationStore(db),
      log: (event, fields) => {
        log.info(event, fields)
      },
    })
    try {
      codexCredentialService.ensureMaterialized(asOwnerHandle(project_slug))
    } catch (err) {
      log.warn('codex_ensure_materialized_failed', { error: err instanceof Error ? err.message : String(err) })
    }
    // Recovery reads this credential service through the shared owner resolver.
    // Reconcile only after materialization; an earlier lookup is caught as an
    // unavailable credential and silently skips surviving project owners.
    // Owner attachment/recovery runs after graph readiness, when project-bound
    // tools and owner-question delivery are available.
    const coresSubstrate =
      llmPool !== null ? makeEphemeralSubstrate('cc-cores')(owner_home) : null
    // Plan task 8 — the agent-callable ritual registration service. Assigned LATE
    // inside `init_ritual_planner` (the one closure holding the graph's
    // ApprovalManager), so every reader — the reminders-Core `rituals_*` tools
    // (via mountOpenCores) and the live-agent approval capture — derefs this
    // mutable binding through a late-bound getter. `null` until the factory runs
    // (LLM-less box ⇒ never runs ⇒ tools throw unavailable / capture no-ops —
    // fail closed, no flags).
    let ritualRegistration: RitualRegistrationService | null = null
    // ISSUES #504 — the ritual fire PLANNER, late-bound for the same reason
    // `ritualRegistration` is: it needs the graph's ApprovalManager, which does not
    // exist when the reminder DISPATCHER is built below. The dispatcher is handed a
    // stable seam that DEREFS this binding per fire, so a ritual and a nudge share
    // one dispatcher rather than one dispatcher plus one executor. `null` until
    // `init_ritual_planner` runs (LLM-less box ⇒ never runs).
    //
    // ⚠️ WHAT THAT NULL MEANS WAS WRITTEN DOWN WRONG HERE. It said the fall-through
    // was "fail-closed: nothing reads a ritual's prompt" — true about the prompt, and
    // it made a null planner sound harmless. It was not: with no planner the
    // dispatcher classified EVERY row as a nudge, so a ritual row composed from its
    // stored `message`, which is the dispatch token `ritual:<id>`, and the owner's
    // lock screen read `ritual:kaizen`. The dispatcher now refuses a ritual row
    // outright when it cannot plan one (`reminders/dispatcher.ts`, keyed on
    // `reminder.ritual_id`) — THAT is what makes this null fail-closed, not the
    // absence of a prompt read.
    let ritualPlanner: RitualFirePlanner | null = null
    // ── THE canonical TaskStore — ONE instance for the whole box ────────────
    // Every task surface must be the SAME object, not merely the same table.
    // A `TaskStore` carries the mutation-subscriber list that `tasksModule.init`
    // (`gateway/composition/build-core-modules.ts`) attaches the reminder-link /
    // projection listeners to, so a write through a store that is not THIS one
    // reaches the db and fires nothing.
    //
    // Open used to build THREE: the composition fallback
    // (`build-core-modules.ts:916`, because `composition.tasks.store` was never
    // set), one for the app HTTP surface (`createAppTasksSurface`, below), and a
    // third inside the Tasks Core adapter (`buildSubstrateTaskStoreBackend`
    // constructs its own when `canonicalTaskStore` is absent —
    // `cores/free/tasks/src/backend.ts`). Constructed HERE, above
    // `mountOpenCores`, so all three consumers can bind to it.
    const canonicalTaskStore = new TaskStore(db)
    // `/task` chat commands. The Tasks Core's `{ store, pickNext }` is built
    // inside the `tasks_core` backend factory, which `installBundledCores`
    // awaits during the `cores` graph module's init — so this map is populated
    // before the socket can carry an inbound, and the router below can resolve
    // synchronously. Nothing constructed this registry before (the interface at
    // `gateway/boot-cores-factories-types.ts:31` had no implementation), so the
    // factory's write was skipped and `/task` had no deps to dispatch against.
    const tasksCoreRegistry = new InMemoryTasksCoreOwnerRegistry()
    const boardTerminatorHolder = late<TridentTerminator>('board_terminator')
    const codegenTerminatorHolder = late<TridentTerminator>('codegen_terminator')
    const coresWiring = await mountOpenCores({
      projectDb: db,
      tridentTerminator: {
        terminate: async (id, phase, opts) => {
          const pending = codegenTerminatorHolder.deref((terminator) =>
            terminator.terminate(id, phase, opts),
          )
          // Names THIS holder. It said 'board terminator' — the sibling's name —
          // which would have sent a reader to the wrong bind entirely.
          if (pending === undefined) throw new Error('codegen terminator is not bound')
          return pending
        },
      },
      canonicalTaskStore,
      tasksCoreRegistry,
      owner_home,
      project_slug,
      secretsStore,
      // The manager built inside is the one every Google-backed Core resolves
      // its token through, so this is where a dead grant is DETECTED.
      oauthGrantNotifier,
      projectCredentialStore,
      projectAccountSelectionStore,
      env,
      substrate: coresSubstrate,
      // Plan task 8 — late-bound getter so the reminders-Core `rituals_propose` /
      // `rituals_status` backend methods deref the service constructed later.
      ritualRegistration: () => ritualRegistration,
      // Settings Core (M1) — build the Open agent-profile backend at the
      // composition root and inject it (L3 DAG cut: the gateway core no longer
      // imports `open/`). When `update_agent_name` / `update_personality`
      // rewrites SOUL.md, `onProfileChange` drops the persona-loader cache entry
      // so the change is spliced into the system prompt on the very next turn
      // (the atomic write also bumps mtime as a backstop). Same loader instance
      // the live agent turns read through.
      agentSettingsProfile: buildOpenAgentProfileBackend({
        owner_home,
        env,
        onProfileChange: () => personaLoader.invalidate('SOUL.md'),
      }),
    })
    realmodeCleanups.push(() => {
      coresWiring.cleanup()
    })
    log.info('cores_composed', {
      oauth_configured: coresWiring.oauthConfigured,
      note: coresWiring.oauthConfigured ? 'live-cred-capable' : 'in-memory until Google OAuth connected',
    })

    // ── Document comments: THE store, and THE escalation pin ───────────────
    // Both are constructed HERE, above `buildPhaseSpecResolver`, because two
    // consumers built far apart in this file must hold the SAME instances:
    // the docs surface (~line 2680) serves the comment routes off the store and
    // writes the pin on escalate; the phase-spec resolver (immediately below)
    // reads both back. Constructing either at its point of use would give the
    // two halves separate objects over the same disk, which passes every "the
    // row is on disk" check and never lets an escalation reach a prompt.
    //
    // Before this, NEITHER existed in any composer: `new CommentStore(` had no
    // non-test call site in the repo, so `createAppDocsSurface` fell to
    // `opts.comments ?? null` and all six `/docs/comments*` routes answered 503
    // `comments_unavailable` — to a web Documents tab that has been calling
    // them since WAVE 3 (`landing/chat-react/docs-client.ts:281-354`).
    const commentStore = new CommentStore({ owner_home })
    // ISSUE #41 — the per-process "which project is the owner's chat pointed
    // at" pin. The escalate route sets it; the resolver's closure reads it.
    const phaseSpecResolver = await buildPhaseSpecResolver({
      substrate: llmCallSubstrate,
      env,
      owner_handle,
      log_slug: project_slug,
      // P7.2 S3 — the escalation pair. Splicing is enabled only when BOTH are
      // present (`build-phase-spec-resolver.ts:291`), so these two lines are
      // the whole difference between an escalated comment thread reaching a
      // prompt and being written to a sidecar nothing reads.
      //
      // SCOPE, STATED PLAINLY BECAUSE THE OLD COMMENTS OVERSTATED IT. Two
      // production comments claimed the chat composer "reads this on the very
      // next chat turn"; both were wrong, and wiring these two lines does not
      // make them right. This resolver belongs to the onboarding INTERVIEW
      // ENGINE, and the interview phase machine was retired from the
      // conversational path (see ~line 3540: onboarding is a MODE of the live
      // `/ws/app/chat` agent, "no `engine.advance`"). `engine.advance` has no
      // production caller left; the engine survives only as the import
      // subsystem owner, so the sole remaining emitters are the history-import
      // transitions in `onboarding/interview/engine-import-routing.ts`.
      //
      // So the escalate button records the event and pins the project
      // correctly, and the only prompt that can read it is one emitted mid
      // history-import. The steady-state turn
      // (`build-live-agent-turn.ts:composeFirstTurnPrompt`) never loads
      // escalations. That gap is REAL and is pinned as broken in
      // `open/__tests__/reachability-inventory.ts` rather than papered over —
      // closing it means giving the live-agent turn its own escalation
      // fragment, which is a product decision, not this wiring change.
      commentStore,
      escalation_project_id: (): string | null =>
        chatSessionProjects.getActive(OWNER_USER_ID),
      owner_data_dir: owner_home,
      personaLoader,
      // Belt to awaitReady's suspenders (2026-06-18 cold-start fix): give cold-window
      // conversational dispatches a cold-spawn-sized budget so they can't degrade to
      // static merely because the warm session is still spawning when the owner
      // answers the first question(s). Once warm, turns stay snappy at the 12s tier.
      first_call_timeout_ms: readFirstConversationalTimeoutMs(env),
    })

    // ── ONE warm LLM path for the onboarding suggesters / picker / router ──
    // The owner's live dogfood surfaced the root-cause bug class: the
    // personality/name character suggesters + the wow-moment picker + the
    // per-project opening composer were built (in the engine + realmode
    // helpers) but NEVER wired into the Open composer, so every dispatch fell
    // through to the deterministic fallback (the generic "sharp engineering
    // sidekick / chill thinking partner" flavors, the "Per-project background
    // analysis for <X>" overnight items, the same "want me to dig into…"
    // opener on every project). The server log said it plainly:
    //   [build-wow-dispatcher] WARNING: pickerLlm not configured …
    //
    // Architectural fix (owner-stated): there is ONE LLM path. Every
    // LLM-driven onboarding hook routes through the SAME warm `cc-llm`
    // interview session (`llmCallSubstrate`) that drives the phase-spec
    // rephrasing of the main onboarding chat — NOT a separate client slot
    // that can silently go unconfigured. `buildGatewayAnthropicMessagesClient`
    // wraps that one warm substrate into the `AnthropicMessagesClient` shape
    // the suggesters / router / opening composer consume; `buildAnthropicLlmCall`
    // wraps the SAME substrate into the `LlmCallFn` the wow picker consumes.
    // Because the session ACCUMULATES the onboarding so far, the suggesters
    // get the user's synthesized context for free → genuinely personalized
    // character picks instead of generic flavors. When LLM-less (no
    // credentials), every hook stays undefined and the engine walks its
    // deterministic fallbacks exactly as before.
    const onboardingAnthropicClient =
      llmCallSubstrate !== null
        ? buildGatewayAnthropicMessagesClient({ substrate: llmCallSubstrate })
        : null

    // PER-PROJECT ISOLATED COMPOSE client factory (#377/#378, Approach A —
    // Ryan-approved 2026-07-20). Returns an `AnthropicMessagesClient` bound to
    // ONE project's isolated `cc-compose-*` session (see wireSubstrates
    // `makeComposeSubstrate`): keyed by project_id, a DISTINCT pool key from the
    // live-chat `cc-agent-*` session, and TOOLLESS. The onboarding-DOC composer
    // (the docs the openings later READ) and the agentic-KICKOFF composer both
    // route through THIS — so each project's docs + opening are composed in that
    // project's OWN transcript, never the shared accumulating `cc-llm-*` session
    // that caused the cross-project bleed (#378). Null (LLM-less) → the composers
    // stay unset exactly as before.
    const composeClientForProject =
      onboardingAnthropicClient === null
        ? null
        : (project_id: string): AnthropicMessagesClient => {
            const substrate = makeComposeSubstrate(project_id)
            // makeComposeSubstrate returns non-null on the same condition
            // onboardingAnthropicClient is non-null (a conversational provider is
            // available); fall back to the shared client only in the impossible
            // race where it is null, so a compose is never wholly unavailable.
            return substrate !== null
              ? buildGatewayAnthropicMessagesClient({ substrate })
              : onboardingAnthropicClient
          }

    const personalityCharacterSuggester =
      onboardingAnthropicClient !== null
        ? buildPersonalityCharacterSuggester({ anthropicClient: onboardingAnthropicClient })
        : undefined
    // 2026-07-01 (DROP the agent-NAME step): Neutron Open onboarding never asks
    // the owner to name the orchestrator, so the agent-name suggester is no
    // longer wired here. The `agent-name-suggester.ts` MODULE stays in the tree
    // (Managed repurposes it as a personal-URL suggester); only Open's onboarding
    // wiring is removed.
    const personaSummarizer =
      onboardingAnthropicClient !== null
        ? buildPersonaSummarizer({ anthropicClient: onboardingAnthropicClient })
        : undefined
    // Per-project opening message (Item 11) — consumed by the default-built
    // onboarding handoff inside `buildLandingStack` to compose a custom,
    // synthesis-grounded opener per project instead of the generic template.
    const projectOpeningComposer =
      onboardingAnthropicClient !== null
        ? buildProjectOpeningMessageComposer({ anthropicClient: onboardingAnthropicClient })
        : undefined

    // WAVE 2 Track A — per-project persona resolver. Reads the canonical
    // `projects.persona` label (the same column the settings drawer + onboarding
    // write) for a project topic so each project topic's dedicated warm CC
    // session adopts ITS persona on top of the owner-wide SOUL/USER doctrine.
    // A closure over `db` (NOT a captured value), re-run per first-turn so a
    // persona edited mid-session lands on the next cold topic. Best-effort: a
    // transient SQLite error degrades to the owner-wide persona alone.
    const projectPersonaResolver = buildProjectPersonaResolver(db)

    // ── Single-owner session + first-prompt-on-connect ─────────────────────
    // The cookie secret is the single shared HMAC secret for both the session
    // cookie AND the local start-token. open/server.ts guarantees it is set (it
    // derives a persisted per-install RANDOM secret when the operator sets
    // none). S2 (c) — FAIL LOUD on a missing secret; NEVER fall back to a
    // guessable constant (the old `open-ephemeral-<slug>` string let anyone who
    // knew the slug forge the owner cookie). Reaching here without the secret is
    // a wiring bug we surface, not one we silently paper over with a weak key.
    const cookieSecret = env['NEUTRON_ONBOARDING_CHAT_COOKIE_SECRET']
    if (cookieSecret === undefined || cookieSecret.length === 0) {
      throw new Error(
        'NEUTRON_ONBOARDING_CHAT_COOKIE_SECRET is unset — refusing to sign owner ' +
          'sessions with a predictable fallback. Set it in .env, or boot via ' +
          'open/server.ts which derives a persisted per-install secret.',
      )
    }
    // S2 (c) — enforce the consumer's ≥16-char high-entropy floor
    // (cookie-user-claim.ts) on an OPERATOR-provided secret; FAIL LOUD on a weak
    // one rather than sign owner sessions with a guessable key. The server-
    // derived secret is 48 hex chars, so the normal path never trips this.
    if (cookieSecret.length < MIN_COOKIE_SECRET_LEN) {
      throw new Error(
        `NEUTRON_ONBOARDING_CHAT_COOKIE_SECRET is too short (${cookieSecret.length} < ` +
          `${MIN_COOKIE_SECRET_LEN} chars) — refusing to sign owner sessions with a weak ` +
          `secret. Use a high-entropy value (e.g. 32+ random hex chars).`,
      )
    }
    const startTokenAuth = buildLocalStartTokenAuth(cookieSecret)

    // S1 — the OWNER BEARER credential. This is the single token the served page
    // bootstrap injects (`window.__neutron_app_ws_token`, owner-gate), the WS
    // upgrade requires for browser-origin (and, on a wide bind, Origin-less)
    // connections, and the app-ws resolver + every /api/app/* surface accept as
    // the owner. It replaced S0's guessable `dev:owner` default; any web page the
    // owner visited could otherwise open `ws://…/ws/app/chat?token=dev:owner`.
    //
    // The Open entrypoint (`open/server.ts`) resolves a PER-INSTALL bearer
    // (operator `NEUTRON_OWNER_BEARER`, else a random bearer persisted 0600 under
    // NEUTRON_HOME) and threads it here via `NEUTRON_OWNER_BEARER` — stable
    // across restarts so a native Expo/CLI client keeps working after a redeploy,
    // and fail-closed on a wide bind (server.ts refuses to boot a public bind
    // whose bearer is only ephemeral). When the env is UNSET (composer built
    // directly in a test / non-server embed) we fall back to a fresh per-boot
    // random token — unguessable, just not persistent — so those paths still work.
    //
    // The bearer is threaded as an EXPLICIT option by server.ts (never via a
    // process.env write), falling back to `env['NEUTRON_OWNER_BEARER']` only for
    // a composer-direct embed / test. `isValidThreadedBearer` + `selectAppWsToken`
    // apply the SAME length floor `resolveOwnerBearer` enforces, so a
    // whitespace-only / too-short value (e.g. `NEUTRON_OWNER_BEARER=a`) is neither
    // treated as persistent nor used as the token — never a guessable credential.
    const threadedOwnerBearer = options.ownerBearer ?? env['NEUTRON_OWNER_BEARER']
    const hasPersistentOwnerBearer = isValidThreadedBearer(threadedOwnerBearer)
    // S1 (fail-closed, COMPOSITION boundary) — the "mandatory owner credential on
    // a public bind" contract is enforced HERE too, not only in server.ts, so it
    // holds for EVERY Open-composer entry point (server.ts, an embed, a future
    // caller). A WIDE (non-loopback) bind with no VALID PERSISTENT owner bearer
    // would otherwise fall to an ephemeral per-boot token — refuse instead
    // (`'ephemeral'`). On a loopback bind this is a no-op (a minted dev token is
    // fine). server.ts threads a persistent bearer (or refuses first) before
    // building the composer on a wide bind, so reaching here without one means a
    // misconfigured / direct-embed wide bind — fail closed. Reuses the SAME
    // isLoopbackBindHost classification as S2 via assertOwnerCredentialPolicy.
    if (!hasPersistentOwnerBearer) assertOwnerCredentialPolicy(bindHost, 'ephemeral')
    const appWsToken = selectAppWsToken(threadedOwnerBearer)

    // FIX 2 (P2 follow-up to #84) — ONE shared single-use store for start-token
    // JTIs. With the legacy `/ws/chat` onboarding socket deleted, the start
    // token is now consumed ONLY at the HTTP `/chat?start=` cookie-mint gate
    // (`openFetch` below); nothing claimed its JTI, so a leaked `?start=` URL
    // could re-mint the owner cookie repeatedly within its 15-min TTL. This
    // store is threaded into BOTH `buildLandingStack` (so any bridge-side claim
    // shares the same namespace) AND the HTTP gate, where the JTI is claimed
    // before the cookie is minted — making a given token single-use again.
    const consumedTokens = new InMemoryConsumedTokens()

    // The LocalPlatformAdapter is the single-owner platform seam. We attach
    // the local start-token verify/claim so the chat-bridge's startSession
    // path (engine.start → first onboarding prompt) accepts our minted token
    // and rejects everything else.
    const baseAdapter = buildLocalPlatformAdapter({
      selfOwner: instanceInfo,
      publicRoot: env['NEUTRON_REPO_ROOT'] ?? process.cwd(),
    })
    const platform: PlatformAdapter = {
      ...baseAdapter,
      verifyStartToken: startTokenAuth.verifyStartToken,
      claimStartTokenJti: startTokenAuth.claimStartTokenJti,
      capabilities: { ...baseAdapter.capabilities, start_token_verify: true },
    }

    // Cookie → owner identity. Returns null for any cookie not signed for
    // THIS instance's slug, so a stale / cross-instance cookie is ignored.
    const cookieToUserClaim = async (
      req: Request,
    ): Promise<{ project_slug: string; user_id: string } | null> => {
      const slug = readSessionCookie(req, cookieSecret, Date.now())
      if (slug === null || slug !== project_slug) return null
      return { project_slug, user_id: OWNER_USER_ID }
    }

    // M2 task 3 — the narrow Neutron `/status` command. Its snapshot reads stores
    // constructed LATER in this closure (projects reader / work-board / Trident run
    // store), so the reader is threaded through a `late<T>` two-phase holder (same
    // seam as `dispatchBoardHolder`) and BOUND once those stores exist. The filter
    // itself is built now so it can join the chain here — its `match()` only fires
    // at chat-turn time, long after the bind, so the deref is always populated.
    const statusSnapshotHolder =
      late<
        (input: { user_id: string; project_slug: string; project_id?: string }) => StatusSnapshot
      >('status_snapshot')
    const statusChatCommandFilter = buildStatusChatCommandFilter({
      snapshot: async (input) =>
        statusSnapshotHolder.deref((fn) => fn(input)) ?? {
          active_project: 'General',
          model: getBestModel(),
          pending_reminders: 0,
          active_work_items: 0,
          active_trident_runs: 0,
        },
    })

    // M2 task 4 — the narrow Neutron `/reset` command. Actuates
    // CONTEXT_RESET_COMMAND (`/clear`) against the owner's LIVE warm `cc-agent-*`
    // REPL for the turn's project scope under the `acquireTurn` mutex, clearing the
    // model's transcript while the process stays alive. All deps (`owner_handle`,
    // `OWNER_USER_ID`, the runtime primitive) exist at chain-build time, so no
    // `late<T>` holder is needed — unlike `/status`, whose snapshot reads stores
    // built later in this closure.
    // Layer B (SPEC WAVE 3.5) — the context-reset REHYDRATION bus. A reset (the
    // periodic policy OR a manual `/reset`) that clears a warm session's context
    // emits its project scope here; the live-agent runner subscribes and un-marks
    // every topic in that scope warm, so its next turn re-composes COLD (full
    // grounding re-assembled from external state). One bus, both actuators.
    const contextResetListeners = new Set<(scope: string) => void>()
    const emitContextResetScope = (scope: string): void => {
      for (const l of contextResetListeners) l(scope)
    }

    const resetChatCommandFilter = buildResetChatCommandFilter({
      reset: async (input) => {
        const scope = input.project_id ?? 'general'
        // Rehydrate PER SESSION, under EACH session's turn mutex, the instant its
        // `/clear` lands — NOT once on aggregate `outcome.ok`. A multi-session
        // reset that clears session A then hits `busy`/`reset_failed` on session B
        // would otherwise leave A's topics warm-marked against an emptied REPL
        // (aggregate-ok never fires). `emitContextResetScope` is idempotent-safe,
        // so N emits for N sessions is harmless (each downstream un-mark is
        // monotone). Same bus + seam the periodic policy uses.
        return resetPooledSessionContext({
          // MUST match the liveAgentSubstrate id in open/wiring/substrates.ts.
          substrate_instance_id: `cc-agent-${owner_handle}`,
          user_id: OWNER_USER_ID,
          // MUST mirror build-live-agent-turn.ts `turn.project_id ?? 'general'`.
          project_scope: scope,
          on_reset_under_mutex: () => emitContextResetScope(scope),
        })
      },
    })

    // `/code` — the Trident build entry. BUILT-BUT-NOT-WIRED FIX: the filter
    // (`buildTridentCodeChatCommandFilter`) and the whole durable Trident stack
    // behind it — run store, tick loop, delivery, terminal observers — were all
    // composed here, but the filter itself was never added to the chain below, so
    // every `/code …` the owner typed fell through to the LLM and got a chat
    // reply instead of starting a build. Same defect class as the proactive
    // modules above: a module that exists but is never composed is a gap, not a
    // feature.
    //
    // The context is resolved PER MESSAGE (the filter calls this at command time,
    // long after composition), which is what lets it reach the canonical
    // `workBoardStore` through the SAME late-bound holder the agent-dispatch
    // binder uses — the store is constructed later (it needs `appWsRegistry`).
    const tridentCodeBoardBinder = buildTridentCodeBoardBinder(
      () => dispatchBoardHolder.deref((s) => s),
    )
    // Stateless wrapper over the SAME `db` the tick loop reads (see `boardRunStore`
    // below — "a second instance elsewhere is harmless").
    const tridentCodeRunStore = new TridentRunStore(db)
    // ONE credential resolution, shared by the thing that PUBLISHES and the
    // thing that PROBES whether publishing is possible.
    //
    // This site was ALREADY credentialed before the publisher-probe fix, and
    // saying otherwise was the round-2 overclaim: what refused the owner's board
    // builds was not this wiring but the QUESTION the probe asked — an unscoped
    // `gh auth status`, which exits non-zero when any account on any host is
    // broken, including one the publisher never uses (measured: a valid token
    // printed `✓ Logged in … (GH_TOKEN)` and still exited 1 because of a stale
    // `default` account). The scoping fix lives in `trident/git-mode.ts`
    // (`PUBLISHER_AUTH_COMMAND`).
    //
    // What sharing the credential here DOES buy is that the probe and the
    // publisher can never disagree about whose token is in play, and it is
    // resolved per call, so a credential the owner connects from chat takes
    // effect on the next probe rather than the next boot.
    const tridentGithubEnv = async (): Promise<Record<string, string>> =>
      githubProcessEnv(await readGitHubToken(secretsStore, asOwnerHandle(owner_handle)))
    const tridentPublisherCredential: PublisherCredentialSource = {
      owner_handle,
      source: 'the instance secrets store',
      load: tridentGithubEnv,
    }
    const tridentHostRunner = makeLazyCredentialedHostRunner(tridentGithubEnv)
    const tridentLandedProbe = makeDispatchLandedProbe(tridentHostRunner)
    /**
     * ONE hold queue, handed to ALL THREE production entries into
     * `dispatchBoardBoundBuild` — the same discipline, and for the same reason,
     * as `tridentCodexBuildPreflight` below: a dispatch gate wired per-entry is
     * a gate on whichever entry was remembered.
     *
     * Both gates it feeds fail OPEN by construction (`deps.holds?`), so an
     * unwired entry does not refuse builds — it silently skips the blocker and
     * file-contention checks, which is precisely the failure that is invisible
     * in testing. Sharing one object also lets the wiring test assert the three
     * sites hold the SAME queue by identity rather than by shape.
     */
    const tridentDispatchHolds = new DispatchHoldStore(db)
    // ONE probe object, shared by `/code`, the HTTP ▶ route and the agent-native
    // board seam. Shared rather than re-derived so a wiring test can assert the
    // credential the board seam closes over by identity, not by `typeof`.
    const tridentMergeModeProbe = defaultGitModeProbe(tridentPublisherCredential)
    const resolveTridentMergeMode = (repoPath: string) =>
      detectMergeMode(repoPath, tridentMergeModeProbe)
    /**
     * EXECUTOR LIVENESS BEFORE THE LANE EXISTS — ONE closure, handed to ALL
     * THREE production entries into `dispatchBoardBoundBuild`.
     *
     * Defined here, above the first of them, precisely because wiring it
     * per-entry is how the previous round shipped a gate on the agent tools only
     * while the owner's PRIMARY dispatch paths — the app's ▶ button
     * (`boardStartBuild`, below) and `/code` (`resolve_context`, immediately
     * below) — kept spawning the doomed lane. Sharing one object also lets a
     * wiring test assert the three sites hold the SAME preflight by identity
     * rather than by shape.
     *
     * Refuses ONLY when the owner's BUILD phase actually dispatches to codex AND
     * every seat has been probed and positively refused by the ChatGPT backend.
     * A Claude build, or a codex build on a box that simply cannot reach
     * chatgpt.com, is unaffected — the fix must not be a bigger outage than the
     * defect. And the refusal RETRACTS itself: the next `ok` probe withdraws the
     * cooldown that drives it.
     */
    const tridentCodexBuildPreflight = (): Promise<
      { ok: true } | { ok: false; reason: string }
    > =>
      codexDispatchPreflight({
        phaseModels: () => {
          try {
            return readTridentPhaseModels(db, owner_handle)
          } catch {
            return {}
          }
        },
        refreshLiveness: () => codexCredentialService.refreshSeatLiveness(asOwnerHandle(owner_handle)),
        everySeatRevoked: () => codexCredentialService.everySeatRevoked(asOwnerHandle(owner_handle)),
        // The SAME sentence the settings pane greys the codex tiers with, from
        // the same function, so the two can never disagree about why a build
        // cannot run.
        reason: () => {
          const availability = codexExecutorAvailability({
            codexHome: codexCredentialService.resolveActiveCodexHome(asOwnerHandle(owner_handle)),
            env,
            seatsRevoked: true,
          })
          return availability.usable
            ? 'the connected Codex seat was revoked — reconnect it'
            : `Refusing to start this build: the Build phase runs on Codex and ${availability.reason}. No run was created.`
        },
      })
    const tridentCodeChatCommandFilter = buildTridentCodeChatCommandFilter({
      resolve_context: (input) => {
        // This legacy command requires the Claude credential pool. Returning
        // null keeps its explicit unavailable reply; native project builds use
        // the project-aware board admission and launcher.
        if (llmPool === null) return null
        return {
          store: tridentCodeRunStore,
          work_board: tridentCodeBoardBinder,
          // Board scope for the project this message came from — the SAME
          // `workBoardScopeKey(owner_slug, project_id)` mapping the board surface
          // and the project rail use, so `/code` binds to the Plan item the owner
          // is actually looking at (General → the owner slug).
          project_slug: workBoardScopeKey(project_slug, input.project_id),
          // The owner HOME BASE, not a git repo: the dispatch chokepoint resolves
          // `<home>/Projects/<project_slug>/code` under it (git-init-ing on first
          // use), so a project with no repo yet still builds.
          repo_path: owner_home,
          resolveMergeMode: resolveTridentMergeMode,
          landedProbe: tridentLandedProbe,
          // THE SAME CREDENTIALED RUNNER, forwarded to the dispatch chokepoint.
          // Without it the built-never-reviewed seed's `git ls-remote origin`
          // probe runs on a bare process env, exits non-zero against a private
          // origin and answers `''` — no seed, and a commit that was already
          // built is rebuilt from scratch (Argus r16).
          hostRunner: tridentHostRunner,
          preflight: tridentCodexBuildPreflight,
          holds: tridentDispatchHolds,
          // #1237 — the build admits a durable project lease for its board scope.
          project_admission: dispatchAdmissionForKey(workBoardScopeKey(project_slug, input.project_id), 'work-board'),
        }
      },
      // Runs started here originate on the app socket, so the terminal result is
      // delivered back to THIS surface rather than defaulting to Telegram (#317).
      channel_kind: 'app_socket',
    })

    // Chat-command filter (Free Cores `/cal`/`/email`/`/note`/`/remind`/
    // `/research` + skill-forge `/skills` + `/status` + `/code`), chained. Defined
    // ONCE here so BOTH the web onboarding chat AND the app-ws chat
    // (`/ws/app/chat`) route slash commands through the IDENTICAL handlers (Codex
    // r1 [P2] — without this the React app-ws path lost slash commands, sending
    // `/note` etc. to the LLM).
    const chatCommandFilter = buildChainedChatCommandFilter([
      coresWiring.chatCommandFilter,
      buildSkillForgeChatCommandFilter(skillForgeBackend),
      statusChatCommandFilter,
      resetChatCommandFilter,
      tridentCodeChatCommandFilter,
    ])

    // ── The landing stack (onboarding engine + chat UI + WS) ───────────────
    // Onboarding consolidation (2026-06-26) — late-bound app-socket routers.
    // The engine's button-prompt + import-progress senders are fixed at
    // construction (inside buildLandingStack), but the app-ws registry/adapter
    // are built AFTER. These mutable holders let the SAME engine route
    // onboarding emits over the unified `/ws/app/chat` socket: the routed sender
    // reads `.send` at call time; we fill it once the registry exists (below).
    // This is what makes onboarding a MODE of the single chat — one socket, no
    // second engine, no flag.
    const appWsButtonPromptRouter: AppSocketButtonPromptRouter = {}
    const appWsImportProgressRouter: AppSocketImportProgressRouter = {}
    // AUTH-CORRECTION (2026-06-28) — Claude-Max OAuth install-token handoff.
    // The DEFAULT first-screen auth path: when the box has no token AND no
    // Keychain login (so `resolveOpenLlmPool` returns null and `chatAuthGate`
    // gates `/chat`), the gate page drives this handler — a copy-paste one-liner
    // that captures the owner's `sk-ant-oat…` token and POSTs it back here.
    // `/complete` persists it to `.env` then exits so the supervisor respawns
    // with a LIVE substrate (the composer resolves creds once at boot). The
    // Keychain fast-path (#101) stays ABOVE this — when present, the gate never
    // renders and this handler is never reached.
    const installTokenHandler = options.installTokenHandler ?? buildOpenInstallTokenHandler({
      persistToken: (token) => persistOauthTokenToEnv(token),
      requestRestart: () => requestSupervisorRestart(),
    }).handle
    // ── The landing stack (C3b: carved to open/wiring/landing.ts) ──────────
    // The `buildLandingStack({...})` call — the onboarding InterviewEngine + chat
    // UI + WS surface — moves into `wireLandingStack(ctx, deps)`. Fields already
    // on the narrow wiring context (`db` / `project_slug` / `owner_home` /
    // `owner_handle` / `env`) come from `wiringCtx`; the ~20 composed locals
    // (the late-bound routers, install-token handler, onboarding LLM hooks, the
    // synthesis import substrate, the shared GBrain sync hook) thread through the
    // typed `deps` bag. `importUseSynthesis: true` and the per-request
    // `chatAuthGate` (via live `env` and native project inventory) lives
    // inside the wiring module. The returned `landing` is consumed
    // downstream via `landing.*` exactly as today.
    const { landing } = wireLandingStack(wiringCtx, {
      installTokenHandler,
      appWsButtonPromptRouter,
      appWsImportProgressRouter,
      static_dir,
      platform,
      cookieToUserClaim,
      resolveOpenLlmPool,
      resolveOpenOpenAiPool,
      phaseSpecResolver,
      personalityCharacterSuggester,
      personaSummarizer,
      projectOpeningComposer,
      importSubstrate,
      gbrainSyncHook,
    })

    // ── Import-upload surface (P2 v2 § 6.1 S4 + Upload Resume Phase 2) ──────
    // Mirror the production composer's upload wiring against the Open
    // single-owner InterviewEngine. `buildLandingStack` returns the engine it
    // drives (`landing.engine`); the import handlers bridge
    // `engine.notifyImportUpload(...)` so a Claude/ChatGPT export upload
    // advances the owner OUT of `import_upload_pending` without a follow-up
    // tap — identical to the per-instance managed path. BEFORE this wiring the
    // Open composer never set these handlers, so the import-upload surface was
    // unmounted and `POST /api/upload/<source>/start` 404'd → import was
    // impossible during a self-hosted onboarding.
    // (`realmodeCleanups` is declared earlier — the scribe GBrain child
    // registers its close hook there before `buildLandingStack` runs.)
    // Path 1 — the upload handler still drives the engine's import pipeline
    // (synthesis + cron write the project DOCUMENTS), but Path 1 has no accept
    // BUTTON: when the import lands at `import_analysis_presented` an
    // import-completion watcher transitions the row back to the conversational
    // marker so the live session continues + the post-turn extractor can finish
    // onboarding (which materializes the imported projects). The watcher is
    // late-bound (it needs onboarding state wired further below) via this holder.
    // The Path-1 late-bound `importWatchHolder` stays COMPOSER-OWNED: its
    // `.watch` setter lives deep below (post-onboarding wiring), far from this
    // carve, so the composer creates the holder here and threads it into
    // `wireUploads` as the READER — both close over the SAME reference. (NOT a
    // `late<T>` seam — that is C3d's job.)
    const importWatchHolder: { watch?: (user_id: string) => void } = {}
    // Single-owner POSIX identity — the process uid/gid the owner runs as.
    const uploadUid = process.getuid?.() ?? 0
    const uploadGid = process.getgid?.() ?? 0
    const {
      import_upload_handler,
      chunked_upload_handler,
      import_resume_handler,
      cleanups: uploadCleanups,
    } = await wireUploads(wiringCtx, {
      landing,
      uploadUid,
      uploadGid,
      importWatchHolder,
      loopRegistry,
      // S1/S2 — the `/api/upload/*` routes are non-gated at the HTTP layer, so
      // the wide-bind owner-bearer gate is enforced at the handler `auth` seam.
      // Reuses the SAME `bindIsLoopback` classification + `appWsToken` owner
      // bearer the app-ws surface's `appOwnerAuth` gate uses.
      bindIsLoopback,
      ownerBearer: appWsToken,
    })
    // The sweeper `stop()` hook collected into `wireUploads`'s `cleanups` is
    // re-registered HERE, at the carve site, so it lands at the SAME point in the
    // cleanup sequence (the sweeper `start()`→`push(stop)` previously ran inline).
    for (const cleanup of uploadCleanups) realmodeCleanups.push(cleanup)

    // ── Single-owner owner gate (C3c: carved to open/wiring/owner-gate.ts) ──
    // The cookie-mint / one-shot start-token / auth funnel that wraps the
    // landing `fetch` — `coldStartRedirect`, `hasResumableState`, the React-shell
    // bootstrap HTML injection, and the `openFetch` gate itself — moves into
    // `buildOpenOwnerGate(ctx, deps)`. It reads the composer-owned rail-row
    // reader `readProjectRows` (defined below, ALSO consumed by the live
    // `projects_changed` emit + topic rail) as a threaded dep, so the
    // `buildOpenOwnerGate` call is issued AFTER `readProjectRows` is in scope.
    // The returned `openFetch` is consumed downstream (`landing_server.fetch`)
    // verbatim.

    // P1b — React shell project bootstrap. `chat-react/config.ts` reads the
    // owner's project list + active project from `window.__neutron_projects` /
    // `window.__neutron_active_project_id`; nothing set them, so the React
    // ProjectShell had `projectId === null` forever and never fetched
    // `/api/app/projects/<id>/tabs` — the Documents/Tasks tabs stayed hidden even
    // with their backends mounted (Codex r1). Inject the canonical project list
    // (from the `projects` table — the source of truth onboarding writes) into
    // the served `/chat` HTML so the shell opens on a real project with its tabs.
    // The canonical project list (id + label) from the `projects` table — the
    // source of truth onboarding writes. Shared by the page-load bootstrap
    // injection AND the live `projects_changed` app-ws emit (FIX 1) so both
    // share project metadata and ordering. Best-effort: a transient read failure
    // degrades to an empty list rather than sinking the request.
    // Bootstrap has no resolved installation identity and omits unread.
    // Live frames join these rows with the device-aware project store below.
    // M1 UX REDESIGN — the set of projects with a LIVE chat turn in progress.
    // Maintained at the `agent_typing` start/end seam (the same boundary that
    // drives the typing dots), so the rail's `working` state reflects an
    // in-flight chat turn without a second bookkeeping path. General turns (no
    // project_id) are keyed under the General sentinel so its row can also read
    // `working`. Best-effort in-memory — a lost `end` self-heals on the next turn.
    const activeChatProjects = new Set<string>()
    const GENERAL_RAIL_KEY = '__general__'
    const railChatKey = (project_id?: string): string =>
      project_id !== undefined && project_id.length > 0 ? project_id : GENERAL_RAIL_KEY
    // Same late-binding shape as buildClarifyPoster: these rail/WS closures are
    // defined before ActivityInspector, but dereference the holder at fire time.
    const inlineEvidenceReader: InlineEvidenceReader = {}
    // ONE deriver for every read boundary (rail extras, the WS frame, the HTTP
    // surface, the per-turn fragment, the agent's `work_board_list`). The scope
    // key and the clock are decided HERE, once, so no call site can pass the
    // wrong scope or a stale `now` — see makeInlineActivityDeriver's header.
    const deriveInlineActivity = makeInlineActivityDeriver({
      reader: inlineEvidenceReader,
      scopeKey: inspectorScopeKey,
      // The SAME "is the bound run still live" predicate the store's `isRunLive`
      // safety invariant uses (~:3790), so a card bound to a run means one thing
      // everywhere: a LIVE run owns the card's activity (fork lane), a TERMINAL
      // one does not — and the card someone is now fixing inline reads active
      // instead of staying dark. `boardRunStore` is declared later in this scope;
      // the closure only derefs it at read time, long after composition.
      isRunLive: (run_id: string): boolean => {
        const run = boardRunStore.get(run_id)
        return run !== null && run !== undefined && !isTerminalPhase(run.phase)
      },
    })
    // M1 UX REDESIGN — the rail-redesign per-project derived fields
    // (`activity` / `preview` / `preview_from` / `live_runs`). Pure derivation in
    // `open/project-rail.ts`; here we only COLLECT the signals from the project's
    // Work-Board items + their bound runs + its live chat turn + its last chat
    // message. Best-effort: any read failure degrades that project to idle / no
    // preview rather than sinking the whole rail refresh.
    const readProjectRailExtras = (
      project_id: string,
    ): {
      activity: ProjectActivity
      preview: string | null
      preview_from: PreviewFrom
      live_runs: number
    } => {
      let liveRunCount = 0
      let hasStalledLiveRun = false
      let hasInlineActive = false
      let hasFailedNotDone = false
      try {
        const scopeKey = workBoardScopeKey(project_slug, project_id)
        const nowMs = Date.now()
        const items = deriveInlineActivity(workBoardStore.list(scopeKey), project_id)
        // Item-level signals (pure, unit-tested via scanItemsForRailSignals):
        // catches runless-but-failed items (cleared link / research/dispatch)
        // AND still-bound terminal-failed runs. See open/project-rail.ts.
        ;({ hasFailedNotDone, hasInlineActive } = scanItemsForRailSignals(
          items,
          (runId) => {
            const run = boardRunStore.get(runId)
            return run !== null && run.phase === 'failed'
          },
        ))
        // Run-level signals: liveRunCount + hasStalledLiveRun require the full
        // run row; computed here where the DB is available.
        for (const item of items) {
          const runId = item.linked_run_id
          if (runId === null || runId.length === 0) continue
          const run = boardRunStore.get(runId)
          if (run === null) continue
          if (isTerminalPhase(run.phase)) continue
          // Live (non-terminal) bound run.
          liveRunCount++
          if (deriveRunProgress(run, nowMs).stalled) hasStalledLiveRun = true
        }
        // Secondary failure net: covers deleted items, re-bound retries, or a
        // run-row read miss. If this scope's MOST RECENT run is `failed` (not
        // superseded by a fresh live/done run) AND the project still has an
        // actionable (not-done) item, keep surfacing `attention`.
        if (!hasFailedNotDone) {
          const latest = boardRunStore.latestByProjectScope(scopeKey)
          if (latest !== null && latest.phase === 'failed') {
            // An ACTIONABLE item: neither done nor SHELVED. A shelved card
            // (`status='archived'`, migration 0130) is parked off the active
            // lane, so it must not keep the rail in `attention` forever.
            const hasOpenItem = workBoardStore
              .list(scopeKey)
              .some((it) => it.status !== 'done' && it.status !== 'archived')
            if (hasOpenItem) hasFailedNotDone = true
          }
        }
      } catch {
        // Board/run read failure → treat as no board signal (idle unless chat).
      }
      const activity = deriveProjectActivity({
        chatTurnInProgress: turnIsActive(activeChatProjects, railChatKey(project_id)),
        liveRunCount,
        hasInlineActive,
        hasFailedNotDone,
        hasStalledLiveRun,
      })
      // Preview = the project's last chat message, markdown-stripped + truncated.
      let preview: string | null = null
      let preview_from: PreviewFrom = null
      try {
        const topic = appWsProjectTopicId(OWNER_USER_ID, project_id)
        const last = db
          .prepare<{ role: 'user' | 'agent'; body: string }, [string]>(
            `SELECT role, body FROM app_chat_messages
              WHERE topic_id = ? ORDER BY seq DESC LIMIT 1`,
          )
          .get(topic)
        if (last !== null) {
          preview = truncatePreview(last.body)
          if (preview !== null) preview_from = last.role
        }
      } catch {
        // No chat tables / read error → no preview line.
      }
      return { activity, preview, preview_from, live_runs: liveRunCount }
    }
    // The rail row shape shared by the page bootstrap injection AND the live
    // `projects_changed` app-ws emit — id + label + the rail-redesign fields
    // (emoji / unread / activity / preview / live_runs). Ordered
    // most-recent-activity-first so an active project floats to the top; a legacy
    // row with a NULL activity key falls back to updated_at (COALESCE).
    const readProjectRows = (): {
      id: string
      label: string
      emoji: string
      unread?: number
      last_activity_at: string
      activity: ProjectActivity
      preview: string | null
      preview_from: PreviewFrom
      live_runs: number
    }[] => {
      try {
        return db
          .prepare<
            { id: string; name: string; emoji: string | null; last_activity_at: string | null; updated_at: string },
            []
          >(
            `SELECT id, name, emoji, last_activity_at, updated_at
               FROM projects
              WHERE deleted_at IS NULL
              ORDER BY COALESCE(last_activity_at, updated_at) DESC, id ASC`,
          )
          .all()
          .map((r) => ({
            id: r.id,
            label: r.name,
            emoji: resolveProjectEmoji(r.emoji, r.name),
            last_activity_at: r.last_activity_at ?? r.updated_at,
            ...readProjectRailExtras(r.id),
          }))
      } catch {
        return []
      }
    }
    /**
     * JUST the live project ids — the question "does this id name a project?".
     *
     * NOT `readProjectRows().map(r => r.id)` (Argus round 1, confirmed x2, on two
     * counts). First, that drags the WHOLE rail computation per call —
     * `readProjectRailExtras` (a `boardRunStore.get` per
     * linked work-board item, a latest-message preview query, a live-run count) —
     * O(projects x board items) of DB work to answer a membership test that is one
     * indexed SELECT. Second, and worse, `readProjectRows` catches and returns `[]`:
     * a transient DB failure would make EVERY project unknown and reroute EVERY
     * project reminder to General, silently — the precise failure mode this card
     * exists to eliminate, reintroduced fail-open.
     *
     * So this one DOES NOT CATCH. The reminder-topic resolver owns the failure and
     * reports it as `project_list_unavailable` instead of pretending the box has no
     * projects.
     */
    const listProjectIds = (): string[] =>
      db
        .prepare<{ id: string }, []>(
          `SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY id ASC`,
        )
        .all()
        .map((r) => r.id)
    // ── The owner gate (C3c: carved to open/wiring/owner-gate.ts) ──────────
    // `coldStartRedirect` / `hasResumableState` / the React-shell bootstrap HTML
    // injection (`projectsBootstrapScript` / `onboardingBootstrapScript` /
    // `claimBootstrapScript` / `withReactBootstrap`) / `claimStartToken` / the
    // `openFetch` gate all move into `buildOpenOwnerGate(ctx, deps)`. The
    // security semantics (single-use `?start=` JTI claimed BEFORE the cookie is
    // minted, cookie-mint-only-on-first-claim, fail-toward-cold-start on a
    // stale-cookie/wiped-DB read, the exact `/chat-react.js` tag replace) are
    // preserved verbatim inside the wiring module, and the TWO byte-identical
    // claim-then-mint blocks are converged onto one shared helper there. The
    // composer-owned `readProjectRows` (also driving the live `projects_changed`
    // emit + topic rail) is threaded in as the bootstrap-injection reader.
    // C5b — take the unified `HttpGate` view of the owner gate (`gate`) instead
    // of wiring `openFetch` as `landing_server.fetch`. Open now flows through
    // the SAME `composition.auth_gate` seam as Managed: the gate is supplied as
    // `auth_gate` below and `landing_server.fetch` points at the RAW landing
    // surface. Behavior is unchanged — the gate routes `/chat` + SPA deep links
    // to the (verbatim) `openFetch` and everything else to the ladder.
    const { gate: openOwnerGate } = buildOpenOwnerGate(wiringCtx, {
      cookieSecret,
      startTokenAuth,
      consumedTokens,
      landing,
      readProjectRows,
      appWsToken,
    })

    // ── Sidebar topic-rail surface (`GET /api/v1/chat/topics`) ─────────────
    // THE BUG (Ryan, dogfooding): the Open composer never mounted a topics
    // surface, so the chat client's sidebar fetch 404'd → empty sidebar even
    // though onboarding had created N projects in the `projects` table. The
    // Managed surface lists topics from `button_prompts` (chat history) only,
    // which brand-new project topics don't have yet. The Open-native surface
    // lists projects DIRECTLY from the canonical `projects` table (the source
    // of truth onboarding writes) and merges in chat metadata where present.
    const chat_topics_surface = createOpenChatTopicsSurface({
      db,
      buttonStore: landing.buttonStore,
      resolveUserClaim: cookieToUserClaim,
      project_slug,
    })

    // ── Chat-history hydration surface (`GET /api/v1/chat/history`) ─────────
    // THE BUG (Ryan, dogfooding 2026-06-20): the Open composer mounted the
    // topic-rail surface but NEVER mounted the history surface, so the chat
    // client's `hydrateInitialHistory` fetch 404'd → `history-hydrate-failed
    // status=404 — falling back to live-WS-only`. Result: General reloaded
    // EMPTY and a project switch showed only the single live WS re-emit, even
    // though `button_prompts` held the full conversation. The handler + tests
    // existed; only the Open-composer wiring was missing (the carve dropped
    // it). Mirror the topics surface: same per-instance buttonStore + the
    // same `cookieToUserClaim` the WS upgrade uses + this instance's
    // project_slug (defense-in-depth instance binding).
    const chat_history_surface = createChatHistorySurface({
      store: landing.buttonStore,
      resolveUserClaim: cookieToUserClaim,
      project_slug,
    })

    // ── Reminders fire-time dispatcher ─────────────────────────────────────
    // THE BUG (audit P0-2, daily-driver gap): `reminders/tick.ts` fired due
    // rows on schedule but the Open composer passed a NO-OP dispatcher
    // (`{ dispatch: async () => undefined }`), so a scheduled reminder
    // advanced its row and posted NOTHING — reminders could not actually
    // fire in Open. Wire the real dispatcher (ported from the legacy harness's
    // `reminder-agent-base.md` + `reminder-patterns.md`):
    //   • compose — at fire time the warm BACKGROUND conversational substrate
    //     (`reminderComposeSubstrate` / `cc-nudge-*` — same grants as the live
    //     chat, its own session; NEVER a direct api.anthropic.com call) composes a context-aware
    //     nudge from the stored `message` shape (literal / smart-wrap /
    //     pattern). When LLM-less, every reminder degrades to its literal
    //     body so a fired reminder ALWAYS delivers something real.
    //   • context — the project's STATUS.md under `<owner_home>/Projects/`.
    //   • post — the composed body lands in the originating chat topic via
    //     the SAME `ButtonStore` + `WebChatSenderRegistry` the live-agent
    //     reply path uses (durable history row + best-effort live push).
    // The engine stores a reminder's destination as the raw `project_id` (or
    // null for instance-level reminders). Open's web chat routes on synthetic
    // `web:<user_id>` (General) / `web:<user_id>:<project_id>` (project) keys —
    // the SAME keys `chat-topics-surface` lists and the WS registry binds
    // per-socket senders on. Bridge the two so a fired reminder lands on a
    // topic a client actually subscribes to (else it writes history + live-
    // pushes to a key nobody reads). Also forward an already-web-shaped topic
    // and unwrap the Expo app's `app-project:<id>` form.
    // ── Live-delivery: fired reminders + briefs go to the app-ws client ────────
    // THE BUG (M1 E2E 2026-06-28, verified on an isolated instance): fired
    // reminders (and the proactive morning brief) are timer-driven AGENT
    // MESSAGES, but they were delivered over the LEGACY `web:` chat registry
    // (`landing.registry`) on the `web:<user>` topic. The ONLY client — the
    // React/Expo app — connects to `/ws/app/chat` and binds its live sender in
    // `appWsRegistry` under `app:<user>` (`app-ws-surface.ts` `appWsTopicId`).
    // So a fired reminder hit the durable history but was NEVER pushed to the
    // connected client (`registry.send('web:<user>', …)` matches no sender),
    // while a steady-state live-agent reply — delivered via `buildAppWsSendReply`
    // → `appWsRegistry` on `app:<user>` — paints instantly. Net: you set a
    // reminder, it fires, and nothing appears in your chat until you reload.
    // (Proven: a steady-state reply reached the socket live; a fired reminder
    // did not; the reminder durable row landed under `web:<owner>` while the
    // reply's landed under `app:<owner>`.) This is the "app: vs web: live-push
    // parity" follow-up the earlier wiring flagged as deferred.
    //
    // THE FIX (F5, the ONE delivery seam): reminders + briefs + notice bubbles
    // all post through `deliver(topic, envelope)` (`gateway/http/deliver.ts`),
    // which owns durable-row-first + best-effort push routed by topic grammar so
    // a producer can no longer name — or mis-pick — a registry. Its `app` push is
    // the exact steady-state reply path (`buildAppWsSendReply` → the router-
    // registered `AppWsAdapter.send` → `appWsRegistry`): an out-of-turn post lands
    // under the SAME `app:<user>` topic agent replies use, carrying its durable
    // `prompt_id` into the live frame so a later hydration de-dupes cleanly. Its
    // `web` push is `landing.registry` (single sender, effectively dead in Open —
    // present for the Managed/web deploy). Both closures forward-reference
    // `buildAppWsSendReply` / `landing.registry`, touched only at FIRE time (tick
    // loop / brief cron / notice edge), long after boot wires the adapter — never
    // during composition. NO feature flag.
    // NATIVE PUSH — the transport. `/api/app/devices/{register,unregister}`
    // (mounted further down over this SAME store) records the owner's device
    // tokens; this is the half that sends to them.
    //
    // ALWAYS ON, and safe to be: every send reads the token table first and
    // returns before any fetch when the list is empty, so the zero-device state a
    // fresh install starts in makes no network call at all.
    //
    // `EXPO_ACCESS_TOKEN` is optional — Expo accepts anonymous sends and merely
    // rate-limits them (`gateway/push/expo-push-client.ts:102-105`).
    const devicePushTokens = new DevicePushTokenStore(db)
    const pushTransport = createPushDispatcher({
      store: devicePushTokens,
      client: createExpoPushClient(
        env['EXPO_ACCESS_TOKEN'] !== undefined && env['EXPO_ACCESS_TOKEN'].length > 0
          ? { access_token: env['EXPO_ACCESS_TOKEN'] }
          : {},
      ),
    })
    // THE NOTIFICATION FOR A CHAT MESSAGE, composed from the chat message, and
    // handed to `deliver` below so every out-of-turn post THAT GOES THROUGH
    // `deliver` carries it — the fired reminder, the ritual, the morning brief, the
    // idle nudge, the overnight report. Built here (above `deliver`) rather than
    // beside the reminder dispatcher because it is no longer a reminder's concern.
    //
    // WHAT IS NOT COVERED, NAMED RATHER THAN LEFT TO BE DISCOVERED. `deliver` is not
    // the only path a durable agent message reaches the app-ws topic by, so "every
    // out-of-turn post" is a claim about this seam and not about the surface:
    //
    //   * a TRIDENT TERMINAL posts through the ChannelRouter
    //     (`buildTridentDelivery({ sink: channelRouter })` below → `trident/delivery.ts`
    //     `opts.sink.send`), so a build that finishes while the owner is elsewhere lands
    //     in his chat with no buzz. This is genuinely out-of-turn and genuinely
    //     uncovered — it is PRE-EXISTING, not a regression here (before this change the
    //     push was composed in the reminder tick, so nothing but a fired reminder ever
    //     notified at all), and routing it through `deliver` is a change to the Trident
    //     delivery seam rather than a line here.
    //   * a STEADY-STATE live-agent reply goes through `buildAppWsSendReply`, and
    //     it NOW NOTIFIES TOO — see the push block in that function. This line
    //     used to read "which is deliberate: the owner sent the message that
    //     caused it, so it is in-turn", and that was true until 2026-08-15, when
    //     the owner overruled it: "Everything should be a chat message, and I get
    //     notified for any and all chat messages if I'm not actively in the app."
    //     Kept as a correction rather than deleted, because the ORIGINAL reasoning
    //     was sound and its replacement depends on a condition that did not exist
    //     when it was written: "in-turn" was standing in for "he is looking at
    //     this", and the device now answers that question directly
    //     (`app/lib/push-foreground-policy.ts`). Remove that device policy and
    //     this exclusion becomes right again.
    //
    // Written down because the previous wording here said "EVERY out-of-turn post",
    // which is the confidently-specific kind of comment that gets believed instead of
    // checked — and a reader would have concluded a completed build notifies.
    //
    // 2026-08-09, owner-reported: his phone said `ritual:kaizen`. The push was
    // composed in the reminder TICK from the reminder ROW, and a ritual row's
    // `message` IS that dispatch token — so the notification could never contain
    // the text that got posted, and the payload carried the owner slug where the
    // tap needed a project id. Both halves of his complaint were that one mistake.
    //
    // `project_slug` is the key `/api/app/devices/register` writes its rows under
    // (`gateway/http/app-devices-surface.ts:206` — the resolved owner bearer's
    // slug). Reading and writing under one key is what makes "a registered device
    // is a notified device" true rather than aspirational.
    //
    // 2026-08-15, owner-reported: *"can you also check if I'm actively using the
    // web app, and if so dont send push notifications to my phone."* That is the
    // `suppressPushWhileWebForeground` wrapper below, and the reason it goes HERE
    // — on the single construction, rather than at either call site — is that
    // this ONE sink feeds BOTH pushing paths: `createDeliver({ notify: … })` a
    // few lines down (out-of-turn posts) and the `ownsNotify` branch of
    // `buildAppWsSendReply` (ordinary in-turn replies, #300). Two copies of the
    // presence question would be two chances for them to answer it differently.
    const webPresence = createWebPresenceTracker()
    const chatMessagePush = suppressPushWhileWebForeground({
      sink: buildChatMessagePushSink({
        fanOut: pushTransport,
        project_slug,
      }),
      // The owner and the message's project: a guest, or an owner tab looking at
      // another project, cannot silence this notification.
      isWebForeground: (project_id) => webPresence.isForeground(OWNER_USER_ID, project_id),
    })
    /**
     * `app:<owner>:<project>` → `<project>`; anything else (General, a foreign
     * topic) → undefined.
     *
     * WHY THE DELIVER SEAM NEEDS THIS (Argus round 1). Routing the fire to the
     * project topic is only half of "the owner sees it". `buildAppWsSendReplyResult`
     * takes the project id as a SEPARATE argument and uses it to stamp
     * `projects.last_activity_at` and re-fan `projects_changed` — the rail pop and
     * the unread badge. Called with the topic alone, a fired project reminder wrote
     * a durable row into the project topic and changed NOTHING in the rail: invisible
     * unless the owner already happened to be sitting inside that project. Deriving
     * the id back off the topic here makes an out-of-turn post behave exactly like a
     * steady-state agent reply on the same topic, which is the one path already
     * proven to light the rail. (A transient system notice is still exempt — that
     * check lives inside `buildAppWsSendReplyResult`.)
     */
    const appWsProjectIdOfTopic = (topic_id: string): string | undefined => {
      const prefix = `${appWsTopicId(OWNER_USER_ID)}:`
      if (!topic_id.startsWith(prefix)) return undefined
      const project_id = topic_id.slice(prefix.length)
      return project_id.length > 0 ? project_id : undefined
    }
    const deliver: Deliver = createDeliver({
      buttonStore: landing.buttonStore,
      // Every durably-posted out-of-turn message notifies the owner's devices;
      // a transient `durability: 'none'` pill does not (no row, nothing to tap).
      notify: chatMessagePush,
      push: {
        // `buildAppWsSendReply` now AWAITS the app-ws adapter and classifies its real
        // result marker, so `delivered_live` reflects the TRUE fan-out (an offline
        // topic → false; a registered-but-dead socket that the send evicts → false) —
        // NOT a hardcoded true or a stale pre-send registry snapshot (Codex/O6). The
        // persist + fan still happen inside the awaited send.
        app: (topic_id: string, event: ChatOutbound): Promise<boolean> =>
          buildAppWsSendReplyResult(topic_id, appWsProjectIdOfTopic(topic_id))(event),
        web: (topic_id: string, event: ChatOutbound): boolean =>
          landing.registry.send(topic_id, event),
      },
    })
    // O6 — populate the lazy deliver holder the notice + recovered-reply sinks
    // (built above, threaded into `wireSubstrates`) resolve at fire time. This is
    // the SAME `deliver` seam fired reminders/briefs post through, so a dead-turn /
    // size / rate-limit system bubble lands on the owner's live `app:<owner>`
    // socket + durable-skips as a transient pill (durability 'none'), exactly like
    // the cold-start ack. Runs long after boot wired the substrate; the holder
    // deref only happens when a notice actually fires. The skill-forge proposal
    // notifier resolves the same holder (durability 'inert' — a proposal must
    // survive until he opens the app, unlike a transient notice pill).
    noticeDeliverHolder.deliver = deliver
    // Resolve every fired reminder/brief to the app-ws topic that OWNS the work.
    //
    // THE BUG (measured 2026-08-15): 24 reminder fires landed on the bare
    // `app:<owner>` topic across one night while the owner was reading — and
    // writing in — `app:owner:neutron-open`. Every fire resolved to General
    // because this closure discarded its `explicit_topic` argument. That was the
    // CORRECT behaviour when written (the residual #105 fix, 2026-06-29): back
    // then the app-ws client bound its live sender and replayed history on the
    // bare `app:<user>` topic ONLY, so a project-suffixed delivery topic matched
    // no sender and persisted under a topic nothing hydrated — the reminder
    // vanished, live and on reload. It has been false since app-ws topic scoping
    // (`gateway/http/app-ws-surface.ts` `resolveChannelTopicId`, ISSUES #399):
    // each project chat now BINDS and HYDRATES its own `app:<user>:<project>`
    // topic — which is exactly where the trident build cards the owner WAS seeing
    // land.
    //
    // THE FIX: a fire resolves to the project topic when its stored destination
    // names an EXISTING project (raw `project_id` from the Reminders Core,
    // `app-project:<id>` from the app surface, or legacy `web:<user>:<id>`), and
    // to General otherwise. An unknown destination deliberately falls back to
    // General — the #105 lesson, kept: a fire must NEVER persist into a topic no
    // client reads. `resolveAppWsReminderTopic(null)` (ritual approvals, executor
    // ritual posts, briefs) still means General. Project GROUPING in the
    // reminders tab is unaffected either way: it reads the reminder row's stored
    // `topic_id` (`store.listBy*` / `deriveReminderProjectId`), not this
    // delivery topic.
    const reminderGeneralTopic = appWsTopicId(OWNER_USER_ID)
    //
    // EVERY downgrade to General is SAID OUT LOUD (`onDowngrade`). A fire that
    // names a destination and lands somewhere else is precisely the defect —
    // going quiet about it is how it survived a night unnoticed. The resolver's
    // lister is the cheap `listProjectIds` SELECT, which does NOT swallow read
    // errors: a DB failure reports `project_list_unavailable` rather than
    // masquerading as "this box has no projects".
    const resolveAppWsReminderTopic = buildAppWsReminderTopicResolver({
      owner_user_id: OWNER_USER_ID,
      listProjectIds,
      onDowngrade: (event) =>
        log.warn('reminder_topic_downgraded_to_general', {
          explicit_topic: event.explicit_topic,
          reason: event.reason,
          candidate: event.candidate,
          ...(event.error !== undefined ? { error: event.error } : {}),
        }),
    })
    // ONE outbound + ONE runs store hoisted so the nudge dispatcher, the ritual
    // executor, and the boot reap all post through / write to the SAME instances
    // (one deliver seam, one `code_ritual_runs` writer).
    const reminderOutbound = buildButtonStoreReminderOutbound({ deliver })
    const ritualRuns = createRitualRunStore(db)
    const reminder_dispatcher = buildReminderDispatcher({
      outbound: reminderOutbound,
      // THE BACKGROUND COMPOSE REPL (`cc-nudge-*`), NOT the owner's chat REPL.
      //
      // Measured on the live instance 2026-08-17: a reminder's compose aborted,
      // the very next journal line evicted the owner's warm chat child as
      // abandon-poisoned, and his next chat turn died with `persistent-repl: REPL
      // process exited`. He could not send a message until the service was
      // restarted. Composition ran on `liveAgentSubstrate` — his session — so a
      // background failure was a foreground outage.
      //
      // The two earlier patches at this site (the live-chat `--tools` surface, then
      // the live-chat model) were both attempts to make sharing the session SAFE.
      // Sharing cannot be made safe: an aborted turn poisons the session it was
      // aborted on no matter how well its arguments match. `cc-nudge-*` is a
      // distinct pool key, so it is a distinct child (`open/wiring/substrates.ts`).
      ...(reminderComposeSubstrate !== null
        ? { llm: buildSubstrateReminderLlm(reminderComposeSubstrate) }
        : {}),
      context: buildStatusMdContextSource({ owner_home }),
      resolveTopicId: ({ explicit_topic }): string => resolveAppWsReminderTopic(explicit_topic),
      // The nudge REPL's OWN model — the frontier tier, unchanged from what a
      // fired reminder composes on today.
      //
      // History, because the reason has now completely changed: this was added
      // (2026-08-16) because composition ran on the owner's chat session and the
      // persistent pool PERSISTS the model it spawned with back into that session's
      // registry record (`runtime/adapters/claude-code/persistent/supervision.ts`
      // saveRecord, read back at `pool.ts` `record?.model ?? getBestModel()` — the
      // record OVERRIDES the best model rather than falling back to it). The
      // dispatcher's own default is the Haiku-class `FAST_MODEL`
      // (`reminders/dispatcher.ts`, `const model = input.model ?? FAST_MODEL`), so
      // leaving it unset silently rewrote his chat session to the fast tier and his
      // NEXT chat turn resumed there, durably across restarts. That comment closed
      // with "if a cheaper tier is ever wanted for composition, it needs its own
      // substrate" — it now HAS one, so the value is no longer load-bearing for the
      // owner's session at all. It stays at the frontier tier because that is the
      // quality a fired nudge composes at today, and this change is not the place to
      // regress it.
      model: getBestModel(),
      // The nudge REPL's constant `--tools` surface, kept equal to the live-chat
      // list. It is NO LONGER about matching the owner's session — `cc-nudge-*` is a
      // separate child. It is about capability: a RITUAL composes through this same
      // seam and cannot apply its own surface, so its approval prompt's promise of
      // web egress (`WebSearch`, the `kaizen` grant) is only true if the surface
      // carries it (`gateway/wiring/build-live-agent-turn.ts` LIVE_AGENT_TOOL_NAMES).
      // Still ONE constant surface, so this child never thrashes its reuse guard.
      tool_names: LIVE_AGENT_TOOL_NAMES,
      // ISSUES #504 — the ritual fire planner, DEREFERENCED PER FIRE so the
      // late-bound `ritualPlanner` (installed once the graph's ApprovalManager
      // exists) reaches the dispatcher that was built before it.
      //
      // A null planner answers 'nudge', and the dispatcher applies that answer ONLY
      // to a row with no `ritual_id`. A RITUAL row is refused there instead: it
      // composes nothing and the owner gets one plain-language notice saying the
      // occurrence was skipped. This comment used to stop at "⇒ the row composes
      // from its own stored message", which was the defect stated as if it were the
      // design — a ritual row's stored message IS `ritual:<id>`, so that is exactly
      // how the token reached his lock screen. See `reminders/dispatcher.ts`.
      ritual_planner: {
        plan: async (reminder) =>
          ritualPlanner !== null ? ritualPlanner.plan(reminder) : { kind: 'nudge' as const },
      },
      // The ritual TIER resolved live (`RITUAL_MODEL_TIER` is 'best'), so a ritual
      // tracks the chat agent's model instead of pinning a stale id.
      resolve_ritual_model: getBestModel,
    })

    // Executor-mode reminders (plan task 4) — the ritual executor FACTORY. Gated
    // on `llmPool` exactly like `DispatchService` (no credential → no ritual
    // surface). Passed into the composition input; `build-core-modules`'
    // `remindersModule` invokes it with the graph's `ApprovalManager` and wires
    // the result as the tick loop's ritual dispatch branch. It reuses the SAME
    // hoisted `subagentRegistry` the dispatch service + Trident loop use (ONE
    // registry, ONE concurrency model — the ritual lane is isolated INSIDE it),
    // spawns each ritual turn on the `cc-ritual-*` ephemeral substrate, and
    // writes durable history to `code_ritual_runs`.
    //
    // Task 7 — the registry is rooted at `<owner_home>/rituals` and the three
    // bundled GENERIC defs (morning-brief, evening-wrap, kaizen) are seeded
    // COPY-IF-ABSENT into that dir + registered here at boot. All three are
    // WRITE-FREE; morning-brief and evening-wrap surface only ['Read','Glob','Grep']
    // and `kaizen` adds WebSearch under a SEPARATELY-approved egress grant (Layer 1
    // `--tools` default-deny contains them all). They
    // register but stay UNAPPROVED until the owner's task-8 approval act, so no
    // ritual can FIRE yet — an unapproved fire lands a durable 'skipped'/'unapproved'
    // row (the plumbing is live; approval is the gate). Seeding is copy-if-absent:
    // an owner-edited or imported `<owner_home>/rituals/<id>.md` is NEVER clobbered —
    // from the first seed on it is OWNER data (the ritual CONTENT stays user data),
    // and the content-hash approval check re-verifies the LIVE bytes every fire, so
    // a later owner edit drops approval by design.
    // ── Owner-approved host deploy ────────────────────────────────────────────
    // The agent can ASK for a deploy of the host this instance runs on; it can
    // never perform one. `host_deploy_request` resolves the current pin, the
    // target sha and the commits between them, and posts THAT as an Approve/Deny
    // prompt through the SAME durable `deliver` seam ritual approvals ride. Only
    // the owner's tap — captured deterministically at turn start below — makes
    // the one authenticated control-plane call, and only if the target sha has
    // not moved since he was asked.
    //
    // WHERE THE PROMPT LANDS (this card, 2026-08-15): the topic that REQUESTED
    // the deploy. `approval_topic_id` below is the FALLBACK, used only when the
    // request carries no calling topic (cron/system). It used to be the sole
    // destination, so every prompt went to the owner's General topic and the
    // owner was told to tap a button in a conversation he was not in.
    //
    // LATE-BOUND for the same reason `ritualRegistration` is: the service needs
    // the graph's ApprovalManager, which does not exist here. `install` is
    // called from the approval module's init. NOT gated on `llmPool` — the tools
    // register either way, and an LLM-less box simply has nothing to call them.
    let hostDeployService: HostDeployService | null = null
    const hostDeployInstall = ({ approvals }: { approvals: ApprovalManager }): void => {
      // CALL TIME, every time. Reading the endpoint + credential once here
      // would bake in whatever the store held at boot — the
      // failure the Decisions Log records on 2026-08-07.
      //
      // ONE resolver, shared by the git view and the service. They are two halves
      // of a single conversation with the same control plane, and a git view
      // pointed somewhere else would resolve a ref against a checkout that is not
      // the one about to be deployed.
      const resolveHostDeploy = (): ReturnType<typeof resolveHostDeployConfig> => {
        const owner = asOwnerHandle(owner_handle)
        return resolveHostDeployConfig({
          url:
            projectCredentialStore.resolve(owner, undefined, HOST_DEPLOY_URL_SERVICE)?.plaintext ??
            null,
          token:
            projectCredentialStore.resolve(owner, undefined, HOST_DEPLOY_TOKEN_SERVICE)?.plaintext ??
            null,
        })
      }
      const ownerTopic = appWsTopicId(OWNER_USER_ID)
      const observeTerminalDeployWake = buildTerminalDeployWakeObserver({
        llm: liveAgentSubstrate === null ? null : {
          compose: (spec, opts) => appWsChatTurn!.composeActingTurn(
            spec.metering_context?.conversationProjectId === null
              ? ownerTopic
              : `${ownerTopic}:${spec.metering_context?.project_id ?? ''}`,
            spec,
            { timeout_ms: opts?.timeout_ms ?? TERMINAL_DEPLOY_WAKE_TURN_TIMEOUT_MS },
          ),
        },
        projectChatScope: (topic_id) =>
          topic_id.startsWith(`${ownerTopic}:`) ? topic_id.slice(ownerTopic.length + 1) : null,
        post: async (topic_id, reply, opts) => {
          const result = await deliver(topic_id, {
            body: reply,
            durability: 'inert',
            ...(opts.loud ? {} : { notify: 'suppress' as const }),
          })
          return result.persisted
        },
        logger: log,
      })
      hostDeployService = createHostDeployService({
        approvals,
        // THE CONTROL PLANE RESOLVES THE REF, not this process. Resolving a
        // remote ref means fetching, a fetch writes into the host checkout's git
        // directory, and this service is deliberately unprivileged there — which
        // is why the local implementation refused with `Permission denied` and
        // the owner could not deploy at all.
        git: createHostDeployRemoteGit({ resolveConfig: resolveHostDeploy }),
        resolveConfig: resolveHostDeploy,
        dispatch: createHostDeployDispatch(),
        project_slug,
        owner_user_id: OWNER_USER_ID,
        // FALLBACK ONLY (2026-08-15). The prompt is raised on the topic that
        // requested the deploy; this owner General topic is used only when a
        // request carries no calling topic (cron/system).
        approval_topic_id: resolveAppWsReminderTopic(null),
        emit: async (p) => {
          const result = await deliver(p.topic_id, {
            body: p.body,
            durability: 'reply',
            options: p.options,
            idempotency_key: p.idempotency_key,
            metadata: p.metadata,
          })
          // A 'reply' deliver SWALLOWS a durable-persist failure. An approval
          // prompt the owner cannot tap is worse than no prompt: the grant sits
          // pending and the deploy silently never happens. Surface it so
          // `request()` cancels the grant and reports "ask again".
          if (!result.persisted) {
            throw new Error('host deploy approval prompt failed to persist a durable row')
          }
          // The grant→prompt link. `request()` persists this id into the
          // approval row so the sweep can retire the very button it raised — a
          // grant that dies while its button stays drawn is the "still tappable,
          // connected to nothing" state the owner hit. A grant now dies ONLY when
          // its ref moves off the sha it was bound to, so this is the link that
          // takes a button away at the one moment it has stopped meaning
          // anything — never merely because it has been on screen a while.
          return { prompt_id: result.prompt_id }
        },
        // Retire the dead grant's button on every surface. `appWs` is declared
        // LATER in this composer body, but `hostDeployInstall` runs during GRAPH
        // composition — after `createOpenComposition` has returned — so the
        // closure's reference is bound long before it is called.
        retire_prompt: buildHostDeployPromptRetirer({
          buttonStore: landing.buttonStore,
          recordPromptChoice: async (input) => {
            await appWs.deref((a) => a.recordPromptChoice(input))
          },
        }),
        // The staleness sentence, on the grant's OWN topic, INERT: a retired
        // approval is history, not a new prompt, and it must never be tappable.
        post_notice: async (topic_id, body) => {
          await deliver(topic_id, { body, durability: 'inert' })
        },
        on_terminal: observeTerminalDeployWake,
        // THE SEAM A STANDING WINDOW MAY NEVER SKIP. While it was absent the
        // service failed closed and every auto-deploy fell back to asking per
        // sha — safe, but it also made the 72h window the owner granted
        // completely inert. The window authorises his TAP; this still proves
        // the target migrates. `db.path` rather than re-deriving the path from
        // the environment, so the check reads the database this process is
        // actually open on and cannot drift from it — the public accessor, not
        // `raw().filename`, which the lint gate reserves for the migration
        // runner. Same shape as `build-core-modules.ts`'s `db_path: input.db.path`.
        check_preconditions: createDeployMigrationPreflight({
          db_path: db.path,
          log: (m) => log.info('host_deploy_preflight', { detail: m }),
        }),
        log: (m) => log.info('host_deploy', { detail: m }),
      })

      // ── The sweeper. A grant that has stopped being TRUE must stop being
      // pending WITHOUT a tap, so a button whose commit list no longer describes
      // what would install does not sit on the owner's screen looking live.
      //
      // ⚠️ IT SWEEPS ON STALENESS, NOT ON AGE (owner, 2026-09-11). The age
      // predicate is what took his Approve button away five minutes after it
      // appeared, for a reason unrelated to whether tapping it was still correct;
      // `handleOwnerButtonAnswer` re-proves the sha on the tap itself, so this
      // loop is hygiene and never the authority. Do not reintroduce a TTL here.
      //
      // HOST-DEPLOY-SCOPED by construction (`sweepExpiredGrants` scans only
      // `host-deploy` rows) — a global `ApprovalManager.expireStale()` tick
      // would also expire pending RITUAL grants the owner may answer days later.
      const hostDeploySweeper = new SupervisedLoop({
        name: 'host-deploy-approval-sweeper',
        intervalMs: HOST_DEPLOY_APPROVAL_SWEEP_INTERVAL_MS,
        tick: () => hostDeployService!.sweepExpiredGrants().then(() => undefined),
      })
      // §F2 register-before-start: a duplicate name throws at boot, before the
      // timer arms. §F1 quiescing stop() runs on shutdown, so an in-flight sweep
      // drains before `db.close()`.
      loopRegistry.register(hostDeploySweeper.describe())
      hostDeploySweeper.start()
      realmodeCleanups.push(() => hostDeploySweeper.stop())
    }

    const init_ritual_planner: CompositionInput['init_ritual_planner'] =
      llmPool !== null
        ? ({ approvals }) => {
            const rituals_dir = joinPath(owner_home, 'rituals')
            const registry = createRitualRegistry({ rituals_dir })
            seedBundledRituals({
              rituals_dir,
              log: (m) => log.warn('ritual_seed_failed', { detail: m }),
            })
            registerBundledRituals(registry)
            // Task 8 — re-register agent-persisted defs (<id>.def.json) so an
            // agent-registered ritual survives reboot. AFTER registerBundledRituals
            // so a def.json colliding with a bundled id is skipped (never clobbers).
            loadPersistedRitualDefs({
              registry,
              rituals_dir,
              log: (m) => log.warn('ritual_persisted_load', { detail: m }),
            })
            // Task 8 — construct the agent-callable registration service against the
            // graph's ApprovalManager. Its CODE-rendered approval prompts ride the
            // SAME `deliver` seam (durability 'reply' + options) fired reminders use;
            // the owner's tap resolves it through `handleOwnerButtonAnswer`. Assigned
            // to the outer `ritualRegistration` binding so the reminders-Core tools +
            // the live-agent capture deref it.
            const registration = createRitualRegistrationService({
              registry,
              rituals_dir,
              approvals,
              store: new ReminderStore(db),
              project_slug,
              owner_user_id: OWNER_USER_ID,
              approval_topic_id: resolveAppWsReminderTopic(null),
              emit: async (p) => {
                const result = await deliver(resolveAppWsReminderTopic(null), {
                  body: p.body,
                  durability: 'reply',
                  options: p.options,
                  idempotency_key: p.idempotency_key,
                  metadata: p.metadata,
                })
                // A 'reply' deliver SWALLOWS a durable-persist failure and
                // resolves { persisted:false } (deliver.ts) — but the ritual
                // approval prompt is USELESS without its durable row: the def
                // is registered + grants are pending with no owner-tappable
                // prompt, and re-propose deadlocks as a duplicate. Surface it
                // so requestApprovalAndEmit's rollback cancels the grants +
                // unregisters (Argus r2 BLOCKER).
                if (!result.persisted) {
                  throw new Error(
                    `ritual approval prompt failed to persist a durable row (ritual_id=${String(p.metadata.ritual_id ?? 'unknown')})`,
                  )
                }
              },
              log: (m) => log.info('ritual_registration', { detail: m }),
            })
            ritualRegistration = registration
            const ritualApprovalSweeper = new SupervisedLoop({
              name: 'ritual-approval-sweeper',
              intervalMs: 60_000,
              immediate: true,
              tick: async () => {
                if (await isOnboardingActive(OWNER_USER_ID)) return
                await registration.sweepPendingApprovals()
              },
            })
            loopRegistry.register(ritualApprovalSweeper.describe())
            realmodeCleanups.push(() => ritualApprovalSweeper.stop())
            ritualApprovalSweeper.start()

            // THE REACHABILITY FIX. Seeding + `registerBundledRituals` above make
            // the three bundled defs KNOWN — registration is NOT approval, and
            // until now nothing ever REQUESTED approval for them. The approval
            // request lives in `requestApprovalAndEmit`, reached only from
            // `propose()` (agent-authored rituals) and `enable()`, and no boot
            // path called `enable()`. So no owner-tappable prompt was ever
            // emitted, an unapproved ritual can never fire, and the owner had NO
            // path to turn his own bundled rituals on — while status reported
            // them as "awaiting approval" for a prompt that did not exist.
            //
            // This drives the existing `enable()` once per never-enabled bundled
            // ritual, on its default cron in the owner's zone. It NEVER approves:
            // `enable()` writes only the `<id>.def.json`, requests the
            // content-hash-bound grant(s), and emits the CODE-rendered prompt —
            // the owner still taps, and the ritual stays unschedulable until he
            // does. IDEMPOTENT (an existing `<id>.def.json` ends it for that id,
            // so a restart never re-prompts and a DECLINED ritual stays declined)
            // and FAIL-SOFT (per-ritual catch; the whole sweep is fire-and-forget
            // so nothing here can delay or crash boot).
            //
            // NOT BEFORE ONBOARDING COMPLETES. These are owner-facing chat
            // prompts on the General topic with durability 'reply', so each
            // becomes the topic's ACTIVE prompt. On a brand-new instance that
            // would put four ritual approval walls where the welcome opener
            // belongs and capture his next message as a ritual answer instead of
            // an onboarding answer. `isOnboardingActive` is the composer's ONE
            // onboarding-active predicate (it also treats a missing row as still
            // onboarding, which is what a fresh install is), forward-referenced
            // the same way `buildAppWsSendReply` is: this factory runs inside
            // `remindersModule.start`, long after composition has executed that
            // binding — never during composition.
            //
            // Zone: the per-instance `instance_metadata.timezone` — the SAME
            // source the tick loop resolves cron cadences against — falling back
            // to the reminder default when unset. Only the FIRST `fire_at` is
            // computed here; the tick loop recomputes every later occurrence
            // against the zone read fresh at fire time, so a zone reported after
            // boot self-corrects without a restart.
            // `isValidIanaTimezone` guards the read for the same reason
            // build-core-modules does: a zone that does not construct makes the
            // cron resolution throw, and a bad stored zone must cost an hour, not
            // the approval prompt.
            const storedRitualTimeZone = readOwnerTimezone(db, project_slug)
            const ritualTimeZone =
              storedRitualTimeZone !== null && isValidIanaTimezone(storedRitualTimeZone)
                ? storedRitualTimeZone
                : REMINDER_FALLBACK_TIME_ZONE
            fireAndForget(
              'composer.enableBundledRituals',
              enableBundledRitualsAtBoot({
                service: registration,
                registry,
                rituals_dir,
                time_zone: ritualTimeZone,
                is_onboarding_active: () => isOnboardingActive(OWNER_USER_ID),
                log: (m) => log.info('ritual_bundled_enable', { detail: m }),
              }),
              (err: unknown) => {
                log.warn('ritual_bundled_enable_failed', {
                  error: err instanceof Error ? err.message : String(err),
                })
              },
            )
            // ISSUES #504 — INSTALL the ritual fire planner into the ONE
            // dispatcher built above. No executor, no `cc-ritual-*` substrate, no
            // subagent spawn: the planner only says what an approved ritual row
            // composes from and what must be written to `code_ritual_runs`, and
            // `buildReminderDispatcher` composes it on `reminderComposeSubstrate` —
            // the background `cc-nudge-*` session, which carries the native-MCP tool
            // bridge and the same grants the owner's chat does (#504's "access to
            // everything general has access to"), on its OWN warm child so a failed
            // fire cannot evict his chat — then posts it through the same `reminderOutbound` a
            // nudge posts through. That is what lets the morning brief reach a
            // Core, which the old sandbox could not.
            ritualPlanner = buildRitualFirePlanner({
              registry,
              approvals,
              project_slug,
              // SAME shared runs store the boot reap writes to.
              runs: ritualRuns,
            })
          }
        : undefined

    // Boot reap + retention prune of `code_ritual_runs` (plan task 5). NOT
    // llmPool-gated: a 'running' row orphaned by a PRIOR (LLM-enabled) boot must
    // be reaped + surfaced even on a credential-less boot. `reapOrphanRitualRuns`
    // is called DIRECTLY (not wrapped in a deferred thunk): its FIRST statement is
    // a SYNCHRONOUS `listOrphanRunning()` snapshot, and this compose runs BEFORE
    // `build-core-modules` starts the ritual tick loop — so the snapshot cannot
    // contain a current-boot 'running' row (`code_ritual_runs` has no boot_id;
    // ordering IS the current-boot safety). The prune chains after the reap.
    // fireAndForget precedent: the boot dispatch sweep just above (composer:888).
    //
    // 2026-08-09 — this NOW NOTIFIES, and that is intended rather than incidental.
    // The reap posts one chat message per run it found orphaned, through the same
    // `reminderOutbound` → `deliver` path everything else uses, so those posts pick
    // up the device notification like any other. A ritual that died mid-flight is
    // exactly the kind of thing the owner should learn about without opening the
    // app. It is bounded by design: the reap only speaks for runs left 'running' by
    // a PRIOR boot, so the steady state is zero messages and a restart storm cannot
    // manufacture new ones (a reaped row is settled, not re-reaped).
    fireAndForget(
      'composer.reapOrphanRitualRuns',
      reapOrphanRitualRuns({
        runs: ritualRuns,
        outbound: reminderOutbound,
        topic_id: resolveAppWsReminderTopic(null),
        owner_slug: project_slug,
      }).then(() => ritualRuns.pruneOlderThan({ cutoff_ms: Date.now() - RITUAL_RUN_RETENTION_MS })),
      (err: unknown) => {
        log.warn('ritual_boot_reap_failed', {
          error: err instanceof Error ? err.message : String(err),
        })
      },
    )

    // ── P1-4 — proactive messaging ACTIVATION (morning brief + idle nudge) ──
    // The proactive modules (`gateway/proactive/*`) were built + tested but
    // DEAD: they register only when `tasks.proactive` is set, and the Open
    // composer never set it. Wire it now so the daily brief + idle-nudge sweep
    // ship ON (no feature flag). Both post through the production ChannelRouter
    // (resolved post-boot inside `build-core-modules`), reuse the shared cron
    // registry, and route toolless LLM work through disposable utility workers.
    const proactiveLlm =
      utilitySubstrate !== null &&
      (llmPool !== null || conversationalProviderCtx.openaiLlmPool !== undefined)
        ? buildAnthropicLlmCall({ substrate: utilitySubstrate })
        : null
    // The brief posts to the General topic on the SAME app-ws delivery path
    // fired reminders now use (`reminderGeneralTopic = appWsTopicId(OWNER_USER_ID)`
    // + the F5 `deliver` seam, just above): persist a durable history row
    // under `app:<user>` + live-push through the app-ws session registry so a
    // connected client paints the brief immediately (the previous `web:` +
    // `landing.registry` path reached no app-ws client — same live-delivery bug
    // as reminders, now fixed for both). The durable row is the guarantee (read
    // on the next hydration); the live push reaches the owner's open socket.
    const proactiveGeneralTopic = appWsTopicId(OWNER_USER_ID)
    const proactiveSink = buildButtonStoreProactiveSink({ deliver })
    // The OVERNIGHT-WORK report's topic (ISSUES #443) — a DIFFERENT subsystem
    // from the daily proactive brief above that happens to share the filename
    // `morning-brief.ts`. Same destination for the same reason: it is the one
    // topic the owner's client binds and hydrates. Named once here because
    // `onboarding_overnight_cron` needs it twice — as the reporter's gate and
    // as the delivery target — and those must not be able to drift apart.
    const overnightBriefTopic = appWsTopicId(OWNER_USER_ID)
    // Detect the host's LOCAL timezone (Ryan: "Detect local computer time not
    // hardcode pt"). Without this the morning brief fell back to the proactive
    // module's hardcoded `America/Los_Angeles`, so a non-Pacific owner got the
    // daily brief (and its tz-derived day/wording) at the wrong local hour.
    // `resolveLocalTimezone` is the single source: `process.env.TZ` override →
    // the runtime's resolved zone → a defensive floor.
    //
    // This is the FALLBACK, not the answer. It was the correct answer when
    // Neutron ran on the owner's own laptop — the host WAS their machine — and
    // it stays correct for a self-hosted install. It became wrong the moment the
    // same code was HOSTED: the server runs `Etc/UTC` while the owner lives in
    // Pacific, so a 7am brief fired at midnight local. "Local" is a property of
    // the deployment, not of the code. `build-core-modules` therefore layers a
    // per-tick `instance_metadata.timezone` read on top of this value, and that
    // read wins whenever the owner's client has reported a zone.
    const localTimezone = resolveLocalTimezone({ env })
    const tasksConfig: NonNullable<CompositionInput['tasks']> = {
      // THE canonical store. Without this, `build-core-modules.ts:916` builds a
      // private fallback and every subscriber it attaches is attached to an
      // object no other surface holds.
      store: canonicalTaskStore,
      // Focus-score convergence cron — ON, unconditionally.
      //
      // `TaskStore` stamps `focus_score` synchronously on write
      // (`tasks/store.ts:274-283`), so scores are never null; what goes stale is
      // the TIME-derived half of the score. `computeFocusScore` reads the clock
      // for the overdue / due-soon / due-this-week buckets and the staleness
      // bonus (`tasks/focus-score.ts:89-115`), and none of those move on their
      // own — a task due tomorrow keeps yesterday's "due this week" urgency
      // until something writes the row. This cron is the only thing that walks
      // the open set and re-stamps against now (`tasks/focus-score-cron.ts:73`).
      //
      // No LLM, no network, no message to the owner: one indexed read + one
      // transaction every 4h (`DEFAULT_FOCUS_SCORE_INTERVAL_MS`), and it
      // early-returns on an empty backlog (`focus-score-cron.ts:94-96`).
      enable_focus_score_cron: true,
      // LLM backlog ranking — ON, unconditionally, LLM or not.
      //
      // Unlike the nudge engine (whose llm-less tick decays scores and produces
      // nothing), this pass has a REAL null-llm path: it computes the
      // deterministic focus-score order over the full open set and writes it
      // with `prioritized_by: 'deterministic'` before any call is attempted
      // (`tasks/prioritize-llm.ts:168-179`). So an uncredentialed box gets a
      // correctly-ranked backlog, and the same cron starts producing LLM ranks
      // the moment a credential exists — which is why the llm here is a plain
      // value, not a gate.
      enable_task_prioritize_cron: true,
      // Same warm `cc-llm` substrate as the nudge engine / brief composer; null
      // on an uncredentialed box → the deterministic branch above.
      task_prioritizer: { llm: proactiveLlm },
      // Task → reminder auto-link — ON.
      //
      // A due date that never reminds you of anything is a sort field, not a
      // deadline. The layer creates one reminder per due-dated task, reschedules
      // it in place when the date moves, retitles it when the task is renamed,
      // and cancels it on complete / cancel / delete / due-date-cleared
      // (`tasks/reminder-link.ts`). It writes ordinary `reminders` rows on the
      // ordinary topic, so the existing tick loop delivers them and the
      // Reminders tab lists them — no second delivery path.
      //
      // Two gaps were closed to make this safe to ship ON rather than deleting
      // the switch: a re-opened task now gets its reminder back, and a due date
      // already in the past no longer schedules at all (the history-import
      // seeder bulk-creates tasks from LLM-proposed past dates — that was the
      // noise storm). Overdue-ness stays the focus score's job.
      enable_reminder_link: true,
      // STATUS.md / ACTIONS.md projection — ON.
      //
      // This is not an export to nowhere. `reminders/rituals/kaizen.md:17,35`
      // globs `Projects/*/ACTIONS.md` + `Projects/*/STATUS.md` for stalled work,
      // and doc-search indexes both into the agent's `doc_read` / `doc_search`
      // tools (`doc-search/walk.ts:6-7`, wired above). With the writer dark,
      // ACTIONS.md does not exist on any install and kaizen's stalled-work pass
      // reads nothing. STATUS.md is also the Documents tab's pinned root doc
      // (`gateway/http/doc-store.ts:169`), so the block is owner-visible.
      //
      // The projection is marked-block-only on STATUS.md
      // (`tasks/projection/parse.ts:70-82`) — frontmatter + narrative the
      // onboarding materializer and the owner wrote are preserved; ACTIONS.md is
      // generated end-to-end and says so in its own body
      // (`tasks/projection/format.ts:190-193`).
      projection: {
        // `<owner_home>/Projects/<project_id>/` — the SAME convention the local
        // platform adapter (`runtime/platform-adapter-local.ts:243-244`),
        // doc-search (`doc-search/indexer.ts:73`) and the onboarding project
        // materializer already use, so the block lands in the folder those
        // readers already walk.
        //
        // `project_id === ''` is the NO_PROJECT sentinel: unfiled tasks have no
        // folder to project into, and returning null skips the pair rather than
        // inventing a `Projects//` path.
        resolveProjectDir: (i: {
          project_slug: string
          project_id: string
        }): { dir: string } | null =>
          i.project_id === '' ? null : { dir: joinPath(owner_home, 'Projects', i.project_id) },
      },
      // P6.1 daily nudge engine — ON whenever there is an LLM to run it with.
      //
      // This is the PRODUCER the idle-nudge sweep consumes:
      // `gateway/tasks/p6/nudge-engine.ts:449` is the only non-test writer of
      // `current_focus_pick`, and the sweep's `readTodayPick` returns `no_pick`
      // (`gateway/proactive/idle-nudge-sweep.ts:187`) when that table is empty.
      // The flag was set when the pair first shipped (49f2bcd3), removed with
      // `listIdleTopics` when the sweep was deferred (d4b669fc), and NOT
      // restored when `listIdleTopics` came back — so the consumer shipped ON
      // with a dead producer and the sweep could never post.
      //
      // The `proactiveLlm !== null` guard is a DEPENDENCY, not a feature flag:
      // an llm-less tick still runs the staleness pass (which decays focus
      // scores) and then bails at `nudge-engine.ts:337-340` without ever writing
      // a pick — strictly worse than not registering at all.
      ...(proactiveLlm !== null
        ? {
            enable_nudge_engine_cron: true,
            // Same warm `cc-llm` substrate the brief composer + nudge rater use,
            // and the SAME `PersonaPromptLoader` instance as the phase-spec
            // resolver so the persona mtime cache stays one-per-instance.
            nudge_engine: { llm: proactiveLlm, personaLoader },
          }
        : {}),
      proactive: {
        // Morning brief — ACTIVE. Posts the daily brief to the owner's General
        // topic through the durable web sink, computed for the OWNER's timezone
        // (`instance_metadata.timezone`, resolved per tick in
        // `build-core-modules`) with `localTimezone` as the fallback.
        sink: proactiveSink,
        resolveGeneralTopic: (): string => proactiveGeneralTopic,
        timezone: localTimezone,
        // Idle-nudge SWEEP — ON (2026-07-30). It was withheld because the two
        // things a correct enumeration needs were both broken: the activity
        // watermark counted agent rows (so the nudge's own durable post read as
        // "the user returned" and it re-nudged every idle cycle forever), and
        // `ButtonStore.listTopicsByUser` could only see ONE topic root (so it
        // was blind to whichever client the owner wasn't using). Both are fixed
        // — `last_user_activity_at` moves only when a real person speaks, and
        // the enumeration unions `web:<owner>` + `app:<owner>`. The nudge is
        // delivered to the SAME General app-ws topic as the brief, and the ≥7
        // dual-rating `rateNudge` floor below now actually applies.
        listIdleTopics: buildOwnerIdleTopicEnumerator({
          store: landing.buttonStore,
          project_slug,
          topic_id: proactiveGeneralTopic,
          topic_roots: [webTopicId(OWNER_USER_ID), appWsTopicId(OWNER_USER_ID)],
          now: () => Date.now(),
          log: (msg: string): void => log.warn('idle_topic_enumeration', { note: msg }),
        }),
        ...(proactiveLlm !== null
          ? {
              // The dual-rating ≥7 nudge quality gate for the idle sweep. Degrades
              // safely. (`composeBrief` was here too, for the deleted second morning
              // brief — ISSUES #504.)
              rateNudge: buildLlmNudgeRater(proactiveLlm),
            }
          : {}),
      },
    }

    // P1b — single-owner localhost-trust auth resolver (Path A, Ryan-locked
    // 2026-06-26). The owner is the sole user, the server binds 127.0.0.1, and
    // the HTTP layer already authenticates them via the start-token/cookie, so
    // the app-bearer (`dev:<owner_user_id>`, the chat-react client's default
    // token) is accepted directly — no cryptographic mint needed for a
    // single-owner box. Managed layers its own auth as the thin wrapper.
    // ONE resolver feeds BOTH the per-project docs surface AND the cores
    // integrations/api-keys surface (no flag, single code path).
    //
    // Codex r1 [P1] HARDENING: the bare dev-bypass resolver accepts ANY
    // `dev:<user_id>` (or raw user id), which would let `Bearer dev:anyone`
    // read project docs or rotate API keys. Single-owner Open has exactly ONE
    // legitimate identity — the owner — so wrap the resolver to REJECT any
    // resolved user_id that isn't `OWNER_USER_ID`. This keeps Path A's
    // localhost-trust ergonomics (the React client's default `dev:<owner>`
    // bearer still works) while closing the arbitrary-bearer hole.
    //
    // S2 (b) — the predictable-bearer BYPASS is now gated on a LOOPBACK bind.
    // On loopback (the 127.0.0.1 dogfood) `dev:owner` works exactly as before.
    // On a WIDE bind the base resolver is built WITHOUT bypass, so `dev:owner`
    // (and any other predictable bearer) is REJECTED; the only owner credential
    // accepted is the `appWsToken` checked below — so merely visiting the box
    // over the network can no longer drive the agent.
    // S1 — on a wide bind that `appWsToken` is now the PER-INSTALL owner bearer
    // (persisted / operator-configured, threaded via NEUTRON_OWNER_BEARER), and
    // server.ts refuses to boot a wide bind that could only secure an ephemeral
    // one — so the wide-bind credential is stable across restarts, not per-boot.
    //
    // LOGIN-FIRST (2026-07-25) — the third credential. A remote client (the
    // Expo app) has no way to learn `appWsToken`: it signs in at an identity
    // service and is handed an RS256 bearer scoped to ONE instance slug.
    // Without a verifier for it, sign-in succeeded and then EVERY authenticated
    // request 401'd. `NEUTRON_IDENTITY_JWKS_URL` names that service's published
    // JWKS, which switches the base resolver into `jwks` mode
    // (`channels/adapters/app-ws/auth.ts:resolveJwks`) — offline RS256
    // verification, no shared secret, plus a constant-time check that the
    // token's `slug` claim names THIS instance. Unset on a self-host install,
    // where the owner bearer + the dev lanes are the whole story.
    const identityJwksUrl = readIdentityJwksUrl(env['NEUTRON_IDENTITY_JWKS_URL'])
    const identityAudience = readNonEmpty(env['NEUTRON_IDENTITY_AUDIENCE'])
    // Optional `iss` pin. Both this and the audience are opt-in because their
    // values are one deployment's vocabulary, which this public tree does not
    // carry; when set they narrow which minted tokens this instance will take.
    const identityIssuer = readNonEmpty(env['NEUTRON_IDENTITY_ISSUER'])
    const appOwnerAuth: AppWsAuthResolver = ((): AppWsAuthResolver => {
      const base = createAppWsAuthResolver({
        project_slug,
        bypass: bindIsLoopback,
        ...(identityJwksUrl === undefined ? {} : { jwks_url: identityJwksUrl }),
        ...(identityAudience === undefined ? {} : { jwks_audience: identityAudience }),
        ...(identityIssuer === undefined ? {} : { jwks_issuer: identityIssuer }),
      })
      return {
        mode: base.mode,
        resolve: async (token) => {
          // S1 — the owner-bearer app-ws token resolves directly to the owner.
          // This is the credential the web client now presents (injected into
          // the page bootstrap); the WS upgrade already constant-time-checked it
          // for browser origins, but the resolver must ALSO map it to the owner
          // identity so both the WS and the /api/app/* bearer path accept it.
          if (constantTimeEqual(token, appWsToken)) {
            // The owner bearer IS the owner credential (works on loopback AND
            // wide binds). `mode` is log-only; report 'dev-bypass' (base.mode is
            // 'unconfigured' on a wide bind, which would misreport this accept).
            return { user_id: OWNER_USER_ID, project_slug, mode: 'dev-bypass' }
          }
          const resolved = await base.resolve(token)
          if ('code' in resolved) return resolved
          // A JWKS-verified bearer was minted by the identity service for the
          // owner of the slug it carries, and the resolver already
          // constant-time-checked that slug against THIS gateway's slug. Open is
          // single-owner, so that bearer IS the owner — normalise the identity
          // service's account id onto the local owner identity. Everything
          // downstream (the WS channel topic, the owner-timezone write, every
          // /api/app/* gate) compares against OWNER_USER_ID, so returning the
          // remote account id instead would authenticate the owner and then
          // deny them, and would fork the chat transcript per account id.
          if (resolved.mode === 'jwks') return { ...resolved, user_id: OWNER_USER_ID }
          if (resolved.user_id !== OWNER_USER_ID) {
            return {
              code: 'project_mismatch',
              message: 'single-owner Open: only the owner bearer is accepted',
            }
          }
          return resolved
        },
      }
    })()

    // P1b — per-project Documents backend. The chat-react Documents tab
    // (`landing/chat-react/docs-client.ts`) calls
    // `/api/app/projects/<id>/docs/*`; `createAppDocsSurface` serves it off the
    // real on-disk docs tree (`DocStore` → `<owner_home>/Projects/<id>/docs`),
    // which the project setup already populates. Mounted via
    // `composition.app_docs_surface` (gateway/composition.ts) → compose.ts route
    // chain. Previously unmounted in Open, so the tab 404'd.
    // P7.2 S2 — the re-anchor walker. A comment is pinned to a character RANGE
    // in a doc; editing that doc moves the text out from under it. The walker
    // relocates the anchor (or marks it orphaned) on every write/move/delete,
    // and `DocStore.onMutationSuccess` is its ONLY entry point. Unwired, every
    // comment on a doc the owner subsequently edits silently points at the
    // wrong text.
    //
    // Constructed over THE `commentStore` built above `buildPhaseSpecResolver`,
    // so it walks the same sidecar the routes serve. `handle` never throws by
    // contract (`anchor-walker.ts:323` — the doc write has already landed, so a
    // walker failure must not surface as a 500 on a successful save).
    //
    // This walker also lends its per-project lock to the comments `AgentWatcher`
    // constructed below. The walker remains a synchronous write hook; the watcher
    // is the independently scheduled LLM reply loop.
    await migrateGeneralDocsScope(owner_home)
    const anchorWalker = new AnchorWalker({ commentStore, owner_home })
    let syncPlanDocTitle: ((projectId: string, path: string) => Promise<void>) | null = null
    const projectBackupStore = new ProjectBackupStore({ platform, owner_home, project_slug })
    const docVersionStore = new DocVersionStore({ owner_home, project_slug, backupStore: projectBackupStore })
    const docStore = new DocStore({
      owner_home,
      versionStore: docVersionStore,
      // Both #903's versioning and #569's title sync hang off one write: the title
      // must travel through the SAME mutation hook that re-anchors comments, or a
      // title written by another path leaves those anchors pointing at stale text.
      onMutationSuccess: async (mutation) => {
        const titleSync = mutation.op === 'write' && syncPlanDocTitle !== null
          ? syncPlanDocTitle(mutation.project_id, mutation.path)
          : Promise.resolve()
        await Promise.allSettled([anchorWalker.handle(mutation), titleSync])
      },
    })
    const agentWatcherLlmCall = buildAgentWatcherLlmCall({
      substrate: utilitySubstrate,
      url_slug: project_slug,
      personaLoader,
    })
    if (agentWatcherLlmCall !== null) {
      const projectSettingsStore = new SqliteProjectSettingsStore(db)
      const agentWatcher = new AgentWatcher({
        comment_store: commentStore,
        llm_call: agentWatcherLlmCall,
        owner_home,
        doc_read: async (projectId, docPath) => {
          try {
            return (await docStore.readDoc(projectId, docPath)).content
          } catch {
            return null
          }
        },
        list_active_projects: async () =>
          (await projectSettingsStore.list(project_slug)).map((project) => project.id),
        with_project_lock: (projectId, fn) =>
          anchorWalker.withProjectLockExternal(projectId, fn),
        chat_session_projects: chatSessionProjects,
        ...(options.agentWatcherPollIntervalMs !== undefined
          ? { poll_interval_ms: options.agentWatcherPollIntervalMs }
          : {}),
      })
      loopRegistry.register(agentWatcher.describe())
      agentWatcher.start()
      realmodeCleanups.push(() => agentWatcher.stop())
    }
    const appDocsSurface = createAppDocsSurface({
      store: docStore,
      auth: appOwnerAuth,
      project_slug,
      // P7.2 — the comment routes. `comments` is what lifts the six
      // `/docs/comments*` routes off their 503; `chatSessionProjects` is the
      // registry the escalate handler pins the owner's current project into
      // (`app-docs-surface.ts:1501`), read back by the phase-spec resolver's
      // closure. Both instances are built next to that resolver — see the block
      // above `buildPhaseSpecResolver`.
      comments: commentStore,
      chatSessionProjects,
    })

    // Late-bound Cores registry. Assigned ONCE by the `on_cores_ready` hook
    // that `wireCoresSurfaces` fires after `graph.compose()`; read per-request
    // by the tabs surface below.
    let coresState: CoresModuleState | null = null

    // P1b — app TABS resolver (`/api/app/projects/<id>/tabs` + `/api/app/tabs`).
    // The React `ProjectShell` fetches this BEFORE rendering non-chat tabs; when
    // it 404s the shell falls back to a Chat-only view and the Documents/Tasks
    // tabs stay HIDDEN even though `/docs/*` is mounted (Codex r1 [P2]). A
    // builtin-only surface (auth only) returns the per-project Chat/Documents/
    // Tasks + global Admin descriptors from `tabs/registry.ts`, so the Documents
    // tab actually renders.
    //
    // Core-contributed tabs need `cores` + `installations`. The installations
    // store is constructible now; the Cores REGISTRY is not — it only exists
    // after `graph.compose()`, which runs far below this line. So the surface
    // takes a GETTER over a ref that `on_cores_ready` fills in post-compose
    // (see the composition input below). Reading `coresState` here instead
    // would latch `null` forever, which is exactly why every Core tab resolved
    // to `[]` and Tasks was unreachable from either client.
    const appTabsSurface = createAppTabsSurface({
      auth: appOwnerAuth,
      cores: () => coresState,
      installations: new CoreInstallationsStore({ db }),
    })

    const appReplModelSurface = composeReplModelSurface({
      auth: appOwnerAuth,
      ownerUserId: OWNER_USER_ID,
      ownerSlug: project_slug,
      projectExists: async (projectId) => (await projectSettingsStore.list(project_slug)).some((project) => project.id === projectId),
      provider: (projectId) => resolveModelProvider(projectId ?? undefined).provider,
      readClaude: ({ userId, ownerSlug, projectId }) => getPersistentReplModel({ userId, instanceSlug: ownerSlug, projectId }),
      switchClaude: ({ userId, ownerSlug, projectId }, request) => switchPersistentReplModel({ userId, instanceSlug: ownerSlug, projectId }, request),
      readCodex: projectId => codexOwnerBindings.controls.model(projectId),
      switchCodex: (projectId, request) => codexOwnerBindings.controls.model(projectId, request),
    })
    const appNativeOwnerControlSurface = createAppNativeOwnerControlSurface({
      auth: appOwnerAuth,
      canAccess: async (userId, ownerSlug, projectId) => userId === OWNER_USER_ID && ownerSlug === project_slug
        && resolveModelProvider(projectId ?? undefined).provider === 'openai-codex'
        && (projectId === null || (await projectSettingsStore.list(project_slug)).some(project => project.id === projectId)),
      read: projectId => codexOwnerBindings.controls.state(projectId),
      act: (projectId, request) => codexOwnerBindings.controls.act(projectId, request),
    })

    // The Apps launcher backend (`/api/app/projects/<id>/launcher[*]`). The Apps
    // tab is a shipped builtin (`tabs/registry.ts:109-114`) and `app_tabs_surface`
    // above IS served, so the tab renders and taps through — into a screen whose
    // every call 404'd, because `createAppLauncherSurface` had no non-test call
    // site anywhere (ISSUES #447). The screen ships complete: a grid, a rename
    // modal, drag-reorder, and a client calling all four routes
    // (`app/lib/launcher-client.ts:79,89,97,109`).
    //
    // Backed by SQLite, NOT the in-memory store. Mounting against the in-memory
    // one would have swapped the 404 for a worse failure — a rename or a
    // drag-reorder that silently forgets itself on the next gateway restart. The
    // 404 was at least honest about being broken.
    //
    // The seed is a GETTER over `coresState` for the same reason the tabs surface
    // above uses one: reading it at composition time would latch `null` forever
    // and every project's grid would fall back to the static default, never
    // showing an actually-installed Core.
    const appLauncherSurface = createAppLauncherSurface({
      store: new SqliteProjectLauncherStore(db, {
        seedProvider: () =>
          coresState === null ? DEFAULT_LAUNCHER_SEED : deriveLauncherSeedFromBundledCores(coresState),
      }),
      auth: appOwnerAuth,
    })

    // P1b — Tasks tab backend (`/api/app/projects/<id>/tasks*`) + chat upload
    // surface (`/api/app/upload`), the remaining app-API endpoints the React UI
    // calls. Codex r1 [P2]×2: the tabs resolver now SHOWS the Tasks tab and the
    // composer SHOWS the attachment button, so their backends must exist or those
    // controls 404. Reads + writes THE `canonicalTaskStore` built above — the
    // same object the agent's `cores/free/tasks` backend and
    // `composition.tasks.store` hold, so a task created from the Tasks tab
    // fires the subscribers `tasksModule.init` attached. It used to build its
    // own `new TaskStore(db)`, which shared the table and nothing else.
    const appTasksSurface = createAppTasksSurface({ store: canonicalTaskStore, auth: appOwnerAuth })
    // Project reminders backend (`/api/app/projects/<id>/reminders[…]`) — the
    // sibling of the Tasks surface above, and until now the one that was never
    // handed to the graph. A complete client ships against it
    // (`app/lib/reminders-client.ts` list/create/snooze/cancel behind
    // `app/app/projects/[id]/reminders.tsx`), and the reminder push tap
    // deep-links straight to that screen (`app/lib/push-deep-link-dispatch.ts`),
    // so every one of those calls answered 404.
    //
    // Unlike `canonicalTaskStore`, a second `ReminderStore` is not a second
    // source of truth: the class is a stateless wrapper over the ProjectDb
    // handle (`reminders/store.ts:152-153` — one `db` field, no in-memory
    // subscribers), so this instance and the reminders module's own
    // (`gateway/composition/build-core-modules.ts:368`) read and write the same
    // rows. The composer already relies on that at two other call sites.
    //
    // `convertReminderToTask` is deliberately left unwired: the adapter lives on
    // the Reminders Core backend built in `gateway/cores/mount-open-cores.ts:302`,
    // which is not in this closure. Per `app-reminders-surface.ts:96-102` the
    // route then answers 501 `not_implemented` — a defined answer the client can
    // render, rather than the 404 it gets today. The other four verbs are live.
    const appRemindersSurface = createAppRemindersSurface({
      store: new ReminderStore(db),
      auth: appOwnerAuth,
    })
    // Device push-token registration (`/api/app/devices/{register,unregister}`).
    // `app/lib/push.ts:143,177` calls both on every sign-in and sign-out, so
    // while this was unmounted NO device could ever register and the
    // `device_push_tokens` table stayed empty on every install.
    //
    // ONE store instance, shared with the delivery half (the push transport is
    // built earlier, above the reminder outbound that feeds it), so the rows the
    // register route writes are literally the rows a notification is sent to.
    const appDevicesSurface = createAppDevicesSurface({
      store: devicePushTokens,
      auth: appOwnerAuth,
    })
    // M2 task 5 — voice-note ASR. TWO backends behind one seam — local
    // whisper.cpp and the hosted OpenAI endpoint — and the owner's SETTING says
    // which one runs (`instance_metadata.transcription_backend`, migration
    // 0111). Neither is preferred by the code: the local-wins precedence that
    // used to live in `resolveTranscriber` is deleted, because it made an
    // OpenAI key unreachable on a box with local installed.
    //
    // Resolved PER CALL, not once at boot: both the choice and "Install local
    // Whisper" are controls in the running app, so a box that had no transcriber
    // a minute ago must start transcribing the moment the setting changes or the
    // download lands — without a restart. The probe is a couple of `existsSync`
    // calls plus one indexed row read, against a request that is about to spend
    // seconds in an ASR subprocess, so it costs nothing measurable.
    //
    // The seam is therefore ALWAYS wired (it was previously omitted on a keyless
    // box, which would have frozen that box as untranscribable for the life of
    // the process); it returns null when no backend resolves, exactly as a
    // failed transcription does, and no sidecar is written.
    const openAiTranscriptionKeys = new OpenAiKeyStore({
      store: projectCredentialStore,
      owner_slug: asOwnerHandle(project_slug),
      env,
      // The SHARED OpenAI credential, so the key the owner pasted once (for
      // semantic memory) also transcribes his voice notes — he should not have
      // to paste the same secret twice. Same lazy thunk the GBrain embedder
      // wiring uses (`open/wiring/memory.ts`), and lazy for the same reason:
      // the composer runs ONCE at boot but the key is captured later, over the
      // already-running server, so an eager read would miss every freshly
      // pasted key until a restart.
      resolveSharedKey: () =>
        resolveOnboardingOpenAiKey({ db, owner_home, owner_handle, project_slug }),
    })
    // ONE voice-note transcriber for every surface that receives audio: the web
    // chat's upload route and a connected Telegram chat both call it, so both use
    // the backend the owner chose in Settings and both log the same way.
    const transcribeVoiceNote = async (i: {
      bytes: Uint8Array
      content_type: string
      hash: string
    }): Promise<string | null> => {
      const backend = resolveTranscriber({
        env,
        neutron_home: owner_home,
        choice: readTranscriptionBackend(db, project_slug),
        openai_api_key: await openAiTranscriptionKeys.resolve(),
      })
      if (backend.client === null) {
        // NOT silent. A voice note that produces no transcript because the
        // box is unconfigured, or because both backends are set up and nobody
        // has said which to use, is otherwise indistinguishable from a
        // transcription that simply failed.
        log.warn('voice_transcription_unconfigured', {
          reason: backend.reason ?? 'unconfigured',
          hash: i.hash,
        })
        return null
      }
      const r = await backend.client.transcribe({
        bytes: i.bytes,
        content_type: i.content_type,
      })
      if (!r.ok) {
        log.warn('voice_transcription_failed', {
          backend: backend.kind,
          ...(backend.model_id !== undefined ? { model: backend.model_id } : {}),
          code: r.code,
          ...(r.status !== undefined ? { status: r.status } : {}),
          hash: i.hash,
        })
        return null
      }
      const t = r.text.trim()
      return t.length > 0 ? t : null
    }
    const appUploadSurface = createAppUploadSurface({
      auth: appOwnerAuth,
      project_slug,
      owner_home,
      transcribeAudio: transcribeVoiceNote,
    })

    // The Settings-tab installer for the local backend. ONE machine-scoped
    // installer instance so a second click joins the running download rather
    // than racing it.
    const whisperInstaller = new WhisperInstaller({
      neutron_home: owner_home,
      free_bytes: freeBytesAt,
    })
    // Is a Kimi K3 key usable RIGHT NOW? Defined once and shared by the settings
    // pane (which greys the K3 tier without one) and the trident wiring below
    // (which decides whether the panelist runs at all) — see the long note at
    // `resolve_kimi_configured` for why the export side effect is load-bearing.
    // One function, so the pane can never claim a capability the build lacks.
    // Global scope: a Kimi subscription is one account for the whole install, not
    // a per-project token. Named once and shared by the two readers below, so the
    // reviewer and the usage gauge cannot end up asking different questions about
    // the same key.
    const kimiKeyLookup = (): string | null => {
      const found = projectCredentialStore.resolve(
        asOwnerHandle(owner_handle),
        undefined,
        KIMI_CREDENTIAL_SERVICE,
      )
      return found?.plaintext ?? null
    }
    const kimiConfigured = (): boolean => ensureKimiKeyExported(env, kimiKeyLookup)
    // The read/write pair for the per-phase build models. Read PER REQUEST, like
    // the transcription choice beside it: the setting is a live control, so a
    // change must reach the next build with no restart and no cache to go stale.
    const tridentPhaseModelsSurface = createTridentPhaseModelsSurface({
      auth: appOwnerAuth,
      read: (scope) => readTridentPhaseModelsWithRejected(db, scope),
      write: (scope, input) => writeTridentPhaseModels(db, scope, input),
      // THE SAME RESOLVERS THE BUILD USES (`kimiConfigured` below is this exact
      // function). A pane that answered "available" from its own notion of
      // configured would grey the wrong option — or worse, offer a tier whose
      // build then never happens for a reason the owner cannot see.
      //
      // ALL THREE PRECONDITIONS OF "CAN CODEX RUN HERE", because the wrapper hard-fails
      // on each of them and every failure looks the same downstream — a build that
      // never happened: exit 10 with no credential, exit 11 with no `codex` on PATH,
      // exit 3 `CODEX_BUILD_NO_PERL` with no `perl` (`trident/codex-build.sh` bounds
      // every network call with `perl -e alarm`, which the `-slim` and Alpine base
      // images do not ship). Each answer NAMES THE MISSING PIECE: an owner told "needs
      // a Codex connection" on a box with a healthy login runs `codex login`, watches
      // it succeed, and is exactly where they started.
      //
      // WHOSE PATH IS SCANNED. The wrapper is exec'd by the `claude` REPL child, not
      // by this process — so the answer is only right if the child's PATH is this
      // one. It is: the REPL substrate LAYERS its `env` option on top of `process.env`
      // (`runtime/adapters/claude-code/index.ts:83-94`) and no caller in this repo
      // puts `PATH` in that layer (`build-gbrain-memory.ts:752` is the only PATH
      // override, and it is a different subprocess). A future caller that DID override
      // it would have to update this answer with it — hence the note rather than a
      // silent assumption.
      connections: () => {
        // START a probe and read the DURABLE verdict. The pane's answer must stay
        // synchronous (`resolveActiveCodexHome` is synchronous by contract), so
        // this cannot await: it kicks the TTL-throttled probe fire-and-forget and
        // reads the `unauthorized` cooldown the previous one wrote. The pane
        // polls, so the second load carries the answer — and the answer survives
        // a restart, unlike an in-process cache.
        codexCredentialService.kickSeatLiveness(asOwnerHandle(owner_handle))
        return {
          codex: codexExecutorAvailability({
            codexHome: codexCredentialService.resolveActiveCodexHome(asOwnerHandle(owner_handle)),
            env,
            seatsRevoked: codexCredentialService.everySeatRevoked(asOwnerHandle(owner_handle)),
          }),
          kimi: kimiConfigured(),
        }
      },
    })
    const voiceTranscriptionSurface = createVoiceTranscriptionSurface({
      auth: appOwnerAuth,
      installer: whisperInstaller,
      neutron_home: owner_home,
      env,
      // Read per request, not captured once: the choice is a control in the
      // running app, so flipping it must take effect on the very next voice
      // note — no restart, no cache to go stale.
      readChoice: () => readTranscriptionBackend(db, project_slug),
      writeChoice: (backend) => writeTranscriptionBackend(db, project_slug, backend),
      keys: openAiTranscriptionKeys,
    })
    const emailDigestSurface = createEmailDigestSettingsSurface({
      auth: appOwnerAuth,
      readEnabled: () => readEmailDigestEnabled(db, project_slug),
      writeEnabled: (enabled) => writeEmailDigestEnabled(db, project_slug, enabled),
    })

    // O5 (world-class-refactor) — read-only diagnostics surface. Composes
    // EXISTING per-instance state (gbrain latch, credential-pool health, REPL
    // registry, cron last-fire, import jobs, recent events) into ONE owner-gated
    // report so "why is memory / chat / import broken?" is answerable without
    // journalctl. Additive + read-only: no writes, no degrade-decision changes,
    // and (unlike the unmounted app-admin surface) it exposes NO side-effectful
    // route. The `diagnostics` closure runs at request time — `db`,
    // `project_slug`, `owner_home`, `llmPool` are all captured here; the
    // credential pool is in-process-only state the CLI (`neutron doctor`) cannot
    // see, so it reads the on-disk subset instead.
    //
    // App remote diagnostics — the SAME surface also owns
    // `/api/app/admin/diagnostics/reports`, where the owner's mobile app
    // delivers its own JS error reports so a phone failure is diagnosable
    // WITHOUT a USB cable and without any third-party service. Reports land in
    // `<owner_home>/diagnostics/client-reports.jsonl`, bounded by record count,
    // redacted of anything credential-shaped on arrival.
    const appDiagnosticsSurface = createAppDiagnosticsSurface({
      auth: appOwnerAuth,
      project_slug,
      client_reports: new FileClientReportStore({
        path: joinPath(owner_home, 'diagnostics', 'client-reports.jsonl'),
      }),
      diagnostics: () =>
        composeDiagnostics(
          buildInstanceDiagnosticsSources({
            db,
            project_slug,
            owner_home,
            credentialPool: llmPool,
          }),
        ),
    })

    // P5.7 admin surface (`/api/app/admin/*`) — gateway restart, GBrain browse,
    // installed-connectors list. Settings routes to the Admin screen
    // (`app/app/settings.tsx:362`) and `app/lib/admin-client.ts:289-306` calls
    // all three; unmounted, they 404 while the diagnostics pane beside them
    // answers, which reads as a broken screen rather than a missing one.
    //
    // Ladder position makes this safe to add: `appDiagnostics` is declared
    // BEFORE `appAdmin` in `gateway/http/route-slots.ts:600-621`, so
    // `/api/app/admin/diagnostics[…]` is still claimed by the diagnostics
    // surface and never reaches this one's `unknown_admin_route` 404.
    //
    // Two dependency groups are deliberately left unwired, and both degrade to a
    // DEFINED answer rather than a 404 (`app-admin-surface.ts:101-148`):
    //   - `projectBackupStore` / `platform` → the `/project-backup/*` family
    //     answers `{ configured: false }` so the Admin UI hides its Backup tab.
    //     A store now EXISTS in this closure (`projectBackupStore` below, built
    //     for `app_backups_surface`), so this is a deliberate hold rather than a
    //     missing dependency: that family is backup CONFIGURATION — remote
    //     setup, schedule, backup-now — a separate feature from the restore UI
    //     this change wires, with its own client and its own acceptance. Wiring
    //     it here would flip those routes live untested. It stays listed as
    //     unwired until it gets its own change.
    //   - `mintReauthStartToken` → `max-oauth/mint-reauth-token` answers 503
    //     `reauth_not_configured`. That flow is the hosted overlay's, minted in
    //     its own boot shell; a single-owner install has no identity host to
    //     bounce through.
    // `tier: 'open'` is passed explicitly rather than relying on the default, so
    // the restart route self-signals SIGTERM and the install's service manager
    // brings the process back — the behaviour `gateway/http/cores-surface.ts:283`
    // already tells the owner to expect after installing a Core.
    const appAdminSurface = createAppAdminSurface({
      auth: appOwnerAuth,
      owner_home,
      project_slug,
      tier: 'open',
      coresStore: new CoreInstallationsStore({ db }),
      memoryStore: gbrainMemory.memoryStore,
    })
    // Persona editor (`/api/app/persona/*`) — the Personality pane inside that
    // same Admin screen (`app/features/admin/PersonalityPane.tsx` via
    // `app/lib/admin-personality-client.ts:101,111,128,144`). Reads and writes
    // `<owner_home>/persona/{SOUL,USER,priority-map}.md`, the three files
    // onboarding's persona-gen commits. Path-disjoint from `/api/app/admin/*`,
    // so mounting it shadows nothing.
    //
    // `onReload` / `onRestartFromScratch` stay unwired, as the surface's own
    // docs describe: there is no persona cache to invalidate today
    // (`admin-personality-surface.ts:39-46`), and restart-from-scratch reports
    // `onboarding_reset: false` so the client can say what it did and did not do.
    const appPersonaSurface = createAdminPersonalitySurface({
      auth: appOwnerAuth,
      owner_home,
      project_slug,
    })
    // P7.4 project backups + snapshot restore
    // (`/api/app/projects/<id>/backups[…]`, `POST .../backups/restore`) — the
    // screen the project settings drawer routes to
    // (`app/app/projects/[id]/backups.tsx` via `app/lib/backups-client.ts`).
    // Every one of those calls 404'd, with ONE exception that was worse than a
    // 404: restore. It used to POST the bare `/api/app/projects/<id>/restore`,
    // which the SERVED `appProjects` rung claims for UN-ARCHIVING a project and
    // wins (it is earlier in the ladder) — so tapping "restore this snapshot"
    // un-archived the project and reported success. The route is now nested at
    // `.../backups/restore`, disjoint by shape from anything `appProjects`
    // claims; `open/__tests__/app-surfaces-served.test.ts` drives both paths
    // through the real router and pins which handler each one reaches.
    //
    // `ProjectBackupStore` is a stateless wrapper over the platform adapter plus
    // the on-disk per-project git dirs (`gateway/git/project-backup-store.ts:397`
    // — it holds no DB handle and no cross-request state beyond its own
    // in-flight mutexes), so constructing one here is not a second source of
    // truth. `resolveProjectRoot` is left at its default,
    // `<owner_home>/Projects/<project_id>`, which is where the single-owner
    // install actually keeps projects.
    //
    // Degraded hosts stay defined rather than broken: with no `git` binary the
    // store's probe fails and the routes answer `RestoreUnavailableError` → 503
    // (`app-backups-surface.ts` `jsonForError`), not a 404 and not a crash.
    const appBackupsSurface = createAppBackupsSurface({
      auth: appOwnerAuth,
      project_slug,
      store: projectBackupStore,
    })
    const projectBackupScheduler = new ProjectBackupScheduler({
      ...options.projectBackupScheduler,
      store: projectBackupStore,
      enumerateProjects: () => enumerateVaultProjects(owner_home),
    })
    loopRegistry.register(projectBackupScheduler.describe())
    projectBackupScheduler.start()
    realmodeCleanups.push(async () => {
      await projectBackupScheduler.stop()
      await projectBackupStore.drain()
    })

    // Operator recovery for a hard-capped or channel-wedged REPL. The registry
    // path comes from the same derivation the supervised substrate uses, while
    // the per-boot app token keeps this force-respawn endpoint privileged.
    const replRegistryPath = deriveReplSupervisionPaths(owner_home).replRegistryPath
    const parentTerminationOptions = {
      authority: options.nativeHostRecoveryAuthority, stateRoot: projectBuildStateRoot, admission: projectAdmission,
      runs: new TridentRunStore(db), attempts: new TridentAttemptLedger(db),
      projectIdForRun: (run: { project_slug: string }) => workBoardProjectIdForKey(project_slug, run.project_slug) ?? null,
      listProjectIds,
    }
    const adminRespawnSurface = createAdminRespawnSurface({
      prepareNativeParentTermination: raw => prepareNativeParentTermination(parentTerminationOptions, raw),
      consumeNativeParentTermination: raw => consumeNativeParentTermination(parentTerminationOptions, raw),
      preparePlannerConversationQuarantine: async raw => {
        const { prepareNeverAdmittedPlanner } = await import('./wiring/never-admitted-planner-retirement.ts')
        return prepareNeverAdmittedPlanner({ authority: options.nativeHostRecoveryAuthority,
          stateRoot: projectBuildStateRoot, admission: projectAdmission,
          runs: new TridentRunStore(db), attempts: new TridentAttemptLedger(db),
          projectIdForRun: run => workBoardProjectIdForKey(project_slug, run.project_slug) ?? null, listProjectIds,
        }, raw)
      },
      retirePlannerAuthority: async raw => {
        const { retirePlannerAuthority } = await import('./wiring/planner-authority-retirement.ts')
        return retirePlannerAuthority({ authority: options.nativeHostRecoveryAuthority,
          stateRoot: projectBuildStateRoot, admission: projectAdmission,
          runs: new TridentRunStore(db), attempts: new TridentAttemptLedger(db),
          projectIdForRun: run => workBoardProjectIdForKey(project_slug, run.project_slug) ?? null,
          listProjectIds,
        }, raw)
      },
      reconcileTerminatedChat: async raw => {
        const { reconcileTerminatedProjectChat } = await import('./wiring/reconcile-host-terminated-chat.ts')
        return reconcileTerminatedProjectChat(raw, { admission: projectAdmission, projectIds: listProjectIds,
          authority: options.nativeHostRecoveryAuthority, reconcile: reconcileTerminatedChat })
      },
      gatewayToken: appWsToken,
      respawn: (sessionKey) => respawnSupervisedSession(replRegistryPath, sessionKey),
      authorizeCapRearm: authorization => verifyCapRearmAuthorization(authorization, options.nativeHostRecoveryAuthority) !== undefined,
      rearmCap: async authorization => {
        const request = verifyCapRearmAuthorization(authorization, options.nativeHostRecoveryAuthority)
        if (!request) return false
        return rearmLiveAgentCap(request, () => {
          if (!verifyCapRearmAuthorization(authorization, options.nativeHostRecoveryAuthority)) return false
          // Resolve canonical scope again at the locked mutation, after asynchronous
          // credential resolution. A cap release never releases workflow ownership.
          if (request.projectId !== null && !listProjectIds().includes(request.projectId)) return false
          const scope = projectAdmission.scopeFor(request.projectId)
          return projectAdmission.maintenance.inspect(scope)?.phase === 'open'
            && !projectAdmission.maintenance.hasPreparedHostTermination(scope)
            && !projectAdmission.listLeases().some(lease => lease.scope.projectId === request.projectId)
        })
      },
    })

    // P1b — app-ws CHAT surface (`/ws/app/chat` + `/api/app/chat/send`), the
    // SINGLE chat transport the served React client uses
    // (`chat-react/config.ts` → `WebChatSession({url: /ws/app/chat})`). Both
    // onboarding (engine) and steady-state (live agent) turns flow through this
    // one surface — there is no second chat socket. An inbound app-ws user
    // message runs the onboarding engine while onboarding is active, else a real
    // `buildLiveAgentTurn`, and the reply fans back out over the app-ws registry.
    // Same Path A localhost-trust auth resolver as docs/admin. Single code path;
    // Managed layers its own auth as the wrapper.
    const appWsRegistry = new InMemoryAppWsSessionRegistry()

    // THE APPROVAL MANAGER, built HERE and handed to the graph rather than built by
    // it. Two surfaces need the same one: the graph's Cores/tool approvals, and the
    // MCP-server settings surface below. `build-core-modules` reuses a caller-supplied
    // manager exactly as it already reuses a caller-supplied `ChannelRouter`, so there
    // is ONE instance over `tool_approvals` — a second would have its own in-memory
    // waiter map and the two would disagree about which decisions are still pending.
    const approvalNotifier = buildAppWsApprovalNotifier({
      registry: appWsRegistry,
      announce_tools: new Set<string>(),
      ttl_ms: APPROVAL_DEFAULT_TTL_MS,
    })
    const approvalManager = new ApprovalManager(db, approvalNotifier)

    // The owner's installable MCP servers. Joins three stores — the installed list in
    // `instance_metadata` (0120), the env secrets in the encrypted credential store,
    // and the durable grants in `tool_approvals` — and hands the intersection to the
    // live-chat spawn through the `mcpServerStoreHolder` bound here.
    //
    // BINDING THIS IS THE WHOLE FEATURE. The store, the surface and the substrate
    // plumbing are each correct on their own with this line missing, and the owner
    // would install a server that never appeared in his session: the
    // built-but-never-wired failure this repo keeps hitting. Pinned by
    // `open/__tests__/open-mcp-servers-wiring.test.ts` against the REAL composer.
    const mcpServerStore = new OwnerMcpServerStore({
      db,
      project_slug,
      credentials: projectCredentialStore,
      owner_slug: asOwnerHandle(project_slug),
      // A getter: the graph's manager is THIS instance, but reading it as a value
      // here would still be correct only by accident if that ever changed.
      approvals: () => approvalManager,
      // WIRED HERE FOR THE SAME REASON `approvals` IS. Revoking a grant is durable and
      // immediate; the SUBPROCESS spawned under the old answer is not. The spawn path's
      // freshness guard retires it on the next dispatch, which for an idle session can
      // be hours, so a revoked server's stdio child kept running with the environment —
      // and any secret — it was handed. The store cannot reach the REPL pool itself
      // (persistence layer to runtime adapter; the layering gate is right to refuse
      // that edge), so the composer, which owns both, connects them. Without this line
      // the seam exists and nothing calls it: built-but-never-wired.
      onRevoked: async () => {
        await codexOwnerBindings.retireRevokedMcpServers()
        const { evicted, poisoned } = await evictWarmReplsForMcpSurfaceChange()
        if (evicted > 0 || poisoned > 0) {
          log.info('mcp_revocation_retired_warm_repls', { evicted, poisoned })
        }
      },
    })
    mcpServerStoreHolder.store = mcpServerStore
    const appMcpServersSurface = createAppMcpServersSurface({
      auth: appOwnerAuth,
      store: mcpServerStore,
    })

    // FIX 1 (P2 follow-up to #84) — live project-rail refresh. The served
    // `/chat` HTML injects the project list ONCE at page-load; a brand-new owner
    // bootstraps with NONE, and when onboarding CREATES projects in the SAME
    // session there was no signal to refresh — the Documents/Tasks/Admin tabs
    // only appeared after a manual reload. We snapshot the project set and, after
    // each onboarding turn, fan a `projects_changed` frame over the owner's
    // app-ws topic whenever the set changed. `lastProjectsSnapshot` starts null;
    // the FIRST observation (taken at session open, after the page already
    // bootstrapped with the then-current set) only seeds the baseline so we emit
    // on real CHANGES, never on the initial load.
    let lastProjectsSnapshot: string | null = null
    const buildProjectsChangedFrame = async (device_id?: string): Promise<AppWsOutboundProjectsChanged> => {
      const projects = readProjectRows()
      // The registry withholds synthetic receipt ids from this device-aware reader.
      if (device_id !== undefined) {
        try {
          const counts = await projectSettingsStore.list(project_slug, OWNER_USER_ID, device_id)
          for (const project of projects) {
            const count = counts.find((row) => row.id === project.id)?.unread_count
            if (count !== undefined && count !== null) project.unread = count
          }
        } catch {
          // A failed device read leaves unread unknown; the other rail fields survive.
        }
      }
      return {
        v: 1,
        type: 'projects_changed',
        projects,
        active_project_id: projects.length > 0 ? projects[0]!.id : null,
        ts: Date.now(),
      }
    }
    // The project rail is a CROSS-PROJECT concern, but the served web client
    // opens ONE socket scoped to whichever project it is viewing
    // (`app:<user>:<project>` — `appWsProjectTopicId`); General stays on the
    // user-scoped `app:<user>` topic. A rail refresh fanned ONLY to the
    // user-scoped topic therefore never reaches a client that is currently
    // inside a project — the new project would only appear after a reload. This
    // is exactly the "Create Project from inside a project → rail doesn't update
    // until reload" bug (#132 wired the fan, but only to `app:<user>`; onboarding
    // masked it because onboarding runs on General). Fan the frame to the base
    // topic AND every live per-project topic for this user so the rail updates
    // live regardless of which project socket is active. The registry is keyed by
    // exact topic string and each web socket lives on exactly one topic, so no
    // socket receives the frame twice.
    const fanProjectsChanged = (user_id: string): void => {
      const base = appWsTopicId(user_id)
      for (const topic of appWsRegistry.topics()) {
        if (topic === base || topic.startsWith(`${base}:`)) {
          fireAndForget('composer.project-rail', appWsRegistry.sendEach(topic, buildProjectsChangedFrame))
        }
      }
    }
    const emitProjectsChangedIfChanged = (user_id: string): void => {
      const snapshot = JSON.stringify(readProjectRows())
      if (lastProjectsSnapshot === null) {
        lastProjectsSnapshot = snapshot
        return
      }
      if (snapshot === lastProjectsSnapshot) return
      lastProjectsSnapshot = snapshot
      fanProjectsChanged(user_id)
    }
    // Unconditional fan — a KNOWN mutation (the create-project capability) just
    // changed the project set, so always push the fresh snapshot (and reseed the
    // diff baseline) rather than relying on the post-turn diff probe, which
    // would no-op on a skip-import owner whose first action is "Create Project"
    // (baseline still null → diff path swallows the first emit).
    const emitProjectsChangedNow = (user_id: string): void => {
      lastProjectsSnapshot = JSON.stringify(readProjectRows())
      fanProjectsChanged(user_id)
    }
    // One-shot onboarding-complete signal for the web client (Managed post-
    // onboarding claim redirect). Fanned to the base topic AND every live per-
    // project topic — same topology as `fanProjectsChanged` — so it reaches the
    // client regardless of which project socket is active. The frame carries no
    // redirect target; the client reads the claim URL (if any) from its page
    // bootstrap, so on Open self-host it simply no-ops.
    // Returns whether the frame was DELIVERED to at least one live socket (the
    // registry `send` returns true iff a device received it). The finalizer uses
    // this to stamp the durable at-most-once handoff marker ONLY on a real live
    // delivery — a fan that reaches zero sockets (finalize with the tab closed)
    // returns false so the marker stays null and the reconnect-recovery replay
    // can still recover the signal exactly once.
    const fanOnboardingCompleted = (user_id: string): boolean => {
      fireAndForget('onboarding.retire-setup', retireSetup())
      const frame: AppWsOutboundOnboardingCompleted = {
        v: 1,
        type: 'onboarding_completed',
        ts: Date.now(),
      }
      const base = appWsTopicId(user_id)
      const scopedPrefix = `${base}:`
      let delivered = appWsRegistry.send(base, frame)
      for (const topic of appWsRegistry.topics()) {
        if (topic.startsWith(scopedPrefix) && appWsRegistry.send(topic, frame)) {
          delivered = true
        }
      }
      return delivered
    }

    // Work Board (Phase 1a) — the per-project live work-tracking board that
    // doubles as the orchestrator's EXTERNAL memory. ONE canonical store shared
    // by the agent `work_board_*` tools (build-core-modules), the HTTP surface
    // (createWorkBoardSurface below), and the per-turn injection seam — so every
    // mutation, agent OR human, runs ONE code path and fires ONE
    // `work_board_changed` full-snapshot push to the owner's app-ws topic. The
    // push is best-effort (the registry `send` is non-throwing; the wrapper
    // guards the snapshot read) so it can never roll back a committed write.
    // Item 1 — a thin trident run store over the SAME `db` the loop reads, so the
    // board push (below) + the HTTP GET surface can derive each bound item's live
    // phase/round/elapsed/stalled from its `linked_run_id`'s `code_trident_runs`
    // row. Stateless wrapper — a second instance elsewhere is harmless.
    const boardRunStore = new TridentRunStore(db)
    const reconcileNativeDispatches = async () => {
      // Accounting is independent of result recovery and remains eligible after
      // successful child admission was released. Failures never veto recovery.
      try {
        await reconcileClaudeNativeUsage({ attempts: new TridentAttemptLedger(db), ownerHandle: projectAdmission.ownerHandle,
          runs: boardRunStore, projectIdForRun: run => workBoardProjectIdForKey(project_slug, run.project_slug) ?? null,
          event: (runId, stage, meta) => boardRunStore.recordStageEvent(runId, stage, meta) })
      } catch { log.warn('native_usage_reconciliation_unavailable') }
      const result = await reconcileClaudeNativeDispatches({
        stateRoot: projectBuildStateRoot, admission: projectAdmission, runs: boardRunStore,
        attempts: new TridentAttemptLedger(db), listProjectIds,
        projectIdForRun: run => workBoardProjectIdForKey(project_slug, run.project_slug) ?? null,
      })
      if (result.status === 'unavailable') log.warn('native_dispatch_reconciliation_unavailable')
      else if (result.released > 0) log.info('native_dispatch_leases_reconciled', result)
    }
    // Includes terminal runs excluded by the workflow tick: a signed original
    // refusal or an authenticated request's validated late result can release.
    // Terminal status alone never does.
    await reconcileNativeDispatches()
    // #1237 — RESTART RECONCILIATION of build leases, ONCE, before any loop that
    // could create, advance or terminalize a run starts (the tick loop, the hold
    // drain, the work-wakeup sweep). A lease naming a terminal or missing run is
    // released; a live run with no lease is re-leased when its scope is open, and
    // counted + warned when it is fenced (the maintenance census must read it busy).
    const admissionReconciled = await reconcileBuildLeases({
      admission: projectAdmission,
      runs: boardRunStore,
      projectIdForRun: (run) => workBoardProjectIdForKey(project_slug, run.project_slug) ?? null,
    })
    log.info('project_admission_reconciled', { ...admissionReconciled })
    const projectBuildStateReaper = new SupervisedLoop({
      name: 'project-build-state-reaper',
      intervalMs: PROJECT_BUILD_STATE_REAP_INTERVAL_MS,
      immediate: true,
      tick: async () => {
        const removed = await reapProjectBuildState({ stateRoot: projectBuildStateRoot, runs: boardRunStore,
          nativeChildren: () => projectAdmission.listLeases('liveChild') })
        if (removed.length > 0) log.info('project_build_state_reaped', { count: removed.length })
      },
      onError: (_name, error) => log.error('project_build_state_reap_failed', { error: String(error) }),
    })
    loopRegistry.register(projectBuildStateReaper.describe())
    projectBuildStateReaper.start()
    realmodeCleanups.push(() => projectBuildStateReaper.stop())
    // §F6a — the board X-cancel/delete terminal-write CHOKEPOINT. Deleting a card
    // bound to a LIVE build cancels its run through `terminate()`, which fires the
    // SAME terminal-observer chain (delivery + board reconcile) the tick loop fires
    // for a loop-reaped run — the fix for the old bypass that flipped `phase` but
    // ran no observers. Late-bound: the durable delivery sink (`tridentDeliverySink`)
    // is built later in `wireAppWs`, so the terminator is bound below once it exists
    // (mirrors the `dispatchBoardHolder` two-phase seam). Every runtime DELETE lands
    // long after composition, so the holder is always bound by request time.
    // The run-access facade the work-board surface reads: live-progress reads +
    // the item-3 delete-cancel, now routed through the chokepoint when bound.
    const boardRunAccess = {
      get: (id: string): TridentRun | null => boardRunStore.get(id),
      latestHeartbeatAt: (id: string): string | null => boardRunStore.latestHeartbeatAt(id),
      quotaWaitEvents: (id: string) => boardRunStore.quotaWaitEvents(id),
      update: (id: string, patch: { phase: TridentRun['phase'] }): Promise<unknown> =>
        boardRunStore.update(id, patch),
      terminate: async (id: string, phase: TridentRun['phase'], reason?: string): Promise<{ won: boolean }> => {
        const pending = boardTerminatorHolder.deref((t) =>
          t.terminate(id, phase, { ...(reason !== undefined ? { reason } : {}) }),
        )
        // No terminator bound (board-less / observer-less boot): the bare
        // unconditional update always writes — pre-F6a behaviour → report won. It
        // also does NOT retract a stale `subagent_status='running'` (only
        // `terminalTransition` does), so such a boot can leave a cancelled run
        // reading as in-flight. Unreachable here in practice: the holder below is
        // bound unconditionally.
        if (pending === undefined) {
          await boardRunStore.update(id, { phase })
          return { won: true }
        }
        // Bound: report whether the ATOMIC transition actually landed, so the
        // delete surface only claims a cancellation it truly performed (Codex r3).
        return { won: (await pending).won }
      },
    }
    // `changedKey` is the storage key of the board that mutated. List + push THAT
    // project's snapshot (not one shared board) and tag the frame with the
    // per-project `project_id` so the clients' per-project filter applies it to the
    // right view; General (key === the owner slug) → no tag (the clients' "no
    // project_id = this/General board" broadcast). Extracted as a named fn so the
    // store's `onChange` AND the M1 run-transition fan (`on_run_transition`, which
    // pushes on each inner-workflow checkpoint) share ONE snapshot-build path.
    const fanWorkBoardChanged = (changedKey: string): void => {
      try {
        const nowMs = Date.now()
        const framePid = workBoardProjectIdForKey(project_slug, changedKey)
        const frame: AppWsOutboundWorkBoardChanged = {
          v: 1,
          type: 'work_board_changed',
          items: deriveInlineActivity(workBoardStore.list(changedKey), framePid).map((it) => {
            // Item 1 — attach the bound run's live progress (null when unbound).
            const run_progress = runProgressForItem(
              it,
              (id) => boardRunStore.get(id),
              nowMs,
              undefined,
              (id) => boardRunStore.latestHeartbeatAt(id),
              (id) => boardRunStore.quotaWaitEvents(id),
            )
            return {
              id: it.id,
              title: it.title,
              recovery_refusal: it.recovery_refusal ?? null,
              status: it.status,
              sort_order: it.sort_order,
              design_doc_ref: it.design_doc_ref,
              inline_active: it.inline_active,
              linked_run_id: it.linked_run_id,
              created_at: it.created_at,
              updated_at: it.updated_at,
              completed_at: it.completed_at,
              ...(run_progress !== null ? { run_progress } : {}),
            }
          }),
          ...(framePid !== undefined ? { project_id: framePid } : {}),
          ts: nowMs,
        }
        // FAN TO THE BASE TOPIC **AND** EVERY LIVE PER-PROJECT TOPIC.
        //
        // THE DEFECT: this addressed the snapshot to `appWsTopicId(OWNER)` — the
        // BASE topic — and only that. A board open on a project lives on
        // `<base>:<project_id>`, so the snapshot never reached it and the pane
        // only ever changed on a manual reload (which re-fetches over HTTP).
        //
        // The `activity_event` fan a few hundred lines below has ALWAYS done this
        // correctly (base + every scoped topic). That asymmetry is exactly what
        // the owner saw on 2026-08-11: the activity dot pulsed while the board sat
        // dead, because the two frames travel different paths and only one of them
        // was addressed to where he was looking. He reported it as "the work board
        // is not responding at all to realtime changes" — including a `clear` that
        // appeared only after a refresh.
        //
        // Widening the fan cannot cross-apply one board onto another: every client
        // re-checks the frame's `project_id` tag against its own view before
        // applying it (`app/lib/work-board-live.ts` `decodeWorkBoardFrame`,
        // `WorkBoardTab.tsx`), and each socket lives on exactly one topic, so
        // nothing receives the frame twice.
        const base = appWsTopicId(OWNER_USER_ID)
        const scopedPrefix = `${base}:`
        appWsRegistry.send(base, frame)
        for (const topic of appWsRegistry.topics()) {
          if (topic.startsWith(scopedPrefix)) appWsRegistry.send(topic, frame)
        }
      } catch (err) {
        log.warn('work_board_push_failed', {
          project: changedKey,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    const workBoardStore = new WorkBoardStore(db, {
      onChange: (changedKey: string): void => fanWorkBoardChanged(changedKey),
      // SAFETY INVARIANT — nothing may mark an item done while its build runs.
      // `boardRunStore` is the same store the tick loop reconciles from, so this
      // reads the one authoritative row. A run that has VANISHED (get → null)
      // counts as not-live: it cannot be reconciled either, so refusing forever
      // would strand the card. See `WorkBoardStoreOptions.isRunLive`.
      //
      // DELIBERATELY *NOT* THE WAKEUP'S `runDrivingVerdict`, though a round of this
      // change made it so and it reads like the obviously-consistent choice.
      // WAKEABILITY AND COMPLETION-LEGALITY ARE DIFFERENT QUESTIONS and they fail
      // in opposite directions. "Is anyone driving this?" may be answered from a
      // stale clock, because guessing wrong costs a duplicated turn. "Did this
      // work ship?" may not, because guessing wrong asserts a falsehood about the
      // world — the 2026-08-11 incident above, which the owner called "horribly
      // bad and confusing UX that should never have existed".
      //
      // A run whose `last_advanced_at` has gone quiet is very often STILL BUILDING:
      // the field only moves at checkpoint boundaries (`liveness.ts:46-59`), which
      // is the whole reason the wakeup needed a generous threshold. Completing on
      // that signal would let an agent mark an item done while its build runs —
      // and `complete()` only writes the board row (`work-board/store.ts:598`); it
      // does not stop the build, so the claim would simply be false.
      //
      // The cost is real and accepted: an item the wakeup takes stays uncompletable
      // by this path until its run reaches a terminal phase. That is a LOUD refusal
      // (`WorkBoardRunStillLiveError`), not a silent one, and the right fix is to
      // reap the stalled run — not to loosen the assertion that work shipped.
      //
      // The predicate itself is `isRunLiveForCompletion` (`trident/run-driving.ts`)
      // — shared BY SYMBOL with the tests that pin this disagreement, so a revert
      // onto the wakeup's verdict turns them red instead of leaving them asserting
      // their own private copy of the rule.
      isRunLive: isRunLiveForCompletion((run_id: string) => boardRunStore.get(run_id)),
    })
    // M2 task 3 — bind the `/status` snapshot reader now that every source store
    // exists (projects reader / reminder store / work-board / Trident run store).
    // Deterministic READ-only aggregation, scoped to the turn's active project.
    statusSnapshotHolder.bind((input): StatusSnapshot => {
      const activeProject =
        input.project_id !== undefined
          ? readProjectRows().find((p) => p.id === input.project_id)?.label ?? 'General'
          : 'General'
      let pendingReminders = 0
      try {
        pendingReminders = new ReminderStore(db).listPending(input.project_slug).length
      } catch {
        /* best-effort — a store read failure degrades to 0, never bricks /status */
      }
      let activeWorkItems = 0
      try {
        activeWorkItems = workBoardStore.listActive(
          workBoardScopeKey(input.project_slug, input.project_id),
        ).length
      } catch {
        /* best-effort */
      }
      // Process evidence owns this answer; durable rows only enrich the census.
      // Unknown is CARRIED, not thrown: throwing here took `/status` out of the
      // command chain entirely and sent the owner's message to the model instead
      // (open/__tests__/reachability.test.ts caught exactly that). It is also not
      // flattened to 0 — "zero active builds" is a real, actionable answer and
      // must never stand in for "could not find out". Same vocabulary as
      // `describeBuildFleet`, which already renders UNKNOWN (<reason>).
      const fleet = probeBuildFleet()
      const activeTridentRuns = fleet.status === 'known' ? fleet.lanes.length : null
      return {
        active_project: activeProject,
        model: getBestModel(),
        pending_reminders: pendingReminders,
        active_work_items: activeWorkItems,
        active_trident_runs: activeTridentRuns,
      }
    })
    // RB1 (perfect-recall) — now that the work-board store exists, bind the
    // memory-index's active-work provider so the durable breadth manifest also
    // advertises active work handles (§RB1). The manifest is OWNER-WIDE (built at
    // entity-write time, when there is no "current project"), so it aggregates
    // active work across ALL scopes — General AND every project — not just
    // General. Resolved FRESH on each manifest generation. The memory-index is
    // always wired now (`memoryIndexRead` is always defined).
    setMemoryIndexWorkHandles(() =>
      workBoardStore
        .listAllActive()
        .map((item) => ({ id: item.id, title: item.title, status: item.status })),
    )
    // M1 on-disk spec + ▶ play button — the ONE service that persists a card's
    // full ask to a user-visible `Projects/<id>/docs/plans/<slug>.md` doc (setting
    // the card's `design_doc_ref`) and resolves that doc back as the build's spec
    // input. Shared by the create path (agent tool + HTTP POST) and the start
    // path (▶ button HTTP route + `work_board_start` agent tool) so there is one
    // doc-write path and one spec-read path.
    const workBoardSpecDoc = new WorkBoardSpecDocService({
      docs: docStore,
      board: workBoardStore,
      // Ensure the project's docs/ root exists before a spec doc is written — the
      // owner's default board scope (+ any not-yet-materialized project) may lack
      // one, and the DocStore rejects a write under a missing root. Idempotent.
      ensureDocsDir: async (slug) => {
        mkdirSync(joinPath(owner_home, 'Projects', slug, 'docs'), { recursive: true })
      },
    })
    syncPlanDocTitle = (projectId, path) =>
      workBoardSpecDoc.syncTitleFromDoc(
        projectId,
        workBoardScopeKey(project_slug, projectId),
        path,
      )
    // #339 — the originating app-ws chat topic for a build, reconstructed from a
    // board scope. The React/Expo client subscribes to the General base topic (no
    // project) or `<base>:<project_id>` for a project — the SAME topic the
    // live-agent reply + the work_board_changed fan target. Stamped onto the run's
    // `chat_id` so terminal-result delivery routes the completion message back to
    // the surface the build came from (board-dispatched runs previously carried a
    // null chat_id → the delivery no-op'd → silent completions).
    const tridentDeliveryChatId = (projectId: string | null): string =>
      projectId !== null && projectId.length > 0
        ? `${appWsTopicId(OWNER_USER_ID)}:${projectId}`
        : appWsTopicId(OWNER_USER_ID)
    // Terminal rows remain pending until the project decision is durably posted.
    // The observer serializes each run; the gateway sweep retries after restart.
    const observeTerminalBuildWake = buildTerminalBuildWakeObserver({
      wakeCompleted: (id) => boardRunStore.agentWakeCompleted(id),
      claimWake: (id) => boardRunStore.claimAgentWake(id),
      arbitrate: (input) => tridentArbiter?.(input) ?? Promise.resolve({
        kind: 'unavailable', reason: 'arbiter substrate unavailable',
      }),
      boardItemIdForRun: async (run) => workBoardStore.getByRunId(run.project_slug, run.id)?.id ?? null,
      // Resolve at invocation after the shared chat runner has been constructed.
      // Its queue admits the wake before the timeout starts, on the project REPL.
      llm: liveAgentSubstrate === null ? null : {
        compose: (spec, opts) => appWsChatTurn!.composeActingTurn(
          tridentDeliveryChatId(spec.metering_context?.conversationProjectId ?? null),
          spec,
          { timeout_ms: opts?.timeout_ms ?? TERMINAL_BUILD_WAKE_TURN_TIMEOUT_MS },
        ),
      },
      projectChatScope: (run) => workBoardProjectIdForKey(project_slug, run.project_slug) ?? null,
      // Durable inert row + live push to the run's own chat; buzz only when loud.
      post: async (run, reply, opts) => {
        const result = await deliver(run.chat_id ?? tridentDeliveryChatId(null), {
          body: reply,
          durability: 'inert',
          ...(opts.loud ? {} : { notify: 'suppress' as const }),
        })
        return result.persisted
      },
      logger: log,
    })
    // A board tool may terminate a run from the very chat turn the wake queues
    // behind. Return the terminal hook immediately so that turn can settle.
    const terminalBuildWake = async (_run: TridentRun): Promise<void> => {
      terminalDecisionRetry.wake()
    }
    // Scheduling position only: durable completion still belongs to the observer.
    // A restart begins oldest first; a read failure leaves this position intact.
    let terminalWakeCursor: PendingAgentWakeCursor | undefined
    const terminalDecisionRetry = new SupervisedLoop({
      name: 'terminal-build-decisions', intervalMs: 60_000,
      tick: async () => {
        for (const run of boardRunStore.listPendingAgentWakes(undefined, terminalWakeCursor)) {
          try {
            await observeTerminalBuildWake(run)
          } finally {
            // Refusal or failure must not pin every later sweep to the same rows.
            terminalWakeCursor = { last_advanced_at: run.last_advanced_at, id: run.id }
          }
        }
      },
    })
    loopRegistry.register(terminalDecisionRetry.describe())
    terminalDecisionRetry.start()
    realmodeCleanups.push(() => terminalDecisionRetry.stop())
    // #337 — late-bound clarifying-question poster (assigned once the app-ws
    // adapter exists, below). When the ▶ route trips the ask-before-acting gate
    // on an underspecified card, we post a SHORT clarifying question to the CHAT
    // (not the raw internal guard text into the work pane) and leave the item
    // quietly pending. Mirrors the `appWsHolder` late-binding pattern.
    const buildClarifyPoster: { post?: (chatId: string, text: string) => void } = {}
    // #429 task 4 — ONE shared deterministic chat-ack poster. A chat-dispatched
    // board mutation (agent `work_board_add`, an inline_active false→true flip,
    // or a successful board-bound build dispatch/start) posts a short agent-style
    // confirmation to the originating chat IMMEDIATELY — independent of the warm
    // REPL's single terminal reply() (which lands only at turn end, up to 45 min
    // for a long inline job). Delivery rides the SAME #337 durable+live app-ws
    // seam a normal reply uses; `.post?.` is dereffed at FIRE time, so late
    // binding is safe (a no-op if the adapter is not yet bound). DI presence, NOT
    // a feature flag — Open always wires it; there is no env gate.
    const workBoardChatAck = buildWorkBoardChatAck({
      resolve_chat_id: (projectId) => tridentDeliveryChatId(projectId),
      post: (chatId, text) => buildClarifyPoster.post?.(chatId, text),
    })
    // ▶ start/retry closure — resolves the card's saved spec (its plans/ doc, else
    // its title) and dispatches a board-bound build through the SAME chokepoint
    // (`dispatchBoardBoundBuild`: required-item + ask-before-acting gate +
    // attachRun binding) the `/code` command + the agent tools use. Gated on the
    // same live-credential predicate as the trident loop (a build can only run
    // when the loop can fire it), so the ▶ route degrades to 501 on an LLM-less
    // box just like `work_board_dispatch_build` is unregistered there.
    const boardStartBuild =
      tridentFireInnerWorkflow !== null
        ? async (slug: string, item: WorkBoardItem): Promise<WorkBoardStartResult> => {
            const task = await workBoardSpecDoc.resolveTaskForItem(slug, {
              title: item.title,
              design_doc_ref: item.design_doc_ref,
            })
            // #339 — stamp the originating chat topic so the terminal result
            // announces back here (slug is the board scope key; map it to project_id).
            const chatId = tridentDeliveryChatId(
              workBoardProjectIdForKey(project_slug, slug) ?? null,
            )
            const result = await dispatchBoardBoundBuild(
              { board_item_id: item.id, task },
              {
                store: boardRunStore,
                board: workBoardStore,
                project_slug: slug,
                repo_path: owner_home,
                channel_kind: 'app_socket',
                chat_id: chatId,
                thread_id: null,
                resolveMergeMode: resolveTridentMergeMode,
                landedProbe: tridentLandedProbe,
                // The credentialed runner the seed's branch-tip probe needs
                // (Argus r16) — see the `/code` site above.
                hostRunner: tridentHostRunner,
                // The ▶ button is the owner's primary dispatch path and was the
                // one this gate originally missed.
                preflight: tridentCodexBuildPreflight,
                holds: tridentDispatchHolds,
                // #1237 — the build admits a durable project lease for its board scope.
                projectAdmission: dispatchAdmissionForKey(slug, 'work-board'),
              },
            )
            if (result.ok) return { ok: true, run_id: result.run.id }
            // #337 — an underspecified card must NOT dump the internal guard text
            // into the work pane. Post a short clarifying question to the CHAT and
            // leave the item quietly pending; the surface maps this to a 200 (no
            // error banner). Other rejection codes stay as errors.
            if (result.code === 'underspecified') {
              buildClarifyPoster.post?.(
                tridentDeliveryChatId(workBoardProjectIdForKey(project_slug, slug) ?? null),
                `🛠 "${item.title}" needs a bit more detail before I can build it — what platform, ` +
                  `the key features, and any design reference should it target? Add that (or link a ` +
                  `design doc) and hit ▶ again.`,
              )
            }
            return { ok: false, code: result.code, message: result.message }
          }
        : undefined
    // #379 — the ▶ RESEARCH closure. A 'research' card routes to the general
    // agent-dispatch service (Atlas), NOT the Trident build loop. It resolves the
    // card's saved spec (its plans/ doc, else its title), dispatches a board-bound
    // research run (the SAME chokepoint enforces required-item + ask-before-acting
    // + attachRun binding), and on terminal (success OR crash/cancel/timeout):
    //   (1) marks the card terminal (done | failed) so the desktop pane
    //       auto-closes — never stranding it in_progress; and
    //   (2) delivers the Atlas result back to the originating chat via the durable
    //       app-ws poster (persisted → renders in React), NOT a raw registry send.
    // Double-▶ is guarded two ways: the surface 409s a card whose linked run is
    // still live, AND a per-card `spawn_key` coalesces a concurrent dispatch onto
    // the in-flight run (no duplicate Atlas run). Gated on `dispatchService` (an
    // LLM-less box has no dispatcher → a research ▶ degrades to 501, like a build).
    const boardStartResearch =
      dispatchService !== null
        ? createBoardResearchStarter({
            dispatch: (dispReq) => dispatchService.dispatch(dispReq),
            resolveTask: (slug, item) =>
              workBoardSpecDoc.resolveTaskForItem(slug, {
                title: item.title,
                design_doc_ref: item.design_doc_ref,
              }),
            // Mark the card terminal (done | failed) + clear the inline marker so
            // the pane auto-closes — never stranding a finished research card
            // in_progress. The dispatch's own reconcile already cleared linked_run_id.
            markCardTerminal: async (slug, id, status) => {
              await workBoardStore.update(slug, id, { status, inline_active: false })
            },
            // Deliver the Atlas result to the originating chat via the DURABLE
            // app-ws poster (persisted → renders in React), not a raw registry send.
            deliver: (chatId, text) => buildClarifyPoster.post?.(chatId, text),
            chatIdForScope: (slug) =>
              tridentDeliveryChatId(workBoardProjectIdForKey(project_slug, slug) ?? null),
            // Route the fire-and-forget terminal work through the composer's sink so
            // an unhandled rejection can't escape (parity with the build path).
            schedule: (work) => fireAndForget('work-board.research-terminal', work, () => {}),
            onError: (err) =>
              log.warn('work_board_research_terminal_failed', {
                error: err instanceof Error ? err.message : String(err),
              }),
          })
        : undefined
    // #429 task 3 — the classify LLM for the auto-classifier, built like the
    // proactiveLlm above: the disposable utility substrate + FAST_MODEL (no model
    // literal in the classifier itself). null on an LLM-less box → the
    // classifier degrades to keyword-only.
    const workBoardClassifyLlm =
      utilitySubstrate !== null
        ? buildAnthropicLlmCall({ substrate: utilitySubstrate, model: FAST_MODEL })
        : null
    // The ONE card-removal chokepoint: cancel a live bound run (trident via the
    // §F6a terminate chokepoint, research via the dispatch stop) → dispose the
    // card's own `plans/` doc into a folder named for the removal REASON → hard-
    // delete the row. Built ONCE here and handed to the HTTP surface (the UI's X)
    // AND to the agent's `work_board_remove` tool (T2), so a human removal and
    // an agent removal run the SAME path, run-cancellation and all. `docStore` is
    // the same instance the spec-doc service writes the doc with, so the move
    // lands where the Documents tab reads.
    const workBoardRemoval = new WorkBoardRemovalService({
      store: workBoardStore,
      trident_runs: boardRunAccess,
      is_terminal_phase: (phase) => isTerminalPhase(phase as TridentRun['phase']),
      ...(dispatchService !== null
        ? { cancel_dispatch: async (id: string) => void (await dispatchService.stop(id)) }
        : {}),
      docs: docStore,
    })
    const workBoardSurface = createWorkBoardSurface({
      store: workBoardStore,
      auth: appOwnerAuth,
      // The shared removal chokepoint (above) — the X's DELETE runs through it.
      removal: workBoardRemoval,
      // #429 task 3 — no manual Build/Research picker; an omitted task_type is
      // FAST_MODEL-classified with keyword fallback (LLM-less boots classify by
      // keyword only). Explicit task_type from any caller always wins.
      classify_task_type: (title) => classifyWorkBoardTaskType({ title, llm: workBoardClassifyLlm }),
      // Item 1 (live progress on GET) + item 3 (delete cancels the linked run,
      // now via the §F6a `terminate()` chokepoint so the observers fire).
      trident_runs: boardRunAccess,
      inspect_worker: (run) => observeWorkers([
        run.worktree ?? runWorktreePath(run.repo_path, run),
        joinPath(run.repo_path, '.trident-worktrees', `rebase-${run.id}`),
      ]),
      // Derived inline activity — the wire `inline_active` on every item-bearing
      // HTTP response becomes evidence truth, the stored column stays a hint.
      // The closure DEREFS the late-bound holder at CALL time, so the
      // construction order (this surface is built before the ActivityInspector)
      // is safe; an unset holder reads evidence 0 ⇒ not active (fail-soft, and
      // the correct post-crash semantics). `inspectorScopeKey('general') ===
      // 'general'` matches the tap's General scope, so the URL project_id feeds
      // straight through. Display-only: it gates nothing.
      derive_inline_active: (items, project_id) => deriveInlineActivity(items, project_id),
      // M1 — persist a non-trivial create `spec` to a plans/ doc + link the card.
      // The board scope and the DOCS project id are separate arguments on purpose:
      // see `spec-doc-service.ts`. Collapsing them wrote General's plans to a
      // phantom project directory.
      create_card: (scope, docsProjectId, input) =>
        workBoardSpecDoc.createCardWithOptionalSpec(scope, docsProjectId, input),
      // M1 — ▶ start/retry a build from the card's saved spec (undefined = 501).
      ...(boardStartBuild !== undefined ? { start_build: boardStartBuild } : {}),
      // #379 — ▶ start/retry a RESEARCH card via Atlas (undefined = 501).
      ...(boardStartResearch !== undefined ? { start_research: boardStartResearch } : {}),
      // #379 — cancel a research (agent-dispatch) run when its card is deleted so
      // the Atlas subprocess is not orphaned (no-op for an unknown/terminal id).
      ...(dispatchService !== null
        ? { cancel_dispatch: async (run_id: string) => void (await dispatchService.stop(run_id)) }
        : {}),
    })
    // Phase 2b — late-bind the dispatch board binder (declared above, before the
    // store could exist) to the canonical store now that it's constructed.
    dispatchBoardHolder.bind(workBoardStore)

    // ── ACTIVITY INSPECTOR (SPEC § WAVE 3.5) ──────────────────────────────────
    // The live-only event ring behind the clickable activity dot. Constructed
    // HERE, once, and shared by all three of its seams: the substrate drain tee
    // (`appWsChatTurn`'s `activityInspector`), the Pre/PostToolUse tool tap (via
    // the late-bound runtime sink ref), and the read surface below. One store, so
    // the HTTP snapshot and the live push can never disagree.
    //
    // NOT the Work Board. The board tracks work ITEMS and their statuses; this
    // shows what the agent is doing RIGHT NOW and dies with the process.
    const activityInspector = new ActivityInspector({
      onRecord: (scope, ev): void => {
        // Live push. Fanned to the base user topic AND every live project-scoped
        // topic for the SAME reason `fanProjectsChanged` does it: a web client
        // sitting inside a project holds only the project-scoped socket, so a
        // user-topic-only send never reaches it. Mobile shares this transport (the
        // `platform === 'web'` topic gate was deleted — see
        // `gateway/http/app-ws-surface.ts` `resolveChannelTopicId`), so one wire
        // change lands both surfaces.
        const frame: AppWsOutboundActivityEvent = {
          v: 1,
          type: 'activity_event',
          scope_key: scope,
          event: ev,
          ts: ev.at,
        }
        try {
          appWsRegistry.send(appWsTopicId(OWNER_USER_ID), frame)
          const base = `${appWsTopicId(OWNER_USER_ID)}:`
          for (const topic of appWsRegistry.topics()) {
            if (topic.startsWith(base)) appWsRegistry.send(topic, frame)
          }
        } catch {
          // A dead socket must never break the recording path — the buffer is the
          // source of truth and the panel re-reads it over HTTP on open.
        }
      },
    })
    inlineEvidenceReader.lastWriteActivityAt = (scope): number =>
      activityInspector.lastWriteActivityAt(scope)
    // The tool tap: `activity-tap.ts` (a Pre/PostToolUse hook running in the CC
    // subprocess) POSTs each tool start/finish to the substrate sink's `/activity`
    // route, which dispatches this closure. THIS is where the panel's real content
    // comes from — the substrate `Event` stream carries no tool events at all (the
    // persistent-REPL bridge emits one whole-reply `token` and nothing else), so
    // without this tap the panel could only say "alive", never "running Bash".
    const wiredActivityTap: ReplActivityTap = ({
      project_id,
      phase,
      tool_name,
      detail,
      args,
      result,
    }): void => {
      const row = activityRowFromToolTap({
        phase,
        tool_name,
        detail,
        ...(args !== undefined ? { args } : {}),
        ...(result !== undefined ? { result } : {}),
      })
      // `null` ⇒ a row the transcript is better without (the `reply` tool's bare
      // post-ack, whose words already landed as the assistant message row).
      if (row === null) return
      const scope = inspectorScopeKey(project_id)
      // THE OFF→ON EDGE. Nothing else pushes a board frame when evidence appears:
      // `fanWorkBoardChanged` is driven by store writes and run transitions, and
      // inline work makes NEITHER — that is the whole point of this card. Without
      // this line an already-open board keeps showing the card as quiet until
      // something unrelated happens to touch it, so acceptance (a) would hold only
      // at server READ boundaries (reload, mutation, reconnect). Comparing the
      // write clock before/after the record fires it only on the transition from
      // "no fresh evidence" to "fresh": at most once per project per window, and
      // the OFF edge is the clients' expiry poll, which this frame is what arms.
      const before = activityInspector.lastWriteActivityAt(scope)
      activityInspector.record(scope, row)
      const after = activityInspector.lastWriteActivityAt(scope)
      if (isInlineEvidenceEdge(before, after)) {
        fanWorkBoardChanged(workBoardScopeKey(project_slug, project_id))
      }
    }
    setReplActivityTap(wiredActivityTap)
    // ISSUES #537 — the reply sink's port override, from THIS boot's single env
    // resolution. The sink derives its port per instance and this is the operator's
    // override of that; it is wired here, beside the other process-level sink
    // singletons, because the composer is the one place that holds both the resolved
    // config and the adapter surface.
    //
    // AN INJECTED CONFIG IS AUTHORITATIVE. When an entrypoint threaded `config`, that
    // IS the resolution — `env` is not consulted, so a config resolved with the knob
    // set cannot be silently overruled by a stale (or absent) process variable, which
    // is exactly the divergence a review reproduced when the runtime read the
    // environment for itself. Only the composer-direct / embed shape, where nothing
    // resolved a config at all, falls back to reading `env` here.
    setReplSinkPortOverride(
      parseSinkPortOverride(
        options.config !== undefined
          ? options.config.replSinkPort
          : env['NEUTRON_REPL_SINK_PORT'],
      ),
    )
    const activitySurface = createActivitySurface({
      inspector: activityInspector,
      scopeKey: inspectorScopeKey,
      auth: appOwnerAuth,
    })

    // The usage meter's ONE source of truth: a 60 s probe of whichever credential
    // this box is currently dispatching with, cached in memory. Constructed here
    // and ARMED at the very end of composition alongside `reflectLoop`, so a
    // later composition throw can never leak a live interval; the quiescing
    // cleanup is registered immediately below for shutdown ordering.
    //
    // The SAME probe answers a second question nobody was listening to: whether
    // the credential is still ACCEPTED at all. A 401 tick means every proactive
    // surface on this box (morning brief, rituals, nudges, fired reminders) is
    // already dead and will stay dead until the token is replaced — and none of
    // them can report it, because the only credential notice that existed lives
    // in the failure handler of a real user TURN, and a dying cron produces no
    // turn. So the owner found out hours later, by typing. `onStanding` closes
    // that: the notifier posts the SAME `AUTH_RECONNECT_BODY` bubble with the
    // SAME Reconnect button through the SAME `deliver` seam fired reminders use,
    // durably (it is waiting for him with nothing connected), exactly once per
    // lapse, and never on a transient network failure. See
    // `credential-lapse-notice.ts` for why each of those three is load-bearing.
    const usageSamplesStore = new UsageSamplesStore({ db })
    const tridentUsageAnalytics = new TridentUsageAnalytics(db)
    const credentialUsageMonitor = new CredentialUsageMonitor({
      env,
      // The API base is threaded from THIS composition's env, the same way the Kimi
      // poller's is below. `ANTHROPIC_BASE_URL` is the variable the Anthropic SDK
      // itself reads, so a box pointed at a gateway keeps its gauge pointed at the
      // same place its turns go — and it is what lets the refusal path be exercised
      // against the composed handler without touching a real host.
      ...(typeof env['ANTHROPIC_BASE_URL'] === 'string' && env['ANTHROPIC_BASE_URL'].length > 0
        ? { probeDeps: { apiBaseUrl: env['ANTHROPIC_BASE_URL'] } }
        : {}),
      onStanding: createCredentialLapseNotifier({ deliver, topic_id: ownerNoticeTopic }),
      // PERSIST every reading, so the series outlives the 60-second tick. Before this
      // the monitor measured continuously and remembered nothing: it could say a window
      // was 72% full and never whether that was climbing or flat.
      //
      // The prune rides on the SAME call rather than a separate schedule — a cleanup
      // job that can fall out of step with its writer eventually either grows forever
      // or deletes something in use. It is cheap: one indexed DELETE per minute.
      onSample: async (reading): Promise<void> => {
        await usageSamplesStore.record({ pool: 'anthropic', ...reading })
        await usageSamplesStore.prune()
      },
    })
    realmodeCleanups.push(async () => {
      try {
        await credentialUsageMonitor.loop.stop()
      } catch {
        // best-effort shutdown cleanup — stop() never rejects
      }
    })
    // The SECOND gauge, into the SAME series. Kimi publishes no rate-limit
    // headers, so its standing has to be asked for at its own endpoint — see
    // `kimi-usage-monitor.ts`. The key is read per tick from the store the
    // Settings pane writes, so a key entered now is metered ten minutes from now
    // rather than after a restart.
    const kimiUsageMonitor = new KimiUsageMonitor({
      key: () => resolveKimiApiKey(kimiKeyLookup),
      // The base URL is threaded from THIS composition's env rather than read off
      // the module-load-time constant in `trident/kimi-review.ts`. Same value in
      // production, and it removes an import-order dependency: whether the poller
      // honours `KIMI_BASE_URL` should not turn on whether some other module
      // happened to be imported before the variable was set.
      ...(typeof env['KIMI_BASE_URL'] === 'string' && env['KIMI_BASE_URL'].length > 0
        ? { probeDeps: { baseUrl: env['KIMI_BASE_URL'] } }
        : {}),
      onSample: async (sample): Promise<void> => {
        await usageSamplesStore.record({ pool: 'kimi', ...sample })
        await usageSamplesStore.prune()
      },
    })
    realmodeCleanups.push(async () => {
      try {
        await kimiUsageMonitor.loop.stop()
      } catch {
        // best-effort shutdown cleanup — stop() never rejects
      }
    })
    /**
     * Is this pool's credential present at all?
     *
     * Read PER REQUEST from the SAME resolvers the rest of the product uses —
     * `kimiConfigured` is the function the Settings pane and the review panel ask,
     * and the Codex home is the one a launch resolves. A card that answered from
     * its own notion of "configured" would tell the owner to fix a key that is
     * already there, or hide one that is missing.
     *
     * `no_meter` is a real third answer, not a rounding of the other two: a BYO
     * Anthropic API key is connected and billed per token, so there is no window
     * to read and never will be, and calling that "not connected" would send the
     * owner to reconnect an account that is working.
     *
     * REUSING `kimiConfigured` MEANS REUSING ITS SIDE EFFECT, and that trade is
     * made deliberately. Answering "is a key present" also exports it into the
     * process environment (`trident/kimi-key.ts`), which is how a key entered in
     * settings reaches the next subprocess without a restart. The write is
     * idempotent — it only assigns when the value differs — and the Settings pane
     * already asks this same question on its own per-request read, so this adds no
     * new class of behaviour. A private "is it configured" check here would avoid
     * the write and buy a second notion of configured, which is exactly how a card
     * ends up telling the owner to fix a key that is already there.
     */
    const usagePoolConnection = (pool: UsagePool): UsagePoolConnection => {
      switch (pool) {
        case 'anthropic': {
          const credential = resolveActiveCredential(env)
          if (credential.kind !== 'measurable') {
            return credential.reason === 'unsupported_credential' ? 'no_meter' : 'not_connected'
          }
          // A CREDENTIAL ON DISK IS NOT A CREDENTIAL UPSTREAM ACCEPTS, and the file
          // is the only thing `resolveActiveCredential` reads — it performs no
          // validity check, so a revoked token resolves `measurable` forever. The
          // probe's 401 drops the cached reading and writes no sample, so without
          // this the card sat on "No readings yet." for the one pool that HAS a
          // shipping writer: asked, refused, and promising a first reading that
          // could never arrive. The standing is read PER REQUEST from the live
          // monitor and never latched into a sample, so the card recovers the moment
          // a tick succeeds — the same rule the Kimi arm below follows, and a
          // transient failure (`indeterminate`) stays `connected` for the same
          // reason: a dropped packet must not repaint the card as broken.
          return credentialUsageMonitor.readStanding() === 'lapsed' ? 'unreadable' : 'connected'
        }
        case 'kimi': {
          if (!kimiConfigured()) return 'not_connected'
          // ASKED AND REFUSED IS NOT "NO READINGS YET". Kimi's usages schema is
          // unpublished, so the realistic first-install failure is a payload the
          // parser will not read — and that never resolves itself, while "no
          // readings yet" promises it will. The standing is read PER REQUEST from
          // the live poller (never latched into a sample) so the card recovers the
          // moment a tick succeeds. A transient error stays `connected`: the next
          // tick retries and a dropped packet must not repaint the card as broken.
          return kimiUsageMonitor.readStanding() === 'refused' ? 'unreadable' : 'connected'
        }
        case 'codex':
          // NO POLLER EXISTS FOR THIS POOL IN THIS BUILD, so a connected Codex
          // credential must NOT report `connected`. That state means "empty because
          // the first reading has not landed yet", and the card renders it as "No
          // readings yet." — a sentence promising a tick from a writer that is not in
          // the binary. Grep for a `pool: 'codex'` sample writer and the positive
          // controls (`'anthropic'`, `'kimi'`) hit while this one does not; the gauge
          // lands with the Codex lane. Until then `no_gauge` says the true thing: the
          // credential is fine, nothing is measuring it, and there is nothing to fix.
          // No zeros are drawn either way — an unmeasured account has no row.
          return codexCredentialService.resolveActiveCodexHome(asOwnerHandle(owner_handle)) !==
            null
            ? 'no_gauge'
            : 'not_connected'
      }
    }
    const appUsageSurface = createAppUsageSurface({
      auth: appOwnerAuth,
      snapshot: () => credentialUsageMonitor.snapshot(),
      // The SAME store both monitors write into, read back as a summary. The
      // dashboard is the only reason the series is kept at all — a persisted
      // reading nothing reads is just disk — so these are deliberately
      // constructed next to each other, and a change that unwires one should be
      // impossible to make without seeing the other.
      //
      // EVERY pool, every time, in the store's own order: a pool is omitted from
      // this payload only by being deleted from `USAGE_POOLS`, so a provider
      // cannot silently vanish from the screen by having no samples.
      dashboard: () => ({
        pools: USAGE_POOLS.map((pool) => ({
          ...usageSamplesStore.summarise(pool),
          connection: usagePoolConnection(pool),
        })),
        analytics: tridentUsageAnalytics.read(),
      }),
    })

    // `POST /api/app/system-notice` — the seam an out-of-process caller uses to
    // put a durable system message in the owner's chat. It is handed the SAME
    // `deliver` built above (the ONE out-of-turn delivery seam) and the SAME
    // `ownerNoticeTopic` the substrate bubbles post to — the bare `app:<owner>`
    // topic the live client actually binds and hydrates. The topic is fixed at
    // composition, so a caller chooses the words and nothing else; and the auth
    // is `appOwnerAuth`, the same instance-scoped bearer resolver the rest of
    // `/api/app/*` gates on, because a route that writes to the transcript as
    // the system is a message-injection hole if it accepts anything weaker.
    const systemNoticeSurface = createSystemNoticeSurface({
      deliver,
      owner_topic_id: ownerNoticeTopic,
      auth: appOwnerAuth,
    })

    // Per-project credential store: the ONE canonical instance is constructed
    // above (before mountOpenCores) so the Cores' credential resolver + this
    // CRUD surface + the awareness injection all share it. Mount the CRUD surface.
    const projectCredentialsSurface = createProjectCredentialsSurface({
      store: projectCredentialStore,
      auth: appOwnerAuth,
      accountSelection: projectAccountSelectionStore,
      // The SAME resolver the Cores read through, so the toggles the owner sees
      // are definitionally the accounts his projects sweep (#500).
      credentialResolver: coresWiring.credentialResolver,
    })
    // Part B — the admin-panel "Connect Codex" surface
    // (`/api/app/projects/<id>/codex-auth`), same bearer auth as the credentials
    // surface. GET status, POST connect (validates + rejects metered key +
    // materializes to CODEX_HOME), DELETE disconnect.
    const codexCredentialSurface = createCodexCredentialSurface({
      service: codexCredentialService,
      auth: appOwnerAuth,
    })
    // The owner's GitHub connect surface. `NEUTRON_GITHUB_CLIENT_ID` is a client id,
    // not a secret (it appears in every authorize URL), so it rides plain config —
    // and device flow uses no client secret at all. Absent → the surface answers a
    // named 503 rather than failing obscurely.
    const githubConnectSurface = createGitHubConnectSurface({
      secrets: secretsStore,
      auth: appOwnerAuth,
      client_id: env['NEUTRON_GITHUB_CLIENT_ID'] ?? null,
      log: (event, detail) => log.info(event, detail as never),
    })

    // ── Onboarding-as-CC-session → Path 1 (2026-06-27): ONE live-session path ─
    // Onboarding is NOT a separate engine/socket and NO LONGER a per-turn phase
    // machine. It is the INITIAL MODE of this same `/ws/app/chat` live agent:
    // while the owner is not yet onboarded the live CC session conducts the
    // interview (a system preamble) and a fire-and-forget post-turn extractor
    // scribes the profile into the SAME `OnboardingStateStore` the engine used —
    // no `engine.advance`, no 6 s Haiku freeform router (the "I didn't quite
    // catch that" culprit), no flag, no dual path. The engine is retained ONLY
    // as the import subsystem owner (notifyImportUpload + synthesis + cron).
    // `isOnboardingActive` decides per-turn whether THIS turn carries the
    // onboarding preamble/affordance or is plain steady-state chat.
    const engine = landing.engine
    const onboardingStateStore = landing.stateStore
    // Migration refusals stay visible without blocking the owner's live chat.
    fireAndForget('background.retire-legacy', retireLegacyBackground([
      appWsTopicId(OWNER_USER_ID), ...listProjectIds(),
    ]))
    const initialOnboardingState = await onboardingStateStore.get(project_slug, OWNER_USER_ID)
    if (initialOnboardingState?.phase === 'completed' || initialOnboardingState?.phase === 'failed') {
      fireAndForget('onboarding.retire-setup-at-boot', retireSetup())
    }
    // LIVE-path personality suggester (2026-07-21). Feeds the SAME Opus-backed
    // `personalityCharacterSuggester` into the live CC-session onboarding so the
    // per-turn step guard renders MEMOIZED, owner-personalized picks instead of
    // the static five. Never blocks a turn: generation is background fire-and-
    // forget, memoized in `phase_state`, fingerprint-gated for regeneration; the
    // guard renders the static default until the picks land / on LLM failure.
    // `undefined` on an LLM-less box (suggester unwired) — the guard then renders
    // the static `DEFINED_PERSONALITY_CHARACTERS` set (in the current `- name (why)`
    // format; same NAME SET as before the suggester, not the bare pre-suggester list).
    const livePersonalityCoordinator =
      personalityCharacterSuggester !== undefined
        ? buildLivePersonalitySuggestionCoordinator({
            suggester: personalityCharacterSuggester,
            stateStore: onboardingStateStore,
            owner_slug: project_slug,
            seed: project_slug,
            fireAndForget,
          })
        : undefined
    // No state row = fresh install → onboarding. A row in a non-terminal phase =
    // mid-onboarding. 'completed'/'failed' = steady-state chat.
    const isOnboardingActive = async (user_id: string): Promise<boolean> => {
      const st = await onboardingStateStore.get(project_slug, user_id)
      if (st === null) return true
      return st.phase !== 'completed' && st.phase !== 'failed'
    }
    // Project-doc LLM synth for materialized onboarding/import projects (same
    // warm cc-llm path; null → deterministic template docs).
    const projectDocComposer =
      composeClientForProject !== null
        ? buildProjectDocComposer({ clientForProject: composeClientForProject })
        : null
    // AGENTIC KICKOFF (2026-07-01) — the one-time per-project kickoff finalize
    // runs at onboarding completion. It drafts a real starting doc (via the
    // same CC-substrate composer path as projectDocComposer), offers deadline
    // reminders, or asks a hobby engaging questions when a project carries enough
    // signal; otherwise it returns null and finalize emits the deterministic
    // opening. The written doc is indexed to GBrain recall via the SAME
    // project-page indexer the materializer uses. Null LLM path → no kickoff
    // (onboarding can't run LLM-less anyway).
    const projectKickoff =
      composeClientForProject !== null
        ? buildProjectKickoff({
            owner_home,
            owner_slug: project_slug,
            composer: buildProjectKickoffComposer({ clientForProject: composeClientForProject }),
            indexer: buildProjectPageIndexer({
              ownerDataDir: owner_home,
              project_slug,
              ...(gbrainSyncHook !== undefined ? { syncHook: gbrainSyncHook } : {}),
            }),
          })
        : null

    // ── Create-project capability (project-rail "Create Project" button) ──────
    // ONE owner-scoped create path, shared by the HTTP surface
    // (`POST /api/app/projects`) and the `create_project` agent tool, reusing the
    // SAME `createProjectRow` + materializer the onboarding finalizer runs. The
    // row write (fast, deterministic) is awaited; the live rail refresh fans
    // immediately; the on-disk materialization (git + docs + gbrain page) is
    // fire-and-forget + failure-isolated (the materializer never throws) — so the
    // button is snappy and the project's row/topic/Work-Board are usable at once
    // while its docs fill in shortly after. Mirrors how finalize is itself
    // dispatched fire-and-forget.
    const scaffoldDeps: ProjectScaffoldDeps = {
      owner_home,
      project_slug,
      db,
      initializeVault: (projectId) => projectBackupStore.ensureInit(projectId),
      ...(projectDocComposer !== null ? { projectDocComposer } : {}),
      gbrainSyncHook,
    }
    const createProjectAndRefresh = async (input: {
      name: string
      user_id: string | null
    }): Promise<{
      project_id: string
      name: string
      outcome: 'created' | 'existing' | 'skipped'
    }> => {
      const row = await createProjectRow(scaffoldDeps, { name: input.name })
      if (row.outcome !== 'skipped') {
        // Fire-and-forget on-disk scaffold; never blocks the response / rollback.
        fireAndForget('composer.materializeProjectScaffold', materializeProjectScaffold(scaffoldDeps, {
          name: row.name,
          project_id: row.project_id,
        }), (err: unknown) => {
          log.warn('create_project_materialize_failed', {
            project: project_slug,
            id: row.project_id,
            error: err instanceof Error ? err.message : String(err),
          })
        })
        // Known mutation → always push the fresh rail snapshot.
        emitProjectsChangedNow(input.user_id ?? OWNER_USER_ID)
      }
      // A 'skipped' outcome (soft-deleted-name collision) is surfaced as a
      // failure by the HTTP/tool callers — never resurrected, never a success.
      return { project_id: row.project_id, name: row.name, outcome: row.outcome }
    }
    // HTTP surface (`/api/app/projects` GET list + POST create). Wiring the
    // surface in Open also gives the mobile app's `fetchProjects` list a real
    // backend (previously unmounted here). Bearer-gated by the same owner auth.
    // P4 (table-ownership, 2026-07): bound to a name so the agent-reply
    // activity stamp below routes through the owning store instead of
    // inlining `UPDATE projects` SQL here (migrations/table-ownership.json).
    const appProjectsSurface = createAppProjectsSurface({
      store: projectSettingsStore,
      auth: appOwnerAuth,
      resolveModelProvider,
      createProject: ({ name, user_id }) => createProjectAndRefresh({ name, user_id }),
      // Rail-redesign: a Settings PATCH that changes the project name or emoji is
      // rail-visible — fan a fresh `projects_changed` so every connected rail
      // re-renders the label/glyph live (no reload).
      onRailFieldChanged: ({ user_id }) => emitProjectsChangedNow(user_id),
      // ISSUES #421 — the owner half of Connect. Without this the route existed
      // and answered 501 `connect_not_configured`, so the owner had no way to
      // create the invite that opens the Connect surface, and the mobile app's
      // connect-members client called a dead endpoint.
      connect: buildConnectOwnerSurfaceDeps({
        db,
        owner_slug: project_slug,
        connect_base_url: connectBaseUrl,
      }),
    })
    // Agent-tool service (`create_project`) — same path, owner as the refresh
    // target when the turn has no explicit speaker (solo/system).
    const createProjectToolService: CreateProjectToolService = {
      create: ({ name, speaker_user_id }) =>
        createProjectAndRefresh({ name, user_id: speaker_user_id }),
    }

    // Path-1 closing + per-project opening delivery (items 6/7, 2026-06-30).
    // `buildOnboardingFinalize` runs fire-and-forget from the post-turn extractor
    // (constructed below) and from the import-completion watcher; the live agent
    // message delivery path (`buildAppWsSendReply`) is defined much later in this
    // closure. A late-bound holder forward-references it without a use-before-init
    // hazard: `.emit` is assigned right after `buildAppWsSendReply` exists, and is
    // only ever CALLED at finalize time (long after boot). Mirrors the
    // `importWatchHolder` / `appWsButtonPromptRouter` late-binding pattern.
    // C3d — a `late<T>` two-phase seam. `buildOnboardingFinalize` (built just
    // below) derefs `.emit` at finalize time; `wireAppWs` BINDS it once the
    // app-ws adapter exists. The value is only ever CALLED long after boot, so a
    // deref-before-bind cannot happen in prod (all binds fire during composition).
    const onboardingMsg = late<OnboardingMsgEmit>('onboarding_msg')
    // Path 1 finalize seam: persona compose+commit + project materialization
    // (DB rows + topics + docs + gbrain) + mark completed + rail refresh +
    // per-project opening + closing handoff message. Wired only when the box has
    // an LLM path (onboarding can't run LLM-less anyway).
    const onboardingFinalizer =
      onboardingAnthropicClient !== null
        ? buildOnboardingFinalize({
            owner_home,
            owner_slug: project_slug,
            db,
            stateStore: onboardingStateStore,
            personaLoader,
            ...(projectDocComposer !== null ? { projectDocComposer } : {}),
            ...(projectKickoff !== null ? { projectKickoff } : {}),
            gbrainSyncHook,
            // C8 — inject the shared create-project seams (composition layer;
            // project-create.ts) the finalizer used to import directly. Same
            // functions/instance the create-project capability + the pre-C8
            // in-module `buildScaffoldMaterializer(deps)` used: `scaffoldDeps`
            // carries the identical owner_home/project_slug/db/projectDocComposer/
            // gbrainSyncHook, so the materializer is behaviour-identical.
            ensureProjectRow,
            materializer: buildScaffoldMaterializer(scaffoldDeps),
            emitProjectsChanged: (user_id: string): void => emitProjectsChangedIfChanged(user_id),
            emitOnboardingCompleted: (user_id: string): boolean => fanOnboardingCompleted(user_id),
            emitChatMessage: (input): Promise<void> =>
              onboardingMsg.deref((emit) => emit(input)) ?? Promise.resolve(),
          })
        : null
    // Authoritative in-flight-import probe — gates onboarding completion against
    // the premature-finalize race (a Path-1 export upload starts an import job
    // OUTSIDE the extractor's per-user chain, so the stale onboarding phase
    // alone can't be trusted). A non-terminal `import_jobs` row for this owner
    // means "an import is live; do not finalize on top of it." Shared by the
    // post-turn extractor, the import-completion watcher, and the reconnect
    // recovery below.
    const probeInFlightImport = async (): Promise<boolean> => {
      try {
        const job = db.get<{ one: number }, [string]>(
          `SELECT 1 AS one FROM import_jobs
               WHERE project_slug = ?
                 AND status NOT IN ('completed', 'failed', 'cancelled')
               LIMIT 1`,
          [project_slug],
        )
        if (job !== null && job !== undefined) return true
        // SEV1 (2026-07-01, "STOP M2" a) — close the UPLOAD-WINDOW hole. The
        // chunked resumable upload writes an `upload_sessions` row (status=
        // 'uploading') during the client→server transfer and only creates the
        // `import_jobs` row once the full ZIP lands (`notifyImportUpload`). An
        // onboarding turn that settles the last required field mid-upload would
        // otherwise finalize BEFORE the import exists (no job row yet, phase not
        // yet `import_running`) and materialize thin chat-answer projects while
        // the export is still at e.g. 31%. Treating an in-progress (non-expired)
        // upload session as "import in flight" makes BOTH finalize gates (the
        // extractor's onComplete AND `finalizeImportOnboardingIfReady`) AND the
        // extractor's project-discovery field suppression hold across the WHOLE
        // upload, not just after the ZIP lands.
        const upload = db.get<{ one: number }, [string, number]>(
          `SELECT 1 AS one FROM upload_sessions
               WHERE project_slug = ?
                 AND status = 'uploading'
                 AND expires_at > ?
               LIMIT 1`,
          [project_slug, Date.now()],
        )
        return upload !== null && upload !== undefined
      } catch {
        // Probe failure must never block a legitimate completion.
        return false
      }
    }
    // M1 E2E Round 4 (2026-06-29) — finalize an onboarding whose history import
    // landed AFTER the owner had already answered every required field. The
    // extractor only finalizes on a USER turn and is (correctly) gated from
    // finalizing while an import is in flight, so the field-completing turn
    // could not finalize. The import-completion watcher then consumes
    // `import_analysis_presented` but historically did NOT finalize — it relied
    // on "a subsequent no-op turn". A user who answered everything and went idle
    // (very likely on a large multi-minute import) was therefore left WEDGED:
    // generic persona, no project DB rows, no error — and reconnect didn't
    // recover (on_session_open only re-armed the watcher). Make import
    // completion an authoritative finalize trigger. Idempotent (finalize no-ops
    // a `completed` row). Returns true iff it finalized.
    // IMPORT STEP GUARD (2026-07-18) — is a history import genuinely offerable
    // on this box? This ONE expression already decides whether the preamble
    // renders the import offer and whether the upload affordance exists, so it
    // is also the right gate for auditing the import DECISION as a required
    // step. Threaded into every `auditRequiredFields` call on the live path (the
    // step guard, both finalize gates, and the post-turn extractor) so the guard
    // that forces the step and the gates that end onboarding can never disagree
    // about whether the step is in scope.
    const importOffered = importSubstrate !== null
    const requiredFieldsOptions = { import_offered: importOffered } as const
    const finalizeImportOnboardingIfReady = async (
      user_id: string,
      st: Awaited<ReturnType<typeof onboardingStateStore.get>>,
    ): Promise<boolean> => {
      if (onboardingFinalizer === null || st === null) return false
      if (st.phase === 'completed' || st.phase === 'failed') return false
      // Only AFTER the import has been consumed back into a conversational
      // marker (the engine has by then stamped `import_result` + the merged
      // primary_projects onto phase_state). Never finalize on top of a live or
      // not-yet-consumed import phase. `import_upload_pending` is included (SEV1
      // 2026-07-01) so a turn that settles the last field while the source picker
      // / upload affordance is live cannot finalize ahead of the export either.
      if (
        st.phase === 'import_upload_pending' ||
        st.phase === 'import_running' ||
        st.phase === 'import_analysis_presented'
      )
        return false
      if (auditRequiredFields(st.phase_state, requiredFieldsOptions).next_to_collect !== null)
        return false
      if (await probeInFlightImport()) return false
      const importResult =
        st.phase_state['import_result'] !== null &&
        typeof st.phase_state['import_result'] === 'object'
          ? (st.phase_state['import_result'] as ImportResult)
          : null
      // Propagate the finalizer's REAL result: it can DEFER/ABORT without completing
      // (churn budget, a non-finalizable phase, a deleted row). Returning an unconditional
      // `true` would suppress the runner's wrap-up while the row is still non-terminal
      // (Codex F8 r14). `true` iff onboarding actually completed.
      return await onboardingFinalizer.finalize({
        user_id,
        topic_id: appWsTopicId(user_id),
        state: st,
        import_result: importResult,
      })
    }
    // The fire-and-forget post-turn scribe — replaces the per-turn llm-router.
    const onboardingExtractor =
      onboardingAnthropicClient !== null
        ? buildPostTurnExtractor({
            anthropicClient: onboardingAnthropicClient,
            stateStore: onboardingStateStore,
            owner_slug: project_slug,
            hasInFlightImport: probeInFlightImport,
            import_offered: importOffered,
            onComplete: async ({ user_id, state }): Promise<void> => {
              if (onboardingFinalizer === null) return
              // Pass the import analysis through to materialization when an
              // import ran this onboarding — the engine stamps the full
              // `ImportResult` onto phase_state at import_analysis_presented, so
              // the materialized project docs carry the imported transcript
              // slices, not just deterministic templates.
              const importResult =
                state.phase_state['import_result'] !== null &&
                typeof state.phase_state['import_result'] === 'object'
                  ? (state.phase_state['import_result'] as ImportResult)
                  : null
              await onboardingFinalizer.finalize({
                user_id,
                topic_id: appWsTopicId(user_id),
                state,
                import_result: importResult,
              })
            },
          })
        : null
    // Path 1 import-completion watcher (late-bound into `importWatchHolder`
    // above). Polls the onboarding row after an upload; the moment the engine's
    // import pipeline lands at `import_analysis_presented` (ImportResult +
    // merged primary_projects/non_work_interests already stamped onto
    // phase_state by the engine), it transitions the row back to the
    // conversational marker so the live interview continues and the extractor's
    // completion path can materialize the imported projects. There is no accept
    // button — the import is auto-consumed. Best-effort; self-cancels on
    // terminal/timeout and unregisters its timer via realmode cleanup.
    const IMPORT_WATCH_INTERVAL_MS = 3_000
    const IMPORT_WATCH_MAX_MS = 30 * 60 * 1_000
    const importWatchActive = new Set<string>()
    const watchImportCompletion = (user_id: string): void => {
      if (importWatchActive.has(user_id)) return
      importWatchActive.add(user_id)
      const startedAt = Date.now()
      // P6 — hold ONE mutable timer handle per armed watcher and register ONE
      // cleanup. The pre-P6 code pushed a fresh `() => clearTimeout(t)` closure
      // onto `realmodeCleanups` on EVERY reschedule, so a long watcher
      // (IMPORT_WATCH_MAX_MS / IMPORT_WATCH_INTERVAL_MS ≈ 600 ticks) leaked ~600
      // dead closures — each capturing an already-fired timer — that shutdown
      // then walked. One handle + one cleanup keeps it O(1) per arm.
      let watchTimer: ReturnType<typeof setTimeout> | null = null
      // P6 (Codex) — a `stopped` latch closes the shutdown-vs-in-flight-tick race:
      // clearing `watchTimer` alone is not enough because a `tick()` already
      // awaiting the state read/upsert when cleanup runs would, on resume, schedule
      // a FRESH timer after every cleanup has fired — leaving a poll alive against
      // closed resources. The latch is set in cleanup and re-checked after the tick's
      // awaits, before any reschedule.
      let stopped = false
      realmodeCleanups.push(() => {
        stopped = true
        if (watchTimer !== null) clearTimeout(watchTimer)
      })
      const tick = async (): Promise<void> => {
        if (stopped) return
        let reschedule = false
        try {
          const st = await onboardingStateStore.get(project_slug, user_id)
          if (st === null || st.phase === 'completed' || st.phase === 'failed') {
            // Onboarding finished (or the row vanished) — nothing to consume.
          } else if (st.phase === 'import_analysis_presented') {
            // Consume the import: the store does not validate transitions, so we
            // move straight back to the conversational marker. The empty patch
            // (plus a consumed stamp) shallow-merges, preserving the engine's
            // merged primary_projects / non_work_interests / import_result.
            const consumed = await onboardingStateStore.upsert({
              owner_slug: project_slug,
              user_id,
              phase: 'work_interview_gap_fill',
              phase_state_patch: { active_prompt_id: null, import_consumed_at: Date.now() },
            })
            emitProjectsChangedIfChanged(user_id)
            // If the owner had already answered every required field while the
            // import was still synthesizing, there is NO further user turn to
            // finalize on — do it now so onboarding can't strand at the
            // conversational marker. Otherwise the interview simply continues
            // and the field-completing turn finalizes as usual.
            await finalizeImportOnboardingIfReady(user_id, consumed)
          } else if (Date.now() - startedAt <= IMPORT_WATCH_MAX_MS) {
            reschedule = true
          }
        } catch {
          // Transient read/write failure — retry next tick (still bounded).
          reschedule = Date.now() - startedAt <= IMPORT_WATCH_MAX_MS
        }
        // Re-check the latch AFTER the awaits above: if cleanup ran during this
        // tick, do not reschedule — otherwise a post-shutdown timer stays alive.
        if (!reschedule || stopped) {
          importWatchActive.delete(user_id)
          watchTimer = null
          return
        }
        watchTimer = setTimeout(() => {
          fireAndForget('composer.tick', tick())
        }, IMPORT_WATCH_INTERVAL_MS)
      }
      fireAndForget('composer.tick', tick())
    }
    importWatchHolder.watch = watchImportCompletion
    // P6 (durability P0) — boot sweep for orphaned non-terminal `import_jobs`
    // rows. Runs ONCE at composition, BEFORE any new import can start, so every
    // non-terminal row it finds is provably orphaned by the restart (its
    // fire-and-forget synthesis run died with the previous process). Flips them
    // to `failed` idempotently (guarded against the engine's hard timeout) so the
    // import-running cron surfaces a fast retry/skip affordance instead of the
    // owner waiting ~30 min for the progress-aware timeout. Best-effort — never
    // block composition on a sweep failure.
    try {
      sweepOrphanedImportJobsOnBoot({ db })
    } catch {
      /* best-effort boot sweep; the engine's hard timeout remains the backstop */
    }
    // F8 — one idempotent, boot-derived re-arm sweep from durable state.
    // `on_session_open` (`open/wiring/app-ws.ts`) had become the de-facto
    // recovery dumping ground: it both re-arms the import-completion watcher AND
    // runs the post-import finalize recovery, and BOTH fire only when an owner
    // RECONNECTS. An owner who never reconnects after a restart (offline, closed
    // the tab) stays wedged. `rearmFromDurableState` runs ONCE at composition and
    // reconstructs the same recovery from durable `onboarding_state` alone, so
    // recovery is boot-derived rather than owner-activity-derived. The
    // `on_session_open` arming stays the FAST path (a reconnecting owner recovers
    // instantly without waiting on this pass); this is the backstop. It
    // generalizes P6's inline import-only boot re-arm into the single named seam
    // future boot recovery paths hook into, and folds in the finalize recovery
    // that P6 left owner-reconnect-only.
    //
    // Two durable recovery paths, both idempotent:
    //   • import-active rows (`import_running` | `import_analysis_presented`) →
    //     re-arm the completion watcher (self-guards via `importWatchActive`, so
    //     double-arming from both this sweep and a later reconnect is safe). The
    //     watcher drives the consume + a follow-on `finalizeImportOnboardingIfReady`
    //     once it reaches `import_analysis_presented`. Mirrors the reconnect guard.
    //     Pairs with the boot sweep above: a swept-`failed` job's `import_running`
    //     row is arm-covered here, so once the cron advances it to
    //     `import_analysis_presented` the watcher consumes it.
    //   • every other non-terminal row → boot-derived finalize recovery (the M1
    //     E2E Round 4 strand): the owner answered every required field while the
    //     import synthesized, the import landed and was consumed back into the
    //     conversational marker, but there was no further user turn to finalize on
    //     and the owner went idle. `finalizeImportOnboardingIfReady` re-checks
    //     every guard and no-ops any row that is already terminal, still
    //     mid-interview (a required field missing), or has an import in flight, so
    //     this can only advance a genuinely complete-but-stranded row. Its
    //     finalizer contract is fully best-effort/failure-isolated (persona +
    //     materialization swallow-and-log, phase still flips to `completed`), so
    //     it is safe to run at boot with no live socket — the live-rail emit is a
    //     harmless no-op with no subscriber and the next reconnect takes the
    //     steady-state path.
    //
    // Watcher arming is synchronous (armed by the time composition returns, as
    // under P6); the async finalize recovery is fire-and-forget so composition
    // never blocks on persona compose / materialization. Best-effort throughout:
    // a per-row failure never aborts the sweep and a sweep failure never blocks
    // composition (the `on_session_open` re-arm remains a backstop).
    const rearmFromDurableState = (): void => {
      let rows: { user_id: string; phase: string }[]
      try {
        rows = db
          .prepare<{ user_id: string; phase: string }, [string]>(
            `SELECT user_id, phase FROM onboarding_state
              WHERE project_slug = ?
                AND phase NOT IN ('completed', 'failed')`,
          )
          .all(project_slug)
      } catch {
        return /* best-effort boot re-arm; reconnect re-arms when the owner returns */
      }
      const finalizeCandidates: string[] = []
      for (const { user_id, phase } of rows) {
        if (phase === 'import_running' || phase === 'import_analysis_presented') {
          watchImportCompletion(user_id)
        } else {
          finalizeCandidates.push(user_id)
        }
      }
      // Fire one INDEPENDENT finalize per candidate (not a single loop that
      // swallows internally): each rejection stays visible to `fireAndForget`
      // (logged + counted), and one bad row's rejection cannot abort another's
      // recovery. `finalizeImportOnboardingIfReady` itself is best-effort and
      // idempotent; the only throw surface is the durable-state read.
      for (const user_id of finalizeCandidates) {
        fireAndForget(
          'composer.rearm-finalize',
          (async (): Promise<void> => {
            const st = await onboardingStateStore.get(project_slug, user_id)
            if (st !== null) await finalizeImportOnboardingIfReady(user_id, st)
          })(),
        )
      }
    }
    rearmFromDurableState()
    // The onboarding interview preamble (offer history import only when a
    // synthesis substrate exists to actually run it).
    // ISSUES #306 — resolved PER TURN, not once at boot, and that is the whole
    // point of the change. The owner's timezone lands in `instance_metadata`
    // when the web client connects with `?tz=`, which happens AFTER the
    // composer has booted. A boot-time read returns null on exactly the case
    // that matters (a fresh install, where onboarding is about to run), so the
    // preamble has to resolve the value at the moment the turn is built.
    const onboardingPreambleFor = (): string =>
      buildOwnerOnboardingPreamble(db, project_slug, importOffered)
    // The live-agent onboarding seam — active while the owner isn't onboarded.
    const onboardingSeam: LiveAgentOnboardingSeam | undefined =
      onboardingExtractor !== null
        ? {
            isActive: (user_id: string): Promise<boolean> => isOnboardingActive(user_id),
            systemPreamble: (): string => onboardingPreambleFor(),
            // Per-turn grounding: re-inject the import-analysis the agent already
            // presented (proposed projects + curation status) so the warm session
            // KNOWS what it proposed and can honor "drop X" / "keep the rest".
            // Reads the durable phase_state (where the engine stamped the full
            // import_result + the merged primary_projects). Best-effort: any read
            // failure degrades to no block (the turn still runs).
            onboardingContext: async (user_id: string): Promise<string | null> => {
              try {
                const st = await onboardingStateStore.get(project_slug, user_id)
                if (st === null) return null
                // Two per-turn grounding fragments, joined:
                //  1. REQUIRED-STEP GUARD (item 3, 2026-06-30) — re-injected EVERY
                //     onboarding turn so the personality archetype + name steps are
                //     reliably presented as `[[OPTIONS]]` buttons (not LLM-whim).
                //     Driven by the durable phase_state audit; null once both
                //     fields are settled.
                //  2. IMPORT-ANALYSIS grounding — only when an import ran (re-injects
                //     the proposed/curated project set so the warm session honors
                //     "drop X" / "keep the rest").
                // IMPORT-IN-FLIGHT steer (SEV1 2026-07-01) — while a history
                // import is uploading/analyzing, tell the agent NOT to do project
                // discovery (real projects come from the import). Authoritative:
                // the durable import phase OR the in-flight probe (which now also
                // catches an in-progress chunked upload before the import_jobs row
                // exists), so it holds across the whole upload window.
                //
                // Resolved BEFORE the step guard on purpose (2026-07-18): the guard
                // is now audit-driven, so it would otherwise force the
                // project-discovery asks that THIS steer forbids and that the
                // extractor drops mid-import — two contradictory instructions in one
                // prompt. Threading it in lets the guard defer exactly those steps
                // (Codex P2).
                const importInFlight =
                  st.phase === 'import_upload_pending' ||
                  st.phase === 'import_running' ||
                  st.phase === 'import_analysis_presented' ||
                  (await probeInFlightImport())
                // LIVE personality suggester (2026-07-21): kick off a background,
                // fingerprint-gated Opus generation (never awaited here) and read
                // back the memoized picks to render in THIS turn's step guard. Null
                // until the picks land / on LLM failure → the guard keeps the static
                // default NAME SET (rendered in the current `- name (why)` format).
                livePersonalityCoordinator?.maybeKickoff(user_id, st)
                const guardCharacters =
                  livePersonalityCoordinator?.guardCharacters(st.phase_state) ?? null
                const stepGuard = buildOnboardingStepGuardFragment(st.phase_state, {
                  ...requiredFieldsOptions,
                  import_in_flight: importInFlight,
                  ...(guardCharacters !== null
                    ? { personality_characters: guardCharacters }
                    : {}),
                })
                const importSteer = buildImportInFlightSteerFragment(importInFlight)
                const ir = st.phase_state['import_result']
                const importResult =
                  ir !== null && typeof ir === 'object' ? (ir as ImportResult) : null
                let importFragment: string | null = null
                if (importResult !== null) {
                  const activeRaw = st.phase_state['primary_projects']
                  const active_project_names = Array.isArray(activeRaw)
                    ? activeRaw.filter((s): s is string => typeof s === 'string')
                    : []
                  const fn = st.phase_state['user_first_name']
                  importFragment = buildImportAnalysisContextFragment({
                    proposed_projects: importResult.proposed_projects.map((p) => ({
                      name: p.name,
                      rationale: p.rationale,
                    })),
                    active_project_names,
                    user_first_name: typeof fn === 'string' ? fn : null,
                  })
                }
                const parts = [importSteer, stepGuard, importFragment].filter(
                  (p): p is string => p !== null && p.length > 0,
                )
                return parts.length > 0 ? parts.join('\n\n') : null
              } catch {
                return null
              }
            },
            uploadAffordance: (): { source: 'chatgpt' | 'claude' } | null =>
              importOffered ? { source: 'chatgpt' } : null,
            // BUG 1/2 fix (2026-06-30, Ryan live test) — deterministic
            // button-backed answer capture, run + awaited at turn-START (before
            // the step-guard grounding reads phase_state). Persists agent_name /
            // agent_personality DIRECTLY on a tap/typed answer so the required-step
            // audit recomputes settled and never re-asks (BUG 1); when the answer
            // settles the LAST required field, fires finalize and returns
            // `finalized: true` so the runner suppresses its own wrap-up and the
            // deterministic finalize closing is the ONE closing (BUG 2). Fully
            // best-effort: any read/write hiccup degrades to extractor-only
            // persistence and a normal (un-suppressed) turn.
            captureRequiredAnswer: async ({
              user_id,
              user_text,
              prior_agent_options,
            }): Promise<{ finalized: boolean }> => {
              try {
                const st = await onboardingStateStore.get(project_slug, user_id)
                if (st === null) return { finalized: false }
                const captured = captureButtonBackedRequiredField({
                  phase_state: st.phase_state,
                  user_text,
                  prior_agent_options,
                })
                if (captured === null) return { finalized: false }
                // Persist the settled field (shallow-merge; phase unchanged).
                const next = await onboardingStateStore.upsert({
                  owner_slug: project_slug,
                  user_id,
                  phase: st.phase,
                  phase_state_patch: { [captured.field]: captured.value },
                })
                // BUG 2 — did this settle the final required field? If every
                // required field is now present and no import is in flight, finalize
                // now (idempotent) and tell the runner to suppress its wrap-up so the
                // single deterministic closing owns the ending. `finalizeImport-
                // OnboardingIfReady` re-checks readiness + fires finalize.
                if (
                  auditRequiredFields(next.phase_state, requiredFieldsOptions).next_to_collect ===
                  null
                ) {
                  const finalized = await finalizeImportOnboardingIfReady(user_id, next)
                  if (finalized) {
                    emitProjectsChangedIfChanged(user_id)
                    return { finalized: true }
                  }
                }
                return { finalized: false }
              } catch (err) {
                log.warn('capture_required_answer_failed', {
                  project: project_slug,
                  user: user_id,
                  error: err instanceof Error ? err.message : String(err),
                })
                return { finalized: false }
              }
            },
            onTurnComplete: (turn): void => onboardingExtractor.onTurnComplete(turn),
          }
        : undefined

    const appWsChatTurn =
      liveAgentSubstrate !== null
        ? buildLiveAgentTurn({
            configuredModel: (projectId) => projectModelTier(env, projectId),
            substrate: liveAgentSubstrate,
            admission: projectAdmission,
            injectActiveTurn: (turn, text) => injectPersistentReplActiveTurn({
              substrate_instance_id: `cc-agent-${owner_handle}`,
              user_id: OWNER_USER_ID,
              project_id: turn.project_id ?? 'general',
              text,
            }),
            // ACTIVITY INSPECTOR — tee EVERY substrate event for the live chat turn
            // into the shared ring, and bracket the dispatch so the inspector can
            // tell a resting `idle` session from a `wedged` one. This is the seam
            // that was previously the end of the line: the drain consumed the
            // stream purely to decide alive-vs-wedged and discarded every event, so
            // nothing forwarded them to any client.
            activityInspector: {
              on_event: (scope, ev): void => {
                const row = activityRowFromSubstrateEvent(
                  ev as Parameters<typeof activityRowFromSubstrateEvent>[0],
                )
                if (row !== null) activityInspector.record(inspectorScopeKey(scope), row)
              },
              turn_started: (scope): void =>
                activityInspector.turnStarted(inspectorScopeKey(scope)),
              turn_finished: (scope): void =>
                activityInspector.turnFinished(inspectorScopeKey(scope)),
            },
            personaLoader,
            // Resolve at dispatch time so a zone captured after boot reaches both
            // cold and already-warm conversations on their next turn.
            ownerTimezone: (slug) => readOwnerTimezone(db, slug),
            projectPersonaResolver,
            reflection,
            ...(onboardingSeam !== undefined ? { onboarding: onboardingSeam } : {}),
            // Deterministic opaque-button capture. Ritual, host-deploy and Skill
            // Forge handlers return null for tokens outside their disjoint `rap:`,
            // `hdp:` and `sfp:` namespaces. A matched decision never reaches the
            // model; ordinary text never reaches a decision backend.
            buttonDecisionCapture: async (i) => {
              const ritual =
                ritualRegistration === null ? null : await ritualRegistration.handleOwnerButtonAnswer(i)
              if (ritual !== null) return ritual
              const hostDeploy =
                hostDeployService === null ? null : await hostDeployService.handleOwnerButtonAnswer(i)
              if (hostDeploy !== null) return hostDeploy
              return skillForgeProposalCapture(i)
            },
            // Work Board (Phase 1a) — re-ground EVERY turn on the board (the
            // orchestrator's external memory). Returns the already-formatted,
            // escaped `<work_board>` DATA block for the active+next items, scoped
            // to the ACTIVE project (`workBoardScopeKey`) so the injected board
            // matches the board the agent's `work_board_*` writes land on. General
            // (no project_id) → the owner slug, as before.
            //
            // The injected board carries the DERIVED inline activity (T4): the
            // fragment's `·inline` marker reads the inspector's WRITE clock, so
            // the agent cannot be lied to by its OWN stale flag — a crashed
            // session's stuck `inline_active` reads not-active, and live inline
            // work reads active with no `work_board_update` anywhere in the path.
            // The clock being write-only is what keeps this marker meaningful
            // here: the previous turn's `reply` is a `token` row, so a
            // back-to-back conversation does NOT report every card as ·inline.
            // ONE O(1) evidence read per turn; display-only, it gates nothing.
            workBoardSnapshot: (slug: string, project_id: string | undefined): string =>
              formatWorkBoardFragment(
                deriveInlineActivity(
                  workBoardStore.listActive(workBoardScopeKey(slug, project_id)),
                  project_id,
                ),
              ),
            // Layer B (SPEC WAVE 3.5) — the rehydration seam. The context-reset bus
            // (periodic policy + manual `/reset`) publishes a reset scope here; the
            // runner un-marks every topic in that scope warm so its next turn
            // re-composes COLD (full grounding re-assembled from external state).
            contextResetSignal: {
              subscribe: (l: (scope: string) => void): void => {
                contextResetListeners.add(l)
              },
            },
            // RC3 ([BEHAVIOR]) — agent-nexus re-grounding. Read the recent
            // decision/handoff/learning events OTHER agents recorded on THIS
            // project (an overnight trident Argus verdict, an owner correction)
            // and inject the escaped `<agent_nexus>` DATA block so the chat turn
            // re-grounds on cross-agent state. The `workBoardScopeKey` scope
            // composition lives in `buildNexusReaderSeam` (a tested wiring unit);
            // the seam is always wired now (a reader over an empty log returns
            // null → no block injected).
            ...(nexusReaderSeam !== undefined ? { nexusSnapshot: nexusReaderSeam } : {}),
            // Available-services awareness — the project-scoped credential
            // picture (per-project ∪ global default), so the agent knows which
            // external services it can use in THIS project and gracefully
            // refuses the rest. `slug` = owner boundary, `project_id` =
            // the real per-project dimension (undefined on General).
            availableServicesSnapshot: (slug: string, project_id: string | undefined): string =>
              formatAvailableServicesFragment(
                // `slug` is the owner boundary (frozen handle) — brand at the call.
                projectCredentialStore.listAvailableServices(asOwnerHandle(slug), project_id),
              ),
            // RB1 (perfect-recall lane, always on) — inject the breadth
            // memory-index manifest on the cold turn so the agent knows what
            // entities exist to `memory_search`. `memoryIndexRead` (always wired)
            // does a cold-turn read of the durable,
            // portable `entities/INDEX.md` WITH a synchronous regenerate-on-absent
            // fallback (coalesced with the write path) so a just-written entity is
            // never raced away; here we only wrap it as escaped `<memory_index>`
            // DATA. Best-effort (a null read → no block).
            memoryIndexSnapshot: async (): Promise<string | null> => {
              const body = await memoryIndexRead()
              return body !== null ? formatMemoryIndexFragment(body) : null
            },
            // M2 modality threading — resolve a chat-attachment upload URL to
            // its local blob path under `<owner_home>/chat-attachments/` so the
            // live-agent turn can inject the path into the dispatched prompt and
            // the agent `Read`s the image/PDF natively. Single-owner box, so a
            // pure syscall-free URL→path map (no per-user auth) is acceptable.
            resolveAttachment: (url: string) =>
              resolveChatAttachmentLocalPath(owner_home, url),
            // On-demand Claude reconnect (2026-07-24) — mint a FRESH install-token
            // command by driving the SAME `installTokenHandler` the first-time auth
            // gate drives (Open's handler, or a Managed-injected one), so the owner's
            // tap of the auth-reconnect "Reconnect" button reuses the same signup_id →
            // capture-token → restart flow. The minted command is NOT byte-for-byte the
            // onboarding one: the gate mints against the real browser request (public
            // `X-Forwarded-*` origin) whereas this mints at a LOOPBACK origin
            // (`127.0.0.1:<port>`). That is intended — the bubble tells the owner to run
            // the command IN A SHELL on the machine running Neutron, and the box reaches
            // its own listener over loopback — but it means only someone with a shell on
            // the box can run it (a shell-less remote / hosted-deployment owner is a
            // tracked limitation; see `buildReconnectHandoff`). Port = the configured
            // NEUTRON_PORT else `resolveListenPort`'s default (the bound port for the
            // deployments that set NEUTRON_PORT env; a `--port=` argv / free-port dev run
            // is the only unshipped gap). The seam + closure are unit-tested against a
            // real handler in `open/__tests__/install-token-handoff.test.ts`.
            reconnectHandoff: buildReconnectHandoff(
              installTokenHandler,
              options.config?.port ?? DEFAULT_LISTEN_PORT,
            ),
            buttonStore: landing.buttonStore,
            project_slug,
            owner_home,
          })
        : null

    // Layer B (SPEC WAVE 3.5) — the periodic orchestrator context-reset policy.
    // Wired with the live dispatcher; an empty warm pool is a no-op. Every
    // tick sweeps the owner's warm orchestrator pool; a session whose post-compact
    // transcript grew ≥ 2 MB since its last reset is idle-gated `/clear`-ed, and
    // its scope is emitted on the SAME reset bus the `/reset` command uses so the
    // next turn re-composes cold (lossless rehydrate). The `session-size-watchdog`
    // stays the wedge backstop; this keeps the orchestrator in the good zone.
    if (liveAgentSubstrate !== null) {
      // The rehydration un-mark is threaded INTO the sweep (not the policy) so it
      // fires under each session's turn mutex the instant `/clear` lands — a turn
      // that ACQUIRES the just-cleared session next re-composes COLD before it can
      // run (Argus r1 blocker: the policy's post-sweep un-mark left a multi-session
      // window of warm bare turns on already-cleared REPLs). The mutex does NOT
      // cover a turn that read `isColdFirstTurn` (warm) BEFORE the reset and
      // re-marks after — the runner's per-scope reset-epoch guard closes that
      // residual race (Argus r2 blocker). Same bus the `/reset` command emits on.
      const contextResetSweep = createPooledContextResetSweep({
        onScopeReset: emitContextResetScope,
      })
      const contextResetPolicy = startContextResetPolicy({
        sweep: (should_reset) =>
          contextResetSweep.sweep({
            // MUST match the /reset thunk + liveAgentSubstrate id (cc-agent-<handle>).
            substrate_instance_id: `cc-agent-${owner_handle}`,
            user_id: OWNER_USER_ID,
            should_reset,
          }),
      })
      // KNOWN GAP, stated rather than implied: this sweep and the `/reset` thunk
      // above both address `cc-agent-*` ONLY, so the background `cc-nudge-*`
      // transcript is neither periodically swept nor reachable from `/reset`. It is
      // left that way deliberately for now — the policy stamps its cooldown per
      // `project_scope`, so folding a second instance's report into the same tick
      // would let one lane's reset suppress the other's, and a nudge composes short
      // one-shot prompts between CC's own auto-compacts rather than accumulating a
      // conversation. If that lane is ever observed growing, it needs its OWN policy
      // instance with its own cooldown map, not an extra `substrate_instance_id`
      // here.
      realmodeCleanups.push(() => {
        contextResetPolicy.stop()
        // Drop every rehydration listener the live-agent runner registered on the
        // reset bus, so a composer teardown leaves no dangling subscribers (Argus
        // r1 nit — the runner's `contextResetSignal.subscribe` has no unsubscribe;
        // clearing the set here is the single teardown seam).
        contextResetListeners.clear()
      })
    }
    // C3d — the app-ws adapter `late<T>` two-phase seam. adapter ↔ receiver are
    // mutually referential (the receiver replies via `adapter.send`); the seam
    // breaks the cycle without a `used-before-assigned` hazard. The socket cannot
    // dispatch an inbound until boot completes, long after `appWs` is bound (in
    // `wireAppWs`, after `new AppWsAdapter`). It stays COMPOSER-owned because the
    // composer's `buildAppWsSendReply` (below) + the reminder/brief push registry
    // deref it too.
    const appWs = late<AppWsAdapter>('app_ws_adapter')
    // Reply factory: a live-agent turn emits `ChatOutbound`; translate the
    // user-facing `agent_message` into an app-ws `OutgoingMessage` and fan it
    // out via the adapter (which stamps message_id/ts + persists when a chat log
    // is wired). Typing/ack/status frames are web-shaped and dropped. Carries
    // any button options/prompt_id/kind/allow_freeform/upload_affordance so
    // steady-state live-agent prompts render with the SAME button UI onboarding
    // uses (one renderer, one path).
    // The result-returning CORE: builds the app-ws message, AWAITS the adapter, and
    // returns whether it delivered live (for the `deliver` seam's delivered_live).
    // The public `buildAppWsSendReply` below wraps this in fire-and-forget to keep the
    // `(out) => void` wiring contract (app-ws.ts) — a rejection must not escape into
    // sendSafe's SYNC-only guard.
    const buildAppWsSendReplyResult =
      (channel_topic_id: string, project_id?: string, opts?: { notify?: boolean }) =>
      async (out: ChatOutbound): Promise<boolean> => {
        // WHO OWNS THE NOTIFICATION FOR THIS SEND, stated at the call site.
        //
        // This function has exactly two callers and they are NOT peers: a live
        // agent turn calls it DIRECTLY, and `deliver` calls it as its live
        // fan-out (`push.app`). So a delivered post passes through here too —
        // and `deliver` already notifies from its own seam, with the dedup and
        // the delivered_at stamp that belong to it.
        //
        // Notifying unconditionally here therefore BUZZED HIM TWICE for every
        // out-of-turn post, which is exactly what the push E2E caught: expected
        // 1 push, received 2. Defaulting to false and letting the live-turn call
        // site opt IN keeps one notification per message with the ownership
        // written down, rather than inferred from which stack frame you are in.
        const ownsNotify = opts?.notify === true
        if (out.type !== 'agent_message') return false
        const msg: OutgoingMessage = {
          topic: {
            topic_id: '',
            channel_kind: 'app_socket',
            channel_topic_id,
            project_id: project_id ?? null,
            privacy_mode: 'regular',
          },
          text: out.body,
        }
        if (out.options !== undefined && out.options.length > 0) {
          // Carry the HUMAN-READABLE option text into `InlineChoice.label` (the
          // adapter renders the button's `body` from it) — NOT the "A"/"B"
          // legend, which would paint live onboarding buttons as bare letters
          // (Codex P2, 2026-06-30). Shared, unit-tested helper.
          msg.inline_choices = optionsToInlineChoices(out.options)
        }
        const adapter_options: Record<string, unknown> = {}
        if (project_id !== undefined) adapter_options['project_id'] = project_id
        if (out.prompt_id !== undefined) adapter_options['prompt_id'] = out.prompt_id
        if (out.kind !== undefined) adapter_options['kind'] = out.kind
        if (out.allow_freeform !== undefined) adapter_options['allow_freeform'] = out.allow_freeform
        if (out.upload_affordance !== undefined) {
          adapter_options['upload_affordance'] = out.upload_affordance
        }
        // FIX #333 — a transient system notice (the cold-start "Waking up…" ack)
        // is live-only: carry the flag so `AppWsAdapter.send` fans it out WITHOUT
        // persisting a chat_log row (no stray bubble on reload).
        if (out.system_notice === true) adapter_options['system_notice'] = true
        if (Object.keys(adapter_options).length > 0) msg.adapter_options = adapter_options
        // AWAIT the real adapter result marker (O6) so delivered_live is accurate:
        // `app-ws:<id>` = a live device received it; `app-ws:dropped:<id>` (no live
        // socket) / `app-ws:lost:<id>` (append failed, uncaptured) = NOT delivered
        // live. `deref` before the adapter binds returns undefined → not delivered.
        // The chat_log persist happens inside adapter.send, so the durable resume row
        // is written before this resolves. The delivered_live boolean is returned at
        // the END (after the best-effort last_activity stamp below).
        const marker = await appWs.deref((adapter) => adapter.send(msg))
        const sent = parseAppWsSendMarker(marker)
        const deliveredLive = sent.delivered_live
        // NOTIFY HIS DEVICES FOR AN ORDINARY REPLY TOO (owner, 2026-08-15:
        // "Everything should be a chat message, and I get notified for any and
        // all chat messages if I'm not actively in the app").
        //
        // This path was excluded ON PURPOSE until now, and the reasoning was
        // sound at the time: he sent the message that caused this reply, so it
        // is in-turn, and buzzing someone about the answer to what they just
        // typed is noise. What changed is the OTHER half — the device now
        // declines to interrupt the conversation on screen
        // (`app/lib/push-foreground-policy.ts`). With that in place, "in-turn"
        // stops being a proxy for "he is looking": he can send a message, put
        // the phone down, and the reply is news exactly the way it is in every
        // other chat app.
        //
        // ⚠️ SO THE TWO HALVES ARE COUPLED. If that device policy is ever
        // weakened, this notify has to be revisited in the SAME change, or his
        // phone buzzes while he types into it.
        //
        // Gated on `durable`, not on `!delivered_live`: the id has to point at a
        // row that exists. `app-ws:dropped:<id>` — persisted, nobody listening —
        // is precisely the case worth notifying, while `app-ws:lost:<id>` has no
        // row for the tap to open. The old `!startsWith` predicate could not tell
        // those apart. A `system_notice` is live-only by construction and carries
        // no row at all.
        if (
          shouldNotifyForSend({
            owns_notify: ownsNotify,
            system_notice: out.system_notice === true,
            sent,
          }) &&
          chatMessagePush !== undefined
        ) {
          // Fire-and-forget: a push failure must never cost the reply. The sink
          // already records its own outcome.
          fireAndForget('composer.chat-message-push', (async (): Promise<void> => {
            await chatMessagePush({
              project_id: project_id ?? null,
              message_id: sent.message_id as string,
              body: out.body,
            })
          })())
        }
        // Rail-redesign: an agent reply on a PROJECT topic is fresh activity —
        // stamp the project's `last_activity_at` and re-fan `projects_changed`
        // so every connected rail reorders (this project pops to the top) and
        // its unread badge updates live. Best-effort + General-exempt (a General
        // reply carries no project_id). The stamp is a tiny UPDATE; the fan is
        // an idempotent full-snapshot push, so doing it per agent turn is fine.
        // FIX #333 — a transient system notice (cold-start ack) is NOT real
        // activity: it's never persisted, so it must not pop the project or
        // touch `last_activity_at`.
        if (out.system_notice !== true && project_id !== undefined && project_id.length > 0) {
          // Stamp THEN emit — the re-fanned frame is ordered by
          // `last_activity_at`, so the UPDATE must commit before we rebuild it or
          // this project wouldn't yet have popped to the top. Async IIFE keeps
          // the fan itself sync + non-throwing; a stamp failure still emits (the
          // frame just keeps the prior order).
          fireAndForget('composer.task', (async (): Promise<void> => {
            // P4 (table-ownership): the exact UPDATE moved into the owning
            // store — `touchActivityIncludingArchived` (best-effort, never
            // throws), NOT `touchActivity` (whose predicate also skips
            // archived rows; converging the two was not provably
            // behaviour-preserving).
            await projectSettingsStore.touchActivityIncludingArchived(project_id)
            emitProjectsChangedNow(OWNER_USER_ID)
          })())
        }
        return deliveredLive
      }
    // The public `(out) => void` callback the app-ws wiring (receiver / seed /
    // button-choice / opening / sendSafe paths) consumes — UNCHANGED contract. It
    // fire-and-forgets the awaitable core so a rejection is caught by the guarded
    // fireAndForget sink, never surfacing past sendSafe's synchronous-only try/catch.
    const buildAppWsSendReply =
      (channel_topic_id: string, project_id?: string) =>
      (out: ChatOutbound): void => {
        // The LIVE-TURN send owns its notification: nothing else will send one
        // for an ordinary reply. `deliver`'s call site (above) deliberately does
        // not, because `deliver` notifies from its own seam.
        fireAndForget(
          'composer.deref',
          buildAppWsSendReplyResult(channel_topic_id, project_id, { notify: true })(out),
        )
      }
    // ── app-ws receiver + delivery cluster (C3d: carved to open/wiring/app-ws.ts) ─
    // The Path-1 closing/opening delivery (`onboardingMsg` bind), the ephemeral
    // typing + onboarding-prompt + import-progress translators, the engine
    // button-prompt router bind, the inbound receiver, `createAppWsSurface(...)`
    // with its on_session_open / on_button_choice hooks, the clarifying poster
    // bind (#337), and the trident terminal-result durable sink (#339). `appWs` is
    // BOUND inside (after `new AppWsAdapter`); `onboardingMsg` is bound at the SAME
    // sequence point as before. `buildAppWsSendReply` (composer-owned, above) is
    // threaded in so the receiver / seed / opening paths share one reply path.
    // O6 — bind the ONE awaitable recovered-reply delivery both the live sink and
    // the reconnect drain share. It sends the rendered reply through the app-ws
    // adapter and returns its REAL result id (delivered / dropped-persisted / lost /
    // unbound) so the caller classifies it — NOT the fire-and-forget bridge that
    // always returns `true`. `appWs.deref` is lazy, so binding before the adapter is
    // constructed is fine (it resolves at runtime, when a recovered reply fires).
    recoveredReplyDeliverHolder.send = async (
      topic_id: string,
      event: ChatOutbound,
    ): Promise<string | undefined> => {
      const msg: OutgoingMessage = {
        topic: {
          topic_id: '',
          channel_kind: 'app_socket',
          channel_topic_id: topic_id,
          project_id: null,
          privacy_mode: 'regular',
        },
        text: event.type === 'agent_message' ? event.body : '',
      }
      return appWs.deref((adapter) => adapter.send(msg))
    }
    const {
      appWsSurface,
      channelRouter,
      bindChannelHandler,
      cleanups: appWsCleanups,
    } = wireAppWs(wiringCtx, {
      appWs,
      buildAppWsSendReply,
      onboardingMsg,
      importWatchHolder,
      appWsButtonPromptRouter,
      appWsImportProgressRouter,
      buildClarifyPoster,
      appWsRegistry,
      webPresence,
      appWsChatTurn,
      canDispatchLiveAgent,
      scribeOnUserTurn,
      // M2 task 5 — resolve a voice note's transcript for the SCRIBE text (voice
      // → text → gbrain parity). The resolver sets `transcript` only for audio,
      // so no extra type check is needed here.
      attachmentTranscript: (url: string): string | null => {
        const r = resolveChatAttachmentLocalPath(owner_home, url)
        return r === null ? null : (r.transcript ?? null)
      },
      chatCommandFilter,
      // `/task` — see `WireAppWsInput.tasksChatDeps` for why this rides the
      // receiver rather than `chatCommandFilter` (the filter result shape has
      // no buttons field, and the Tasks Core answers with button rows).
      tasksChatDeps: tasksCoreRegistry.asResolver(),
      appOwnerAuth,
      appWsToken,
      bindIsLoopback,
      landing,
      emitProjectsChangedIfChanged,
      buildProjectsChangedFrame,
      isOnboardingActive,
      finalizeImportOnboardingIfReady,
      readProjectRows,
      activeChatProjects,
      railChatKey,
      stampUserTimezone: async (timezone): Promise<void> => {
        const result = await stampExistingUserTimezone(owner_home, timezone)
        if (result === 'written') personaLoader.invalidate('USER.md')
        if (result === 'rejected') log.warn('user_timezone_stamp_rejected', { project: project_slug })
      },
      // O6 / #106 — drain any recovered replies buffered for a topic while the
      // owner was offline, on reconnect (deduped in the shared store). Bound to the
      // SAME `recoveredReplyStore` the live-agent substrate's `onRecoveredReply`
      // sink persists into + the composer-owned `buildAppWsSendReply`. Omitted
      // LLM-less (no conversational substrate → the store is never written).
      ...(liveAgentRecoveredReplySink !== undefined
        ? {
            recoveredReplyDrain: (channel_topic_id: string): void => {
              // Fire-and-forget the drain (on_session_open must not block on it),
              // but the drain AWAITS real per-row delivery through the SAME awaitable
              // adapter send the live sink uses, then classifies the result: a real
              // id or `app-ws:dropped:*` is durable (persisted → resume shows it once,
              // so NOT retried — a retry would double-append); `app-ws:lost:*` or an
              // unbound adapter persisted nothing → throw so the row stays pending.
              fireAndForget(
                'composer.recovered-reply-drain',
                drainRecoveredReplies({
                  topic_id: channel_topic_id,
                  store: recoveredReplyStore,
                  send: async (event: ChatOutbound): Promise<void> => {
                    const deliver = recoveredReplyDeliverHolder.send
                    const id = deliver === undefined ? undefined : await deliver(channel_topic_id, event)
                    assertRecoveredReplyPersisted(id)
                  },
                  log_tag: '[open][recovered-reply]',
                }),
              )
            },
          }
        : {}),
    })
    for (const cleanup of appWsCleanups) realmodeCleanups.push(cleanup)

    // §F6a — bind the board X-cancel/delete terminal-write chokepoint now that the
    // durable delivery sink exists. Its observer chain runs the same USER-FACING
    // observers the tick loop's `on_terminal` does — delivery → durable app-ws
    // sink; board reconcile → canonical work-board store; skill-forge audit — so a
    // cancelled build reconciles + notifies exactly as a loop-reaped one does.
    // NOTE (RC2): this is a SEPARATE assembly from the tick loop's
    // `tridentOnRunTerminal`; it DELIBERATELY does NOT include the RC2 nexus
    // producer. A force-terminate / cancel is not an OUTER-LOOP HARVEST — no
    // handoff happened and Argus rendered no verdict — so it must emit no nexus
    // event. This is enforced structurally (the producer isn't wired here) AND
    // robustly at the producer (`isTridentHarvestTerminal` keys on the durable
    // `harvested_at` marker, which `terminalTransition` never sets), so even if a
    // future change routed a terminate through the producer it would emit nothing.
    // `boardRunStore` is a thin `TridentRunStore` over the SAME `db` the loop reads.
    /**
     * THE RELEASE HALF of the dispatch hold queue (#314 rebuild).
     *
     * Recording a hold without a release is worse than never holding: the card
     * is parked, nothing ever re-fires it, and it stalls in silence with no
     * event that could clear it. So this observer is not optional garnish — it
     * is the other half of the gates wired above, and the two must land
     * together.
     *
     * A terminal run is exactly the moment both hold kinds can clear: it drops
     * the run's file claims (the claim is a query over LIVE runs, so going
     * terminal releases them with no write), and it may have completed a card
     * some other card declared as a blocker.
     *
     * ORDER IS LOAD-BEARING — it is appended AFTER `buildBoardReconcileObserver`,
     * which is what marks the finished card `done`. Placed before it, the sweep
     * would read the blocker as still unfinished and leave every dependent held
     * until some unrelated run happened to go terminal.
     */
    const tridentHoldSweep = buildDispatchHoldSweep({
      holds: tridentDispatchHolds,
      board: workBoardStore,
      makeDispatchDeps: (hold) => ({
        store: boardRunStore,
        board: workBoardStore,
        // The queue is handed back in, so a card released off one hold and
        // immediately blocked by another is re-parked rather than dispatched.
        holds: tridentDispatchHolds,
        project_slug: hold.project_slug,
        repo_path: owner_home,
        resolveMergeMode: resolveTridentMergeMode,
        landedProbe: tridentLandedProbe,
        hostRunner: tridentHostRunner,
        preflight: tridentCodexBuildPreflight,
        // #1237 — an unattended re-dispatch admits for the hold's own scope, so a
        // fenced project keeps its card queued until admission reopens.
        projectAdmission: dispatchAdmissionForKey(hold.project_slug, 'hold-drain'),
        // Replay the ORIGINATING turn's chat/limits context, so a build that
        // finally starts an hour later still answers into the conversation that
        // asked for it instead of going silently to no one.
        ...(hold.payload?.chat_id !== undefined ? { chat_id: hold.payload.chat_id } : {}),
        ...(hold.payload?.thread_id !== undefined ? { thread_id: hold.payload.thread_id } : {}),
        ...(hold.payload?.channel_kind !== undefined ? { channel_kind: hold.payload.channel_kind } : {}),
        ...(hold.payload?.max_rounds !== undefined ? { max_rounds: hold.payload.max_rounds } : {}),
        ...(hold.payload?.max_task_iterations !== undefined
          ? { max_task_iterations: hold.payload.max_task_iterations }
          : {}),
      }),
    })
    boardTerminatorHolder.bind(
      buildTridentTerminator({
        store: boardRunStore,
        observer: composeTerminalHook(
          buildTridentDelivery({ sink: channelRouter }),
          [releaseBuildLeaseOnTerminal, buildBoardReconcileObserver(workBoardStore), skillForgeOnRunTerminal, terminalBuildWake, tridentHoldSweep].filter(
            (o): o is (run: TridentRun) => Promise<void> => o !== null,
          ),
        ),
        // Codex r7 — an out-of-band cancel must fan the SAME live transition the
        // tick loop fires (`on_run_transition` below), so a connected rail drops
        // the cancelled run from `live_runs` immediately instead of retaining it
        // until the next unrelated event. Same two best-effort, diff-gated fans.
        onTransition: {
          onTransition: async (run): Promise<void> => {
            fanWorkBoardChanged(run.project_slug)
            emitProjectsChangedIfChanged(OWNER_USER_ID)
          },
        },
      }),
    )
    codegenTerminatorHolder.bind(
      buildTridentTerminator({
        store: boardRunStore,
        observer: composeTerminalHook(
          { onTerminal: async (): Promise<void> => {} },
          [releaseBuildLeaseOnTerminal, buildBoardReconcileObserver(workBoardStore), skillForgeOnRunTerminal, terminalBuildWake, tridentHoldSweep].filter(
            (o): o is (run: TridentRun) => Promise<void> => o !== null,
          ),
        ),
        onTransition: {
          onTransition: async (run): Promise<void> => {
            fanWorkBoardChanged(run.project_slug)
            emitProjectsChangedIfChanged(OWNER_USER_ID)
          },
        },
      }),
    )

    // #342 — bounded Forge merge-conflict resolver: a fresh ephemeral REPL rooted
    // in the conflicted worktree, reusing the SAME per-cwd factory the dispatch
    // family uses. Gated on that factory's credential pools; a native owner alone
    // cannot run this helper. Absent → a rebase conflict escalates a specific question
    // to chat rather than auto-resolving.
    const tridentConflictResolver =
      ephemeralSubstrateAvailable
        ? buildForgeConflictResolver({
            build_substrate: makeEphemeralSubstrate('cc-trident-resolve'),
          })
        : undefined

    // #541 — THE ARBITER TIER, above the resolver. `buildFableArbiter` had been
    // built, unit-tested and exported with ZERO production call sites since
    // 2026-08-15; this is the construction that gives it one. A fresh ephemeral
    // REPL with NO TOOLS AT ALL gets ONE bounded turn when the resolver escalates,
    // and returns one bit: grant another resolver round, or let the escalation
    // reach the owner. Nothing it writes is passed anywhere — the guidance channel
    // was removed because it let an untrusted judge steer a credentialed agent —
    // and `approve`/`merge`/`skip-review` cannot even enter the option set
    // (`FORBIDDEN_OPTION_IDS`). Instance prefix per `arbiter.ts`. Gated on the SAME
    // helper-credential predicate as the resolver. Unavailability remains
    // evidence for the project decision turn.
    //
    // CREDENTIAL-FREE BY PROFILE, not by prompt — the `PROFILE_LEAK_FIXER` rule
    // fourteen lines below, and this turn needs it MORE than that one does. On the
    // default `PROFILE_EPHEMERAL` the spawn carries `GH_TOKEN` plus a git
    // credential helper, so the three actions `arbiter.ts` excludes from the
    // OPTION SET — approve, merge, skip review — were all reachable from the
    // PROCESS via `gh pr merge` / `git push` / `gh api`, leaving a prompt sentence
    // as the only boundary. And the boundary has to hold against text this repo
    // does not author: the arbiter's evidence embeds the conflict resolver's own
    // escalation question, which another bounded agent wrote. `PROFILE_ARBITER`
    // drops the grant, so the authority the option set excludes structurally is
    // absent from the environment too.
    const tridentArbiter =
      ephemeralSubstrateAvailable
        ? buildFableArbiter({
            build_substrate: makeEphemeralSubstrate('cc-trident-arbiter', PROFILE_ARBITER),
          })
        : undefined

    // Purity-preflight fixer (2026-08-31): a fresh ephemeral REPL rooted in the
    // preflight's scratch worktree rewords gate-flagged prose so a finding is a
    // fixable defect in THIS round instead of a guaranteed-red PR. Same gating
    // as the conflict resolver — a native owner alone cannot run this helper. Absent →
    // findings are annotated on the PR and CI stays the enforcement of record.
    // CREDENTIAL-FREE BY PROFILE, not by prompt. The reword turn never commits, never pushes and
    // never opens a PR — the outer preflight does all three — so it runs on `PROFILE_LEAK_FIXER`,
    // which is `PROFILE_EPHEMERAL` minus the GitHub grant. It is the one dispatch here that reads
    // text the gate has already objected to, and it needs nothing that publishes.
    const tridentLeakFixer =
      ephemeralSubstrateAvailable
        ? buildLeakPreflightFixer({
            build_substrate: makeEphemeralSubstrate('cc-trident-leakfix', PROFILE_LEAK_FIXER),
          })
        : undefined

    // ── F4 — wire the supervision watchdog for real (D-8 = wire) ─────────────
    // Both supervision systems were decorative: the `watchdog/` package ran with
    // a no-op notifier + a never-stale heartbeat, and the subagent watchdog
    // (`runLifecycleTick`) was NEVER scheduled. F4 wires them THROUGH O4
    // (`system_events`) + P7 (the persisted `SubagentRegistry`). NOTIFY-ONLY:
    // it DETECTS + NOTIFIES; it changes no control flow and kills nothing
    // (enforcement is a separate flagged PR).

    // (1) Real heartbeat source (replaces the never-stale `() => Date.now()`
    // stub). The gateway's `WATCHDOG=1` tick pulses this via the `on_gateway_tick`
    // seam below; when the TICK LOOP stops advancing the pulse (timer cleared /
    // scheduler died) while the supervisor loop keeps running, the heartbeat goes
    // STALE and the detector fires. NOTE: this does NOT catch a synchronous
    // event-loop wedge (both loops freeze together; the resumed pulse masks it) —
    // systemd's `WatchdogSec` is the out-of-process teeth for that. See
    // `watchdog/heartbeat.ts`. Pre-pulse once so a freshly-booted gateway reads
    // healthy before the first tick lands.
    const heartbeatPulse = new HeartbeatPulse()
    heartbeatPulse.pulse()

    // (4) Real watchdog notifier — routes each fired alert to app-ws delivery AND
    // O4's `system_events` journal. FULLY GUARDED (fire-and-forget): a delivery or
    // emit failure can NEVER throw into the supervisor tick (same contract O4/P7
    // established). app-ws is single-owner, so broadcast to every live topic.
    //
    // SWALLOW is CORRECT here (round-4 sweep, audited): this is the SIX-DETECTOR
    // supervisor's notify, whose DURABLE surfacing is the `watchdog_alerts` ledger
    // that `WatchdogSupervisor.runOnce` persists via `AlertStore.record` BEFORE
    // this notify — and THAT persist (which throws on a real failure) is what gates
    // the incident-edge commit. So this notify is a best-effort SECONDARY push
    // (ephemeral app-ws + the O4 convenience journal) on top of an already-durable
    // ledger row; a lost push is not a lost alert (it is queryable in
    // `watchdog_alerts`). This differs from the DISPATCH path, which has NO durable
    // ledger — there the O4 write IS the surfacing, so its sink propagates.
    const watchdogNotifier: WatchdogNotifier = {
      notify: async (alert: WatchdogAlert): Promise<void> => {
        try {
          // TRANSIENT by construction (`system_notice: true`) — see
          // `buildWatchdogAlertEnvelope` for why that flag is load-bearing and
          // why `ts` must stay the EMIT time rather than `alert.detected_at`.
          const env = buildWatchdogAlertEnvelope(alert)
          // Broadcast to all live topics is INTENDED here (round-11 sweep): a
          // six-detector `WatchdogAlert` is a SYSTEM-WIDE condition (stale
          // heartbeat, DB-lock contention, cooldown saturation) — it carries NO
          // per-binding `delivery_target`, so there is no narrower target to honor.
          // (Contrast the DISPATCH path, whose alert IS bound to one conversation
          // and is scoped via `selectDispatchAlertTopics`.)
          for (const topic of appWsRegistry.topics()) {
            try {
              appWsRegistry.send(topic, env)
            } catch {
              // one dead socket must not stop the rest / the emit below
            }
          }
        } catch {
          // app-ws delivery is best-effort — never throw into the tick
        }
        // O4 — VISIBILITY row. AWAIT the durable write (round-15): `notify()` must
        // not resolve before it completes, else the supervisor commits the incident
        // and considers the tick drained while the `system_events` write is still in
        // flight — and the quiescing `WatchdogSupervisor.stop()` (awaited before
        // `db.close()`) could then close the DB mid-write, permanently losing the
        // row. `emitSystemEvent` is fully guarded (never throws/rejects), so awaiting
        // it cannot break the tick; a null ambient sink is an awaited no-op.
        await emitSystemEvent({
          event: 'watchdog_alert',
          module: 'watchdog',
          level: 'warn',
          project_slug: alert.owner_slug,
          payload: { id: alert.id, kind: alert.kind, ...alert.payload },
        })
      },
    }

    // (5) Schedule the subagent lifecycle watchdog tick — the piece that was
    // NEVER scheduled. NOTIFY-ONLY: `notify_only: true` DETECTS a stuck/dead
    // dispatch and emits a NON-TERMINAL suspected-stuck ALERT — it does NOT
    // `failRun` it (nothing killed, no record transitioned) and does NOT push a
    // terminal `crashed` completion report (Blocker-A). The alert is journaled to
    // O4 `system_events` (`watchdog_alert`, Blocker-C — the same journal the six
    // general detectors reach) AND fanned to app-ws as a non-terminal notice. The
    // `notified` ledger suppresses the every-tick repeat for a still-live stuck
    // run. Gated on `dispatchService` (no dispatcher → empty registry → nothing
    // to supervise). Registered in `realmodeCleanups` so shutdown clears it.
    //
    // ENFORCEMENT DEFERRED: killing a wedged dispatch after a threshold is a
    // SEPARATE flagged PR. The 5-min `DEFAULT_STUCK_THRESHOLD_MS`
    // (`runtime/subagent/watchdog.ts`) is UNVERIFIED against real dispatch
    // durations for killing — it only gates a NOTIFICATION here.
    if (dispatchService !== null) {
      // PERSIST-BEFORE-DELIVER (round-9/14 class fix), enforced by the shared
      // `buildDispatchStuckAlertSink` factory: the durable `journal` (O4
      // `watchdog_alert` — the DELIVERY GATE, there is no `watchdog_alerts` ledger
      // for dispatch alerts unlike the six general detectors) is awaited FIRST and a
      // real failure PROPAGATES; the user-visible app-ws `push` fires ONLY after the
      // journal confirms a durable record. `journal` returns whether it actually
      // PERSISTED: a null ambient sink writes NOTHING → returns FALSE → the factory
      // suppresses the push and leaves the run un-latched (round-14: a visible alert
      // with no durable record was the hole). The O4 sink is always wired at gateway
      // boot (`gateway/index.ts` `pushSystemEventSink`), so `false` never happens in
      // production — it is a misconfiguration/sidecar signal.
      const dispatchStuckAlertSink: DispatchSuspectedStuckSink = buildDispatchStuckAlertSink({
        journal: async (alert): Promise<boolean> => {
          const eventSink = resolveSystemEventSink()
          if (eventSink === null) return false // no durable target → do NOT push/latch
          await eventSink.record({
            event: 'watchdog_alert',
            module: 'watchdog',
            level: 'warn',
            project_slug,
            payload: {
              source: 'dispatch_lifecycle',
              run_id: alert.run_id,
              agent_kind: alert.agent_kind,
              reason: alert.reason,
              age_ms: alert.age_ms,
            },
          })
          return true // durably recorded → the visible push may fire
        },
        push: (alert): void => {
          const env: AppWsOutboundAgentMessage = {
            v: 1,
            type: 'agent_message',
            body: alert.markdown,
            message_id: `watchdog:dispatch:${alert.run_id}`,
            ts: Date.now(),
          }
          // Route by the dispatch's RECORDED delivery target (round-11/13 privacy
          // boundary): a run bound to a specific app_socket binding is pushed to
          // THAT topic only, never broadcast into unrelated conversations. A real
          // dispatch always carries its origin now (round-13 stamping); an
          // origin-LESS (system-initiated) alert falls back to the owner-ROOT topic
          // only — never fanned to sibling PROJECT topics.
          for (const topic of selectDispatchAlertTopics(alert, appWsRegistry, {
            owner_root_topic: appWsTopicId(OWNER_USER_ID),
          })) {
            try {
              appWsRegistry.send(topic, env)
            } catch {
              // one dead socket must not stop the rest
            }
          }
        },
      })
      const lifecycleWatchdog = scheduleDispatchLifecycleWatchdog({
        registry: subagentRegistry,
        control: subagentControl,
        alert_sink: dispatchStuckAlertSink,
      })
      // §F2 — this factory self-starts, so register-before-start isn't possible.
      // Wrap so a duplicate-name registration failure STOPS the just-started
      // loop instead of leaking a running timer with no reachable stop handle.
      try {
        loopRegistry.register(lifecycleWatchdog.describe())
      } catch (err) {
        await lifecycleWatchdog.stop()
        throw err
      }
      // stop() is ASYNC + QUIESCING — the gateway's shutdown drain AWAITS every
      // realmode cleanup BEFORE `db.close()` (drainRealmodeCleanups → db.close),
      // so an in-flight lifecycle tick fully drains before the DB closes and can
      // never persist / prune against a closing database (round-7 High 2).
      realmodeCleanups.push(() => lifecycleWatchdog.stop())
    }

    // M2-1 — ARM the Cores→scribe fan-out with the LIVE Google clients, LAST
    // (same discipline as reflectLoop below): its `stop()` cleanup was registered
    // early in `wireMemory` for shutdown ordering, but arming (build + start the
    // Calendar scheduler) is deferred to here so (a) it binds the REAL
    // `mountOpenCores` clients — `calendar_core`/`email_managed_core` share these
    // exact instances, so a CONNECTED Google account now actually feeds ambient
    // calendar events into memory (pre-M2-1 it armed with an in-memory fallback and fed
    // nothing) — and (b) a composition failure before this point leaves no
    // scheduler started. `arm()` is itself failure-atomic. Null (LLM-less box, no
    // scribe) → no-op. OAuth-less → the clients are in-memory fallbacks and the
    // scheduler fans out nothing (unchanged), which is correct.
    if (coresScribeFanOut !== null) {
      coresScribeFanOut.arm({
        calendarClient: coresWiring.calendarClient,
      })
    }

    // RB3 ([BEHAVIOR]) — ARM the reflect-consolidation loop LAST, after every
    // failure-prone composition step above has succeeded, so a composer throw can
    // never leak a running interval (its quiescing stop() cleanup was already
    // registered before the memory cleanups, for shutdown ordering). Register-
    // before-start (dup-name → throw at boot, before the timer arms). The loop is
    // always live now (memory consolidation ON by default).
    loopRegistry.register(reflectLoop.describe())
    // Failure-atomic: if arming the timer throws, STOP the (partially-started)
    // loop before re-throwing so composition never rejects with a live/dangling
    // reflect timer — same discipline as the dispatch lifecycle watchdog above.
    try {
      reflectLoop.start()
    } catch (err) {
      await reflectLoop.stop()
      throw err
    }

    // Same discipline for the credential-usage probe: register, then arm last,
    // and stop a partially-started loop before re-throwing.
    loopRegistry.register(credentialUsageMonitor.loop.describe())
    try {
      credentialUsageMonitor.loop.start()
    } catch (err) {
      await credentialUsageMonitor.loop.stop()
      throw err
    }

    // The Kimi gauge, armed the same way and UNCONDITIONALLY — like the
    // credential probe, a tick without a key does a cheap store read and no
    // network call, so a key entered in Settings starts being metered without a
    // restart. Arming it only when a key exists at boot is the shape that makes a
    // newly-connected account look broken.
    loopRegistry.register(kimiUsageMonitor.loop.describe())
    try {
      kimiUsageMonitor.loop.start()
    } catch (err) {
      await kimiUsageMonitor.loop.stop()
      throw err
    }

    // ── work-wakeup — the server-side continuation tick ──────────────────────
    // "My sessions need to wake up and check every 5min … and actually take
    // actions." A per-project 5-minute sweep: every Work Board item that is
    // `in_progress` with NO live bound run gets its project's warm chat session
    // re-entered with a continue-work turn (same substrate entry + tool surface
    // as a fired reminder — `gateway/proactive/work-wakeup.ts` for why this must
    // be server-side, never a session-scheduled wakeup). Registered
    // UNCONDITIONALLY (like the kimi gauge), so a credential added later starts
    // waking work without a restart. On an LLM-less box the tick is NOT a silent
    // no-op: `readiness` below returns not-ready, the sweep returns before
    // selection with `unavailable = 1`, and the loop logs it. A tick that
    // CANNOT act must never look like one with NOTHING to do (#1085).
    const workWakeup = buildWorkWakeupLoop({
      // An item a live run is driving already has a wakeup driver (the trident
      // tick) — waking it here would double-drive one work item. "Live" is
      // measured, not assumed: a run that has stopped advancing is not a driver,
      // and deferring to one is how this loop went silent after a single firing.
      // The policy + the evidence live in `work-wakeup-selection.ts`.
      // THE LLM-LESS PROBE, PROMOTED OUT OF `listOutstanding` (#1085).
      //
      // It used to live inside the selector as `if (reminderComposeSubstrate ===
      // null) return []`, which expressed "this instance cannot run a wakeup at
      // all" in the SAME value a healthy instance with an empty board returns. The
      // sweep then came back all-zero and `buildWorkWakeupLoop` prints nothing on
      // an all-zero tick, so a box whose unattended path was dead emitted exactly
      // the same thing — nothing — as a box with no outstanding work. Two states,
      // one signal: ISSUES #1053 and #1071 in a third place.
      //
      // Asked as a PRECONDITION, the same condition is counted (`unavailable`) and
      // named in the journal, and the selector below goes back to answering only
      // the question it is named for.
      //
      // It probes `reminderComposeSubstrate` — the substrate this loop actually
      // composes on (`cc-nudge-*`), not the owner's chat REPL. This loop is
      // timer-driven, so it moved onto the background lane along with the fired
      // reminder; probing `liveAgentSubstrate` would read a different substrate's
      // availability than the one the compose needs.
      readiness: (): WakeupReadiness =>
        reminderComposeSubstrate === null
          ? {
              ready: false,
              reason:
                'no background compose substrate on this instance (no model credential), so no wakeup turn can be composed — this is NOT an empty Work Board',
            }
          : { ready: true },
      listOutstanding: (): WakeupProjectWork[] => {
        return selectWakeupWork({
          items: workBoardStore.listAllActive(),
          lookupRun: (run_id: string) => boardRunStore.get(run_id),
          // THE SAME LIVENESS LEDGER THE HANG WATCHDOG READS. Without it this
          // sweep and the trident reaper disagree about the same run: since the
          // wrappers gained a 5-minute mid-phase heartbeat the watchdog spares a
          // healthy long build past 90 min, and a wakeup keyed only on
          // `last_advanced_at` would then start driving that item at 100 min.
          latestStageEventAt: (run_id: string) => boardRunStore.latestStageEventAt(run_id),
          owner_slug: project_slug,
          now_ms: Date.now(),
        })
      },
      // Most recent GENUINE owner turn in this project's chat, across both
      // topic roots — the same person-only watermark the idle-nudge sweep
      // trusts (`last_user_activity_at`; agent/system rows contribute nothing).
      ownerActivityMs: async (project_key: string): Promise<number | null> => {
        const want = workBoardProjectIdForKey(project_slug, project_key) ?? null
        const rows = await landing.buttonStore.listTopicsByUser({
          user_id_prefix: [webTopicId(OWNER_USER_ID), appWsTopicId(OWNER_USER_ID)],
          now: Date.now(),
        })
        let max: number | null = null
        for (const row of rows) {
          if (row.project_id !== want || row.last_user_activity_at === null) continue
          if (max === null || row.last_user_activity_at > max) max = row.last_user_activity_at
        }
        return max
      },
      // IS A MACHINE ALREADY DRIVING THIS SESSION? Asked of the live in-flight
      // count kept at the one seam every background compose passes through
      // (`buildSubstrateReminderLlm`), so it sees the fired-reminder dispatcher
      // and the terminal-build wake too — not just this loop. Keyed on
      // `chat_scope` because that is what reaches `metering_context.project_id`
      // and therefore the warm-pool key: asking about any other string would
      // answer about a different child than the one that would serialize.
      agentBusy: (chat_scope: string): boolean => isBackgroundComposeInFlight(chat_scope),
      // #1237 — the sweep composes on the background child DIRECTLY, not through
      // the chat runner's admitted acting turn, so it admits its own lease for the
      // exact project scope, held through compose + post.
      admission: {
        admit: (projectId, workRef) => projectAdmission.admit(projectId, 'queuedDispatch', 'wakeup', workRef),
      },
      // The SAME warm-substrate wrapper the fired-reminder path composes
      // through — one substrate entry point, two callers — and on the SAME
      // background REPL (`cc-nudge-*`), never the owner's chat REPL. This wakeup is
      // timer-driven exactly like a fired reminder, so it carried exactly the same
      // hazard: a compose that aborts or crashes here used to evict the warm child
      // the owner was talking to. Null substrate never reaches compose
      // (listOutstanding returns [] above), but the seam still throws a named
      // reason if it somehow does.
      llm: {
        compose: (spec, opts): Promise<string> => {
          if (reminderComposeSubstrate === null) {
            return Promise.reject(
              new Error('no background compose substrate on this instance (no model credential)'),
            )
          }
          return buildSubstrateReminderLlm(reminderComposeSubstrate).compose(spec, opts)
        },
      },
      // Durable inert chat row + live push; the device buzz only for the loud
      // cases (BLOCKED / mechanism failure) — `deliver.ts` `notify: 'suppress'`.
      post: async ({ project_key, body, loud }): Promise<boolean> => {
        const explicit = workBoardProjectIdForKey(project_slug, project_key) ?? null
        const result = await deliver(resolveAppWsReminderTopic(explicit), {
          body,
          durability: 'inert',
          ...(loud ? {} : { notify: 'suppress' as const }),
        })
        return result.persisted
      },
      // The nudge REPL's constant `--tools` surface — the same list the fired-
      // reminder dispatcher passes, so both callers of `cc-nudge-*` present one
      // surface and its reuse guard never thrashes.
      tool_names: LIVE_AGENT_TOOL_NAMES,
      resolveModel: getBestModel,
    })
    loopRegistry.register(workWakeup.describe())
    try {
      workWakeup.loop.start()
    } catch (err) {
      await workWakeup.loop.stop()
      throw err
    }
    realmodeCleanups.push(async () => {
      await workWakeup.loop.stop()
    })

    // ── Telegram inbound webhook (`POST /webhook/telegram`) ──────────────────
    // The slot has been DECLARED since Sprint 18 (`gateway/http/route-slots.ts`)
    // and served by nobody, because `buildTelegramWebhookSurface` carried a
    // docblock claiming it was "called only by the Managed composer". There is
    // no such composer — the hosting overlay spawns THIS file per instance — so
    // the factory had no call site at all and the path answered the ladder's
    // default 404, indistinguishable from a typo. Verified live 2026-08-02
    // against a running instance: `POST /webhook/telegram` → 404, byte-identical
    // to an invented control path, while `/healthz` on the same server → 200.
    //
    // STATE-DERIVED, NOT FLAG-GATED. There is no toggle. The surface exists iff
    // this instance's SecretsStore holds all three Telegram values (bot token,
    // webhook secret, bot user id); the factory returns null otherwise and the
    // field stays unset, so the route is absent exactly as it is today. That
    // distinction matters for safety rather than taste: this is an
    // UNAUTHENTICATED endpoint whose only auth is the secret-token header, and
    // an instance with no configured secret has nothing to compare against. A
    // default Open install stores none of these — nothing in this repo writes
    // `kind:'bot_token'` or `label:'telegram'` — so a self-hoster who has not
    // deliberately provisioned a bot gets no new attack surface, not an open
    // one. Empty-string secrets are refused by the factory AND by the handler,
    // so "configured" cannot degenerate into "accepts everyone".
    //
    // `SecretsStoreError` is caught rather than propagated: corrupt Telegram
    // secrets must not take down chat, memory, or the rest of the boot. Corrupt
    // → logged → no Telegram route, same as unconfigured.
    //
    // SCOPE. Inbound only. `on_start_command` / `on_bind_command` are left
    // unset because their production factories live in a `signup/` module that
    // does not exist in this repo (the docblocks in
    // `gateway/wiring/build-telegram-webhook.ts` name files that are not here);
    // absent, `/start` deeplinks fall through to the normal message decoder
    // rather than crashing. The adapter is likewise not registered on
    // `channelRouter`, so OUTBOUND replies still travel the app-ws path — adding
    // a second outbound adapter is a routing decision, not a wiring fix.
    let telegramWebhookSurface: Awaited<
      ReturnType<typeof buildTelegramWebhookSurface>
    > = null
    // The receiver is late-bound because the bridge needs the client the
    // surface builds. A decoded update goes to the Telegram chat bridge
    // (`open/wiring/telegram-chat.ts`): access list, pairing, media download,
    // voice transcription, then a turn on the connected project's warm session
    // with the reply posted back to the chat. With no Telegram secrets there is
    // no surface, no route and no bridge, exactly as before.
    let telegramChatBridge: TelegramChatBridge | null = null
    const telegramAccess = new TelegramAccess(telegramAccessPath(owner_home))
    try {
      telegramWebhookSurface = await buildTelegramWebhookSurface({
        owner_handle,
        url_slug: project_slug,
        secrets: secretsStore,
        is_known_sender: (senderId) => telegramAccess.isAllowedUser(senderId),
        // Through the router like every channel: it resolves the chat's topic
        // and stamps the author, then the handler bound below passes the event
        // to the bridge.
        receiver: channelRouter,
      })
      if (telegramWebhookSurface !== null) {
        const telegramLog = createLogger('telegram-chat')
        telegramChatBridge = buildTelegramChatBridge({
          project_slug,
          owner_user_id: OWNER_USER_ID,
          project_topic_id: (projectId) => appWsProjectTopicId(OWNER_USER_ID, projectId),
          access: telegramAccess,
          client: telegramWebhookSurface.client,
          inbox_dir: joinPath(owner_home, 'telegram', 'inbox'),
          // Files a reply may send: project folders and the Telegram outbox, plus
          // any folder the operator names in NEUTRON_TELEGRAM_FILE_ROOTS
          // (colon-separated, absolute). Never the rest of the instance home,
          // which holds the database and the secrets key.
          reply_file_roots: [
            joinPath(owner_home, 'Projects'),
            joinPath(owner_home, 'telegram', 'outbox'),
            ...(env['NEUTRON_TELEGRAM_FILE_ROOTS'] ?? '')
              .split(':')
              .map((r) => r.trim())
              .filter((r) => r.startsWith('/')),
          ],
          ...(scribeOnUserTurn !== undefined
            ? {
                // The same general scribe the web chat runs after a user turn.
                scribe: ({ text, topic_id, observed_at }: { text: string; topic_id: string; observed_at: number }) =>
                  scribeOnUserTurn({
                    owner_slug: project_slug,
                    user_id: OWNER_USER_ID,
                    topic_id,
                    text,
                    observed_at,
                    author: { id: 'owner', display: 'owner' },
                  }),
              }
            : {}),
          seen_path: joinPath(owner_home, 'telegram', 'seen-updates.json'),
          // A background job the session started drops a JSON file here when it
          // finishes; the bridge runs a turn for that chat so the result is posted.
          wake_dir: joinPath(owner_home, 'telegram', 'wake'),
          chat_turn: appWsChatTurn,
          can_dispatch: (projectId) => canDispatchLiveAgent(projectId),
          transcribe: transcribeVoiceNote,
          log: {
            info: (event, meta) => telegramLog.info(event, meta ?? {}),
            warn: (event, meta) => telegramLog.warn(event, meta ?? {}),
          },
        })
        const bridgeForShutdown = telegramChatBridge
        drainTelegramBridge = () => bridgeForShutdown.close()
        bindChannelHandler('telegram', async (_topic, event) => bridgeForShutdown.receive(event))
        // The adapter's own `send` (plain text to a chat) becomes the router's
        // Telegram delivery; the bridge posts its replies and files itself.
        channelRouter.registerAdapter(telegramWebhookSurface.adapter)
      }
    } catch (err) {
      log.error('telegram_webhook_build_failed', {
        error: err instanceof Error ? err.message : String(err),
      })
      telegramWebhookSurface = null
    }

    // #1237 — the READ-ONLY liveness census of one project scope (parent, native
    // children, shells), and the maintenance owner that consumes it.
    const projectLiveness = buildProjectLiveness({
      admission: projectAdmission,
      turnInFlight: (projectId) => activityInspector.snapshot(inspectorScopeKey(projectId)).turn_in_flight,
      runs: boardRunStore,
      projectIdForRun: (run) => workBoardProjectIdForKey(project_slug, run.project_slug) ?? null,
    })
    livenessHolder.surface = projectLiveness
    const projectMaintenance = buildProjectMaintenance({
      admission: projectAdmission,
      liveness: projectLiveness,
      log: {
        info: (event, fields) => log.info(event, fields),
        error: (event, fields) => log.error(event, fields),
      },
    })
    return {
      db,
      // #1237 — the admission service chat and acting turns already admit
      // through; later producers and maintenance owners consume this field.
      project_admission: projectAdmission,
      // #1237 — exposed only: no loop, no trigger, nothing fences or replaces on
      // the census's answer in this build.
      project_liveness: projectLiveness,
      // #1226 — the project-scope lifecycle owner the live-chat substrate already
      // consults (Chat credential pin + verified handoff); sleep/wake reuses it.
      project_scope_lifecycle: projectScopeLifecycle,
      // #1237 — the maintenance owner: exact-generation replacement (`replace`) and
      // restart continuity (`resume`). `replace` has NO caller — no loop, watchdog,
      // admin route or reminder reaches it in this build. `resume` runs only from
      // `on_graph_ready` below.
      project_maintenance: projectMaintenance,
      // The graph binds the tool bridge after this composer returns. Survivors
      // regain authority only after that binding, with no synthetic chat turn.
      // Maintenance resumes its existing generation fences before pure startup
      // recovery can resume a lost parent. Recovery never takes a turn/build lease.
      on_shutdown_start: quiesceChatRecovery,
      on_graph_ready: async () => {
        const recovery = startProjectChatRecovery(async () => {
          await reconcileNativeDispatches()
          const scopes = [null, ...listProjectIds()]
          await adoptLiveAgentRepls(scopes)
          for (const projectId of scopes) {
            const outcome = await projectMaintenance.resume(projectId)
            if (outcome.status !== 'open') {
              log.info('project_maintenance_resumed', {
                projectId,
                status: outcome.status,
                ...('phase' in outcome ? { phase: outcome.phase } : {}),
                ...('reasons' in outcome ? { reasons: outcome.reasons.join('; ') } : {}),
              })
              continue
            }
            await recoverLiveAgentRepls([projectId])
            if (projectModelTier(env, projectId ?? undefined) === undefined &&
                resolveModelProvider(projectId ?? undefined).provider === 'openai-codex') {
              const recovered = await codexOwnerBindings.recoverExisting(projectId)
              if (recovered.status === 'refused') log.warn('codex_owner_recovery_refused', {
                projectId, reason: recovered.reason, retryable: recovered.retryable,
              })
            }
          }
        }, error => log.warn('project_chat_recovery_unavailable', {
          reason: error instanceof Error ? error.message : String(error),
        }))
        stopChatRecovery = recovery.stop
        await recovery.ready
      },
      project_slug,
      // ALWAYS set, never conditionally spread. A field the composer assigns
      // only sometimes is exactly the ambiguity `composition-field-coverage`
      // exists to catch, and it caught this. Normalising here also puts the
      // fail-closed reading in ONE place: a caller that did not say where the
      // handle came from has told us as much as a process that does not know
      // who it is, so it resolves to `true` and the credential surfaces refuse.
      slug_is_fallback: slug_is_fallback ?? true,
      // RA2 (gbrain live-or-loud) — surface the memory backend's boot-time
      // health so `boot()` can fold it into the terminal `/healthz`: a box whose
      // `gbrain` binary is missing now reports `status:'degraded'` +
      // `memory:'unavailable'` LOUDLY instead of silently grepping. Sourced from
      // `buildGBrainMemory`'s binary-presence probe (the same `command === null`
      // the boot warning fires on). A thunk so the shape can later reflect live
      // latch state without a contract change. RA5 fail-soft is untouched — this
      // is pure VISIBILITY: memory ops still degrade to the latched no-op, they
      // never crash a chat turn.
      memory_health: () => ({
        available: gbrainMemory.bootHealth.binaryPresent,
        ...(gbrainMemory.bootHealth.detail !== undefined
          ? { detail: gbrainMemory.bootHealth.detail }
          : {}),
      }),
      chat_topics_surface,
      chat_history_surface,
      // Single-owner has no Telegram channel — the topic handler + notifiers
      // are no-ops (the Managed composer uses the same shape for its base
      // composition).
      topic_handler: async () => undefined,
      // X5 — the pre-built `ChannelRouter` with the durable app-ws adapter
      // registered (`wireAppWs`). `build-core-modules` REUSES this instance for
      // its `channels` graph module, so trident terminal delivery (its
      // `on_terminal` hook) posts through `router.send` → the app-ws adapter.
      // This is what activates the real delivery seam on Open (the bare router
      // the module would otherwise construct has no adapter and throws on send).
      channel_router: channelRouter,
      // ISSUES #421 — MOUNT the cross-instance Connect API. Supplying this field
      // is what puts `/connect/v1/*` on the HTTP ladder; it is the SAME field,
      // and the same `gateway/composition.ts` block, that Managed uses. Whether
      // the mounted surface ANSWERS is decided per request by the state gate in
      // `connect/surface-gate.ts` reading `owner_db`: closed on a fresh install
      // (the whole prefix falls through to the default 404, indistinguishable
      // from an instance that never had Connect), open the moment the owner
      // issues an invite — no restart, no flag, no second code path.
      connect_api: (await buildConnectNodeWiring({
        db,
        owner_slug: project_slug,
        owner_display: instanceInfo.agent_name ?? project_slug,
        connect_host: connectHostFromBaseUrl(connectBaseUrl),
        router: channelRouter,
        identity: connectIdentity,
      })) as unknown as NonNullable<CompositionInput['connect_api']>,
      // Task 3 — the FIRST real approval surface, replacing the no-op stub.
      // Consumed by `ApprovalManager` at `build-core-modules.ts:275-278`; the
      // ritual approval path (`reminders/ritual-approval.ts`) is its first
      // production caller. App-ws broadcast per the `watchdogNotifier`
      // precedent above (`appWsRegistry` :2051 satisfies the structural
      // `ApprovalNotifierRegistry`); plain-text, fail-soft, never prompt bytes.
      // `ttl_ms` is the TTL GUARD (2026-08-15): the banner is a one-shot frame
      // with no retraction, so it must never be born already pointing at a grant
      // past its lifetime — the owner's only cure for that is a page reload.
      approval_notifier: buildAppWsApprovalNotifier({
        registry: appWsRegistry,
        // EMPTY ON PURPOSE — this is the correct production value, not dead
        // config. Every `prompt-user` approval today emits its own code-rendered
        // Approve/Deny prompt (`open/host-deploy.ts`,
        // `reminders/ritual-registration.ts`), so the plain-text push was a
        // second, UNACTIONABLE copy stacking up beneath the real one in every
        // open project at once. Owner reported it twice. Add a tool name here
        // ONLY for a `prompt-user` approval that renders no button prompt of its
        // own — and prefer giving that approval buttons instead.
        announce_tools: new Set<string>(),
        ttl_ms: APPROVAL_DEFAULT_TTL_MS,
      }),
      // The ONE `ApprovalManager` (built beside `appWsRegistry`), so the MCP-server
      // settings surface and the graph's tool approvals share one waiter map.
      approval_manager: approvalManager,
      // F4 — real supervision-watchdog notifier (app-ws + O4 system_events),
      // replacing the no-op. Fully guarded; never throws into the tick.
      watchdog_notifier: watchdogNotifier,
      reminder_dispatcher,
      ...(options.reminderScheduler ? { reminder_scheduler: options.reminderScheduler } : {}),
      // Executor-mode reminders (plan task 4) — the ritual executor factory
      // (llmPool-gated). `remindersModule` invokes it with the graph's
      // ApprovalManager and wires the tick's ritual dispatch branch.
      ...(init_ritual_planner !== undefined ? { init_ritual_planner } : {}),
      // P1-4 — proactive brief + idle-nudge sweep go live (see `tasksConfig`).
      tasks: tasksConfig,
      // Email Core consolidation P1 — THE COMPOSITION SEAM for the email
      // pipeline. `build-core-modules.ts` (tasksModule init) turns this bundle
      // into the `email-pipeline-poll` cron job + handler on the shared
      // registries. Everything the Core cannot reach for itself is threaded
      // here, and ONLY here:
      //   - `deliver` (:2385) — the ONE out-of-turn chat seam. Escalations post
      //     with durability 'reply' onto `reminderGeneralTopic` (:2436), the
      //     owner's BARE `app:<user>` topic: the exact topic discipline the
      //     PR #105 deliver-to-nobody incident produced. Chat is the GUARANTEED
      //     surface.
      //   - `pushTransport` (:2496) — best-effort mobile push ALONGSIDE chat,
      //     never instead of it. A zero-device box still gets the chat post.
      //   - the substrate one-shot LLM — the ONLY model seam (no provider dep,
      //     no new secret). Null on an LLM-less box, where the cascade
      //     classifies deterministically instead of crashing.
      //   - `readOwnerTimezone` — accepted now for P2's owner-local brief
      //     windows; the P1 tick body is event-driven and does not read it.
      email_pipeline: {
        gmail: coresWiring.gmailClient,
        owner_home,
        project_slug,
        deliver,
        escalation_topic_id: reminderGeneralTopic,
        // RENAMED, not rewired: #171 deleted the `push_dispatcher` composition
        // field and renamed the local to `pushTransport` (:2496). The email
        // pipeline's consumer was added on main AFTER that branch was cut, so the
        // merge left a reference to a name that no longer exists. Same object.
        push: pushTransport,
        llm: coresSubstrate !== null ? buildOneShotSubstrateLlm(coresSubstrate) : null,
        ...(coresScribeFanOut !== null ? { scribeFanOut: coresScribeFanOut.fanOut } : {}),
        resolveTimezone: (slug: string): string | undefined =>
          readOwnerTimezone(db, slug) ?? undefined,
        readDigestEnabled: (slug: string): boolean => readEmailDigestEnabled(db, slug),
        // P2 rehearsal: reads, escalation, queuing, and briefs are live while
        // Gmail label/archive writes remain owned by the existing service.
        mailbox_writes: 'held_back',
        register_cleanup: (fn: () => void): void => {
          realmodeCleanups.push(fn)
        },
      },
      // F4 — real heartbeat source (pulsed by the gateway tick via
      // `on_gateway_tick`), replacing the never-stale `() => Date.now()` stub.
      heartbeat_tracker: heartbeatPulse,
      // F4 — the gateway's `WATCHDOG=1` tick pulses the heartbeat so it goes
      // stale the instant the gateway stops ticking. Guarded by the boot shell.
      on_gateway_tick: () => heartbeatPulse.pulse(),
      // F4 — the substrate credential pool the `substrate_cooldown_saturation`
      // detector watches (null LLM-less box → detector registered but silent).
      ...(llmPool !== null ? { watchdog_credential_pool: llmPool } : {}),
      platform,
      cron_jobs: cronJobs,
      // §F2 — the shared loop inventory (sweeper + lifecycle watchdog already
      // registered above); `composeProductionGraph` adds its own loops to it.
      loop_registry: loopRegistry,
      // Free Cores (parity gap #2) — `composition.cores` flips on the cores
      // module in `composeProductionGraph` (`build-core-modules.ts:535`) so
      // `installBundledCores` discovers the bundled Cores (rootDirs from the
      // platform adapter) and registers each Core's `buildTools(deps)` MCP
      // surface against the shared ToolRegistry. The `backends` map (built by
      // `mountOpenCores` via `buildCoresBackendFactories`) supplies the
      // optional-until-credentialed Calendar/Email/Google clients; per-Core
      // install is fail-soft (`install-bundled.ts:167-247`) so a Core lacking
      // creds is marked failed without blocking boot.
      cores: {
        dataDir: owner_home,
        secretsStore,
        backends: coresWiring.backends,
        // Read connected OAuth tokens from the SecretsStore at install time so a
        // Google-backed Core installs LIVE the moment its grant exists, and
        // fail-soft/hidden until then (optional-until-credentialed at install).
        prompter: coresWiring.prompter,
        // P1b — supplying `auth` triggers `wireCoresSurfaces` to auto-build the
        // `/api/cores/integrations` + `/api/cores/api-keys/*` admin endpoints
        // (API-key collection). Without it the surface was never mounted in Open
        // → the admin/integrations routes 404'd. Single-owner localhost trust.
        auth: appOwnerAuth,
        // The Google grant flow (ISSUES #448). Supplying this is what makes
        // `wireCoresSurfaces` build `/api/cores/oauth/google/*`; without it those
        // routes 404'd, so no owner could ever complete a grant and calendar /
        // email / google-workspace failed to install on EVERY boot of EVERY
        // install. Exactly the omission the `auth` comment above describes,
        // one field later.
        //
        // A self-hosted Open instance is its OWN broker, so `identityBaseUrl` is
        // its own origin — same code as a central broker, different config
        // (SPEC § Decisions Log 2026-08-02). `connectBaseUrl` is still reused for
        // that rather than a second "where does the outside world reach me" env:
        // it is the same fact about the deployment, and two envs that must AGREE
        // is a drift bug waiting to happen.
        //
        // The broker envs added since do not weaken that. They answer a
        // DIFFERENT question — where somebody ELSE's broker lives — which the
        // instance genuinely cannot derive, so there is nothing for them to
        // agree with. Declare them and `identityBaseUrl` + `redirectUri` follow
        // that origin while `ownerBaseUrl` stays this instance's own; declare
        // neither and every value here is what it always was.
        //
        // Absent the client env pair this stays undefined and the surface stays
        // unmounted — the client is per-deployment and MUST NOT be baked into
        // Open (SPEC:1000). That is a real operator step, not a defect.
        ...(coresGoogleOAuth !== undefined ? { oauth: coresGoogleOAuth } : {}),
        // Same instance `mountOpenCores` got. The reconnect (OAuth ingest →
        // `exchangeAndPersist`) lands on the manager `wireCoresSurfaces` builds,
        // so this is the half that CLEARS the latch.
        oauthGrantNotifier,
      },
      // The broker half — Google's registered redirect target and the state
      // registry behind it. Mounted when the OAuth client is configured AND no
      // central broker was declared, because a self-host serves BOTH roles in
      // one process while an instance pointed at a central broker must not
      // stand up a second one it would never be redirected to.
      ...(coresOAuthBroker !== undefined
        ? { cores_oauth_broker_surface: { handler: coresOAuthBroker.handler } }
        : {}),
      // Hand the composed Cores registry back up to the tab resolver built
      // above. This is the only moment the registry exists AND the surface is
      // still upstream of any request, so it is the seam that makes
      // Core-contributed tabs (Tasks) resolvable at all.
      on_cores_ready: (state) => {
        coresState = state
      },
      // Doc-search agent tools (doc_search / doc_read) — registered by the
      // `tools` module when a runtime is present. Omitted if the index
      // failed to open (boot stays healthy without doc search).
      ...(docSearchRuntime !== null ? { doc_search: { runtime: docSearchRuntime } } : {}),
      // Memory recall (P0-2 — `memory_search`) — wire the SAME MemoryStore
      // the scribe writes to every turn (and the admin Memory tab reads) as an
      // agent-facing recall tool, so the live agent can read its long-term
      // memory back (people/companies/projects + scribe facts). The store is
      // always built (`buildGBrainMemory`), so this is unconditional; the tool
      // degrades to empty results on a host without the `gbrain` binary.
      memory_search: { store: gbrainMemory.memoryStore },
      // Work Board (Phase 1a) — register the `work_board_*` agent tools backed
      // by the SAME canonical store the HTTP surface + per-turn injection use,
      // so an agent mutation and a human HTTP write share one code path + one
      // live `work_board_changed` push.
      // `derive_inline_active` (T4) gives the agent's `work_board_list` the SAME
      // evidence-derived `inline_active` the HTTP surface serves (~:3959, same
      // closure shape). The holder deref happens at CALL time, so this input
      // being built before the ActivityInspector is irrelevant. Display-only:
      // one O(1) evidence read per list, never a write, never a gate.
      // `removal` is the SAME chokepoint the UI's X runs (built above, handed to
      // the HTTP surface) — agent removal and human removal share one path.
      work_board: {
        store: workBoardStore,
        spec_doc: workBoardSpecDoc,
        chat_ack: workBoardChatAck,
        derive_inline_active: (items, project_id) => deriveInlineActivity(items, project_id),
        removal: workBoardRemoval,
        project_exists: async (owner_slug, project_id) =>
          (await projectSettingsStore.list(owner_slug)).some((project) => project.id === project_id),
      },
      // Create-project agent tool (create_project) — agent-native parity with
      // the project-rail Create Project button; same owner-scoped create path
      // the HTTP surface uses (one code path).
      create_project: { service: createProjectToolService },
      // Owner-approved host deploy (host_deploy_request / host_deploy_status) —
      // the agent can ASK for a deploy of the host this instance runs on; the
      // owner's in-chat tap is the only thing that performs one. No flag: the
      // tools register on every box, and one with no control-plane endpoint
      // configured answers `enabled:false` WITH the reason.
      host_deploy: {
        service: () => hostDeployService,
        install: hostDeployInstall,
        // WHERE THE BUTTON GOES WHEN THE CALL CARRIED NO TOPIC. A warm-REPL
        // agent has no bound `TopicContext` (`mcp/server.ts:279`), so every tool
        // it calls arrives `topic_id: null` and the prompt fell back to General —
        // the owner told to tap in a conversation he was not in, which is the
        // exact failure the calling-topic change was written to end. The sink
        // DOES thread `project_id` (that is how `work_board_*` reaches the right
        // board), so the topic is recoverable from it.
        //
        // The SAME validated resolver the reminder surface uses, not a second
        // copy of the rule: an id that is not one of this owner's live projects
        // downgrades to General rather than fabricating a destination, and the
        // downgrade is reported.
        resolveProjectTopic: (project_id: string): string =>
          resolveAppWsReminderTopic(`app-project:${project_id}`),
      },
      // Message-search agent tool (message_search) — chat-history twin of
      // doc_search. Backed by this owner's ButtonStore turn history so the
      // live agent can recall what was said earlier in the conversation.
      message_search: {
        runtime: buildButtonStoreMessageSearchRuntime(landing.buttonStore),
      },
      // Import-upload surface (P2 v2 § 6.1 S4 + Upload Resume Phase 2) — these
      // make `app-surfaces-input` mount the bare + chunked + resume routes so
      // a Claude/ChatGPT export upload succeeds during Open onboarding.
      import_upload_handler,
      chunked_upload_handler,
      ...(import_resume_handler !== undefined ? { import_resume_handler } : {}),
      // Import-running cron (S12 2026-05-16 + Bug-1 progress envelope, v0.1.75)
      // — register the per-instance tick so the import-analysis phase surfaces
      // live progress AND auto-advances. `buildLandingStack` already wires the
      // `sendImportProgress` sender + web registry (line ~1114), but NOTHING
      // ticked `engine.pollImportRunningTick(...)` on Open: the managed gateway
      // registers this cron from `build-core-modules.ts` via the same config,
      // while the Open composer omitted it. Result (Ryan, dogfooding): the
      // upload completes + the job runner processes chunks server-side, but the
      // chat shows NO progress and the phase strands at `import_running` because
      // the terminal-status poll never fires. Supplying the config registers
      // the 5s tick → `import_progress` envelopes render in the chat client
      // (`landing/chat.ts:renderImportProgress`) AND the runner's terminal
      // status (completed / failed / cancelled / hard-timeout) advances to
      // `import_analysis_presented` without a user inbound. Mirrors the managed
      // wiring exactly (gateway/composition/build-core-modules.ts § S12).
      onboarding_import_running_cron: { engine: landing.engine },
      // Overnight-work MORNING BRIEF delivery (ISSUES #443) — ON, no flag.
      //
      // THE GAP: the overnight ENGINE was never dark. Its handler registers
      // UNCONDITIONALLY (`gateway/composition/build-core-modules.ts:783-794`),
      // so autonomous overnight work scanned, dispatched and completed on every
      // install. What was missing is the last inch: the reporter runs only when
      // `input.deliver` exists (`onboarding/overnight/register.ts:254`), and no
      // composer ever set this field. The owner's work ran overnight and the
      // report went nowhere — the worst version of the failure, because
      // everything upstream of the delivery looked healthy.
      //
      // It is the SAME problem the proactive brief already solved, so it takes
      // the same answer: post through the ONE out-of-turn `deliver` seam built
      // above (F5 — durable-row-first, then a best-effort live push).
      //
      // DURABILITY 'inert' — an already-resolved agent history TURN
      // (`gateway/http/deliver.ts:57-70`), matching
      // `buildButtonStoreProactiveSink`. An overnight brief fires at ~06:50 when
      // the owner is asleep and no socket is open, so the durable row IS the
      // delivery and the live push is the nicety. `'none'` would paint a
      // transient pill into an empty socket and leave nothing to hydrate;
      // `'reply'` would leave the topic's active prompt pointing at a report the
      // owner's next message would then answer.
      //
      // TOPIC — the owner's bare `app:<owner>` topic, deliberately NOT the
      // `topic_id` the reporter passes in. `resolveGeneralTopic`
      // (`onboarding/overnight/register.ts:294-317`) reads the topic the owner
      // ONBOARDED on out of `onboarding_state.phase_state`, which is whatever
      // surface ran onboarding; the app-ws client binds and hydrates ONLY the
      // bare `app:<user>` topic. Forwarding it verbatim is precisely the #105
      // deliver-to-nobody shape that both the fired-reminder path
      // (`resolveAppWsReminderTopic`) and the proactive brief
      // (`proactiveGeneralTopic`) fixed by collapsing every out-of-turn post
      // onto this one topic. The per-project detail posts route here too — the
      // engine's `resolveProjectTopic` seam is unset, and an `app:owner:<id>`
      // suffix has no bound sender either way.
      //
      // RETURN — `persisted`, the durable row, not `delivered_live`. Under
      // durable-first the row is the guarantee; a true return would otherwise
      // mean "a socket happened to be open", which at 06:50 is normally false
      // for a brief that was in fact delivered. (`runMorningBrief` currently
      // discards this boolean — see `safeDeliver` — but the contract should be
      // honest regardless.)
      onboarding_overnight_cron: {
        // Overnight builds detect merge mode through the SAME credential the
        // publisher uses. Without this the overnight seam built an
        // uncredentialed probe and refused every GitHub-backed overnight build.
        publisher_credential: tridentPublisherCredential,
        // `general_topic_id` is not a nicety — it is the other half of the fix.
        // The reporter's fallback reads the topic out of the onboarding row,
        // and Open's production onboarding path NEVER writes that key (the
        // live-agent turn + post-turn extractor persist the interview fields
        // and nothing else; the sole writer is the narrow upload-before-row
        // branch at `onboarding/interview/engine.ts:836`). So the read returns
        // null and `register.ts` skips the brief with "no General topic
        // resolved" EVEN WITH `deliver` wired — the report would still have
        // gone nowhere. Naming the topic here is what opens that gate, and the
        // composition root is the only layer that knows which topic the
        // owner's client binds.
        general_topic_id: overnightBriefTopic,
        deliver: async (brief: MorningBriefDeliverInput): Promise<boolean> => {
          const result = await deliver(overnightBriefTopic, {
            body: brief.body,
            durability: 'inert',
          })
          return result.persisted
        },
      },
      // The typed project launcher starts the host driver and persists outcomes
      // in inner_result for the outer loop. Keep it available before the first
      // native project is configured; admission checks its provider credentials.
      // The on_run_terminal
      // observer fires Skill Forge's auto-skillify audit (parity gap #5) on every
      // terminal run — the audit drops non-`done` runs. Credential refusal
      // happens at admission before a build can reach this terminal observer.
      ...(tridentFireInnerWorkflow !== null
        ? {
            trident: {
              fire_inner_workflow: tridentFireInnerWorkflow,
              ...(tridentFireReviewPanel !== null ? { fire_review_panel: tridentFireReviewPanel } : {}),
              on_run_terminal: async (run): Promise<void> => {
                await tridentOnRunTerminal(run)
                const resolvedHome = codexCredentialService.resolveActiveCodexHome(
                  asOwnerHandle(owner_handle),
                  run.project_slug,
                ) ?? codexHome
                if (resolvedHome === null) return
                const rollout = findNewestRollout(resolvedHome, Date.parse(run.started_at))
                if (rollout === null) return
                const project = run.repo_path.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) ?? run.project_slug
                try {
                  await new TranscriptUsageIngestor(db).ingest(rollout, {
                    project,
                    topic: run.task,
                    agent: 'codex',
                    phase: run.inner_checkpoint?.includes('argus') ? 'review_codex' : 'build',
                    run_id: run.id,
                    expected_cwds: [run.repo_path, run.worktree].filter(
                      (value): value is string => typeof value === 'string' && value.length > 0,
                    ),
                  })
                } catch (err) {
                  log.warn('usage_transcript_ingest_failed', { error: err instanceof Error ? err.message : String(err) })
                }
              },
              on_terminal_wake: terminalBuildWake,
              // The SAME sweep the terminal chain runs, also on the tick's own
              // cadence — the only trigger a worktree-only `branch_live` hold
              // can ever have (a pid exiting fires no terminal observer).
              drain_dispatch_holds: () => tridentHoldSweep(),
              // #1476 — the host settlement witness for an owned published
              // retry: the live trailer validator and every admission lease.
              published_retry_settled: publishedRetrySettled,
              // PULL launcher-death detection covers missed push events instead
              // of leaving the lane occupied until the 90-minute reaper.
              probe_launcher_alive: buildTridentLauncherLivenessProbe(),
              // EVERY host command a build makes carries the instance's GitHub
              // credential, resolved PER COMMAND. Without this line the whole
              // github/ module is code nothing calls: `build-core-modules.ts`
              // falls back to bare `spawnCapture`, and a build can read a public
              // repo but cannot clone a private one, push a branch, or open a PR.
              //
              // Lazy, not baked in at boot. The owner connects GitHub from chat
              // long after the gateway started, so an eagerly-read token would be
              // `null` for the life of the process and every push would keep
              // failing after a success message. Same reasoning as the per-run
              // CODEX_HOME resolution below.
              //
              // Not connected → `githubProcessEnv(null)` is `{}` → byte-for-byte
              // today's behaviour, so an instance that never connects is unchanged.
              run_host: tridentHostRunner,
              // …AND SO DOES EVERY GITHUB READ THE INNER LOOP MAKES. These are
              // the store coordinates (data dir + frozen owner handle — never the
              // token) that `trident/gh-authed.ts` resolves the credential from,
              // per command, in its own process: the READ-side sibling of the
              // `run_host` credential above, over the SAME `secretsStore`.
              //
              // Without them the inner workflow's readiness/CI/merge probes ran
              // bare `gh` in a subagent Bash that inherits the trident-fire REPL's
              // environment — which has no `GH_TOKEN`. Measured 2026-08-14: every
              // probe answered "gh auth login", every review deferred, and every
              // build died recorded as REQUEST_CHANGES for code nobody read.
              gh_data_dir: owner_home,
              gh_owner_handle: owner_handle,
              // M1 UX REDESIGN — the LIVE-PROGRESS fan. Fired by the tick loop for
              // every run whose observable progress advanced (a checkpoint crossing
              // building→reviewing→fixing→merging, a launch, or a terminal
              // transition). A board-bound run's `project_slug` IS the board scope
              // key (`dispatchBoardBoundBuild` creates the run + binds the item
              // under the same slug), so fan THAT board's `work_board_changed` (its
              // items carry the fresh `run_progress.step_label`) + the rail's
              // `projects_changed` (activity/live_runs). Both are best-effort +
              // diff-gated; this is what retires the client's 15 s poll to a
              // fallback. Sync fans wrapped in an async fn to satisfy the hook.
              on_run_transition: async (run): Promise<void> => {
                fanWorkBoardChanged(run.project_slug)
                emitProjectsChangedIfChanged(OWNER_USER_ID)
              },
              // The CODEX_HOME the trident loop threads into the inner workflow —
              // now the BUILD as well as the optional codex reviewer. Resolved PER
              // RUN through the credential service (`resolveActiveCodexHome`:
              // project override → global → unset, self-healing) so a connect made
              // AFTER boot + any project override are honored via the #149 store
              // resolver. `codex_home` (static global dir) is the fallback when the
              // resolver has no per-run answer (see build-core-modules).
              //
              // THE TWO ARGUMENTS ARE NOT THE SAME THING, and conflating them took
              // every build on the instance down (2026-08-13, run `03242fe5`). The
              // credential is stored against the INSTANCE OWNER
              // (`project_credentials.owner_slug`, `juno`-style, the boot-frozen
              // handle aliased to `owner_handle` above); a `TridentRun`'s
              // `project_slug` is the PROJECT the run belongs to (`neutron-open`).
              // Passing the run's slug as the owner handle looked right — the name
              // matches — and resolved a row that does not exist, so a connected,
              // materialized credential returned null and the inner workflow got
              // `CODEX_HOME=''`. `trident/codex-build.sh` then exits 10
              // NOT_CONNECTED before writing a line of code. It went unnoticed
              // because codex used to be review-only, where exit 10 degrades
              // gracefully to a Claude-only panel; routing the BUILD through the
              // same credential (#222) turned that silent degrade into a hard stop.
              // So: owner handle FIRST, project id SECOND — which is also what
              // makes a per-project override reachable at all. The closure is
              // BUILT BY A NAMED, TESTED FACTORY rather than written inline here,
              // because an inline closure at a wiring site is unreachable from a
              // test and that is precisely how a one-argument error reached
              // production. See `buildRunCodexHomeResolver` for the full account.
              resolve_codex_home: buildRunCodexHomeResolver(
                codexCredentialService,
                asOwnerHandle(owner_handle),
              ),
              codex_home: codexHome,
              // KIMI K3 — the cross-model panelist from a DIFFERENT model family.
              // Read from the environment PER LAUNCH, not captured here: a key added
              // after boot must take effect on the next run rather than the next
              // restart (Decisions Log 2026-08-07). Only a BOOLEAN crosses into the
              // workflow — the key is read by `trident/kimi-review-cli.ts` in its own
              // process, so it never enters prompt text. Unset → the panelist is
              // skipped and the review notes it, never blocks.
              // A key entered in SETTINGS counts too, not only one exported into the
              // service unit. Reading env alone meant a self-hoster could not enable
              // the second model family at all — there is no supported way to set a
              // gateway env var from inside the product, so K3 was reachable only by
              // whoever could edit the unit file. Env still WINS, so a deployment that
              // already exports the key is bit-for-bit unchanged.
              //
              // `ensureKimiKeyExported` also puts a stored key into the environment,
              // and that is load-bearing rather than incidental: the reviewer runs in
              // its own process and reads `KIMI_API_KEY` from ITS env (the indirection
              // that keeps the key out of prompt text). Reporting `configured: true`
              // for a key the child cannot see would be WORSE than not configured — a
              // deferred reviewer blocks the verdict, so every review would return
              // REQUEST_CHANGES for a reason invisible to the owner.
              //
              // THE SAME FUNCTION the settings pane asks (`connections.kimi`), so the
              // greyed-out state the owner sees and the panelist that actually runs
              // can never disagree.
              resolve_kimi_configured: kimiConfigured,
              // THE PRODUCER for the per-phase model/effort config. Read per launch
              // from `instance_metadata` (migration 0118) so a setting changed after
              // boot takes effect on the next run rather than the next restart, and
              // re-validated by the reader so a row written by an older build cannot
              // reach the workflow. Empty object → `buildWorkflowArgs` omits the
              // argument entirely and every phase keeps its default.
              resolve_phase_models: (): Record<string, { model?: string; effort?: string }> => {
                try {
                  return readTridentPhaseModels(db, owner_handle)
                } catch {
                  // A settings read must never take down a build launch. No config
                  // means the defaults, which is a working run.
                  return {}
                }
              },
              // RB2 (b) — thread the owner's structured CORRECTIONS into the inner
              // workflow so the FORGE BUILDER (forge:build + fix rounds) re-grounds on
              // them — NOT the independent argus review gate (trust boundary — verified
              // in trident/inner-workflow-assembly.test.ts). `loadBuildContext()`
              // returns CORRECTIONS ONLY (excludes the free-form diary — the loosest,
              // most import/adversarial-influenced surface — from the tool-enabled
              // builder). Reflection was chat-only before RB2; corrections are
              // owner-wide (not scope-filtered), so the run arg is unused. Null →
              // a clean no-op.
              resolve_reflection_context: (): string | null => reflection.loadBuildContext(),
              // X5 — no `delivery_sink` override: the trident module falls back to
              // the graph's `channels` router, which IS `channelRouter` (passed as
              // `composition.channel_router` above) with the durable app-ws adapter
              // registered. Terminal completions post through `router.send` → the
              // app-ws adapter (durable persist + live fan-out), retiring the
              // bespoke #339 sink now that the one real seam is live.
              // #342 — auto-resolve a parallel-build rebase conflict via a bounded
              // Forge instead of hard-failing the run.
              ...(tridentConflictResolver !== undefined
                ? { resolve_conflict: tridentConflictResolver }
                : {}),
              // #541 — the arbiter tier above that resolver: an escalated conflict
              // gets one read-only second opinion before the run ends in chat.
              ...(tridentArbiter !== undefined ? { arbitrate: tridentArbiter } : {}),
              // Purity preflight (2026-08-31) — the bounded reword turn behind
              // the orchestrator's fix_leak_findings seam.
              ...(tridentLeakFixer !== undefined ? { fix_leak_findings: tridentLeakFixer } : {}),
            },
            // Work Board Phase 2b — the agent-native board-bound build dispatch
            // (`work_board_dispatch_build`). Gated on the SAME live-credential
            // predicate as the trident loop (a build can only run when the loop
            // can fire it). `store` is a thin TridentRunStore over the SAME `db`
            // the loop reads, so a row created by the tool is fired + harvested
            // by the loop. `work_board` is the shared board store (the run
            // binding + the ask-gate lookups). `repo_path` here is the owner HOME
            // BASE — the chokepoint resolves each project's own git-initialized
            // workspace `<home>/Projects/<slug>/code` under it (so brand-new
            // projects with no code repo are buildable), and writes THAT onto the
            // run row.
            trident_build_dispatch: {
              store: new TridentRunStore(db),
              work_board: workBoardStore,
              repo_path: owner_home,
              channel_kind: 'app_socket' as const,
              merge_mode_probe: tridentMergeModeProbe,
              landed_probe: tridentLandedProbe,
              // The credentialed runner the seed's branch-tip probe needs
              // (Argus r16) — see the `/code` site above.
              host_runner: tridentHostRunner,
              // M1 ▶ (agent-native) — `work_board_start` resolves a card's saved
              // spec (its plans/ doc, else its title) via the same service the
              // HTTP ▶ route uses, so both build from the one on-disk spec.
              resolve_task: (slug, item) => workBoardSpecDoc.resolveTaskForItem(slug, item),
              // #339 — resolve the originating chat topic from the composing turn's
              // project scope so a board-dispatched (agent-native) build's terminal
              // result announces back to that project's chat (the tool's warm-REPL
              // ToolCallContext is topic-agnostic, but its project_id is correct).
              resolve_delivery: (projectId: string | null) => ({
                chat_id: tridentDeliveryChatId(projectId),
                thread_id: null,
              }),
              // #429 task 4 — the same shared ack: a successful agent-native
              // build dispatch/start confirms in the chat immediately (the
              // terminal result still announces later via resolve_delivery/#339).
              chat_ack: workBoardChatAck,
              // EXECUTOR LIVENESS BEFORE THE LANE EXISTS. Refuses the dispatch
              // ONLY when the owner's BUILD phase actually dispatches to codex
              // AND every seat has been probed and positively refused by the
              // ChatGPT backend. A Claude build, or a codex build on a box that
              // simply cannot reach chatgpt.com, is unaffected — the fix must not
              // be a bigger outage than the defect.
              // THE SAME closure the ▶ route and `/code` are handed — not a
              // second copy. Three entries, one gate.
              preflight: tridentCodexBuildPreflight,
              holds: tridentDispatchHolds,
              // #1237 — each call admits for the board scope it derives.
              project_admission: (scope_key: string) => dispatchAdmissionForKey(scope_key, 'work-board'),
            },
          }
        : {}),
      // Agent-dispatch family (parity gap #3) — register the `dispatch_agent`
      // tool when the dispatch service was built (same credential gate as
      // trident). The live chat agent can then dispatch a research/review/
      // ad-hoc background agent that shares the SubagentRegistry + watchdog.
      ...(dispatchService !== null
        ? { agent_dispatch: { service: dispatchService, resolve_delivery_target: resolveDispatchDeliveryTarget } }
        : {}),
      // Skill-forge (parity gap #5) — register the `skill_forge_list` +
      // `skill_forge_decide` agent tools, backed by the SAME `SkillForgeBackend`
      // the `/skills` chat command uses (agent-native parity). Built
      // unconditionally so the approve/decline/list surface works LLM-less.
      skill_forge: { backend: skillForgeBackend },
      // Tear down the upload-session sweeper on shutdown.
      realmode_cleanups: realmodeCleanups,
      // C5b — the RAW landing surface. The owner gate is no longer wired here;
      // it flows through the unified `auth_gate` seam below (both modes). For
      // every non-`/chat`, non-SPA path the pre-C5b `openFetch` was a pure
      // `landing.fetch` passthrough, so the ladder serving the raw landing
      // surface directly is behavior-identical.
      landing_server: {
        fetch: landing.fetch.bind(landing),
        websocket: landing.websocket,
      },
      // C5b — the ONE auth-gate seam, Open variant: the single-owner serving
      // gate, supplied through the SAME `composition.auth_gate` field Managed
      // uses. `gateway/composition.ts` routes the `{ kind: 'gate' }` variant
      // straight onto the compose `gate` seam.
      auth_gate: { kind: 'gate', gate: openOwnerGate },
      // P1b — mount the app-ws chat surface (the React client's real transport)
      // + the per-project Documents backend so the chat-react UI works
      // end-to-end. `gateway/composition.ts` forwards both into the compose.ts
      // route chain (app_ws also contributes the `/ws/app/chat` websocket).
      app_ws_surface: {
        handler: appWsSurface.handler,
        websocket: appWsSurface.websocket,
      },
      app_docs_surface: { handler: appDocsSurface.handler },
      // P1b — the tab resolver so the React ProjectShell shows the Documents/Tasks
      // tabs (without it, it falls back to Chat-only and the docs tab is hidden).
      app_tabs_surface: { handler: appTabsSurface.handler },
      app_repl_model_surface: { handler: async req => await appReplModelSurface.handler(req) ?? appNativeOwnerControlSurface.handler(req) },
      // The Apps launcher backend. Without this line the tab the resolver above
      // returns leads to four 404s (ISSUES #447).
      app_launcher_surface: { handler: appLauncherSurface.handler },
      // Project list (GET) + create (POST /api/app/projects) surface — feeds the
      // mobile app's project list AND the project-rail Create Project button.
      app_projects_surface: { handler: appProjectsSurface.handler },
      // Work Board (Phase 1a) — the human read+WRITE board API
      // (`/api/app/projects/<id>/work-board`), bearer-gated like the tabs
      // surface, dispatching the same canonical WorkBoardStore the agent uses.
      app_work_board_surface: { handler: workBoardSurface.handler },
      // ACTIVITY INSPECTOR — the panel's on-open read
      // (`GET /api/app/projects/<id>/activity`, `GET /api/app/activity` for
      // General), bearer-gated like the tabs/work-board surfaces. Serving this is
      // what makes the panel reachable in a real install rather than merely built:
      // the route reaches the ladder via `route-slots.ts`'s `appActivity` slot.
      app_activity_surface: { handler: activitySurface.handler },
      app_usage_surface: { handler: appUsageSurface.handler },
      // External system notice (`POST /api/app/system-notice`) — the ONE HTTP
      // way into the `deliver` seam. Mounting it here is what makes it reachable
      // in a real install rather than merely written: the route reaches the
      // ladder via `route-slots.ts`'s `appSystemNotice` slot.
      app_system_notice_surface: { handler: systemNoticeSurface.handler },
      // Per-project credential CRUD (`/api/app/projects/<id>/credentials`),
      // bearer-gated, dispatching the canonical ProjectCredentialStore.
      app_project_credentials_surface: { handler: projectCredentialsSurface.handler },
      // Part B — admin-panel Connect Codex (subscription auth → per-project CODEX_HOME).
      app_codex_credential_surface: { handler: codexCredentialSurface.handler },
      app_github_connect_surface: { handler: githubConnectSurface.handler },
      // Part B — agent-native parity for the connect/status flow.
      codex_credential: { service: codexCredentialService },
      // P1b — Tasks tab backend + chat attachment upload, so every visible React
      // control has a live backend (no 404s behind a shown tab/button).
      app_tasks_surface: { handler: appTasksSurface.handler },
      // The Tasks surface's sibling. Mounted here for the same reason: the
      // Reminders screen and its client ship in the app, so the routes behind
      // them must exist or every list/create/snooze/cancel 404s.
      app_reminders_surface: { handler: appRemindersSurface.handler },
      // Device push-token registration — without this the client's post-login
      // register call 404s and no device is ever recorded.
      app_devices_surface: { handler: appDevicesSurface.handler },
      // The Admin screen's own routes. Precedence is set by the slot order in
      // `gateway/http/route-slots.ts`, not by this object: `appDiagnostics` is
      // declared first there and keeps `/api/app/admin/diagnostics`.
      app_admin_surface: { handler: appAdminSurface.handler },
      // The Personality pane inside that screen (`/api/app/persona/*`).
      app_persona_surface: { handler: appPersonaSurface.handler },
      // Project backups + snapshot restore. Its restore route is
      // `POST .../backups/restore`; the bare `.../restore` beside it belongs to
      // `app_projects_surface` (un-archive) and always did — which is why this
      // surface had to move its path before it could be mounted at all.
      app_backups_surface: { handler: appBackupsSurface.handler },
      app_upload_surface: { handler: appUploadSurface.handler },
      // Local voice transcription (`/api/app/voice-transcription`) — the
      // Settings-tab install/remove control for the keyless whisper.cpp backend.
      app_voice_transcription_surface: { handler: voiceTranscriptionSurface.handler },
      app_email_digest_surface: { handler: emailDigestSurface.handler },
      app_trident_phase_models_surface: { handler: tridentPhaseModelsSurface.handler },
      // Installable MCP servers (`/api/app/mcp-servers[/decision]`) — the Settings
      // section where the owner adds a server, and the ONLY place an installed one
      // can be approved. Unmounted, the whole feature would be invisible.
      app_mcp_servers_surface: { handler: appMcpServersSurface.handler },
      // O5 — read-only diagnostics (`GET /api/app/admin/diagnostics`),
      // owner-gated. Additive; mounts no write route.
      app_diagnostics_surface: { handler: appDiagnosticsSurface.handler },
      // Force-recovery endpoint named by the wedged-REPL operator alert.
      admin_respawn_handler: adminRespawnSurface.handler,
      // Telegram inbound (`POST /webhook/telegram`). Spread rather than set to
      // `undefined`, because the route-slot ladder promotes on FIELD PRESENCE
      // (`route-slots.ts` `promote: (c) => c.telegram_webhook?.handler`) and the
      // coverage gate reads `fields[composition] !== undefined` — an explicitly-
      // undefined field and an absent one must stay the same thing. Unset on an
      // instance with no Telegram secrets, which is every default Open install.
      ...(telegramWebhookSurface !== null
        ? { telegram_webhook: { handler: telegramWebhookSurface.handler } }
        : {}),
    }
  }
}

/** The minimal warm-up prompt dispatched to spawn + heat the conversational
 *  REPL at onboarding start. Cheap (1-token response) — its only job is to pay
 *  the cold-spawn cost ONCE behind the loading indicator so the first real
 *  phase-spec turn lands on a hot session. The reply text is discarded. */
const PREWARM_PROMPT = 'Reply with the single word: ready'

/**
 * Pre-warm a conversational substrate at onboarding start (Step 1 of the
 * single-session onboarding rework). Fire-and-forget: dispatches ONE minimal
 * warm-up turn through the substrate so the persistent `claude` REPL spawns +
 * heats now (behind the loading indicator), NOT on the user's first real turn.
 *
 * Best-effort by contract: every failure path — no credential at warm-up time,
 * a transient spawn error, the warm-up turn timing out — is swallowed. A
 * cold/failed warm session is covered by the engine's static phase prompts, and
 * the next real turn re-spawns the warm REPL lazily. So a failed pre-warm
 * degrades to exactly the pre-rework behaviour (one cold spawn on the first
 * turn) rather than breaking onboarding.
 *
 * Returns the warm-up promise (2026-06-18): the composer awaits it — bounded,
 * via `awaitPrewarmReady` — before the first conversational dispatch so the cold
 * spawn is paid OUTSIDE the conversational timeout, not raced against it. The
 * promise NEVER rejects (the warm-up runs detached + swallows all errors), so an
 * awaiter can rely on it settling. Still effectively fire-and-forget: nothing
 * blocks on it at build, and a caller that ignores the return value gets the
 * prior behaviour. Exported for the composer unit test.
 */
export function prewarmSubstrate(substrate: Substrate, tools: AgentSpec['tools'] = []): Promise<void> {
  const spec: AgentSpec = {
    prompt: PREWARM_PROMPT,
    // THE PREWARM'S SURFACE MUST MATCH THE FIRST REAL TURN'S, or this warm child
    // is evicted the moment that turn arrives. `spec.tools` IS the `--tools`
    // surface (`spawn.ts:302`), and the reuse guard evicts on a mismatch
    // (`spawn.ts:1550`, `:1637-1641`). A project prewarm that hardcodes `[]`
    // while its dispatch requests the live surface forces exactly the respawn
    // #1112 is about — so the caller passes the surface it will actually use.
    tools,
    // Resolve the warm-pool model PER-PREWARM via the dynamic accessor. This is
    // the spawn that HEATS the onboarding REPL (it stamps the warm record's
    // `model`, which the first real turn then reuses): a frozen id here is what
    // pinned the dead `opus-4-7` and hung onboarding for the full 180s turn
    // timeout (the 2026-06-30 incident). `getBestModel()` tracks the watchdog.
    model_preference: [getBestModel()],
    max_tokens: 16,
  }
  return (async (): Promise<void> => {
    try {
      const handle = substrate.start(spec)
      // Drain to completion so the persistent substrate keeps the freshly
      // spawned child in its warm pool. The reply is discarded.
      await collectTokensToString(handle)
    } catch (err) {
      // best-effort warm-up — never blocks boot, never throws. Control flow is
      // UNCHANGED: the failure is still swallowed and the promise still resolves
      // (never rejects). O4 adds a VISIBILITY-ONLY journal row for the otherwise
      // fully-silent prewarm failure; the emit is fire-and-forget + can never
      // throw (emitSystemEvent swallows all sink errors).
      fireAndForget('composer.emitSystemEvent', emitSystemEvent({
        event: 'prewarm_failed',
        module: 'open',
        payload: { error: err instanceof Error ? err.message : String(err) },
      }))
    }
  })()
}

/**
 * Await the pre-warm's readiness, BOUNDED by `PREWARM_AWAIT_CAP_MS_DEFAULT`
 * (env `NEUTRON_PREWARM_AWAIT_CAP_MS`, default 35s) so the first conversational
 * turn waits for the cold CC spawn to settle but can NEVER hang on a pathological
 * pre-warm. Resolves on whichever fires first: the (never-rejecting) pre-warm
 * promise, or the cap. Best-effort by contract — used by the phase-spec
 * resolver's `awaitReady` gate, which itself swallows any throw.
 */
export async function awaitPrewarmReady(
  prewarmReady: Promise<void>,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const capMs = readPrewarmAwaitCapMs(env)
  let timer: ReturnType<typeof setTimeout> | null = null
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, capMs)
  })
  try {
    await Promise.race([prewarmReady, cap])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** Resolve the pre-warm await cap (ms) from env, defaulting per llm-timeouts. */
function readPrewarmAwaitCapMs(env: NodeJS.ProcessEnv): number {
  const raw = env['NEUTRON_PREWARM_AWAIT_CAP_MS']
  if (raw !== undefined) {
    const n = Number.parseInt(raw, 10)
    if (Number.isFinite(n) && n > 0) return n
  }
  return PREWARM_AWAIT_CAP_MS_DEFAULT
}

/**
 * Resolve the FIRST-conversational-turn elevated budget (ms) from env, defaulting
 * per llm-timeouts (`PREWARM_AWAIT_CAP_MS_DEFAULT + CONVERSATIONAL_TIMEOUT_MS_DEFAULT`).
 * Sized to cover a cold CC spawn so the first onboarding turn doesn't degrade to
 * the static prompt purely from spawn latency (2026-06-18 cold-start fix).
 */
function readFirstConversationalTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = env['NEUTRON_FIRST_CONVERSATIONAL_TIMEOUT_MS']
  if (raw !== undefined) {
    const n = Number.parseInt(raw, 10)
    if (Number.isFinite(n) && n > 0) return n
  }
  return FIRST_CONVERSATIONAL_TIMEOUT_MS_DEFAULT
}

/** Trim an optional env var to `undefined` when it carries nothing usable. */
function readNonEmpty(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

/**
 * Resolve `NEUTRON_IDENTITY_JWKS_URL` — the identity service's JWKS endpoint,
 * which switches the app-ws resolver into RS256/`jwks` mode.
 *
 * FAIL LOUD, NOT SILENT. This value decides whether a remote client can
 * authenticate at all, so a typo must not degrade to "identity quietly off"
 * (the operator would see sign-in succeed and every request 401, which is the
 * exact confusing failure this whole path exists to remove). An unparseable or
 * non-http(s) value throws at composition; only an absent/blank var means
 * "no identity service", which is the normal self-host case.
 */
function readIdentityJwksUrl(raw: string | undefined): string | undefined {
  const value = readNonEmpty(raw)
  if (value === undefined) return undefined
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(
      `NEUTRON_IDENTITY_JWKS_URL is not a valid absolute URL: ${JSON.stringify(value)}`,
    )
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(
      `NEUTRON_IDENTITY_JWKS_URL must be http(s), got ${JSON.stringify(parsed.protocol)}`,
    )
  }
  return value
}
