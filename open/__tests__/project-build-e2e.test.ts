/**
 * OFFLINE END-TO-END HARNESS FOR THE REBUILT TRIDENT DRIVER.
 *
 * WHY THIS EXISTS. The rebuilt driver has never completed a build. Three live
 * acceptance dispatches each stopped at a DIFFERENT point, and each stop was
 * only discoverable by spending a dispatch:
 *
 *   1. the admission gate discarded its cause (#1009);
 *   2. the admission gate's post-fire write clobbered the worktree the launcher
 *      had persisted (#1032);
 *   3. the plan worker's trailer was rejected — "Trailer run_id missing or
 *      mismatched." — because the brief asked for `{head, diff, pr, payload}`
 *      while `decodeProjectTrailer` requires the ENVELOPE
 *      `{schema, run_id, step_id, kind, result}` (#1033).
 *
 * Every one of them was a WIRING bug, findable offline. This file drives a
 * COMPLETE build — plan → build → review → publish → merge — through the real
 * composition, so the next one is found in a test run instead of a dispatch.
 *
 * ── WHAT IS REAL HERE ─────────────────────────────────────────────────
 *   • `prepareProjectBuild` (open/wiring/project-build.ts) builds the options.
 *   • `createProjectBuildHost` → `createBuildHost` → `buildRun` drive them.
 *   • A REAL temporary git repository with a REAL bare `origin` beside it, so
 *     admission's `git fetch`, publication's `ls-remote` /
 *     `push --force-with-lease` / witness read, `pinnedMergeReadiness`'s fetch
 *     and diff, and the merge itself are all real git against real objects.
 *   • A REAL migrated sqlite database (`tests/support/migrated-db.ts`) behind
 *     the real `TridentRunStore` and `TridentPhaseUsageStore`.
 *   • The REAL in-REPL worker transport: `createProjectRunners` →
 *     `claudeInReplRunner` → `createClaudeActingTurn` → `decodeProjectTrailer`.
 *     Nothing about the dispatch, the result file, or its decoding is stubbed.
 *   • The REAL leak preflight module, over a real throwaway git worktree.
 *   • The REAL `productionCiSource`, parsing real `gh api` JSON shapes.
 *
 * ── WHAT IS FAKE, AND EXACTLY WHERE ───────────────────────────────────
 *   1. THE MODEL TURN, at the one seam where a model actually sits:
 *      `session.child.submitLine`. `createClaudeActingTurn` hands that function
 *      the same line a live Claude REPL would receive, and `literalWorker`
 *      below reads the dispatch out of it, reads the brief and the host turn
 *      context off disk, does the role's work in the real worktree, and writes
 *      the result file. If a brief is wrong, this harness goes red exactly as
 *      the live run did — see `envelopeFieldsNamedBy`.
 *   2. THE GITHUB API (`gh`), as an in-memory PR record over the real bare
 *      origin. Everything else in `runHost` is `spawnCapture`.
 *   3. THE LEAK SCANNER ITSELF — `policy.leak.gate_script` is pointed at a
 *      two-line stub that prints the gate's own SILENT sentinel. The preflight
 *      module, its worktree provisioning and its verdict classification are
 *      real; only the ~100s scan is not.
 *
 * Everything this does NOT cover is enumerated at the bottom of this file.
 */
import { PROJECT_REPL_TOOL_DEFS } from '@neutronai/gateway/wiring/build-live-agent-turn.ts'
import type { AgentSpec } from '@neutronai/runtime/substrate.ts'
import { buildTerminalBuildWakeObserver } from '@neutronai/gateway/proactive/terminal-build-wake.ts'
import { buildTerminalDeployWakeObserver } from '@neutronai/gateway/proactive/terminal-deploy-wake.ts'
import { readNativeParentLaunchEvidence, recordNativeParentLaunchEvidence } from '@neutronai/runtime/adapters/claude-code/persistent/native-parent-launch-evidence.ts'
import { prepareAdoptedNativeParentLaunch } from '@neutronai/runtime/adapters/claude-code/persistent/adopted-native-parent-launch.ts'
import { readProcessIdentity } from '@neutronai/runtime/adapters/claude-code/persistent/process-identity.ts'
import { CLAUDE_CONTINUATION_PROFILE } from '@neutronai/runtime/workers/claude-native-continuation.ts'
import { capacityFixture } from '@neutronai/runtime/workers/claude-capacity-client.test-support.ts'
import * as nativeCapacityClient from '@neutronai/runtime/workers/claude-capacity-client.ts'
import * as claudeActingTurn from '@neutronai/runtime/workers/claude-acting-turn.ts'
import { getBestModel, setBestModelOverride } from '@neutronai/runtime/models.ts'
import { reserveTrailerSlot } from '@neutronai/runtime/workers/trailer-slot.ts'
import { createClaudeNativeDispatchReceipt, readClaudeNativeDispatchReceipt, type SignedNativeDispatchRecord } from '@neutronai/runtime/workers/claude-native-dispatch-receipt.ts'
import { PLANNER_ROLE, dispatchPlannerWork, requiresPlannerWork } from '@neutronai/runtime/workers/planner-work.ts'
import { routeCodegenCancel } from '@neutronai/gateway/codegen-cancel-router.ts'
import { CodegenTaskNotFoundError, type CodegenOrchestrator } from '@neutronai/codegen-core'
import { buildTridentTerminator } from '@neutronai/trident/terminate.ts'
import { PORTABLE_RUNNER_FILES, projectInstallAvailableBytes, projectSuiteIdentityMeasurement } from '../wiring/project-build-dependencies.ts'
import { isolatePackageLauncherEnvironment } from './package-launcher-fixture-env.ts'
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { access, appendFile, chmod, copyFile, cp, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { ProjectDb, asOwnerHandle } from '@neutronai/persistence/index.ts'
import { SecretsStore } from '@neutronai/auth/secrets-store.ts'
import { ProjectCredentialStore } from '@neutronai/project-credentials/store.ts'
import { CodexCredentialService } from '@neutronai/trident/codex-credential.ts'
import { SqliteCodexRotationStore } from '@neutronai/trident/codex-rotation-store.ts'
import { seedMigratedDb } from '../../tests/support/migrated-db.ts'
// eslint-disable-next-line import/no-relative-packages -- tests/ is root test-support, not a workspace package; no @neutronai specifier exists (same reason as the tests/support exceptions in eslint.config.mjs)
import { summarizeUsageCoverage } from '../../tests/fixtures/trident-usage-coverage/summarize.ts'
// eslint-disable-next-line import/no-relative-packages -- tests/ is root test-support, not a workspace package; no @neutronai specifier exists (same reason as the tests/support exceptions in eslint.config.mjs)
import { decodeLedger } from '../../tests/fixtures/trident-ledger-delta/decode.ts'
// eslint-disable-next-line import/no-relative-packages -- tests/ is root test-support, not a workspace package; no @neutronai specifier exists (same reason as the tests/support exceptions in eslint.config.mjs)
import { compareLedgerDelta } from '../../tests/fixtures/trident-ledger-delta/compare.ts'
// eslint-disable-next-line import/no-relative-packages -- tests/ is root test-support, not a workspace package; no @neutronai specifier exists (same reason as the tests/support exceptions in eslint.config.mjs)
import { decodeSequenceTrace, type SequenceEventKind } from '../../tests/fixtures/trident-sequence-trace/decode.ts'
// eslint-disable-next-line import/no-relative-packages -- tests/ is root test-support, not a workspace package; no @neutronai specifier exists (same reason as the tests/support exceptions in eslint.config.mjs)
import { validateCompletedSequence } from '../../tests/fixtures/trident-sequence-trace/validate.ts'
import { TridentRunStore, type TridentRun } from '@neutronai/trident/store.ts'
import { deriveQuotaWait } from '@neutronai/trident/run-progress.ts'
import { reconcileClaudeNativeUsage } from '../wiring/claude-native-usage-reconcile.ts'
import { retryModeSource, readBuildRetrySource } from '@neutronai/trident/build-mode-state.ts'
import { WorkBoardStore, workBoardProjectIdForKey } from '@neutronai/work-board/store.ts'
import { dispatchBoardBoundBuild, dispatchOrchestratorRecovery, type BoardBoundBuildDeps } from '@neutronai/trident/board-dispatch.ts'
import { mintProjectChatOrchestratorAuthority } from '@neutronai/tools/orchestrator-authority.ts'
import { WORK_BOARD_REPLAN_BUILD_TOOL, type OrchestratorRecoveryRequest } from '@neutronai/trident/orchestrator-recovery-contract.ts'
import { prepareRecoveryBranch, readOrchestratorRecovery } from '@neutronai/trident/orchestrator-recovery.ts'
import { DispatchHoldStore } from '@neutronai/trident/dispatch-holds.ts'
import { ProjectAdmission } from '@neutronai/gateway/project-admission.ts'
import { reconcileBuildLeases } from '@neutronai/gateway/project-admission-reconcile.ts'
import { reconcileClaudeNativeDispatches } from '../wiring/claude-native-dispatch-reconcile.ts'
import { replaceProjectGeneration, type ProjectMaintenancePorts } from '@neutronai/gateway/project-generation-replacement.ts'
import { runProjectLivenessCensus, type ProjectLivenessProbes } from '@neutronai/gateway/project-liveness-census.ts'
import { buildAdmissionReleaseObserver } from '@neutronai/gateway/proactive/admission-release.ts'
import { buildTridentTerminalObserver } from '../wiring/trident-nexus-observer.ts'
import { NexusStore } from '@neutronai/gateway/nexus/nexus-store.ts'
import { fixtureDispatchAdmission } from '@neutronai/trident/__tests__/dispatch-admission-fixture.ts'
import { buildTridentOrchestrator, sweepStrandedFailures } from '@neutronai/trident/orchestrator.ts'
import { createProjectLauncher, projectBuildResult } from '@neutronai/trident/project-launcher.ts'
import { buildBoardReconcileObserver } from '@neutronai/trident/board-reconcile.ts'
import { deriveEscalationBlock } from '@neutronai/trident/escalation-block.ts'
import { buildTerminalBuildWakePrompt } from '@neutronai/gateway/proactive/terminal-build-wake.ts'
import { slugifyTask } from '@neutronai/trident/slugify-task.ts'
import { TridentPhaseUsageStore } from '@neutronai/trident/phase-usage.ts'
import { TridentAttemptLedger } from '@neutronai/trident/attempt-ledger.ts'
import { createProjectBuildHost, type ProjectBuildOutcome } from '@neutronai/trident/project-build-host.ts'
import { spawnCapture as captureProcess, type HostCommandResult } from '@neutronai/trident/git-mode.ts'
import { runHostSuite } from '@neutronai/trident/host-suite.ts'
import { buildTestStrategyDetail } from '@neutronai/trident/test-strategy.ts'
import { gitRangeArgv } from '@neutronai/trident/git-range.ts'
import { PLAN_SCHEMA, VERDICT_SCHEMA } from '@neutronai/trident/gates/result-contract.ts'
import { taskLedgerPath, workContextPath } from '@neutronai/trident/production-host-effects.ts'
import { briefIntegrity } from '@neutronai/trident/gates/brief-integrity.ts'
import { buildReflectionGuidance } from '@neutronai/trident/reflection-guidance.ts'
import { pool, supervisedBySessionKey } from '@neutronai/runtime/adapters/claude-code/persistent/pool-state.ts'
import type { BoundedWorkRequest } from '@neutronai/runtime/bounded-work.ts'
import { buildRun, type BuildRunOutcome } from '@neutronai/trident/build-run.ts'
import type { InnerLoopInput } from '@neutronai/trident/inner-loop.ts'
import { PROJECT_SESSION_ACQUIRE_TIMEOUT_MS, prepareProjectBuild, projectBuildTrailerDecoder, type ProjectBuildContext } from '../wiring/project-build.ts'
import { publishedRetrySettlement } from '../wiring/published-retry-settlement.ts'
import { LAUNCH_TELEMETRY_EVENTS, readPublishedRetryHandoff } from '@neutronai/trident/published-retry-handoff.ts'
import { claudeInReplRunner } from '@neutronai/runtime/workers/claude-in-repl.ts'
import { createClaudeHeadlessRunner } from '@neutronai/runtime/workers/claude-headless.ts'
import { createCodexHeadlessRunner, codexHeadlessReservation } from '@neutronai/runtime/workers/codex-headless.ts'
import { decodeProjectTrailer } from '@neutronai/runtime/workers/project-runners.ts'
import { CodexOwnerBindings } from '../wiring/codex-owner-binding.ts'
import { until, workerPlacementRig } from '@neutronai/runtime/adapters/claude-code/persistent/__tests__/herdr-workspace-fake-server.ts'
import { workerPlacementScope } from '../wiring/project-build-terminal.ts'
import { HerdrError } from '@neutronai/runtime/adapters/claude-code/persistent/herdr-client.ts'
import { restrictedOwnerFixture } from './fixtures/codex-owner-review.ts'
import { PROJECT_DEPENDENCIES_TIMEOUT_MS } from '../wiring/project-build-dependencies.ts'
import { PROJECT_SNAPSHOT_SCHEMA } from '../wiring/project-build-snapshot.ts'
import { EfficiencyTrace, EFFICIENCY_SCENARIOS, assertEfficient, compareEfficiency, type EfficiencyReport, type EfficiencyScenario } from './fixtures/trident-efficiency-benchmark.ts'
import { ReplSession } from '@neutronai/runtime/adapters/claude-code/persistent/repl-session.ts'
import { assertProcessTestIsolation } from '@neutronai/trident/process-test-isolation.ts'

assertProcessTestIsolation()

const cleanups: (() => void | Promise<void>)[] = []
// Templates are never handed to a host. Every fixture owns both repositories,
// including its refs, index, objects and working files; reuse copies every file.
const gitFixtureSeeds = new Map<string, string>()
afterAll(async () => {
  for (const dir of gitFixtureSeeds.values()) await rm(dir, { recursive: true, force: true })
  gitFixtureSeeds.clear()
})
type FixtureTiming = {
  sequence: number
  variant: Record<string, unknown>
  phasesMs: Record<string, number>
  cleanupMs: number
  prepareMs: number
  prepareCalls: number
}
const fixtureTimings: FixtureTiming[] = []
let fixtureSequence = 0
let caseStartedAt = 0
type CommandCategory = 'fake_api_ref' | 'host_git' | 'worker_git' | 'suite_install' | 'fixture_git' | 'other'
const commandScope = new AsyncLocalStorage<CommandCategory>()
const commandIntervals: { category: CommandCategory; startMs: number; endMs: number }[] = []
const spawnCapture: typeof captureProcess = Object.assign(async (...args: Parameters<typeof captureProcess>) => {
  if (process.env.OPEN_E2E_FIXTURE_TIMING !== '1') return captureProcess(...args)
  const startMs = performance.now() - caseStartedAt
  const scope = commandScope.getStore()
  const category = scope === 'fake_api_ref' || scope === 'suite_install' ? scope
    : args[0][0] === 'git' ? scope ?? 'fixture_git' : 'other'
  try { return await captureProcess(...args) } finally {
    commandIntervals.push({ category, startMs, endMs: performance.now() - caseStartedAt })
  }
}, { writesDiffOutput: true as const })
function intervalUnion(rows: typeof commandIntervals): number {
  let end = 0, total = 0
  for (const row of [...rows].sort((a, b) => a.startMs - b.startMs)) {
    total += Math.max(0, row.endMs - Math.max(end, row.startMs))
    end = Math.max(end, row.endMs)
  }
  return +total.toFixed(3)
}
// Diagnostic only: set OPEN_E2E_FIXTURE_TIMING=1 for JSON timing lines. Case
// body includes every fixture's setup and prepare calls; all_cleanup includes
// fixture-owned cleanup. These nested measurements must not be added together.
beforeEach(() => {
  caseStartedAt = performance.now(); commandIntervals.length = 0
  // The fake parent defaults to the unregistered deployment. Never read the
  // machine's protected live route; registered-parent cases select their route
  // explicitly and use the isolated signed relay fixture below.
  const route = spyOn(nativeCapacityClient, 'nativeRelayRouteFingerprint').mockReturnValue(undefined)
  cleanups.push(() => route.mockRestore())
})
afterEach(async () => {
  const cleanupStartedAt = performance.now()
  try {
    for (const fn of cleanups.splice(0).reverse()) await fn()
  } finally {
    const cleanupEndedAt = performance.now()
    if (process.env.OPEN_E2E_FIXTURE_TIMING === '1') {
      const timings = fixtureTimings.splice(0)
      for (const timing of timings) {
        process.stderr.write(`OPEN_E2E_FIXTURE_TIMING ${JSON.stringify({ sequence: timing.sequence,
          variant: timing.variant, phasesMs: { ...timing.phasesMs,
            prepare_project_build: +timing.prepareMs.toFixed(3), fixture_owned_cleanup: +timing.cleanupMs.toFixed(3) },
          prepareCalls: timing.prepareCalls })}\n`)
      }
      process.stderr.write(`OPEN_E2E_CASE_TIMING ${JSON.stringify({ fixtureSequences: timings.map(timing => timing.sequence),
        commands: { count: commandIntervals.length, unionMs: intervalUnion(commandIntervals),
          categories: Object.fromEntries([...new Set(commandIntervals.map(row => row.category))].map(category => {
            const rows = commandIntervals.filter(row => row.category === category)
            return [category, { count: rows.length, unionMs: intervalUnion(rows) }]
          })), intervals: commandIntervals },
        phasesMs: { body_including_fixture_setup: +(cleanupStartedAt - caseStartedAt).toFixed(3),
          all_cleanup: +(cleanupEndedAt - cleanupStartedAt).toFixed(3) } })}\n`)
    } else fixtureTimings.length = 0
  }
})

test.each(['denied', 'secret-rotation'] as const)('idle Codex MCP revocation kills only the quiet revoked peer and preserves successor chat and unrelated handles: %s', async change => {
  const cwd = await mkdtemp(join(tmpdir(), 'idle-owner-mcp-'))
  cleanups.push(() => rm(cwd, { recursive: true, force: true }))
  let revoked = false, turn = 0
  const handles = new Map<string, string>()
  const native = await restrictedOwnerFixture({ projectId: 'idle-project', cwd, execute: async () => {}, ownerMcp: true,
    ownerTurn: async call => {
      turn++
      const invoke = async (args: Record<string, unknown>) => {
        const response = (await call(args)).result as { success: boolean; contentItems: Array<{ text: string }> }
        expect(response.success).toBe(true)
        return JSON.parse(response.contentItems[0]!.text)
      }
      for (const name of revoked ? ['survivor'] : ['revoked', 'survivor']) {
        if (!handles.has(name)) handles.set(name, (await invoke({ action: 'open', server: name })).handle)
        expect((await invoke({ action: 'request', handle: handles.get(name), method: 'resources/read', params: { uri: 'fixture://one' } })).contents[0].text).toBe('fixture text')
      }
      if (revoked) expect((await call({ action: 'request', handle: handles.get('revoked'), method: 'tools/list' })).result).toMatchObject({ success: false })
    } })
  cleanups.push(() => native.close())
  native.bindings.resolveApprovedServers = async () => (revoked && change === 'denied' ? ['survivor'] : ['revoked', 'survivor']).map(name => ({ name, command: process.execPath,
    args: [fileURLToPath(new URL('../../runtime/adapters/codex-cli/persistent/fixtures/approved-mcp-server.ts', import.meta.url))],
    env_names: ['BROKER_TEST_LOG', 'BROKER_TEST_VALUE'], env: { BROKER_TEST_LOG: join(cwd, name), BROKER_TEST_VALUE: name === 'revoked' && revoked ? 'rotated' : 'initial' } }))
  const chat = async () => {
    const events = []
    for await (const event of native.bindings.start('idle-project', { prompt: 'chat', tools: [], model_preference: [] }).events) events.push(event)
    expect(events.at(-1)?.kind).toBe('completion')
    expect(native.errors).toEqual([])
  }
  await chat()
  const pid = async (name: string) => Number((await readFile(join(cwd, `${name}.pid`), 'utf8')).trim())
  const revokedPid = await pid('revoked'), survivorPid = await pid('survivor')
  const alive = (id: number) => { try { process.kill(id, 0); return true } catch { return false } }
  expect(alive(revokedPid)).toBe(true)
  expect(alive(survivorPid)).toBe(true)
  await native.bindings.retireRevokedMcpServers()
  expect(alive(revokedPid)).toBe(true)
  expect(alive(survivorPid)).toBe(true)
  revoked = true
  await native.bindings.retireRevokedMcpServers()
  expect(alive(revokedPid)).toBe(false)
  expect(alive(survivorPid)).toBe(true)
  expect(turn).toBe(1) // No request, notification or successor turn triggered retirement.
  await chat()
  expect(await pid('survivor')).toBe(survivorPid)
  expect(native.opens()).toBe(1)
})

test('durable Open owner MCP reaches approved SDK peer, retains successor handles and refuses bounded turns', async () => {
  const f = await codexOwnerWithClaude()
  const log = join(f.context.projectDir, 'mcp-peer.log')
  let handle = '', ownerTurns = 0, boundedRefusals = 0, approved = true
  const native = await restrictedOwnerFixture({ projectId: f.context.projectId, cwd: f.context.projectDir,
    execute: literalWorker(f.world), ownerMcp: true,
    ownerTurn: async (call, prompt) => {
      const result = async (args: Record<string, unknown>) => {
        const envelope = await call(args)
        const value = envelope.result as { success: boolean; contentItems: Array<{ text: string }> }
        expect(value.success).toBe(true)
        return JSON.parse(value.contentItems[0]!.text)
      }
      if (prompt.startsWith('Execute the prompt in this JSON dispatch specification: ')) {
        const envelope = await call({ action: 'discover' })
        expect(envelope.error !== undefined || (envelope.result as { success?: boolean })?.success === false).toBe(true)
        boundedRefusals++
        return
      }
      ownerTurns++
      expect((await call({ action: 'discover' }, { threadId: 'native-child' })).error).toMatchObject({ code: -32001 })
      expect((await call({ action: 'discover' }, { turnId: 'predecessor-turn' })).error).toMatchObject({ code: -32001 })
      expect((await result({ action: 'discover' })).servers[0].name).toBe('approved')
      if (!handle) handle = (await result({ action: 'open', server: 'approved' })).handle
      expect((await result({ action: 'request', handle, method: 'resources/read', params: { uri: 'fixture://one' } })).contents[0].text).toBe('fixture text')
      await result({ action: 'request', handle, method: 'tools/call', params: { name: 'inspect', arguments: { progress: true }, _meta: { progressToken: `turn-${ownerTurns}` } } })
      if (ownerTurns === 2) {
        const received = await result({ action: 'receive', handle })
        expect(received.notifications.map((event: { params: { progressToken: string } }) => event.params.progressToken)).toEqual(['turn-2'])
      }
      if (ownerTurns === 3) {
        approved = false
        expect((await call({ action: 'request', handle, method: 'tools/list' })).result).toMatchObject({ success: false })
      }
    },
  })
  cleanups.push(() => native.close())
  native.bindings.resolveApprovedServers = async () => approved ? [{ name: 'approved', command: process.execPath,
    args: [fileURLToPath(new URL('../../runtime/adapters/codex-cli/persistent/fixtures/approved-mcp-server.ts', import.meta.url))],
    env_names: ['BROKER_TEST_LOG'], env: { BROKER_TEST_LOG: log } }] : []
  f.context.codexOwnerBindings = native.bindings
  const chat = async () => {
    const events = []
    for await (const event of native.bindings.start(f.context.projectId, { prompt: 'owner chat', tools: [], model_preference: [] }).events) events.push(event)
    expect(events.at(-1)?.kind).toBe('completion')
    expect(native.errors).toEqual([])
  }
  await chat()
  await chat()
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(boundedRefusals).toBeGreaterThan(0)
  await chat()
  expect(native.opens()).toBe(1)
  expect((await readFile(log, 'utf8')).split('\n').filter(line => line === 'spawn')).toHaveLength(1)
  expect(native.native.some(message => message.method === 'thread/start')).toBe(false)
}, 60_000)

// ─────────────────────────────────────────────────────────────────────────────
// THE LITERAL-MINDED WORKER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The five top-level fields `decodeProjectTrailer` compares against the request
 * (`runtime/workers/project-runners.ts:48-59`). This list is the decoder's
 * vocabulary, and it is the ONLY thing this harness knows about the envelope —
 * it deliberately does not know which of them any particular brief asks for.
 */
const ENVELOPE_FIELDS = ['schema', 'run_id', 'step_id', 'kind', 'result'] as const

/**
 * WHICH TOP-LEVEL FIELDS DID THE BRIEF ACTUALLY ASK FOR?
 *
 * This is the whole point of the harness, so it is worth being precise about
 * what it models and what it does not.
 *
 * A worker writes the file its brief describes. The rule here is the most
 * literal reading of a brief there is: a field belongs in the result FILE only
 * if the brief names it, in double quotes, as a field — which is how #1033's
 * brief names them ("schema", "run_id", "step_id", "kind", "result"). The scan
 * stops at the embedded JSON payload schema, because that blob describes
 * `result.payload`, not the file, and its own keys must not be mistaken for
 * instructions about the envelope.
 *
 * When a brief names NONE of them, the only shape it has described is the inner
 * object, and that is what gets written — which is precisely what the plan
 * worker did on the third acceptance dispatch, and precisely what the host
 * rejected with "Trailer run_id missing or mismatched."
 *
 * THE LIMIT, STATED. A real model is not this literal: it also sees
 * `Request (data): {...}` in the dispatch prompt and might guess the envelope
 * from it. So a red here is "a worker that followed its brief exactly would
 * fail", not "every worker will fail". The live dispatch is the evidence that
 * the weaker claim is the one that matters: the real plan worker did follow the
 * brief exactly.
 */
export function envelopeFieldsNamedBy(brief: string): Set<string> {
  return new Set(ENVELOPE_FIELDS.filter(field => instructionsIn(brief).includes(`"${field}"`)))
}

/**
 * DATA A BRIEF CARRIES IS NOT INSTRUCTION A BRIEF GIVES.
 *
 * A role brief ends with `JSON.stringify(PLAN_SCHEMA | FORGE_SCHEMA |
 * VERDICT_SCHEMA)`, which describes `result.payload` and whose own keys must not
 * read as instructions about the file. A review-panel brief
 * (`createProjectReviewSource`) is JSON, and the measured diff it carries could
 * contain any text at all — including `"run_id"`. Both are stripped here, so a
 * brief only counts as naming a field when its prose names it.
 */
function instructionsIn(brief: string): string {
  try {
    const value: unknown = JSON.parse(brief)
    // A structured brief: only its string-valued fields are prose.
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.values(value).filter(entry => typeof entry === 'string').join('\n')
    }
  } catch { /* a role brief is prose, not JSON */ }
  return brief.split('\n\n{"type":"object"')[0] ?? brief
}

type Runner = (argv: string[], cwd?: string, env?: Record<string, string>, timeout?: number) => Promise<HostCommandResult>

async function gitOut(run: Runner, cwd: string, args: string[]): Promise<string> {
  const result = await run(['git', '-C', cwd, ...args], cwd)
  if (!result.ok) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${result.stderr || result.stdout}`)
  return result.stdout.trim()
}

/**
 * Reproduce the host's own diff measurement (`production-host-effects.ts:203`)
 * from inside the worker. A build worker has to: the host context it was given
 * describes the revision BEFORE its commit, and `corroborates`
 * (`build-run.ts:151`) compares its trailer against the revision the host
 * measures AFTER. Same flags, same three-dot range, same range builder.
 */
async function measureDiff(run: Runner, repo: string, base: string, head: string, scratch: string): Promise<string> {
  const output = join(scratch, `diff-${head}-${Math.random().toString(36).slice(2)}.txt`)
  const result = await run(gitRangeArgv({ repo_path: repo, subcommand: 'diff',
    flags: ['--binary', '--no-ext-diff', '--no-textconv', '--full-index', `--output=${output}`],
    base, head, dots: '...' }), repo)
  if (!result.ok) throw new Error(`worker diff measurement failed: ${result.stderr}`)
  return readFile(output, 'utf8')
}

interface WorkerWorld {
  suiteReport?: (role: string, context: { findings: string[] }) => Promise<Record<string, unknown>>
  strategy: 'single' | 'task_sequence'
  plannerPatch?: Record<string, unknown>
  planProbe?: (request: BoundedWorkRequest, brief: string) => Promise<void>
  plannerOperation?: (request: BoundedWorkRequest, capability: string, payload: unknown) => Promise<void>
  builderProbe?: (request: BoundedWorkRequest, brief: string, context: { suiteScope: string; testStrategy: string }) => void | Promise<void>
  builderObservations: { strategy: unknown; rationale: unknown; plan: unknown; scope: unknown; previous: unknown; contextStrategy: unknown; snapshotHead: string }[]
  readSelectedRun: (runId: string) => ReturnType<TridentRunStore['get']>
  reviewVeto?: 'standalone' | 'synthesis'
  numericBuildPr?: boolean
  mutationArgv?: 'bare' | 'valid' | 'missing'
  mutationFile?: string
  mutationClaimFile?: string
  commitAttribution?: 'direct' | 'wrapped'
  extraBuildFiles?: Record<string, string>
  run: Runner
  repo: string
  scratch: string
  /**
   * BLOCKING FINDINGS THIS PANEL RAISES, BY HOST ROUND (1-based; index 0 unused).
   * Every seat and the synthesis read the SAME entry for the round they were
   * dispatched at, because `reviewPanel` compares the review worker's trailer with
   * the recorded synthesis field by field (`gates/review-panel.ts:104-105`) and
   * blocks on any disagreement. `0` — including every round past the end of this
   * array — is an APPROVE with no findings.
   */
  blockersByRound: readonly number[]
  /** Demote these rounds' findings to minor while retaining their identities. */
  minorRounds?: ReadonlySet<number>
  /** A valid minor-only synthesis without the approval needed by its host checkpoint. */
  unapprovedMinorSynthesis?: boolean
  /** Keep the first finding's identity stable across rounds to exercise G070. */
  repeatFirstFinding: boolean
  /**
   * ROUNDS WHOSE VERDICT ALSO DECLARES `escalate: { kind: 'design-gap', … }`.
   * That declaration — and only that declaration, with a nonempty `whatIsMissing`
   * and a verdict that is not APPROVE (`gates/escalation.ts:85-96,140`) — is what
   * turns the panel into `{ kind: 're-plan' }` instead of `{ kind: 'fix' }`.
   */
  replanRounds: readonly number[]
  /** ROUNDS WHOSE REVIEWER AND SYNTHESIS ANSWER WITH AN UNRESOLVED COMMENT. */
  commentRounds: ReadonlySet<number>
  /** ROUNDS WHOSE ADVERSARIAL PANEL SEAT CANNOT PRODUCE A VERDICT. */
  unavailableSeatRounds: ReadonlySet<number>
  /**
   * ROLES THIS WORKER REPORTS AS BLOCKED. Every role brief sanctions exactly this:
   * `"kind" — "completed" when you finished the role, or "blocked" when you could
   * not` plus `"on"` (`open/wiring/project-build.ts:190-192`), and
   * `decodeProjectTrailer` turns it into `{ kind: 'blocked', on }`
   * (`runtime/workers/project-runners.ts:54-57`). It does no role work first,
   * because a blocked worker did none.
   */
  blockRoles: ReadonlySet<string>
  /** Every dispatch this fake observed, in order — the harness's audit trail. */
  dispatches: { role: string; step_id: string; schema: string; wrote: string[]; measuredHead?: string; resultPath?: string }[]
  /** The task the host handed each build turn after planner validation. */
  selectedTasks: string[]
  /** The planner route the real driver wrote into each plan turn's context. */
  plannerChoices: string[]
  /** The committed ledger bytes the real driver handed each plan turn (`committedPlan.body`). */
  committedPlans: (string | undefined)[]
  /**
   * THE HOST IS THE ONLY LEDGER WRITER. When set, a build worker never writes a
   * ledger itself (not even the legacy root `IMPLEMENTATION_PLAN.md`; it still records
   * the task it was handed), so the only ledger a continuation can find is the one
   * `commitLedger` committed at the branch's own `.trident/ledgers/<branch>.md`
   * (`trident/build-run.ts`, the task-sequence handoff).
   */
  hostLedger?: boolean
  /** A completed diagnostic fix may leave the already published candidate unchanged. */
  unchangedFix?: boolean
  /** A mechanical base refresh remains ordinary bounded worker work. */
  integrateBase?: string
  synthesisShape: 'legacy' | 'schema-guided' | 'malformed' | 'independent'
  verdictRepair?: 'repairs' | 'exhausts'
  repairPaths: string[]
  synthesisSchemaSeen: boolean[]
}

/**
 * ONE PANEL VERDICT FOR ONE ROUND, shared by the review role, the adversarial seat
 * and the synthesis.
 *
 * `severity: 'major'` is what makes a finding BLOCKING (`review-panel.ts:107` keeps
 * everything that is not `minor`/`nit`), which is what turns the decision into
 * `{ kind: 'fix' }` (`review-panel.ts:118-121`).
 *
 * THE IDENTITY CARRIES THE ROUND. `findingIdentity` is `file:symbol:rule`
 * (`gates/escalation.ts:25-31`), and G070 blocks the run if a finding from the
 * previous panel reappears (`gates/review-progress.ts:16`). A harness whose rounds
 * all raised the same finding would therefore stop on `repeated finding` and never
 * reach a second fix — so the symbol names the round it came from.
 */
function verdictFor(world: WorkerWorld, round: number) {
  const blockers = world.blockersByRound[round] ?? 0
  return {
    verdict: world.commentRounds.has(round) ? 'COMMENT' : blockers > 0 && !world.minorRounds?.has(round) ? 'REQUEST_CHANGES' : 'APPROVE',
    findings: Array.from({ length: blockers }, (_, index) => ({
      severity: world.minorRounds?.has(round) ? 'minor' : 'major',
      title: `NOTES.md is missing the round ${round} marker (${index})`,
      evidence: `NOTES.md carries no marker for round ${round}, finding ${index}`,
      file: 'NOTES.md', symbol: world.repeatFirstFinding && index === 0 ? 'note-repeated-f0' : `note-r${round}-f${index}`,
      rule: 'harness-round-blocker', line: 1,
    })),
    ...(world.replanRounds.includes(round)
      ? { escalate: { kind: 'design-gap', whatIsMissing: `the round ${round} spec never said where the marker goes` } }
      : {}),
  }
}

/** Review identities additionally bind the full measured revision. */
const roundOfStep = (step_id: string): number => Number(step_id.match(/:(?:plan|build|fix|review):(\d+)(?::head:[a-f0-9]{40})?$/)?.[1])

function dispatchStep(dispatch: WorkerWorld['dispatches'][number]): string {
  if (dispatch.role !== 'review' || dispatch.schema === 'verdict') return dispatch.step_id
  expect(dispatch.measuredHead).toMatch(/^[a-f0-9]{40}$/)
  expect(dispatch.step_id.endsWith(`:head:${dispatch.measuredHead}`)).toBe(true)
  return dispatch.step_id.slice(0, -46)
}

const standaloneReview = (world: WorkerWorld) => world.dispatches.find(dispatch => dispatch.schema === 'project-review')!

/** Standalone review is independent of the panel. Normalize only its position
 * within a contiguous review cohort; keep the panel's actual review→synthesis
 * order and every boundary to plan/build/fix intact. */
function dispatchRoles(world: WorkerWorld): string[] {
  const roles: string[] = []
  let cohort: WorkerWorld['dispatches'] = []
  const flush = () => {
    roles.push(...cohort.filter(call => call.schema === 'project-review').map(call => call.role),
      ...cohort.filter(call => call.schema !== 'project-review').map(call => call.role))
    cohort = []
  }
  for (const call of world.dispatches) {
    if (call.role === 'review' || call.role === 'synthesis') cohort.push(call)
    else { flush(); roles.push(call.role) }
  }
  flush()
  return roles
}

test('review trace normalization accepts standalone independence but preserves panel dependency and phase boundaries', () => {
  const trace = (roles: [string, string][]) => dispatchRoles({ dispatches: roles.map(([role, schema]) => ({ role, schema, step_id: 'step', wrote: [] })) } as unknown as WorkerWorld)
  expect(trace([['review', 'verdict'], ['synthesis', 'verdict'], ['review', 'project-review']])).toEqual(['review', 'review', 'synthesis'])
  expect(trace([['synthesis', 'verdict'], ['review', 'verdict'], ['review', 'project-review']])).toEqual(['review', 'synthesis', 'review'])
  expect(trace([['review', 'verdict'], ['fix', 'project-build'], ['review', 'project-review'], ['synthesis', 'verdict']]))
    .toEqual(['review', 'fix', 'review', 'synthesis'])
})

/**
 * THE ONLY FAKE MODEL IN THIS FILE.
 *
 * `createClaudeActingTurn` calls `child.submitLine` with
 *   'Execute the prompt in this JSON dispatch specification: ' + JSON.stringify(spec)
 * and `claudeInReplRunner` composed that spec's prompt as
 *   '…Forward the arguments as data…' + JSON.stringify({ …, prompt: 'Request (data): {…}' })
 * so the request reaches this function exactly as it reaches a live worker.
 */
function literalWorker(world: WorkerWorld) {
  return async function submitLine(line: string): Promise<void> {
    const spec = JSON.parse(line.slice(line.indexOf('{')))
    const args = JSON.parse(String(spec.prompt).slice(String(spec.prompt).indexOf('{')))
    const marker = 'Request (data): '
    const requestLine = String(args.prompt ?? args.message).split('\n').find((row: string) => row.startsWith(marker))
    if (!requestLine) throw new Error('dispatch prompt carried no request')
    const request: BoundedWorkRequest = JSON.parse(requestLine.slice(marker.length))

    const brief = await readFile(request.brief.path, 'utf8')
    const panelRound = request.result.schema === 'verdict' ? JSON.parse(brief).round as number : undefined
    const stopped = world.blockRoles.has(request.role)
      || (request.role === 'review' && panelRound !== undefined && world.unavailableSeatRounds.has(panelRound))
    let inner = stopped ? undefined : await commandScope.run('worker_git', () => performRole(world, request, brief))
    if ((world.reviewVeto === 'standalone' && request.role === 'review' && request.result.schema !== 'verdict')
        || (world.reviewVeto === 'synthesis' && request.role === 'synthesis')) {
      const veto = { verdict: 'COMMENT', findings: [] }
      inner = request.result.schema === 'verdict' ? veto : { ...(inner as object), payload: veto }
    }
    if (world.numericBuildPr && request.role === 'build') inner = { ...(inner as object), pr: 17 }

    // Write ONLY what the brief asked for. See `envelopeFieldsNamedBy`. A blocked
    // answer OMITS `result` and ADDS `on`, exactly as the brief words it.
    const named = envelopeFieldsNamedBy(brief)
    const closedPublication = requiresPlannerWork(request) && brief.includes('CLOSED PLANNER RESULT.')
    const envelope: Record<string, unknown> = { schema: request.result.schema, run_id: request.run_id,
      step_id: request.step_id, kind: stopped ? 'blocked' : 'completed', result: inner,
      ...(stopped ? { on: `harness: the ${request.role} worker was stopped mid-turn` } : {}) }
    // Model the host-owned envelope only when the closed planner brief names
    // that boundary. The real tool path below still validates and measures it.
    const body = closedPublication ? envelope : named.size === 0 ? inner : {
      ...Object.fromEntries([...named].filter(field => !(stopped && field === 'result'))
        .map(field => [field, envelope[field]])),
      ...(stopped ? { on: `harness: the ${request.role} worker was stopped mid-turn` } : {}),
    }
    world.dispatches.push({ role: request.role, step_id: request.step_id,
      schema: request.result.schema, wrote: Object.keys(body as object).sort(), resultPath: request.result.path,
      ...(request.role === 'review' ? { measuredHead: await gitOut(world.run, request.cwd, ['rev-parse', 'HEAD']) } : {}) })
    // The dispatch prompt asks for a temporary file and a rename, so do that.
    if (requiresPlannerWork(request) && world.plannerOperation) {
      expect(args.subagent_type).toBe(PLANNER_ROLE)
      const tokenLine = String(args.prompt).split('\n').find(row => row.startsWith('Planner capability (secret; pass only to planner_work): '))
      expect(tokenLine).toBeDefined()
      await world.plannerOperation(request, tokenLine!.split(': ').at(-1)!, closedPublication ? (inner as { payload: unknown }).payload : body)
      return
    }
    await writeFile(`${request.result.path}.tmp`, JSON.stringify(body), { mode: 0o600 })
    await rename(`${request.result.path}.tmp`, request.result.path)
  }
}

/** What each role produces, done for real in the real worktree. */
async function performRole(world: WorkerWorld, request: BoundedWorkRequest, brief: string): Promise<unknown> {
  // A review-panel seat (`createProjectReviewSource`) dispatches under the bare
  // `verdict` schema, and its brief is the panel's own JSON, not a role brief. Its
  // step id is per DIRECTORY, round and attempt (`project-review-source.ts:99`), so
  // the round comes from the brief the source wrote, not from the step id.
  if (request.result.schema === 'verdict') {
    const panelBrief = JSON.parse(brief)
    const verdict = verdictFor(world, panelBrief.round)
    if (world.unapprovedMinorSynthesis && request.role === 'synthesis' && world.minorRounds?.has(panelBrief.round)) {
      return { ...verdict, verdict: 'REQUEST_CHANGES' }
    }
    if (world.verdictRepair && request.role === 'review' && panelBrief.round === 1) {
      if (panelBrief.repair) world.repairPaths.push(panelBrief.repair.path)
      if (!panelBrief.repair || world.verdictRepair === 'exhausts') {
        return { ...verdict, findings: verdict.findings.map(({ rule: _rule, ...finding }) => finding) }
      }
    }
    if (request.role !== 'synthesis' || world.synthesisShape === 'legacy') return verdict
    if (world.synthesisShape === 'independent') {
      // The synthesis is a separate worker, not an echo of the top-level review
      // worker. In the live failure both returned valid REQUEST_CHANGES verdicts
      // but the synthesis added independently reasoned findings. A different
      // finding identity is enough to exercise the real trailer comparison.
      return panelBrief.round === 1 && verdict.findings.length > 0
        ? { ...verdict, findings: verdict.findings.map(finding => ({ ...finding,
            title: `Synthesis independently found: ${finding.title}`,
            symbol: `synthesis-${finding.symbol}` })) }
        : verdict
    }
    const hasSchema = JSON.stringify(panelBrief.verdictSchema) === JSON.stringify(VERDICT_SCHEMA)
    world.synthesisSchemaSeen.push(hasSchema)
    // A worker told only to account for each seat can plausibly add a summary.
    // The strict host contract rejects it. The malformed control adds it even
    // after seeing the schema, proving the gate was not relaxed to make merge pass.
    return hasSchema && world.synthesisShape === 'schema-guided'
      ? verdict : { ...verdict, synthesis: 'All supplied seats approve.' }
  }

  // Every role brief points at the host turn context, which the host wrote in
  // `prepareWork` (`production-host-effects.ts:451`) and whose path the brief
  // itself names. That is where the measured snapshot lives.
  const context = JSON.parse(await readFile(workContextPath(request.brief.path), 'utf8'))
  const snapshot = context.snapshot as { head: string; diff: string; pr: unknown }
  const cwd = request.cwd

  if (request.role === 'plan') {
    if (world.planProbe) {
      await world.planProbe(request, brief)
      const head = await gitOut(world.run, cwd, ['rev-parse', 'HEAD'])
      snapshot.diff = await measureDiff(world.run, cwd, snapshot.head, head, world.scratch)
      snapshot.head = head
    }
    world.plannerChoices.push(context.planner)
    world.committedPlans.push(context.committedPlan?.body)
    if (context.planner === 'next') {
      // THE WORKER MUST NOT DO G029'S JOB. This used to read `context.committedPlan`
      // and emit the first unchecked task and the remaining count itself — so the
      // case passed whether or not `build-run.ts:438` replaced them, and a review
      // lane proved it by deleting that guard and watching the test stay green.
      //
      // The worker is a MODEL: it returns a plausible, UNTRUSTED claim, and here a
      // deliberately wrong one. Only the host's measured replacement can turn that
      // into the real task, so the assertions below now have exactly one source.
      return { ...snapshot, payload: {
        strategy: world.strategy, rationale: 'Tasks have independently verifiable execution boundaries.',
        implementationPlan: 'WORKER CLAIM — not the committed plan',
        topTask: '- [ ] WORKER INVENTED a task that is not in the committed plan',
        executionSpec: 'Complete the worker-invented task',
        complexity: 'mechanical',
        remainingTasks: 99,
      } }
    }
    const more = brief.includes('MORE TASKS')
    const payload = {
      strategy: world.strategy, rationale: 'The accepted plan determines the useful execution boundary.',
      implementationPlan: `- [ ] T1 record the note\n${more ? '- [ ] T2 record another note\n' : ''}`,
      topTask: world.strategy === 'single' ? 'Complete every task in the accepted plan' : '- [ ] T1 record the note',
      executionSpec: world.strategy === 'single' && more ? 'Record both requested notes and commit the complete change.' : 'Append one line to NOTES.md and commit it.',
      complexity: 'mechanical',
      remainingTasks: world.strategy === 'task_sequence' && more ? 1 : 0,
      ...world.plannerPatch,
    }
    if (request.result.schema === 'project-plan') {
      const { strategy: _strategy, rationale: _rationale, ...legacy } = payload
      return { ...snapshot, payload: legacy }
    }
    return { ...snapshot, payload }
  }

  if (request.role === 'build' || request.role === 'fix') {
    await world.builderProbe?.(request, brief, context)
    if (request.role === 'fix' && world.integrateBase) {
      expect(context.findings.join('\n')).toContain(world.integrateBase)
      const candidate = await readFile(join(cwd, 'NOTES.md'), 'utf8')
      const merged = await world.run(['git', '-C', cwd, '-c', 'user.email=w@example.invalid', '-c', 'user.name=Worker',
        'merge', '--no-edit', world.integrateBase], cwd)
      if (!merged.ok) {
        expect(await gitOut(world.run, cwd, ['diff', '--name-only', '--diff-filter=U'])).toBe('NOTES.md')
        await writeFile(join(cwd, 'NOTES.md'), candidate.replace(/^seed\n/, 'changed seed\n'))
        await gitOut(world.run, cwd, ['add', 'NOTES.md'])
        await gitOut(world.run, cwd, ['-c', 'user.email=w@example.invalid', '-c', 'user.name=Worker', 'commit', '--no-edit'])
      }
    }
    if (request.role === 'fix' && world.unchangedFix) {
      const built = JSON.parse(await readFile(join(dirname(request.result.path), 'build.result'), 'utf8'))
      return { ...snapshot, payload: { ...built.result.payload,
        ...(await world.suiteReport?.(request.role, context) ?? {}) } }
    }
    if (request.role === 'build') {
      const row = world.readSelectedRun(request.run_id)!
      world.builderObservations.push({ strategy: row.execution_strategy, rationale: row.strategy_rationale,
        plan: row.strategy_plan, scope: context.suiteScope, previous: context.previous, contextStrategy: context.executionStrategy,
        snapshotHead: snapshot.head })
    }
    const selected = context.previous as { implementationPlan?: string; topTask?: string }
    const commitsPlan = request.role === 'build' && selected.topTask
      && selected.implementationPlan?.includes('T2 record another note')
    if (commitsPlan && selected.topTask && selected.implementationPlan) {
      if (context.executionStrategy === 'single') {
        expect(brief).toContain('implement the WHOLE accepted plan')
        world.selectedTasks.push(...selected.implementationPlan.split('\n').filter(line => line.startsWith('- [ ] ')))
      } else {
        expect(brief).toContain('implement only the host-selected `topTask`')
        world.selectedTasks.push(selected.topTask)
      }
      if (!world.hostLedger) await writeFile(join(cwd, 'IMPLEMENTATION_PLAN.md'),
        selected.implementationPlan.replace(selected.topTask, selected.topTask.replace('- [ ]', '- [x]')))
    }
    const branch = await gitOut(world.run, cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
    // Prose only, deliberately: `runMutationProofGate` exempts a prose-only diff
    // (`mutation-prover.ts:3814`), which is the one publish path that does not
    // require running a real guard/control test pair on this box.
    const notes = join(cwd, 'NOTES.md')
    const previous = await readFile(notes, 'utf8').catch(() => '')
    await writeFile(notes, `${previous}${request.step_id}\n`)
    for (const [file, bytes] of Object.entries(world.extraBuildFiles ?? {})) {
      await mkdir(dirname(join(cwd, file)), { recursive: true })
      await writeFile(join(cwd, file), bytes)
      await gitOut(world.run, cwd, ['add', '--', file])
    }
    if (world.mutationArgv) {
      const mutationFile = world.mutationFile ?? 'src/limit.ts'
      await mkdir(dirname(join(cwd, mutationFile)), { recursive: true })
      await mkdir(join(cwd, 'tests'), { recursive: true })
      await writeFile(join(cwd, mutationFile), 'export const limit = (n: number, max: number) => n > max ? max : n\n')
      await writeFile(join(cwd, 'tests/limit.test.ts'), `import { test, expect } from 'bun:test'\nimport { limit } from '../${mutationFile}'\ntest('clamps', () => expect(limit(7, 3)).toBe(3))\n`)
      await writeFile(join(cwd, 'tests/control.test.ts'), `import { test, expect } from 'bun:test'\nimport { limit } from '../${mutationFile}'\ntest('preserves', () => expect(limit(2, 3)).toBe(2))\n`)
      await gitOut(world.run, cwd, ['add', '--', mutationFile, 'tests/limit.test.ts', 'tests/control.test.ts'])
    }
    await gitOut(world.run, cwd, ['add', '--', 'NOTES.md',
      ...(commitsPlan && !world.hostLedger ? ['IMPLEMENTATION_PLAN.md'] : [])])
    const commitArgs = ['-m', `work: ${request.role} ${request.step_id}`,
      ...(world.commitAttribution ? ['-m', 'Claude-Session: fixture\nCo-Authored-By: Fixture <fixture@example.invalid>'] : [])]
    if (world.commitAttribution === 'wrapped') {
      expect(brief).toContain('Commit only through the host wrapper with argv')
      const wrapped = await world.run(['bash', fileURLToPath(new URL('../../trident/commit-with-resolved-head.sh', import.meta.url)), branch, ...commitArgs], cwd)
      if (!wrapped.ok) throw Error('fixture commit wrapper refused')
    } else await gitOut(world.run, cwd, ['-c', 'user.email=w@example.invalid', '-c', 'user.name=Worker',
      '-c', 'commit.gpgsign=false', 'commit', ...commitArgs])
    // Measure the produced revision from the only base this worker was given.
    //
    // THE BASE IS THE PRE-DISPATCH HEAD. On the FIRST build that happens to be the
    // launch pin, because `prepareProjectBuild` cut the branch at it — so the diff
    // coincides with the host's. ON A FIX ROUND IT IS NOT: the pre-dispatch head is
    // the reviewed commit, and the host still measures from `base_sha`
    // (`production-host-effects.ts:223`), so this diff covers the fix commit alone
    // while the host's covers the whole branch. The host turn context carries no
    // `base_sha` (`prepareWork` writes `{request, snapshot, previous, findings, …}`,
    // `production-host-effects.ts:453`), so a fix worker CANNOT reconstruct it.
    //
    // That is exactly the disagreement #1041 removed: the trailer is corroborated
    // on `head` and `pr`, not on diff bytes (`claimMatches`, `build-run.ts:182-186`).
    // Leaving this measurement deliberately wrong on a fix round is what gives the
    // fix-round case its teeth — restore `corroborates` there and it goes red.
    const head = await gitOut(world.run, world.repo, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])
    const diff = await measureDiff(world.run, world.repo, snapshot.head, head, world.scratch)
    return { head, diff, pr: snapshot.pr, payload: {
      mutationClaim: world.mutationArgv && world.mutationArgv !== 'missing' ? { file: world.mutationClaimFile ?? world.mutationFile ?? 'src/limit.ts', find: 'n > max ? max : n', replace: 'n',
        guard: [...(world.mutationArgv === 'valid' ? ['bun', 'test'] : []), 'tests/limit.test.ts'],
        control: [...(world.mutationArgv === 'valid' ? ['bun', 'test'] : []), 'tests/control.test.ts'] } : null,
      worktreePath: cwd, branch, commitSha: head, prNumber: null,
      diffFile: '', testsPassed: true, suiteOutcome: 'passed', suiteEvidence: 'harness stub suite',
      ...(await world.suiteReport?.(request.role, context) ?? {}),
    } }
  }

  // review: read-only, so the measured revision must be the one it was handed. Its
  // payload must equal the recorded synthesis field for field, so both read
  // `verdictFor` at the round the host stamped into this dispatch's step id.
  return { ...snapshot, payload: verdictFor(world, roundOfStep(request.step_id)) }
}

// ─────────────────────────────────────────────────────────────────────────────
// THE FAKE GITHUB
// ─────────────────────────────────────────────────────────────────────────────

interface FakePr { number: number; state: 'OPEN' | 'CLOSED' | 'MERGED'; headRefName: string; baseRefName: string; isDraft?: boolean }

function fakeGithub(input: { origin: string; repo: string }) {
  const prs: FakePr[] = []
  const settings = { draftCreated: false }
  /** `gh pr <verb>`s this fake refuses, so a case can stop the driver at a chosen
   *  point without touching the driver. Mutable so one fixture can refuse and
   *  then relent, which is what a restarted build meets. */
  const refuse = new Set<string>()
  const ok = (stdout = ''): HostCommandResult => ({ ok: true, exit_code: 0, stdout, stderr: '' })
  const json = (value: unknown) => ok(JSON.stringify(value))
  const headOf = async (branch: string) => {
    const result = await commandScope.run('fake_api_ref', () => spawnCapture(['git', '-C', input.origin, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`], input.origin))
    return result.ok ? result.stdout.trim() : ''
  }
  const project = async (pr: FakePr, fields: string[]) => {
    // One fresh snapshot of both refs. Patterns may also match descendants;
    // exact lookup preserves rev-parse's missing-ref behavior for each branch.
    const refs = [`refs/heads/${pr.baseRefName}`, `refs/heads/${pr.headRefName}`]
    const result = await commandScope.run('fake_api_ref', () => spawnCapture(
      ['git', '-C', input.origin, 'for-each-ref', '--format=%(refname) %(objectname)', ...refs], input.origin))
    const heads = new Map(result.ok ? result.stdout.split('\n').map(line => {
      const [ref, head] = line.split(' ')
      return [ref!, head!] as const
    }) : [])
    const all: Record<string, unknown> = { number: pr.number, state: pr.state,
      url: `https://github.com/fixture/project/pull/${pr.number}`, headRefName: pr.headRefName,
      baseRefName: pr.baseRefName, baseRefOid: heads.get(refs[0]!) ?? '', isCrossRepository: false, headRefOid: heads.get(refs[1]!) ?? '', mergeable: 'MERGEABLE', isDraft: pr.isDraft ?? false }
    return Object.fromEntries(fields.map(field => [field, all[field]]))
  }
  const checkRuns = { total_count: 1, check_runs: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }] }
  return {
    prs, refuse, settings, checkRuns,
    async handle(argv: string[]): Promise<HostCommandResult> {
      const [, verb, ...rest] = argv
      if (verb === 'api') {
        const path = rest[0]!
        if (path.includes('/protection/required_status_checks')) return json({ contexts: ['test'], checks: [{ context: 'test' }] })
        if (path.includes('/rules/branches/')) return json([])
        if (path.includes('/check-runs')) return json(checkRuns)
        if (path.includes('/status')) return json({ total_count: 0, statuses: [] })
        if (/\/branches\/[^/]+$/.test(path)) return json({ protected: true })
        return { ok: false, exit_code: 1, stdout: '', stderr: 'HTTP 404: Not Found' }
      }
      if (verb !== 'pr') throw new Error(`fake gh does not implement: ${argv.join(' ')}`)
      const action = rest[0]
      if (action !== undefined && refuse.has(action)) {
        return { ok: false, exit_code: 1, stdout: '', stderr: `fake gh refuses pr ${action}` }
      }
      const fields = (rest[rest.indexOf('--json') + 1] ?? '').split(',').filter(Boolean)
      if (action === 'list') {
        const branch = rest[rest.indexOf('--head') + 1]
        const matches = prs.filter(pr => pr.headRefName === branch)
        return json(await Promise.all(matches.map(pr => project(pr, fields))))
      }
      if (action === 'view') {
        const pr = prs.find(row => row.number === Number(rest[1]))
        if (!pr) return { ok: false, exit_code: 1, stdout: '', stderr: 'no pull requests found' }
        return json(await project(pr, fields))
      }
      if (action === 'create') {
        const pr: FakePr = { number: prs.length + 1, state: 'OPEN', isDraft: settings.draftCreated,
          headRefName: rest[rest.indexOf('--head') + 1]!, baseRefName: rest[rest.indexOf('--base') + 1]! }
        prs.push(pr)
        // Real `gh pr create` prints the owner/repo URL; publication parses it for provenance.
        return ok(`https://example.invalid/project/repo/pull/${pr.number}`)
      }
      if (action === 'merge') {
        const pr = prs.find(row => row.number === Number(rest[1]))
        if (!pr) return { ok: false, exit_code: 1, stdout: '', stderr: 'no pull requests found' }
        if (pr.isDraft) return { ok: false, exit_code: 1, stdout: '', stderr: 'Pull request is still a draft' }
        const head = await headOf(pr.headRefName)
        if (rest[rest.indexOf('--match-head-commit') + 1] !== head) {
          return { ok: false, exit_code: 1, stdout: '', stderr: 'head commit changed' }
        }
        // A REAL fast-forward of the real base branch in the real bare origin.
        const pushed = await spawnCapture(['git', '-C', input.repo, 'push', input.origin,
          `${head}:refs/heads/${pr.baseRefName}`], input.repo)
        if (!pushed.ok) return { ok: false, exit_code: 1, stdout: '', stderr: pushed.stderr }
        pr.state = 'MERGED'
        return ok('Merged')
      }
      if (action === 'ready') {
        const pr = prs.find(row => row.number === Number(rest[1]))
        if (!pr || pr.state !== 'OPEN') return { ok: false, exit_code: 1, stdout: '', stderr: 'no open pull request found' }
        pr.isDraft = false
        return ok()
      }
      throw new Error(`fake gh does not implement: ${argv.join(' ')}`)
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// THE FIXTURE
// ─────────────────────────────────────────────────────────────────────────────

const LEAK_GATE_STUB = '#!/usr/bin/env bash\necho "LEAK GATE: SILENT"\nexit 0\n'

/**
 * THE HOST'S OWN SUITE RUN, AND WHY THIS FIXTURE PINS IT.
 *
 * G063 needs a HOST-observed suite receipt, not the builder's claim. `readCheckpoint`
 * (`open/wiring/project-build.ts:461-467`) pulls the command out of the test strategy
 * with `fullSuiteCommand`, which takes the indented lines under the exact marker
 * `Full suite (stage 2), run exactly this` (`project-build.ts:162`), runs it in the run
 * worktree, and records the process exit code. With no such marker there is no command,
 * the report is `null`, and `assessReviewSuite` reports that no full-suite command
 * is derivable from the strategy (`gates/review-suite.ts:51`) for every card —
 * measured: that is exactly how this
 * harness failed when #1040 landed after it was written.
 *
 * PINNED, NOT AMBIENT, in two ways. The command is a script COMMITTED TO THIS
 * FIXTURE'S OWN REPO and named by a RELATIVE path, so it resolves only if the host
 * really runs it in the worktree; and its exit status is `suiteExit` and nothing
 * else, so a green receipt here is this fixture's decision rather than whatever
 * `bun test` would have done to a temporary directory.
 */
const suiteScript = (exit: number) => `#!/usr/bin/env bash\necho "HARNESS SUITE ran in $PWD"\nexit ${exit}\n`
const suiteStrategy = 'TEST EXECUTION: run the card regression.\n\n'
  + 'Full suite (stage 2), run exactly this:\n\n  bash scripts/ci/suite.sh\n'

/**
 * A LOCAL CODEX EXECUTABLE, NOT A FAKE RUNNER. Production composition still
 * constructs `createCodexHeadlessRunner`, probes the CLI contract and routes the
 * configured cross-provider seat through it. This executable replaces only the
 * final network boundary: it records the exact process request and writes the
 * structured final message a successful Codex turn would have written.
 */
const fakeCodex = (calls: string, identity: 'valid' | 'wrong-run' | 'usage-limit' | 'transport-error') => `#!/usr/bin/env bun
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
const argv = process.argv.slice(2)
appendFileSync(${JSON.stringify(`${calls}.invocations`)}, JSON.stringify(argv) + '\\n')
if (argv[0] === '--version' || (argv[0] === 'login' && argv[1] === 'status')) process.exit(0)
if (argv.includes('--help')) {
  console.log('--output-schema --json --output-last-message --ignore-rules')
  process.exit(0)
}
if (argv.includes('--strict-config')) {
  console.error('unknown configuration field neutron_codex_contract_probe_sentinel in -c/--config override')
  process.exit(1)
}
const prompt = readFileSync(0, 'utf8')
const requestLine = prompt.split('\\n').find(line => line.startsWith('Request (data): '))
if (!requestLine) process.exit(91)
const request = JSON.parse(requestLine.slice('Request (data): '.length))
const briefText = readFileSync(request.brief.path, 'utf8')
let brief
try { brief = JSON.parse(briefText) } catch { brief = { instruction: briefText } }
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ argv, cwd: process.cwd(), codexHome: process.env.CODEX_HOME, request, brief }) + '\\n')
if (${JSON.stringify(identity)} === 'usage-limit' || ${JSON.stringify(identity)} === 'transport-error') {
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'e2e-codex-thread' }))
  console.log(JSON.stringify({ type: 'turn.failed', error: { message: ${JSON.stringify(identity === 'usage-limit' ? 'You’ve hit your usage limit. Try again later.' : 'Connection closed by upstream.')} } }))
  process.exit(1)
}
const output = argv[argv.indexOf('-o') + 1]
const envelope = { schema: request.result.schema,
  run_id: ${identity === 'wrong-run' ? "'some-other-run'" : 'request.run_id'}, step_id: request.step_id,
  kind: 'completed', result: request.result.schema === 'project-review'
    ? { ...JSON.parse(readFileSync(request.brief.path + '.context.json', 'utf8')).snapshot, payload: { verdict: 'APPROVE', findings: [] } }
    : { verdict: 'APPROVE', findings: [] } }
writeFileSync(output, JSON.stringify({ envelope }))
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'e2e-codex-thread' }))
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 7, output_tokens: 3 } }))
`

/** Only the Claude process boundary is simulated; the host still validates,
 * persists and consumes the real headless runner's structured result. */
type ClaudeFixtureResult = 'valid' | 'wrong-schema' | 'needs-write' | 'needs-probe' | 'execution-denied'
const fakeClaude = (calls: string, identity: ClaudeFixtureResult) => `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from 'node:fs'
const argv = process.argv.slice(2)
if (argv.includes('--help')) {
  console.log('--safe-mode --restricted --permission-prompts --permission-mode --tools --strict-mcp-config --mcp-config --disable-slash-commands --session-id --resume --setting-sources --model --effort --output-format --json-schema --add-dir')
  process.exit(0)
}
if (argv.includes('auth')) { console.log(JSON.stringify({ loggedIn: process.env.CLAUDE_CODE_OAUTH_TOKEN === 'fixture-selected-claude' })); process.exit(0) }
const prompt = readFileSync(0, 'utf8')
const request = JSON.parse(prompt.split('\\n').find(line => line.startsWith('Request (data): ')).slice('Request (data): '.length))
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ argv, request, env: process.env, prompt }) + '\\n')
const verdict = { verdict: 'APPROVE', findings: [] }
let result = verdict
if (request.result.schema !== 'verdict') {
  const context = JSON.parse(readFileSync(request.brief.path + '.context.json', 'utf8'))
  result = { ...context.snapshot, payload: request.role === 'plan' ? {
    strategy: 'single', rationale: 'The complete plan fits in one implementation turn.',
    implementationPlan: '- [ ] T1 record the note', topTask: '- [ ] T1 record the note',
    executionSpec: 'Append one line to NOTES.md and commit it.', complexity: 'mechanical', remainingTasks: 0,
  } : verdict }
}
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, permission_denials: ${identity === 'execution-denied' ? "[{tool_name:'Bash',tool_input:{command:'bun test'}}]" : '[]'},
  session_id: argv[argv.indexOf(argv.includes('--resume') ? '--resume' : '--session-id') + 1],
  modelUsage: { [request.model_id.startsWith('claude-') ? request.model_id : 'claude-' + request.model_id + '-fixture']: {} }, usage: { input_tokens: 7, output_tokens: 3 },
  structured_output: { schema: ${identity === 'wrong-schema' ? "'unrequested-schema'" : 'request.result.schema'},
    run_id: request.run_id, step_id: request.step_id, ${identity === 'needs-write' || identity === 'needs-probe'
      ? `kind: 'blocked', on: ${JSON.stringify(identity === 'needs-write' ? 'Useful preparation requires file writes unavailable on this read-only substrate.' : 'This uncertainty requires a syntax probe unavailable on this read-only substrate.')}`
      : "kind: 'completed', result"} } }))
`

async function fixture(options: { taskSequence?: boolean; moreTasks?: boolean; suiteExit?: number; testStrategy?: string
  malformedNativeTrailer?: boolean
  namedSuiteFailure?: boolean | 'generic' | 'generic-until-fix'
  verboseSuiteDiagnostic?: boolean
  spec?: boolean
  /** `false`: the seed commit carries NO `IMPLEMENTATION_PLAN.md` (default `true`). */
  seedLedger?: boolean
  /** See `WorkerWorld.hostLedger` (default `false`). */
  hostLedger?: boolean
  bunWorkspace?: boolean
  bunWorkspaceDefaultConfig?: boolean
  bunPackageSuite?: boolean
  bunWorkspacePeer?: boolean
  bunWorkspaceSibling?: boolean
  manifest?: Record<string, unknown>
  dispatchTask?: string
  blockersByRound?: readonly number[]; replanRounds?: readonly number[]
  maxRounds?: number; mergeMode?: 'pr' | 'local'; blockRoles?: readonly string[]
  repeatFirstFinding?: boolean; commentRounds?: readonly number[]
  unavailableSeatRounds?: readonly number[]; codexReview?: 'valid' | 'wrong-run' | 'usage-limit' | 'transport-error'
  synthesisShape?: WorkerWorld['synthesisShape']; rateLimitedSynthesis?: boolean; nativeUsage?: boolean
  nativeContinuation?: 'available' | 'unavailable' | 'foreign-launch' | 'lost-ack' | 'adopted' | 'adopted-unavailable' | 'adopted-relay' | 'adopted-relay-missing-scope' | 'restart' | 'repeated' | 'held-ack'
  nativeCapacity?: string
  nativeQuotaWithoutRequestId?: boolean
  nativeQuotaError?: 'api_error'
  nativeQueuedOrdinary?: boolean
  nativeWriterQueue?: boolean
  beforeNativeQuota?: () => Promise<void>
  verdictRepair?: WorkerWorld['verdictRepair']
  /** Real session ownership with only the model boundary held at a barrier. */
  reviewChild?: (request: BoundedWorkRequest, seat: string) => Promise<void>
  nativeChild?: (request: BoundedWorkRequest) => Promise<void>
  reviewVeto?: 'standalone' | 'synthesis'
  efficiencyTrace?: EfficiencyTrace
} = {}) {
  const timingEnabled = process.env.OPEN_E2E_FIXTURE_TIMING === '1'
  const timingStart = performance.now()
  let timingMark = timingStart
  const phasesMs: Record<string, number> = {}
  const mark = (phase: string) => {
    const now = performance.now()
    phasesMs[phase] = +(now - timingMark).toFixed(3)
    timingMark = now
  }
  const timing: FixtureTiming = { sequence: ++fixtureSequence,
    variant: Object.fromEntries(Object.entries(options).map(([key, value]) => [key,
      value instanceof EfficiencyTrace ? '[EfficiencyTrace]' : typeof value === 'function' ? '[function]' : value])),
    phasesMs, cleanupMs: 0, prepareMs: 0, prepareCalls: 0 }
  const fixtureCleanup = (fn: () => void | Promise<void>) => {
    if (!timingEnabled) { cleanups.push(fn); return }
    cleanups.push(async () => {
      const started = performance.now()
      try { await fn() } finally { timing.cleanupMs += performance.now() - started }
    })
  }
  const dir = await mkdtemp(join(tmpdir(), 'project-build-e2e-'))
  fixtureCleanup(() => rm(dir, { recursive: true, force: true }))
  const origin = join(dir, 'origin.git')
  const repo = join(dir, 'code')
  const scratch = join(dir, 'scratch')
  await mkdir(scratch, { recursive: true })
  const codexCalls = join(dir, 'codex-calls.jsonl')
  let codexHome: string | undefined
  let codexBin: string | undefined
  if (options.codexReview) {
    codexHome = join(dir, 'codex-home')
    codexBin = join(dir, 'bin')
    await mkdir(codexHome, { recursive: true })
    await mkdir(codexBin, { recursive: true })
    await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: null,
      tokens: { access_token: 'fixture-access', refresh_token: 'fixture-refresh' },
      last_refresh: '2026-01-01T00:00:00.000Z' }), { mode: 0o600 })
    const executable = join(codexBin, 'codex')
    await writeFile(executable, fakeCodex(codexCalls, options.codexReview))
    await chmod(executable, 0o755)
  }
  mark('temporary_paths')

  const git = async (cwd: string, args: string[]) => {
    const result = await spawnCapture(['git', '-C', cwd, ...args], cwd)
    if (!result.ok) throw new Error(`setup: git ${args.join(' ')}: ${result.stderr}`)
    return result.stdout.trim()
  }
  const gitSeedKey = JSON.stringify({ suiteExit: options.suiteExit ?? 0,
    namedSuiteFailure: options.namedSuiteFailure ?? false, verboseSuiteDiagnostic: options.verboseSuiteDiagnostic ?? false,
    manifest: options.manifest, bunWorkspace: options.bunWorkspace ?? false,
    bunWorkspaceDefaultConfig: options.bunWorkspaceDefaultConfig ?? false,
    bunWorkspacePeer: options.bunWorkspacePeer ?? false, bunWorkspaceSibling: options.bunWorkspaceSibling ?? false,
    spec: options.spec ?? false, seedLedger: options.seedLedger ?? true, moreTasks: options.moreTasks ?? false })
  // Workspace fixtures prove real pack/install/lifecycle behavior on every
  // setup. Keep those assertions executing independently for each fixture.
  const existingSeed = options.bunWorkspace ? undefined : gitFixtureSeeds.get(gitSeedKey)
  if (existingSeed) {
    await cp(join(existingSeed, 'origin.git'), origin, { recursive: true })
    await cp(join(existingSeed, 'code'), repo, { recursive: true })
    // Worktrees resolve relative remote URLs against their own cwd. Keep this
    // fixture's absolute origin, never the template or a sibling fixture's URL.
    await git(repo, ['remote', 'set-url', 'origin', origin])
    mark('git_seed_copy')
  } else {
    await spawnCapture(['git', 'init', '--bare', '--initial-branch=main', origin], dir)
    await spawnCapture(['git', 'init', '--initial-branch=main', repo], dir)
    await git(repo, ['config', 'user.email', 'harness@example.invalid'])
    await git(repo, ['config', 'user.name', 'Harness'])
    await git(repo, ['config', 'commit.gpgsign', 'false'])
    mark('git_init')
    await mkdir(join(repo, 'scripts', 'ci'), { recursive: true })
    // The repo OPTS IN to the leak gate; `runLeakGatePreflight` probes for exactly
    // this path before it runs anything (`leak-preflight.ts:281`).
    await writeFile(join(repo, 'scripts', 'ci', 'leak-gate.sh'), LEAK_GATE_STUB, { mode: 0o755 })
    await writeFile(join(repo, 'scripts', 'ci', 'suite.sh'), suiteScript(options.suiteExit ?? 0), { mode: 0o755 })
    if (options.namedSuiteFailure) {
      await mkdir(join(repo, 'tests'), { recursive: true })
      if (options.namedSuiteFailure === 'generic' || options.namedSuiteFailure === 'generic-until-fix') {
        await writeFile(join(repo, 'tests', 'preexisting.test.sh'),
          (options.namedSuiteFailure === 'generic-until-fix' ? "grep -q ':fix:1' NOTES.md && exit 0\n" : '')
          + "echo 'tests/preexisting.test.sh: pre-existing red'\nexit 1\n")
        await writeFile(join(repo, 'scripts', 'ci', 'suite.sh'), 'bash ./tests/preexisting.test.sh\n')
      } else {
        await writeFile(join(repo, 'tests', 'preexisting.test.ts'), "import { expect, test } from 'bun:test'\n"
          + (options.verboseSuiteDiagnostic ? "console.log('[trident] event=mutation_proof_exempt ' + 'x'.repeat(22000))\n" : '')
          + "test('pre-existing red', () => expect(false).toBe(true))\n")
        await writeFile(join(repo, 'scripts', 'ci', 'suite.sh'), 'bun test ./tests/preexisting.test.ts\n')
      }
    }
    if (options.manifest) await writeFile(join(repo, 'package.json'), JSON.stringify(options.manifest))
    if (options.bunWorkspace) {
      // A real tarball dependency keeps this fixture offline while exercising Bun's
      // isolated store and package-local resolution, just like the production suite.
      await mkdir(join(repo, 'app'), { recursive: true })
      await mkdir(join(repo, 'vendor', 'package'), { recursive: true })
      await writeFile(join(repo, '.gitignore'), 'node_modules/\n' + (options.bunPackageSuite ? '.env\n' : ''))
      await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'fixture', private: true, workspaces: options.bunWorkspaceSibling ? ['app', 'cores/sdk'] : ['app'],
        ...(options.bunPackageSuite ? { dependencies: { 'fixture-dependency': 'file:vendor/dependency.tgz' } } : {}),
        scripts: { postinstall: 'touch lifecycle-ran', ...(options.bunPackageSuite ? { test: 'bash scripts/run-tests.sh' } : {}) } }))
      if (!options.bunWorkspaceDefaultConfig) await writeFile(join(repo, 'bunfig.toml'), '[install]\nlinker = "isolated"\n')
      await writeFile(join(repo, 'vendor', 'package', 'package.json'), JSON.stringify({ name: 'fixture-dependency', version: '1.0.0', main: 'index.js',
        ...(options.bunPackageSuite ? { bin: { 'suite-local-helper': 'helper.sh' } } : {}) }))
      if (options.bunPackageSuite) await writeFile(join(repo, 'vendor/package/helper.sh'), '#!/bin/sh\nprintf "package-local helper\\n"\n', { mode: 0o755 })
      await writeFile(join(repo, 'vendor', 'package', 'index.js'), 'exports.message = "dependency consumed"\n')
      const packed = await spawnCapture(['tar', '-czf', 'dependency.tgz', 'package'], join(repo, 'vendor'))
      expect(packed.ok).toBe(true)
      if (options.bunWorkspacePeer) {
        await mkdir(join(repo, 'vendor', 'peer'), { recursive: true })
        await writeFile(join(repo, 'vendor', 'peer', 'package.json'), JSON.stringify({ name: 'fixture-peer', version: '1.0.0', main: 'index.js' }))
        await writeFile(join(repo, 'vendor', 'peer', 'index.js'), 'exports.message = "local peer"\n')
        expect((await spawnCapture(['tar', '-czf', 'peer.tgz', 'peer'], join(repo, 'vendor'))).ok).toBe(true)
      }
      if (options.bunWorkspaceSibling) {
        await mkdir(join(repo, 'cores/sdk'), { recursive: true })
        await writeFile(join(repo, 'cores/sdk', 'package.json'), JSON.stringify({ name: '@fixture/sdk', private: true, main: './index.ts', type: 'module' }))
        await writeFile(join(repo, 'cores/sdk', 'index.ts'), 'export const message = "local workspace"\n')
      }
      await writeFile(join(repo, 'app', 'package.json'), JSON.stringify({ name: 'fixture-app', dependencies: { 'fixture-dependency': 'file:../vendor/dependency.tgz',
        ...(options.bunWorkspaceSibling ? { '@fixture/sdk': 'workspace:*' } : {}) },
        ...(options.bunWorkspacePeer ? { peerDependencies: { 'fixture-peer': 'file:../vendor/peer.tgz' } } : {}) }))
      await writeFile(join(repo, 'app', 'check.ts'), 'import { message } from "fixture-dependency"; if (message !== "dependency consumed") throw Error("wrong dependency"); console.log(message)\n'
        + (options.bunWorkspaceSibling ? 'import { message as sibling } from "@fixture/sdk"; if (sibling !== "local workspace") throw Error("wrong workspace");\n' : '')
        + (options.bunWorkspacePeer ? 'import { message as peer } from "fixture-peer"; if (peer !== "local peer") throw Error("wrong peer");\n' : ''))
      await writeFile(join(repo, 'scripts', 'ci', 'verify-workspace-deps.ts'), await readFile(new URL('../../scripts/ci/verify-workspace-deps.ts', import.meta.url), 'utf8'))
      await writeFile(join(repo, 'scripts', 'ci', 'suite.sh'), '#!/usr/bin/env bash\nset -e\nbun scripts/ci/verify-workspace-deps.ts\nbun app/check.ts\n')
      const installed = await spawnCapture(['bun', 'install'], repo, { BUN_INSTALL_CACHE_DIR: join(dir, 'bun-cache') })
      expect(installed.ok, installed.stderr).toBe(true)
      // Positive control: this lifecycle script really runs without --ignore-scripts.
      expect(await readFile(join(repo, 'lifecycle-ran'), 'utf8')).toBe('')
      await rm(join(repo, 'lifecycle-ran'))
      await rm(join(repo, 'node_modules'), { recursive: true, force: true })
      await rm(join(repo, 'app', 'node_modules'), { recursive: true, force: true })
      if (options.bunPackageSuite) {
        // The whole measured runner closure, exactly as portable identity reads it.
        for (const path of PORTABLE_RUNNER_FILES) {
          await mkdir(dirname(join(repo, path)), { recursive: true })
          await copyFile(new URL(`../../${path}`, import.meta.url), join(repo, path))
        }
        // Production nests retry worktrees below the original installed repo.
        // Keep a populated ancestor bin without letting it supply launcher tools.
        await mkdir(join(repo, 'node_modules/.bin'), { recursive: true })
        await writeFile(join(repo, 'node_modules/.bin/ancestor-only-tool'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      }
    }
    await writeFile(join(repo, 'NOTES.md'), 'seed\n')
    if (options.spec) await writeFile(join(repo, 'SPEC.md'), '# Project specification\n\nRecord and verify notes.\n')
    if (options.seedLedger ?? true) {
      await writeFile(join(repo, 'IMPLEMENTATION_PLAN.md'),
        `- [ ] T1 record the note\n${options.moreTasks ? '- [ ] T2 record another note\n' : ''}`)
    }
    mark('seed_files')
    await git(repo, ['add', '-A'])
    await git(repo, ['commit', '-m', 'chore: seed'])
    await git(repo, ['remote', 'add', 'origin', origin])
    await git(repo, ['push', '-u', 'origin', 'main'])
    mark('git_seed')
    if (!options.bunWorkspace) {
      const seed = await mkdtemp(join(tmpdir(), 'project-build-git-seed-'))
      try {
        await cp(origin, join(seed, 'origin.git'), { recursive: true })
        await cp(repo, join(seed, 'code'), { recursive: true })
        gitFixtureSeeds.set(gitSeedKey, seed)
      } catch (error) {
        await rm(seed, { recursive: true, force: true })
        throw error
      }
      mark('git_seed_template')
    }
  }
  const baseSha = await git(repo, ['rev-parse', '--verify', 'refs/heads/main^{commit}'])
  mark('git_seed_head')

  await writeFile(join(dir, 'project-repos.json'), JSON.stringify({
    repos: [{ name: 'project', path: 'code', remote: null, ciWorkflow: 'ci.yml' }], default: 'project' }))

  seedMigratedDb(join(dir, 'project.db'))
  const db = ProjectDb.open(join(dir, 'project.db'))
  fixtureCleanup(() => db.close())
  const store = new TridentRunStore(db)
  const row = await store.create({ slug: options.dispatchTask ? slugifyTask(options.dispatchTask) : 'card', project_slug: 'project', repo_path: repo,
    task: options.dispatchTask ?? `Record a note in NOTES.md.${options.moreTasks ? '\nMORE TASKS' : ''}`,
    // The review round ceiling is read off THIS row (`build-host.ts:140-144`), so a
    // ceiling case pins its own rather than leaning on the schema default of 8/10.
    ...(options.maxRounds === undefined ? {} : { max_rounds: options.maxRounds }) })
  await store.update(row.id, { merge_mode: options.mergeMode ?? 'pr', base_sha: baseSha })
  mark('database')

  const github = fakeGithub({ origin, repo })
  const commands: string[][] = []
  const world: WorkerWorld = { run: spawnCapture, repo, scratch, dispatches: [],
    strategy: options.taskSequence ? 'task_sequence' : 'single', builderObservations: [], readSelectedRun: id => store.get(id),
    ...(options.reviewVeto ? { reviewVeto: options.reviewVeto } : {}),
    selectedTasks: [], plannerChoices: [], committedPlans: [], hostLedger: options.hostLedger ?? false,
    synthesisShape: options.synthesisShape ?? 'legacy', synthesisSchemaSeen: [],
    ...(options.verdictRepair ? { verdictRepair: options.verdictRepair } : {}), repairPaths: [],
    blockersByRound: options.blockersByRound ?? [], replanRounds: options.replanRounds ?? [],
    blockRoles: new Set(options.blockRoles ?? []), repeatFirstFinding: options.repeatFirstFinding ?? false,
    commentRounds: new Set(options.commentRounds ?? []),
    unavailableSeatRounds: new Set(options.unavailableSeatRounds ?? []) }
  const runHost = Object.assign(async (argv: string[], cwd?: string, env?: Record<string, string>, timeout?: number) => {
    commands.push([...argv])
    if (argv[0] === 'gh') return github.handle(argv)
    return commandScope.run(commandScope.getStore() ?? 'host_git', () => spawnCapture(argv, cwd, env, timeout))
  }, { writesDiffOutput: true as const })
  world.run = runHost

  // The project REPL session. `spawnProjectSession` is the composition's own
  // seam; the entries it writes are the ones `prepareProjectBuild` reads back
  // (`open/wiring/project-build.ts:214-251`).
  const key = `e2e-${row.id}`
  fixtureCleanup(() => { pool.delete(key); supervisedBySessionKey.delete(key) })
  const worker = literalWorker(world)
  const projectsDir = join(dir, 'claude-projects')
  const nativeInputs: string[] = []
  let ordinaryAcquired = false
  let ordinaryTurn: Promise<void> | undefined
  let emitQuota: (() => Promise<void>) | undefined
  let quotaEmission: Promise<void> | undefined
  let quotaDispatch = ''
  let releaseNativeContinuation: (() => Promise<void>) | undefined
  const session = { sessionId: 'e2e-session', childGeneration: 'e2e-generation', plannerRole: PLANNER_ROLE, authFingerprint: options.nativeContinuation ? '' : 'fixture-spawned-credential',
    toolSurface: PROJECT_REPL_TOOL_DEFS.map(tool => tool.name).filter(name => !['unavailable', 'adopted-unavailable'].includes(options.nativeContinuation ?? '') || name !== 'SendMessage').join(','), cwd: dir, hasChildExited: () => false,
    child: { pid: process.pid, submitLine: async (line: string) => {
      nativeInputs.push(line)
      if (line.startsWith('Invoke SendMessage exactly once')) {
        if (options.nativeQueuedOrdinary) expect(ordinaryAcquired).toBe(false)
        const args = JSON.parse(line.slice(line.indexOf('{')))
        expect(args.to).toBe('quota')
        const transcript = join(projectsDir, dir.replace(/\//g, '-'), 'e2e-session.jsonl')
        const toolUseId = `continuation-tool-${nativeInputs.filter(line => line.startsWith('Invoke SendMessage')).length}`
        await appendFile(transcript, JSON.stringify({ sessionId: 'e2e-session', type: 'assistant', message: { role: 'assistant',
          content: [{ type: 'tool_use', id: toolUseId, name: 'SendMessage', input: args }] } }) + '\n')
        if (options.nativeContinuation === 'lost-ack') throw new Error('Lost continuation acknowledgement')
        const result = { success: true, resumedAgentId: 'quota' }
        const complete = () => appendFile(transcript, JSON.stringify({ sessionId: 'e2e-session', type: 'user', toolUseResult: result,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId,
            content: [{ type: 'text', text: JSON.stringify(result) }] }] } }) + '\n')
        if (options.nativeContinuation === 'held-ack') releaseNativeContinuation = complete
        else await complete()
        // The native child request is quarantined until the broker receives the
        // exact verified promotion. A terminal acknowledgement writes no result.
        return
      }
      const spec = JSON.parse(line.slice(line.indexOf('{')))
      const args = JSON.parse(String(spec.prompt).slice(String(spec.prompt).indexOf('{')))
      const requestLine = String(args.prompt).split('\n').find(row => row.startsWith('Request (data): '))!
      const request: BoundedWorkRequest = JSON.parse(requestLine.slice('Request (data): '.length))
      if (options.malformedNativeTrailer) {
        await writeFile(request.result.path, '{}')
        return
      }
      if (options.nativeUsage) {
        const directory = join(projectsDir, dir.replace(/\//g, '-'), 'e2e-session', 'subagents')
        await mkdir(directory, { recursive: true })
        const agentId = createHash('sha256').update(request.step_id).digest('hex').slice(0, 12)
        await writeFile(join(directory, `agent-${agentId}.meta.json`), JSON.stringify({ description: args.description }))
        const identity = { agentId, sessionId: 'e2e-session', isSidechain: true }
        await writeFile(join(directory, `agent-${agentId}.jsonl`), [
          { ...identity, type: 'user', message: { role: 'user', content: args.prompt } },
          { ...identity, type: 'assistant', message: { id: 'provider-message', role: 'assistant', model: request.model_id,
            content: [], usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 } } },
        ].map(row => JSON.stringify(row)).join('\n') + '\n')
      }
      if (!options.rateLimitedSynthesis || request.role !== 'synthesis') return options.efficiencyTrace && request.role !== 'review'
        ? options.efficiencyTrace.during(request.role, () => worker(line)) : worker(line)
      // The provider owns this transcript envelope. No result file is written.
      const directory = join(projectsDir, dir.replace(/\//g, '-'), 'e2e-session', 'subagents')
      await mkdir(directory, { recursive: true })
      await writeFile(join(projectsDir, dir.replace(/\//g, '-'), 'e2e-session.jsonl'), '')
      quotaDispatch = line
      // Queue ordinary chat while initial synthesis still owns parent input.
      // It must not prevent the eventual same-child continuation from running.
      if (options.nativeQueuedOrdinary) ordinaryTurn = registeredSession.acquireTurn().then(release => { ordinaryAcquired = true; release() })
      await writeFile(join(directory, 'agent-quota.meta.json'), JSON.stringify({ description: args.description, toolUseId: 'tool-quota' }))
      const identity = { agentId: 'quota', sessionId: 'e2e-session', isSidechain: true }
      const childTranscript = join(directory, 'agent-quota.jsonl')
      await writeFile(childTranscript, JSON.stringify({ ...identity, type: 'user', message: { role: 'user', content: args.prompt } }) + '\n')
      const rejectQuota = () => appendFile(childTranscript, JSON.stringify({ ...identity, type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [], stop_reason: 'stop_sequence' },
        isApiErrorMessage: true, error: options.nativeQuotaError ?? 'rate_limit', apiErrorStatus: 429,
        ...(options.nativeQuotaWithoutRequestId ? { apiErrorIsTransient: true } : { requestId: 'quota-request' }) }) + '\n')
      await options.beforeNativeQuota?.()
      if (options.nativeQueuedOrdinary) emitQuota = rejectQuota
      else await rejectQuota()
      if (options.nativeContinuation === 'restart') {
        // This control isolates a surviving quota child after its independent
        // review siblings settle. A fresh observer must refuse an unknown live
        // sibling census; scheduling a fake restart mid-sibling is a different case.
        const settledBy = Date.now() + 2000
        const siblings = () => admission.listLeases('liveChild').filter(lease => lease.workRef !== JSON.stringify([request.run_id, request.step_id]))
        while (siblings().length && Date.now() < settledBy) await new Promise(resolve => setTimeout(resolve, 5))
        expect(siblings()).toHaveLength(0)
        // New gateway session object has no launch/auth WeakMap entries. The
        // original receipt still binds the exact live process and native child.
        registeredSession = { ...session, childGeneration: 'gateway-recovered-generation' }
        pool.set(key, Promise.resolve(registeredSession as unknown as ReplSession))
        if (options.nativeCapacity === 'restart-revoked') capacity!.setMode('unknown')
      }
      world.dispatches.push({ role: request.role, step_id: request.step_id, schema: request.result.schema, wrote: [] })
    } }, acquireTurn: async () => () => {}, acquireContinuationTurn: async () => () => {} }

  let registeredSession: typeof session | ReplSession = session
  if (options.nativeQueuedOrdinary || options.nativeWriterQueue) {
    const live = new ReplSession(key, 'e2e-generation', 'e2e-session', 'e2e-channel', dir)
    live.authFingerprint = session.authFingerprint
    live.toolSurface = session.toolSurface
    live.plannerRole = PLANNER_ROLE
    const acquire = live.acquireTurn.bind(live)
    live.acquireTurn = (background, workspace) => acquire(background ? yieldSlot => background(() => {
      yieldSlot()
      if (emitQuota) { quotaEmission = emitQuota(); emitQuota = undefined }
    }) : undefined, workspace)
    live.attachChild({ ...session.child, write() {}, kill() {}, hasExited: () => false, exited: new Promise(() => {}) })
    registeredSession = live
    fixtureCleanup(async () => {
      await quotaEmission; await ordinaryTurn
      if (options.nativeQueuedOrdinary) { expect(ordinaryAcquired).toBe(true); expect(live.turnSlotHeld).toBe(0) }
    })
  }
  if (options.reviewChild || options.nativeChild) {
    const live = new ReplSession(key, 'e2e-generation', 'e2e-session', 'e2e-channel', dir)
    live.authFingerprint = session.authFingerprint
    live.toolSurface = session.toolSurface
    live.plannerRole = PLANNER_ROLE
    const children: Promise<void>[] = []
    const errors: unknown[] = []
    live.attachChild({ pid: 123, write() {}, kill() {}, hasExited: () => false,
      exited: new Promise(() => {}), submitLine: async line => {
        const spec = JSON.parse(line.slice(line.indexOf('{')))
        const args = JSON.parse(String(spec.prompt).slice(String(spec.prompt).indexOf('{')))
        const requestLine = String(args.prompt).split('\n').find(row => row.startsWith('Request (data): '))!
        const request: BoundedWorkRequest = JSON.parse(requestLine.slice('Request (data): '.length))
        if (request.role !== 'review' && !options.nativeChild) return session.child.submitLine(line)
        const seat = request.result.schema === 'verdict' ? JSON.parse(await readFile(request.brief.path, 'utf8')).seat : 'standalone'
        const directory = join(projectsDir, dir.replace(/\//g, '-'), 'e2e-session', 'subagents')
        await mkdir(directory, { recursive: true })
        const agentId = createHash('sha256').update(request.step_id).digest('hex')
        await writeFile(join(directory, `agent-${agentId}.meta.json`), JSON.stringify({ description: args.description }))
        await writeFile(join(directory, `agent-${agentId}.jsonl`), JSON.stringify({ agentId, sessionId: 'e2e-session',
          isSidechain: true, type: 'user', message: { role: 'user', content: args.prompt } }) + '\n')
        // Acceptance returns immediately; the independently owned child remains
        // live until its barrier opens. Production owns submission serialization.
        children.push((options.nativeChild ? options.nativeChild(request) : options.reviewChild!(request, seat)).then(async () => {
          if (options.nativeChild) await writeFile(request.result.path, JSON.stringify({ schema: request.result.schema,
            run_id: request.run_id, step_id: request.step_id, kind: 'blocked', on: 'Fixture native task finished.' }))
          else await worker(line)
        }).catch(error => { errors.push(error) }))
      } })
    registeredSession = live
    fixtureCleanup(async () => { await Promise.all(children); expect(errors).toEqual([]); expect(live.turnSlotHeld).toBe(0) })
  }

  const capacity = options.nativeContinuation ? await capacityFixture(options.nativeCapacity,
    options.nativeCapacity === 'alias' ? 'claude-fable-5-1' : 'claude-opus-4-6') : undefined
  const alias = options.nativeCapacity?.startsWith('alias') === true
  if (capacity) {
    fixtureCleanup(() => capacity.close())
    const previous = getBestModel()
    setBestModelOverride(alias ? 'fable' : 'claude-opus-4-6')
    fixtureCleanup(() => setBestModelOverride(previous))
  }
  const relay = await capacity?.register(registeredSession.sessionId)
  capacity?.onPromotion(async (toolUseId, intentId) => {
    if (options.nativeContinuation === 'repeated' && toolUseId === 'continuation-tool-1') {
      capacity.advanceEpisode(toolUseId, intentId)
      capacity.setMode('all-full')
      return
    }
    await worker(quotaDispatch)
  })
  if (options.nativeCapacity === 'native-success') capacity!.setNativeStatus('available')
  if (options.nativeCapacity === 'native-unknown') capacity!.setNativeStatus('unknown')
  if (options.nativeContinuation?.startsWith('adopted')) {
    const registeredAdoption = options.nativeContinuation.startsWith('adopted-relay')
    const argv = ['claude', '--session-id', registeredSession.sessionId, '--tools', registeredSession.toolSurface,
      '--dangerously-load-development-channels', 'server:e2e-channel']
    const observed = await prepareAdoptedNativeParentLaunch({ pid: process.pid, sessionId: registeredSession.sessionId,
      childGeneration: registeredSession.childGeneration, projectId: 'e2e-project', channelName: 'e2e-channel', cwd: dir,
      claudeBasename: 'claude', argv, inspect: async () => ({ kind: 'live', pid: process.pid, argv }) }, {
      readIdentity: () => readProcessIdentity(process.pid), readArgv: () => argv,
      observeExecutable: async () => ({ executable: { realPath: '/opt/claude', ...CLAUDE_CONTINUATION_PROFILE }, isCurrent: () => true }),
      ...(registeredAdoption ? {
        loadRelayPin: () => capacity!.pin,
        // Original spawn environment is the observation seam; the producer
        // must obtain a fresh signed registration over the fixture's Unix host.
        readEnvironment: () => `ANTHROPIC_UNIX_SOCKET=${capacity!.pin.socketPath}\0ANTHROPIC_BASE_URL=${nativeCapacityClient.NATIVE_RELAY_BASE_URL}\0`
          + (options.nativeContinuation === 'adopted-relay-missing-scope' ? '' : `ANTHROPIC_CUSTOM_HEADERS=x-neutron-native-scope: ${relay!.scopeToken}\0`),
      } : { loadRelayPin: () => undefined }),
    })
    expect(observed !== undefined).toBe(options.nativeContinuation === 'adopted' || options.nativeContinuation === 'adopted-relay')
    observed?.record(registeredSession)
  } else if (options.nativeContinuation) recordNativeParentLaunchEvidence(registeredSession, {
    version: 1, sessionId: options.nativeContinuation === 'foreign-launch' ? 'another-session' : registeredSession.sessionId,
    childGeneration: registeredSession.childGeneration, projectId: 'e2e-project',
    ...(relay && options.nativeCapacity !== 'missing-scope' ? { relay } : {}),
    executable: { realPath: '/opt/claude', ...CLAUDE_CONTINUATION_PROFILE },
    argv: ['/opt/claude', '--session-id', registeredSession.sessionId, '--tools', registeredSession.toolSurface,
      ...(alias ? ['--model', 'fable'] : [])], tools: registeredSession.toolSurface.split(','),
  })
  if (options.nativeCapacity === 'foreign-process') Object.defineProperty(registeredSession.child, 'pid', { value: process.pid + 1 })
  const register = (registration: { key?: string; projectId?: string; instanceId?: string
    state?: 'ready' | 'pending' | 'missing' | 'empty' | 'exited' } = {}) => {
    const sessionKey = registration.key ?? key
    fixtureCleanup(() => { pool.delete(sessionKey); supervisedBySessionKey.delete(sessionKey) })
    supervisedBySessionKey.set(sessionKey, {
      substrate_instance_id: registration.instanceId ?? 'cc-agent-e2e',
      project_id: registration.projectId ?? 'e2e-project',
      skip_permissions: true, extra_dirs: [dir],
      env: { CLAUDE_CODE_OAUTH_TOKEN: capacity ? 'ssh-placeholder' : 'fixture-native-credential', ANTHROPIC_AUTH_TOKEN: undefined, ANTHROPIC_API_KEY: undefined },
      ...(capacity ? { claudeConfigDir: capacity.configDir } : {}),
      projectsDir,
    } as never)
    if (registration.state === 'missing') { pool.delete(sessionKey); return }
    pool.set(sessionKey, registration.state === 'pending' ? new Promise(() => {})
      : Promise.resolve((registration.state === 'empty' ? undefined
        : registration.state === 'exited' ? { ...session, hasChildExited: () => true } : registeredSession) as never))
  }

  const admission = new ProjectAdmission({ db, ownerHandle: 'e2e-owner', bootId: 'e2e-fixture' })
  if (options.nativeContinuation) await db.run("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('e2e-project', 'Continuation fixture', 'now', 'now')", [])
  const context: ProjectBuildContext = {
    store, attempts: new TridentAttemptLedger(db), runHost,
    runSuite: Object.assign((...args: Parameters<typeof runHost>) => commandScope.run('suite_install', () => runHost(...args)), { writesDiffOutput: true as const }),
    runInstall: Object.assign((argv: string[], cwd?: string, env?: Record<string, string>, timeout?: number) =>
      commandScope.run('suite_install', () => spawnCapture(argv, cwd, { ...env, BUN_INSTALL_CACHE_DIR: join(dir, 'bun-cache') }, timeout)),
    { writesDiffOutput: true as const }),
    stateRoot: join(dir, 'state'), projectDir: dir, projectId: 'e2e-project',
    provider: 'anthropic', providerSource: 'application',
    env: codexBin ? { PATH: `${codexBin}:${process.env.PATH ?? ''}` } : {},
    spawnProjectSession: async () => {
      register()
      await Promise.resolve()
    },
    // #1237 — the REAL native-child admission over the fixture's own database.
    nativeChildAdmission: admission.forNativeChild(options.nativeContinuation ? 'e2e-project' : null),
    ...(capacity ? { acquireClaudeCapacity: capacity.acquire, controlClaudeContinuation: capacity.control } : {}),
  }

  const input: InnerLoopInput = {
    run: store.get(row.id)!, base_branch: 'main', db_path: join(dir, 'project.db'), max_rounds: 3,
    ...(codexHome ? { codex_home: codexHome } : {}),
    // A nonempty strategy is what makes `assessReviewSuite` actually read the
    // build's recorded claim; an empty one returns `known()` vacuously
    // (`gates/review-suite.ts:39`). The stage-2 block is what gives the host a
    // command to run for its own receipt — see `suiteStrategy`.
    test_strategy: options.testStrategy ?? suiteStrategy,
    // Only the adversarial core seat stays on by default. A Codex case supplies a
    // local subscription-shaped home and CLI boundary; Kimi remains out of scope.
    phase_models: { ...(capacity ? { synthesis: { model: 'opus' } } : {}), review_rubric: { model: 'none' },
      review_codex: { model: options.codexReview ? 'sol' : 'none' }, review_kimi: { model: 'none' } },
  }

  const prepare = async () => {
    const started = performance.now()
    try {
      const options = await prepareProjectBuild(input, context, new AbortController().signal)
      // The leak SCANNER is stubbed; the preflight module around it is not.
      options.policy.leak.gate_script = join(repo, 'scripts', 'ci', 'leak-gate.sh')
      return options
    } finally {
      timing.prepareCalls++
      timing.prepareMs += performance.now() - started
    }
  }
  // This is fixture wiring; runner construction and session acquisition happen
  // later in prepare/run and are included in the case body wall time.
  mark('transport_fixture_wiring')
  fixtureTimings.push(timing)

  return { dir, repo, origin, baseSha, db, store, row, input, context, prepare, github, commands, world,
    register, key, codexCalls, admission, session: registeredSession, nativeInputs, capacity,
    releaseNativeContinuation: () => releaseNativeContinuation?.(),
    finishNativeQuota: () => worker(quotaDispatch) }
}

test('native Unix Messages transport consumes a complete project build without network fallback', async () => {
  const f = await fixture()
  const { prepareNativeRequestRelay } = await import('@neutronai/runtime/adapters/claude-code/persistent/native-request-relay.ts')
  const capacity = await capacityFixture(); cleanups.push(() => capacity.close())
  const launch = prepareNativeRequestRelay({ ANTHROPIC_API_KEY: 'synthetic-not-forwarded' },
    { ...capacity.pin, socketPath: join(f.dir, 'native-http.sock') })!
  const scope = launch.env.ANTHROPIC_CUSTOM_HEADERS!.split(': ')[1]!
  let messages = 0
  const relay = Bun.serve({ unix: launch.env.ANTHROPIC_UNIX_SOCKET!, async fetch(request) {
    expect(request.method).toBe('POST')
    expect(new URL(request.url).pathname).toBe('/v1/messages')
    expect(request.headers.get('x-neutron-native-scope')).toBe(scope)
    messages++
    return Response.json({ fixture: 'native-model-boundary' })
  } })
  cleanups.push(async () => { await relay.stop(true) })
  const url = `${launch.env.ANTHROPIC_BASE_URL}/v1/messages?beta=true`
  const send = (unix?: string) => fetch(url, { method: 'POST', body: '{}',
    headers: { 'x-neutron-native-scope': scope }, ...(unix === undefined ? {} : { unix }),
    signal: AbortSignal.timeout(1000) })
  // Only the model boundary is synthetic. The full real dispatch-to-merge
  // harness below cannot progress until the launched transport delivers bytes.
  const submit = f.session.child.submitLine!
  f.session.child.submitLine = async (line: string) => {
    expect((await send(launch.env.ANTHROPIC_UNIX_SOCKET)).status).toBe(200)
    await submit(line)
  }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(messages).toBeGreaterThan(0)
  const before = messages
  await expect(send(`${launch.env.ANTHROPIC_UNIX_SOCKET}.missing`)).rejects.toThrow()
  await expect(send()).rejects.toThrow()
  expect(messages).toBe(before)
}, 30_000)

test('host-terminated capped Chat resumes through current launch and signed cap rearm before consuming a full build', async () => {
  const f = await fixture()
  const { generateKeyPairSync, sign } = await import('node:crypto')
  const { ProjectWorkspaceManager } = await import('@neutronai/runtime/adapters/claude-code/persistent/project-workspaces.ts')
  const { FakeHerdrWorkspaceServer } = await import('@neutronai/runtime/adapters/claude-code/persistent/__tests__/herdr-workspace-fake-server.ts')
  const { lifecycleReplHost } = await import('@neutronai/runtime/adapters/claude-code/persistent/__tests__/lifecycle-repl-host.ts')
  const { reconcileHostTerminatedChat } = await import('@neutronai/runtime/adapters/claude-code/persistent/host-terminated-chat.ts')
  const { reconcileTerminatedProjectChat } = await import('../wiring/reconcile-host-terminated-chat.ts')
  const { getRecord, saveRegistry } = await import('@neutronai/runtime/adapters/claude-code/persistent/repl-registry.ts')
  const { sessionJsonlPath } = await import('@neutronai/runtime/adapters/claude-code/persistent/session-size-watchdog.ts')
  const { createPersistentReplSubstrate, poolKeyFor, setReplToolBridge, clearReplToolBridgeIf, shutdownAllPersistentRepls } =
    await import('@neutronai/runtime/adapters/claude-code/persistent/persistent-repl-substrate.ts')
  const { rearmReplCap } = await import('@neutronai/runtime/adapters/claude-code/persistent/operator-cap-rearm.ts')
  const { verifyCapRearmAuthorization } = await import('../operator-cap-rearm-authorization.ts')
  const server = new FakeHerdrWorkspaceServer()
  const manager = new ProjectWorkspaceManager(join(f.dir, 'workspaces.json'))
  const placement = { instanceId: 'e2e-instance', projectId: 'e2e-project', projectLabel: 'Recovery', role: 'chat' as const }
  const root = { type: 'pane' as const, cwd: f.dir, command: ['/bin/bash'], env: {} }
  const old = await manager.applyLayout(server, root, placement)
  const fake = lifecycleReplHost()
  const argvs: string[][] = []
  const runtime = { substrate_instance_id: 'cc-agent-recovery', user_id: 'e2e-owner', project_id: 'e2e-project',
    conversationProjectId: 'e2e-project', cwd: f.dir, replRegistryPath: join(f.dir, 'registry.json'), projectsDir: join(f.dir, 'claude-projects'),
    claude_bin: join(f.dir, 'claude'), env: { CLAUDE_CODE_OAUTH_TOKEN: 'current-fixture' }, enableToolBridge: true,
    skipTrustSeed: true, skip_permissions: true, extra_dirs: [f.dir], idleQuietMs: 0,
    admissionGeneration: async () => f.admission.inspect('e2e-project')?.generation,
    captureConfig: { maxAttempts: 1, attemptDelayMs: 1 },
    assertConfig: { readyBudgetMs: 5000, readyIntervalMs: 25, healthBudgetMs: 5000, healthIntervalMs: 25 },
    ptyHost: { async spawn(argv: string[], opts: import('@neutronai/runtime/adapters/claude-code/persistent/pty-host.ts').PtySpawnOpts) {
      argvs.push(argv)
      await manager.applyLayout(server, { ...root, command: argv }, placement)
      return fake.host.spawn(argv, opts)
    } },
  }
  const key = poolKeyFor(runtime)
  const captured = { sessionKey: key, sessionId: 'e2e-session', child_generation: 'terminated-generation', pid: 987654,
    adoption_claim_pid: 987653, cwd: f.dir, channelName: 'neutron-11112222333344445555666677778888',
    conversationProjectId: 'e2e-project', has_session: true, model: 'claude-opus-4-7', capped_at: 100, admission_generation: 0,
    pane_handle: old.layout.root.pane_id, reuse: { auth_fingerprint: '', tool_surface: 'Read,Agent', tool_bridge: true, planner_profile: 'old-profile' } }
  saveRegistry(runtime.replRegistryPath, { [key]: captured })
  const transcript = sessionJsonlPath(captured.sessionId, f.dir, runtime.projectsDir)
  await mkdir(dirname(transcript), { recursive: true }); await writeFile(transcript, '{"historical":true}\n')
  await writeFile(runtime.claude_bin, '#!/bin/sh\nprintf "2.1.285 (Claude Code)\\n"\n', { mode: 0o700 })
  const pair = generateKeyPairSync('ed25519')
  const signed = <T,>(body: T) => ({ body, signature: sign(null, Buffer.from(JSON.stringify(body)), pair.privateKey).toString('base64') })
  const hash = (raw: string) => createHash('sha256').update(raw).digest('hex')
  const registry = await readFile(runtime.replRegistryPath, 'utf8')
  const bundle = JSON.stringify({ policy: 'retained-quota-local-repl-v1', identity: { hostId: 'host', instanceId: 'instance', bootId: 'old-boot',
    sessionId: captured.sessionId, childGeneration: captured.child_generation, nativePid: captured.pid, gatewayPid: captured.adoption_claim_pid },
    registry: { path: '/not-opened', sha256: hash(registry) } })
  const store = f.admission.maintenance, scope = f.admission.scopeFor('e2e-project')
  await store.register(scope)
  const admitted = await store.admit(scope, 'liveChild', 'fixture', '["old-run","old-step"]')
  if (admitted.status !== 'admitted') throw new Error('fixture admission failed')
  const lease = { ...admitted.lease, reason: 'liveChild' as const, producer: 'fixture', workRef: '["old-run","old-step"]' }
  const preparation = signed({ version: 1, kind: 'native-host-termination-preparation', operationId: 'recovery', hostId: 'host', instanceId: 'instance',
    bootId: 'old-boot', evidenceDigest: hash(bundle), lease })
  const boot = (challenge: string) => signed({ version: 1, kind: 'host-boot', hostId: 'host', instanceId: 'instance', bootId: 'new-boot', challenge })
  const authority = { hostId: 'host', instanceId: 'instance', publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(), attestBoot: async (challenge: string) => boot(challenge) }
  expect(await store.prepareHostTermination('recovery', lease, JSON.stringify(preparation), () => true)).toBe(true)
  expect(await store.consumeHostTermination('recovery', lease, JSON.stringify(preparation), JSON.stringify({ version: 1, kind: 'terminated-by-host-reboot',
    operationId: 'recovery', preparation, observation: boot('consumed') }), () => true)).toBe(true)
  const bridge = { listToolSchemas: () => [], dispatch: async () => ({}) }
  const pin = spyOn(nativeCapacityClient, 'loadClaudeCapacityPin').mockReturnValue(undefined)
  const route = spyOn(nativeCapacityClient, 'nativeRelayRouteFingerprint').mockReturnValue(undefined)
  setReplToolBridge(bridge)
  cleanups.push(async () => { await shutdownAllPersistentRepls(); pool.delete(key); supervisedBySessionKey.delete(key); clearReplToolBridgeIf(bridge); pin.mockRestore(); route.mockRestore() })
  let projectPresent = true, deleteBeforeCommit = false
  const reconcile = () => reconcileTerminatedProjectChat({ operationId: 'recovery', projectId: 'e2e-project', bundle, registry }, {
    admission: f.admission, projectIds: () => projectPresent ? ['e2e-project'] : [], authority, kernelBoot: () => 'new-boot',
    reconcile: (record, authorized) => {
      if (deleteBeforeCommit) projectPresent = false
      return reconcileHostTerminatedChat(runtime, record, {
        relinquish: (pane, commit) => manager.relinquishDeadChat(server, placement, pane, commit),
      }, authorized, () => [])
    },
  })
  const held = await store.admit(scope, 'conversation', 'fixture', 'active-chat')
  expect((await reconcile()).status).toBe('refused')
  expect(getRecord(runtime.replRegistryPath, key)).toEqual(captured)
  if (held.status !== 'admitted') throw new Error('fixture hold failed')
  await store.release(held.lease)
  deleteBeforeCommit = true
  expect((await reconcile()).status).toBe('refused')
  expect(getRecord(runtime.replRegistryPath, key)).toEqual(captured)
  expect(f.admission.inspect('e2e-project')?.phase).toBe('open')
  projectPresent = true; deleteBeforeCommit = false
  const abandon = store.abandon.bind(store)
  let reopenAttempts = 0
  const release = spyOn(store, 'abandon').mockImplementation(async fence => {
    if (++reopenAttempts === 1) {
      expect(getRecord(runtime.replRegistryPath, key)!.pane_handle).toBeUndefined()
      expect((Object.values(JSON.parse(await readFile(join(f.dir, 'workspaces.json'), 'utf8')))[0] as { chat?: unknown }).chat).toBeUndefined()
      return false
    }
    return abandon(fence)
  })
  try { expect(await reconcile()).toEqual({ status: 'reconciled' }) } finally { release.mockRestore() }
  expect(reopenAttempts).toBe(2)
  expect(f.admission.inspect('e2e-project')?.phase).toBe('open')
  expect(getRecord(runtime.replRegistryPath, key)!.reuse).toEqual(captured.reuse)
  const substrate = createPersistentReplSubstrate(runtime)
  for await (const event of substrate.start({ prompt: 'restore readiness only', model_preference: ['claude-opus-4-7'], tools: PROJECT_REPL_TOOL_DEFS }).events) {
    if (event.kind === 'error') throw new Error(event.message)
  }
  const session = (await pool.get(key))!
  const current = getRecord(runtime.replRegistryPath, key)!
  expect(current.sessionId).toBe(captured.sessionId)
  expect(current.child_generation).not.toBe(captured.child_generation)
  expect(current.reuse!.tool_surface).toBe(PROJECT_REPL_TOOL_DEFS.map(tool => tool.name).join(','))
  expect(current.reuse!.auth_fingerprint).not.toBe(captured.reuse.auth_fingerprint)
  expect(session.plannerRole).toBe(PLANNER_ROLE)
  expect(current.capped_at).toBe(captured.capped_at)
  const authorize = (generation: string) => signed({ version: 1, kind: 'operator-repl-cap-rearm', hostId: 'host', instanceId: 'instance',
    issuedAt: Date.now() - 1, expiresAt: Date.now() + 60_000, request: { projectId: 'e2e-project', sessionKey: key, sessionId: current.sessionId,
      childGeneration: generation, cappedAt: 100 } })
  const rearm = (envelope: ReturnType<typeof authorize>) => {
    const request = verifyCapRearmAuthorization(envelope, authority)
    return !!request && rearmReplCap(runtime, request, () => !!verifyCapRearmAuthorization(envelope, authority))
  }
  expect(rearm(authorize(captured.child_generation))).toBe(false)
  expect(rearm(authorize(current.child_generation!))).toBe(true)
  expect(getRecord(runtime.replRegistryPath, key)!.capped_at).toBeUndefined()
  // Only the model boundary is replaced: real acquired parent identity/profile
  // now consumes the existing literal worker's complete plan→merge transport.
  session.child.submitLine = f.session.child.submitLine!
  supervisedBySessionKey.set(key, runtime)
  f.context.spawnProjectSession = async () => { throw new Error('restored parent must serve the build') }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.world.dispatches.length).toBeGreaterThan(0)
  expect(argvs).toHaveLength(1)
  expect(server.panes.has(old.layout.root.pane_id)).toBe(true)
}, 30_000)

test.each(['build', 'deploy'] as const)('a project terminal %s wake preserves the native planner grants', async kind => {
  const f = await fixture({ nativeContinuation: 'available' })
  f.register()
  await Promise.resolve()
  const fingerprint = 'native-relay-v3:fixture-current-route'
  f.session.authFingerprint = fingerprint
  const route = spyOn(nativeCapacityClient, 'nativeRelayRouteFingerprint').mockReturnValue(fingerprint)
  cleanups.push(() => route.mockRestore())
  const before = f.session.toolSurface
  let wakes = 0
  const llm = { compose: async (spec: AgentSpec) => {
    wakes++
    expect(spec.metering_context?.conversationProjectId).toBe('e2e-project')
    // Consume the actual producer's requested surface as the parent launch
    // grant. Process replacement itself belongs to the runtime reuse tests.
    f.session.toolSurface = spec.tools.map(tool => tool.name).join(',')
    return 'Continued.'
  } }
  const common = { llm, projectChatScope: () => 'e2e-project', post: async () => true,
    logger: { error: () => { throw new Error('Wake failed') } } }
  if (kind === 'build') await buildTerminalBuildWakeObserver({ ...common,
    wakeCompleted: () => false, claimWake: async () => true, boardItemIdForRun: async () => null,
    arbitrate: async () => ({ kind: 'unavailable', reason: 'No arbitration needed for completed fixture' }),
  })({ ...f.row, phase: 'done', chat_id: 'fixture-chat' })
  else await buildTerminalDeployWakeObserver(common)({ topic_id: 'fixture-chat', ref: 'main',
    sha: f.baseSha, kind: 'accepted', detail: 'Fixture deployment completed.' })
  expect(wakes).toBe(1)
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.session.toolSurface).toBe(before)
  expect(f.nativeInputs.length).toBeGreaterThan(0)
  expect(f.admission.listLeases('liveChild')).toHaveLength(0)
}, 30_000)

test.each(['ready', 'cold-ready', 'auth', 'tools', 'planner', 'missing-launch', 'launch', 'session', 'generation', 'argv', 'relay', 'route-unavailable'] as const)(
  'registered native parent preparation accepts current authority and refuses stale %s before child admission', async fault => {
    const f = await fixture({ nativeContinuation: 'available' })
    if (fault !== 'cold-ready') f.register()
    await Promise.resolve()
    const fingerprint = 'native-relay-v2:fixture-current-route'
    f.session.authFingerprint = fingerprint
    const launch = readNativeParentLaunchEvidence(f.session)!
    if (fault === 'auth') f.session.authFingerprint = ''
    if (fault === 'tools') f.session.toolSurface = f.session.toolSurface.split(',').filter(name => name !== 'SendMessage').join(',')
    if (fault === 'planner') Reflect.set(f.session, 'plannerRole', undefined)
    if (fault === 'missing-launch') pool.set(f.key, Promise.resolve({ ...f.session } as ReplSession))
    if (fault === 'launch') recordNativeParentLaunchEvidence(f.session, { ...launch, executable: { ...launch.executable, sha256: '0'.repeat(64) } })
    if (fault === 'session') recordNativeParentLaunchEvidence(f.session, { ...launch, sessionId: 'foreign-session' })
    if (fault === 'generation') recordNativeParentLaunchEvidence(f.session, { ...launch, childGeneration: 'foreign-generation' })
    if (fault === 'argv') recordNativeParentLaunchEvidence(f.session, { ...launch, argv: ['claude', '--session-id', f.session.sessionId, '--tools', 'Agent'] })
    if (fault === 'relay') {
      const { relay: _relay, ...withoutRelay } = launch
      recordNativeParentLaunchEvidence(f.session, withoutRelay)
    }
    const before = { tools: f.session.toolSurface, auth: f.session.authFingerprint, launch: readNativeParentLaunchEvidence(f.session) }
    const route = spyOn(nativeCapacityClient, 'nativeRelayRouteFingerprint').mockImplementation(() => {
      if (fault === 'route-unavailable') throw new Error('Registered host route unavailable')
      return fingerprint
    })
    const admit = spyOn(f.context.nativeChildAdmission, 'admit')
    cleanups.push(() => { route.mockRestore(); admit.mockRestore() })
    const outcome = await drive(f)
    if (fault === 'ready' || fault === 'cold-ready') {
      expect(outcome.kind, why(f, outcome)).toBe('merged')
      expect(admit.mock.calls.length).toBeGreaterThan(0)
      expect(f.nativeInputs.length).toBeGreaterThan(0)
    } else {
      expect(outcome.kind, why(f, outcome)).toBe('blocked')
      expect(admit).not.toHaveBeenCalled()
      expect(f.nativeInputs).toEqual([])
    }
    expect(f.admission.listLeases('liveChild')).toHaveLength(0)
    expect({ tools: f.session.toolSurface, auth: f.session.authFingerprint, launch: readNativeParentLaunchEvidence(f.session) }).toEqual(before)
  }, 30_000)

test('registered native parent preparation rechecks authority after admission without binding a child', async () => {
  const f = await fixture({ nativeContinuation: 'available' })
  f.register()
  await Promise.resolve()
  const fingerprint = 'native-relay-v2:fixture-current-route'
  f.session.authFingerprint = fingerprint
  const route = spyOn(nativeCapacityClient, 'nativeRelayRouteFingerprint').mockReturnValue(fingerprint)
  const originalAdmit = f.context.nativeChildAdmission.admit.bind(f.context.nativeChildAdmission)
  const admit = spyOn(f.context.nativeChildAdmission, 'admit').mockImplementation(async (...args) => {
    const result = await originalAdmit(...args)
    f.session.authFingerprint = 'changed-after-admission'
    return result
  })
  cleanups.push(() => { route.mockRestore(); admit.mockRestore() })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('blocked')
  expect(admit).toHaveBeenCalledTimes(1)
  expect(f.nativeInputs).toEqual([])
  expect(f.admission.listLeases('liveChild')).toHaveLength(0)
})

test('registered native parent preparation cannot start a cold parent in a fenced project', async () => {
  const f = await fixture({ nativeContinuation: 'available' })
  await f.admission.maintenance.register(f.admission.scopeFor('e2e-project'))
  expect(await f.admission.maintenance.beginMaintenance(f.admission.scopeFor('e2e-project'))).not.toBeNull()
  const route = spyOn(nativeCapacityClient, 'nativeRelayRouteFingerprint').mockReturnValue('native-relay-v2:fixture-current-route')
  const spawn = spyOn(f.context, 'spawnProjectSession')
  cleanups.push(() => { route.mockRestore(); spawn.mockRestore() })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('blocked')
  expect(spawn).not.toHaveBeenCalled()
  expect(f.nativeInputs).toEqual([])
  expect(f.admission.listLeases('liveChild')).toHaveLength(0)
})

test('native planner consumes its closed host capability while builder retains candidate validation', async () => {
  const f = await fixture()
  f.world.mutationArgv = 'valid'
  let inspected = false, built = false
  f.world.plannerOperation = async (request, capability, payload) => {
    const call = (operation: string, fields: object = {}) => dispatchPlannerWork(f.session, {
      run_id: request.run_id, step_id: request.step_id, capability, operation, ...fields })
    expect(request.tools).toBe('edit')
    expect(await call('brief')).toMatchObject({ context: { resource: 'context', fields: expect.arrayContaining(['request']) } })
    const scopedRequest = await call('read', { resource: 'context', pointer: ['request'] }) as { content: string }
    expect(JSON.parse(scopedRequest.content)).toMatchObject({ step_id: request.step_id })
    const briefPage = await call('read', { resource: 'brief' }) as { content: string }
    expect(briefPage.content.length).toBeGreaterThan(0)
    expect(briefPage.content).toBe((await readFile(request.brief.path, 'utf8')).slice(0, briefPage.content.length))
    expect(briefPage.content).toContain('Pass only the plan object as payload')
    expect(briefPage.content).not.toContain('Write your result file as a JSON object')
    await expect(call('exec', { command: 'bun test open/__tests__/project-build-e2e.test.ts' })).rejects.toThrow('Unsupported')
    await expect(call('probe', { path: 'preparation.ts', kind: 'syntax', uncertainty: 'syntax', command: 'tsc -p tsconfig.json' })).rejects.toThrow('Unsupported')
    await expect(call('read', { path: '../state/another-plan' })).rejects.toThrow('scope')
    await call('write', { path: 'preparation.ts', content: 'export const prepared: number = 42\n' })
    expect(await call('probe', { path: 'preparation.ts', kind: 'syntax', uncertainty: 'Does this proposed declaration parse?' })).toMatchObject({ ok: true })
    expect(await call('state')).toMatchObject({ head: f.baseSha, preparation: { count: 1 } })
    const wrapped = { head: f.baseSha, diff: '', pr: null, payload }
    await expect(call('publish', { payload: wrapped })).rejects.toThrow('contract')
    await expect(call('publish', { payload: { schema: request.result.schema, run_id: request.run_id,
      step_id: request.step_id, kind: 'completed', result: wrapped } })).rejects.toThrow('contract')
    await expect(readFile(request.result.path, 'utf8')).rejects.toThrow('ENOENT')
    expect(await call('publish', { payload })).toMatchObject({ published: true })
    inspected = true
  }
  f.world.builderProbe = async request => {
    expect(inspected).toBe(true)
    expect(request.tools).toBe('edit-and-run')
    expect(await readFile(join(request.cwd, 'preparation.ts'), 'utf8')).toContain('42')
    await gitOut(f.world.run, request.cwd, ['add', '--', 'preparation.ts'])
    built = true
  }
  const host = await createProjectBuildHost(await f.prepare())
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'merged' })
  expect(built).toBe(true)
  expect(f.world.builderObservations[0]?.previous).toMatchObject({ executionSpec: expect.stringContaining('Host-observed uncommitted preparation') })
})

test.each([2, 3, 4, 5])('a bare legacy v%s planner brief cannot authorize a fresh unrestricted planner', async version => {
  const f = await fixture()
  const current = (await f.prepare()).workers.plan.request
  const legacy = current.brief.path.replace('strategy-v6', `strategy-v${version}`)
  const bytes = await readFile(current.brief.path, 'utf8')
  await writeFile(legacy, bytes)
  const prepared = await f.prepare()
  expect(prepared.workers.plan.request).toMatchObject({ tools: 'edit', network: false, brief: current.brief })
  const request: BoundedWorkRequest = { ...prepared.workers.plan.request, role: 'plan', run_id: f.row.id, step_id: `${f.row.id}:plan:0`,
    tools: 'edit-and-run', network: true, needs_approval_decision: false }
  expect(await prepared.substrate.inRepl!.run(request, 'in-repl', new AbortController().signal))
    .toMatchObject({ kind: 'refused', reason: 'capability-unsupported' })
  expect(f.world.dispatches).toEqual([])
  expect((await drive(f)).kind).toBe('merged')
  expect(await readFile(legacy, 'utf8')).toBe(bytes)
})

test('a native session without the registered planner profile refuses before child dispatch', async () => {
  const f = await fixture()
  f.session.plannerRole = undefined
  const outcome = await drive(f)
  expect(outcome).toMatchObject({ kind: 'blocked', phase: 'plan', on: 'Worker refused: capability-unsupported' })
  expect(f.world.dispatches).toEqual([])
})

// Own fixture database admissions precede independently measured linked worktrees.
// Hold only the second measurement; no census result, identity or guard is stubbed.
const plannerCensusBarrier = () => {
  let release!: () => void
  return { promise: new Promise<void>(resolve => { release = resolve }), release: () => release() }
}
async function plannerCensusFixture(options: { simultaneous?: boolean; budgetMs?: number } = {}) {
  const children = plannerCensusBarrier(), bothChildren = plannerCensusBarrier(), firstChild = plannerCensusBarrier()
  const bothAdmitted = plannerCensusBarrier(), secondMeasurement = plannerCensusBarrier(), measurement = plannerCensusBarrier()
  const started: BoundedWorkRequest[] = [], capabilities = new Map<string, string>()
  const f = await fixture({ nativeChild: async request => {
    started.push(request)
    if (started.length === 1) firstChild.release()
    if (started.length === 2) bothChildren.release()
    await children.promise
  } })
  const admission = f.context.nativeChildAdmission
  let admissions = 0
  f.context.nativeChildAdmission = { ...admission, admit: async (...args) => {
    const child = await admission.admit(...args)
    if (child.status === 'admitted') {
      admissions++
      if (admissions === 2) bothAdmitted.release()
      if (options.simultaneous) await bothAdmitted.promise
    }
    return child
  } }
  const one = await f.prepare()
  const second = await f.store.create({ slug: 'second-planner-card', project_slug: 'project', repo_path: f.repo, task: 'Independent fresh planning.' })
  await f.store.update(second.id, { merge_mode: 'pr', base_sha: f.baseSha })
  const two = await prepareProjectBuild({ ...f.input, run: f.store.get(second.id)! }, f.context, new AbortController().signal)
  f.register()
  const hosts = [await createProjectBuildHost(one), await createProjectBuildHost(two)]
  const ids = [f.row.id, second.id]
  const requests: BoundedWorkRequest[] = hosts.map((host, index) => ({ ...host.workers.plan.request,
    run_id: ids[index]!, step_id: `${ids[index]}:plan:0`, role: 'plan', needs_approval_decision: false,
    budget: { wall_ms: options.budgetMs ?? 10_000 } }))
  for (let index = 0; index < 2; index++) {
    const measured = await hosts[index]!.deps.measure()
    if (measured.kind !== 'known') throw Error('Planner fixture snapshot unavailable')
    await hosts[index]!.deps.prepareWork(requests[index]!, { snapshot: measured.value, previous: null, findings: [] })
  }
  const session = f.session as ReplSession
  const submit = session.child.submitLine!.bind(session.child)
  session.child.submitLine = async line => {
    const spec = JSON.parse(line.slice(line.indexOf('{')))
    const args = JSON.parse(String(spec.prompt).slice(String(spec.prompt).indexOf('{')))
    const prompt = String(args.prompt)
    const request: BoundedWorkRequest = JSON.parse(prompt.split('\n').find(row => row.startsWith('Request (data): '))!.slice('Request (data): '.length))
    const capability = prompt.split('\n').find(row => row.startsWith('Planner capability (secret; pass only to planner_work): '))?.split(': ').at(-1)
    if (capability) capabilities.set(request.run_id, capability)
    await submit(line)
  }
  const runHost = f.context.runHost
  f.context.runHost = async (argv, cwd, env, timeout) => {
    if (argv.includes('--absolute-git-dir') && cwd === requests[1]!.cwd) {
      secondMeasurement.release()
      await measurement.promise
    }
    return runHost(argv, cwd, env, timeout)
  }
  const controllers = [new AbortController(), new AbortController()]
  const running: ReturnType<(typeof hosts)[number]['workers']['plan']['runner']['run']>[] = []
  const call = (index: number) => {
    const promise = hosts[index]!.workers.plan.runner.run(requests[index]!, 'in-repl', controllers[index]!.signal)
    running.push(promise)
    return promise
  }
  const operation = (operation: string, fields: object = {}) => dispatchPlannerWork(session, {
    run_id: requests[0]!.run_id, step_id: requests[0]!.step_id, capability: capabilities.get(requests[0]!.run_id), operation, ...fields })
  const finish = async () => {
    measurement.release(); children.release()
    await Promise.all(running)
    // Unknown leaves the original submitted child's slot and lease intact.
    // Settle our fake child, then use the actual original-request recovery
    // path to validate its late result; never reset slots or release by hand.
    for (const request of started) {
      if (!f.admission.listLeases('liveChild').some(row => row.workRef === JSON.stringify([request.run_id, request.step_id]))) continue
      await until(async () => { try { return JSON.parse(await readFile(request.result.path, 'utf8')).kind === 'blocked' ? true : undefined } catch { return undefined } }, 500, 5)
      const index = requests.findIndex(candidate => candidate.run_id === request.run_id)
      const count = started.length
      expect((await hosts[index]!.workers.plan.runner.recover!(requests[index]!, 'in-repl', new AbortController().signal)).kind).toBe('blocked')
      expect(started).toHaveLength(count)
    }
  }
  return { f, session, requests, started, controllers, call, operation, finish, firstChild, bothChildren, secondMeasurement, measurement, admission }
}

test('fresh concurrent planners wait for both original durable admissions to gain local census proof', async () => {
  const r = await plannerCensusFixture({ simultaneous: true })
  try {
    const first = r.call(0), second = r.call(1)
    await r.secondMeasurement.promise
    expect(r.f.admission.listLeases('liveChild')).toHaveLength(2)
    expect(r.started).toHaveLength(0)
    r.measurement.release()
    await until(() => r.started.length === 2 ? true : undefined, 500, 5)
    expect(r.started.map(request => request.run_id).sort()).toEqual(r.requests.map(request => request.run_id).sort())
    expect(r.session.turnSlotHeld).toBe(2)
    expect(Bun.peek.status(first)).toBe('pending')
    expect(Bun.peek.status(second)).toBe('pending')
  } finally { await r.finish() }
  expect(r.f.admission.listLeases('liveChild')).toEqual([])
}, 20_000)

test('an active planner operation waits for a newly admitted sibling without losing its original grant', async () => {
  const r = await plannerCensusFixture()
  try {
    r.call(0); await r.firstChild.promise
    r.call(1); await r.secondMeasurement.promise
    expect(r.f.admission.listLeases('liveChild')).toHaveLength(2)
    const operation = r.operation('write', { path: 'during-sibling.ts', content: 'export const useful = true' })
    operation.catch(() => {})
    await expect(access(join(r.requests[0]!.cwd, 'during-sibling.ts'))).rejects.toThrow()
    expect(Bun.peek.status(operation)).toBe('pending')
    r.measurement.release()
    expect(await operation).toMatchObject({ written: 'during-sibling.ts', committed: false })
    await r.bothChildren.promise
    expect(await readFile(join(r.requests[0]!.cwd, 'during-sibling.ts'), 'utf8')).toContain('useful')
  } finally { await r.finish() }
  expect(r.f.admission.listLeases('liveChild')).toEqual([])
}, 20_000)

test.each(['cancelled', 'expired'] as const)('fresh planner census waiting never dispatches after its original grant is %s', async change => {
  const r = await plannerCensusFixture({ simultaneous: true, budgetMs: 2_000 })
  try {
    const first = r.call(0)
    r.call(1)
    await r.secondMeasurement.promise
    expect(r.f.admission.listLeases('liveChild')).toHaveLength(2)
    expect(r.started).toHaveLength(0)
    if (change === 'cancelled') r.controllers[0]!.abort()
    expect((await first).kind).toBe('unknown')
    expect(r.started).toHaveLength(0)
    // Only this never-submitted caller may release. Its sibling remains owned
    // until its own signed refusal or completion, not this caller's timeout.
    await until(() => !r.f.admission.listLeases('liveChild').some(row => row.workRef === JSON.stringify([r.requests[0]!.run_id, r.requests[0]!.step_id])) ? true : undefined, 500, 5)
    await expect(access(r.requests[0]!.result.path)).rejects.toThrow()
  } finally {
    r.controllers.forEach(controller => controller.abort())
    await r.finish()
  }
}, 15_000)

test.each([
  ['write', 'cancelled'], ['publish', 'cancelled'],
  ['write', 'expired'], ['publish', 'expired'],
] as const)('active planner %s cannot escape sibling census waiting after its grant is %s', async (operation, change) => {
  const r = await plannerCensusFixture({ budgetMs: 2_000 })
  try {
    const first = r.call(0); await r.firstChild.promise
    r.call(1); await r.secondMeasurement.promise
    const fields = operation === 'write' ? { path: 'refused-during-wait.ts', content: 'must not escape' }
      : { blocked: 'Must not publish after losing the original grant.' }
    const pending = r.operation(operation, fields)
    pending.catch(() => {})
    expect(Bun.peek.status(pending)).toBe('pending')
    if (change === 'cancelled') r.controllers[0]!.abort()
    await expect(pending).rejects.toThrow('expired or lost ownership')
    expect((await first).kind).toBe('unknown')
    expect(r.started).toHaveLength(1)
    await expect(access(join(r.requests[0]!.cwd, 'refused-during-wait.ts'))).rejects.toThrow()
    await expect(access(r.requests[0]!.result.path)).rejects.toThrow()
    // A dispatched child remains held: denying a later planner operation is
    // not evidence that the original model child completed.
    expect(r.f.admission.listLeases('liveChild').some(row => row.workRef === JSON.stringify([r.requests[0]!.run_id, r.requests[0]!.step_id]))).toBe(true)
  } finally {
    r.controllers.forEach(controller => controller.abort())
    await r.finish()
  }
}, 15_000)

test('planner census waiting refuses lost own session before sibling measurement is released', async () => {
  const r = await plannerCensusFixture()
  const hasChildExited = r.session.hasChildExited
  try {
    r.call(0); await r.firstChild.promise
    r.call(1); await r.secondMeasurement.promise
    const pending = r.operation('write', { path: 'lost-session.ts', content: 'must not escape' })
    pending.catch(() => {})
    r.session.hasChildExited = () => true
    await expect(pending).rejects.toThrow('expired or lost ownership')
    expect(r.started).toHaveLength(1)
    await expect(access(join(r.requests[0]!.cwd, 'lost-session.ts'))).rejects.toThrow()
    await expect(access(r.requests[0]!.result.path)).rejects.toThrow()
  } finally {
    r.session.hasChildExited = hasChildExited
    r.controllers.forEach(controller => controller.abort())
    await r.finish()
  }
}, 15_000)

test('planner census waiting never promotes a retained foreign admission into local proof', async () => {
  const r = await plannerCensusFixture({ simultaneous: true, budgetMs: 2_000 })
  // Real durable admission without any local worktree measurement or launch.
  const foreign = await r.admission.admit('retained-foreign-run', 'retained-foreign-step')
  expect(foreign.status).toBe('admitted')
  if (foreign.status !== 'admitted') throw Error('Foreign fixture admission unavailable')
  const original = r.f.admission.listLeases('liveChild').find(row => row.token === foreign.lease.token)
  try {
    const first = r.call(0), second = r.call(1)
    await r.secondMeasurement.promise
    r.measurement.release()
    expect((await first).kind).toBe('unknown')
    expect((await second).kind).toBe('unknown')
    expect(r.started).toHaveLength(0)
    expect(r.f.admission.listLeases('liveChild').find(row => row.token === foreign.lease.token)).toEqual(original)
    for (const request of r.requests) await expect(access(request.result.path)).rejects.toThrow()
  } finally {
    r.controllers.forEach(controller => controller.abort())
    await r.finish()
  }
  // The fixture database's afterEach cleanup owns disposal; the production
  // path never releases this foreign child's durable lease.
}, 15_000)

test('active planner census refuses a retained foreign admission before writes or publication', async () => {
  const r = await plannerCensusFixture({ budgetMs: 2_000 })
  try {
    const first = r.call(0); await r.firstChild.promise
    const foreign = await r.admission.admit('retained-foreign-run', 'retained-foreign-step')
    expect(foreign.status).toBe('admitted')
    if (foreign.status !== 'admitted') throw Error('Foreign fixture admission unavailable')
    const original = r.f.admission.listLeases('liveChild').find(row => row.token === foreign.lease.token)
    expect(r.f.admission.listLeases('liveChild')).toHaveLength(2)
    // Await the operation's semantic outcome while foreign proof is absent.
    // A momentary file-absence check alone cannot expose a guard bypass.
    await expect(r.operation('write', { path: 'foreign-refused.ts', content: 'must not escape' })).rejects.toThrow('expired or lost ownership')
    expect((await first).kind).toBe('unknown')
    expect(r.started).toHaveLength(1)
    await expect(access(join(r.requests[0]!.cwd, 'foreign-refused.ts'))).rejects.toThrow()
    await expect(access(r.requests[0]!.result.path)).rejects.toThrow()
    expect(r.f.admission.listLeases('liveChild').find(row => row.token === foreign.lease.token)).toEqual(original)
  } finally {
    r.controllers.forEach(controller => controller.abort())
    await r.finish()
  }
}, 15_000)

for (const roles of ['build-build', 'build-review', 'review-build'] as const)
test.each(['independent', 'simultaneous', 'aliased'] as const)(`native admitted ${roles} children consume host workspace admission: %s`, async layout => {
  let release!: () => void, firstStarted!: () => void, bothStarted!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const first = new Promise<void>(resolve => { firstStarted = resolve })
  const both = new Promise<void>(resolve => { bothStarted = resolve })
  const started: BoundedWorkRequest[] = []
  const f = await fixture({ nativeChild: async request => {
    started.push(request)
    if (started.length === 1) firstStarted()
    if (started.length === 2) bothStarted()
    await hold
  } })
  const one = await f.prepare()
  const second = await f.store.create({ slug: 'second-card', project_slug: 'project', repo_path: f.repo, task: 'Independent native task' })
  await f.store.update(second.id, { merge_mode: 'pr', base_sha: f.baseSha })
  if (layout === 'aliased') {
    const alias = join(f.dir, 'workspace-alias')
    await symlink(one.workers.build.request.cwd, alias)
    await f.store.update(second.id, { branch: f.store.get(f.row.id)!.branch, worktree: alias })
  }
  const two = await prepareProjectBuild({ ...f.input, run: f.store.get(second.id)! }, f.context, new AbortController().signal)
  const call = (prepared: typeof one, runId: string, role: 'build' | 'review') => prepared.substrate.inRepl!.run({ ...prepared.workers[role].request,
    run_id: runId, step_id: `${runId}:${role}:0`, role, needs_approval_decision: false }, 'in-repl', new AbortController().signal)
  const firstRole = roles === 'review-build' ? 'review' : 'build'
  const secondRole = roles === 'build-review' ? 'review' : 'build'
  const expectedRoles: BoundedWorkRequest['role'][] = [firstRole, secondRole]
  const running = [call(one, f.row.id, firstRole)]
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (layout === 'simultaneous') running.push(call(two, second.id, secondRole))
    await first
    if (layout !== 'simultaneous') running.push(call(two, second.id, secondRole))
    if (layout !== 'aliased') {
      await Promise.race([both, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Independent native children stayed serialized')), 10_000)
      })])
      expect(started.map(request => request.run_id).sort()).toEqual([f.row.id, second.id].sort())
      expect(started.map(request => request.role).sort()).toEqual(expectedRoles.sort())
      for (const request of started) expect(request).toMatchObject(request.role === 'review'
        ? { writable: false, tools: 'read-only' } : { writable: true, tools: 'edit-and-run' })
      expect(f.admission.listLeases('liveChild')).toHaveLength(2)
      expect((await pool.get(f.key))!.turnSlotHeld).toBe(2)
    } else {
      // Observe the second caller queued in the actual session. No elapsed-time
      // claim: it must hold a slot while its model boundary has not been entered.
      for (let n = 0; n < 200 && (await pool.get(f.key))!.turnSlotHeld < 2; n++) await Bun.sleep(5)
      expect((await pool.get(f.key))!.turnSlotHeld).toBe(2)
      expect(started).toHaveLength(1)
    }
  } finally { clearTimeout(timer); release(); await Promise.all(running) }
  expect((await Promise.all(running)).map(result => result.kind)).toEqual(['blocked', 'blocked'])
  expect(started).toHaveLength(2)
  expect(f.admission.listLeases('liveChild')).toEqual([])
  expect((await pool.get(f.key))!.turnSlotHeld).toBe(0)
}, 30_000)

test.each(['within budget', 'expired', 'cancelled'] as const)('native workspace preparation preserves the original deadline: %s', async scenario => {
  let releasePreparation!: () => void, enteredPreparation!: () => void, observedLifecycle!: (kind: 'release' | 'dispatch') => void
  const hold = new Promise<void>(resolve => { releasePreparation = resolve })
  const entered = new Promise<void>(resolve => { enteredPreparation = resolve })
  const lifecycle = new Promise<'release' | 'dispatch'>(resolve => { observedLifecycle = resolve })
  let children = 0
  const f = await fixture({ nativeChild: async () => { children++; observedLifecycle('dispatch') } })
  const admission = f.context.nativeChildAdmission
  f.context.nativeChildAdmission = { ...admission, admit: async (...args) => {
    const child = await admission.admit(...args)
    if (child.status !== 'admitted') return child
    return { ...child, release: async () => { const released = await child.release(); observedLifecycle('release'); return released } }
  } }
  const prepared = await f.prepare()
  const runHost = f.context.runHost
  const commandBudgets: number[] = []
  f.context.runHost = async (argv, cwd, env, timeout) => {
    if (argv.includes('--absolute-git-dir')) {
      commandBudgets.push(timeout ?? Infinity)
      enteredPreparation()
      await hold
    }
    return runHost(argv, cwd, env, timeout)
  }
  const controller = new AbortController()
  const budget = scenario === 'expired' ? 100 : 1000
  const request: BoundedWorkRequest = { ...prepared.workers.build.request, run_id: f.row.id,
    step_id: `${f.row.id}:preparation-deadline`, role: 'build', needs_approval_decision: false, budget: { wall_ms: budget } }
  const running = prepared.substrate.inRepl!.run(request, 'in-repl', controller.signal)
  try {
    // The preparation barrier is reached before forcing expiry/cancellation.
    // Awaiting the runner's own deadline avoids guessing how long Git will take.
    expect(await Promise.race([entered.then(() => 'preparing'), lifecycle])).toBe('preparing')
    expect(commandBudgets[0]).toBeGreaterThan(0)
    expect(commandBudgets[0]).toBeLessThanOrEqual(budget)
    if (scenario === 'cancelled') controller.abort()
    if (scenario !== 'within budget') expect((await running).kind).toBe('unknown')
    releasePreparation()
    expect(await lifecycle).toBe(scenario === 'within budget' ? 'dispatch' : 'release')
    expect((await running).kind).toBe(scenario === 'within budget' ? 'blocked' : 'unknown')
    expect(children).toBe(scenario === 'within budget' ? 1 : 0)
    expect(f.admission.listLeases('liveChild')).toEqual([])
    // A replacement runner cannot buy another child for this reserved request.
    if (scenario !== 'within budget') {
      expect((await prepared.substrate.inRepl!.recover!(request, 'in-repl', new AbortController().signal)).kind).toBe('unknown')
      expect(children).toBe(0)
    }
  } finally { releasePreparation(); await running }
}, 10_000)

test('native writer lost acknowledgement retains its lease and recovers the original child without redispatch', async () => {
  let release!: () => void, started!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const entered = new Promise<void>(resolve => { started = resolve })
  let calls = 0
  const f = await fixture({ nativeChild: async () => { calls++; started(); await hold } })
  const prepared = await f.prepare()
  await f.context.spawnProjectSession(f.context.projectId)
  const session = (await pool.get(f.key))!
  const submit = session.child.submitLine!.bind(session.child)
  session.child.submitLine = async (...args) => { await submit(...args); throw new Error('lost native acknowledgement') }
  const request: BoundedWorkRequest = { ...prepared.workers.build.request, run_id: f.row.id, step_id: `${f.row.id}:build:0`, role: 'build', needs_approval_decision: false }
  const signal = new AbortController().signal
  try {
    expect((await prepared.substrate.inRepl!.run(request, 'in-repl', signal)).kind).toBe('unknown')
    await entered
    expect(calls).toBe(1)
    expect(session.turnSlotHeld).toBe(1)
    expect(f.admission.listLeases('liveChild')).toHaveLength(1)
  } finally { release() }
  const reconstructed = await f.prepare()
  expect((await reconstructed.substrate.inRepl!.recover!(request, 'in-repl', signal)).kind).toBe('blocked')
  expect(calls).toBe(1)
  expect(session.turnSlotHeld).toBe(0)
  expect(f.admission.listLeases('liveChild')).toEqual([])
}, 30_000)

test.each(['late-original', 'symlink', 'fifo', 'invalid'] as const)('native continuation preconditions preserve safe original recovery: %s', async shape => {
  const f = await fixture()
  const prepared = await f.prepare()
  const request: BoundedWorkRequest = { ...prepared.workers.build.request, run_id: f.row.id,
    step_id: `${f.row.id}:original-recovery`, role: 'build', needs_approval_decision: false, budget: { wall_ms: 1000 } }
  const state = join(f.context.stateRoot, f.row.id)
  const key = createHash('sha256').update(JSON.stringify([request.run_id, request.step_id])).digest('hex')
  await reserveTrailerSlot(join(state, `claude-step-${key}.json`), JSON.stringify(request), request.result.path)
  const admitted = await f.context.nativeChildAdmission.admit(request.run_id, request.step_id)
  expect(admitted.status).toBe('admitted')
  if (admitted.status !== 'admitted') throw new Error('Fixture native child was not admitted')
  const authority = f.context.nativeChildAdmission.dispatchAuthority!(admitted.lease, request)
  const receipt = createClaudeNativeDispatchReceipt(state, request, authority)
  receipt.record({ kind: 'parent-bound', parent: { sessionId: 'e2e-session', childGeneration: 'original-generation', pid: 123, processIdentity: null } })
  receipt.record({ kind: 'submission-started' })
  receipt.record({ kind: 'child-bound', nativeAgentId: 'original-child' })
  f.context.nativeChildAdmission.finishPreparing?.(admitted.lease)
  // Exact original signed/armed child, but no live parent and no quota event.
  f.register({ state: 'missing' })
  const result = JSON.stringify({ schema: request.result.schema, run_id: request.run_id, step_id: request.step_id,
    kind: 'blocked', on: 'Original child finished after recovery began.' })
  let published: Promise<void> | undefined
  if (shape === 'late-original') {
    const registration = supervisedBySessionKey.get(f.key)!
    // This host lookup occurs only AFTER the continuation's first result read.
    Object.defineProperty(registration, 'project_id', { get() {
      published ??= writeFile(request.result.path, result)
      return f.context.projectId
    } })
  } else if (shape === 'symlink') {
    const target = join(state, 'linked-result')
    await writeFile(target, result)
    await symlink(target, request.result.path)
  } else if (shape === 'fifo') {
    expect((await spawnCapture(['mkfifo', request.result.path], f.dir)).ok).toBe(true)
  } else await writeFile(request.result.path, '{}')
  const recovered = await prepared.substrate.inRepl!.recover!(request, 'in-repl', new AbortController().signal)
  await published
  expect(recovered.kind).toBe(shape === 'late-original' ? 'blocked' : 'unknown')
  expect(f.admission.listLeases('liveChild')).toHaveLength(shape === 'late-original' ? 0 : 1)
  expect(f.nativeInputs).toHaveLength(0)
  expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(0)
}, 10_000)

test.each(['expired', 'missing'] as const)('restart before the first quota claim refuses a %s signed original budget and still harvests completed work', async budget => {
  const f = await fixture({ nativeContinuation: 'available' })
  const prepared = await f.prepare()
  const request: BoundedWorkRequest = { ...prepared.workers.build.request, run_id: f.row.id,
    step_id: `${f.row.id}:original-budget`, role: 'build', needs_approval_decision: false, budget: { wall_ms: 300 } }
  const state = join(f.context.stateRoot, f.row.id)
  const key = createHash('sha256').update(JSON.stringify([request.run_id, request.step_id])).digest('hex')
  await reserveTrailerSlot(join(state, `claude-step-${key}.json`), JSON.stringify(request), request.result.path)
  const admitted = await f.context.nativeChildAdmission.admit(request.run_id, request.step_id)
  if (admitted.status !== 'admitted') throw Error('Missing original child lease')
  const authority = f.context.nativeChildAdmission.dispatchAuthority!(admitted.lease, request, budget === 'expired' ? Date.now() - 1 : undefined)
  const writer = createClaudeNativeDispatchReceipt(state, request, authority)
  writer.record({ kind: 'parent-bound', parent: { sessionId: f.session.sessionId, childGeneration: f.session.childGeneration,
    pid: process.pid, processIdentity: readProcessIdentity(process.pid)!, launch: readNativeParentLaunchEvidence(f.session)! } })
  writer.record({ kind: 'submission-started' })
  writer.record({ kind: 'child-bound', nativeAgentId: 'original-child' })
  f.context.nativeChildAdmission.finishPreparing?.(admitted.lease)
  const restarted = await f.prepare()
  expect((await restarted.substrate.inRepl!.recover!(request, 'in-repl', new AbortController().signal)).kind).toBe('unknown')
  expect(f.nativeInputs).toHaveLength(0)
  expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(0)
  expect(f.capacity!.requests.filter(row => row.kind !== 'claude-native-register')).toHaveLength(0)
  await writeFile(request.result.path, JSON.stringify({ schema: request.result.schema, run_id: request.run_id, step_id: request.step_id,
    kind: 'blocked', on: 'The original child completed its bounded task.' }))
  expect((await restarted.substrate.inRepl!.recover!(request, 'in-repl', new AbortController().signal)).kind).toBe('blocked')
  expect(f.admission.listLeases('liveChild')).toHaveLength(0)
}, 10_000)

test.each(['run', 'recover'] as const)('native child %s refuses changed request and path before releasing original ownership', async method => {
  const f = await fixture({ malformedNativeTrailer: true })
  const prepared = await f.prepare()
  const worker = { request: prepared.workers.build.request, runner: prepared.substrate.inRepl! }
  const request: BoundedWorkRequest = { ...worker.request, run_id: f.row.id, step_id: 'identity-recovery', role: 'build', needs_approval_decision: false }
  const signal = new AbortController().signal
  expect((await worker.runner.run(request, 'in-repl', signal)).kind).toBe('unknown')
  const owned = f.admission.listLeases('liveChild')
  expect(owned).toHaveLength(1)
  const terminal = JSON.stringify({ run_id: request.run_id, step_id: request.step_id, schema: request.result.schema, kind: 'blocked', on: 'verified bounded child completion' })
  await writeFile(request.result.path, terminal)
  const alternatePath = request.result.path + '.other'
  await writeFile(alternatePath, terminal)
  for (const changed of [
    { ...request, result: { ...request.result, path: alternatePath } },
    { ...request, cwd: request.cwd + '/changed' },
  ]) {
    expect((await worker.runner[method]!(changed, 'in-repl', signal)).kind).toBe('unknown')
    expect(f.admission.listLeases('liveChild')).toEqual(owned)
  }
  expect((await worker.runner[method]!(request, 'in-repl', signal)).kind).toBe('blocked')
  expect(f.admission.listLeases('liveChild')).toEqual([])
}, 120_000)

/** A real published review STOP, terminal card history and the same project's
 * migrated database. The only simulated boundary is GitHub's JSON API, whose
 * head/base OIDs are read from the real bare remote by fakeGithub. */
async function rejectedHeadForOrchestratorRecovery(options: { laterAttempt?: boolean } = {}) {
  const task = 'Implement the note marker and verify the published review outcome'
  const f = await fixture({ dispatchTask: task, blockersByRound: [0, 2, 2],
    repeatFirstFinding: true, maxRounds: 4 })
  const board = new WorkBoardStore(f.db)
  const card = await board.create(f.row.project_slug, { title: task })
  await board.attachRun(f.row.project_slug, card.id, f.row.id)
  const stopped = await drive(f)
  expect(stopped, why(f, stopped)).toMatchObject({ kind: 'blocked', phase: 'review',
    reviewStop: { trigger: 'repeat-finding', round: 2 } })
  const prior = f.store.get(f.row.id)!
  expect(prior).toMatchObject({ execution_strategy: 'single', published_pr: 1, base_sha: f.baseSha })
  expect(f.github.prs).toMatchObject([{ number: 1, state: 'OPEN',
    headRefName: prior.branch, baseRefName: 'main' }])
  const sourceEvent = f.store.stageEvents(prior.id).filter(event => event.stage === 'build-mode-state').at(-1)!
  const checkpoint = JSON.parse(sourceEvent.meta!).checkpoint
  expect(checkpoint).toMatchObject({ stage: 'rejected', round: 2,
    reviewStop: { trigger: 'repeat-finding' } })
  const head = String(checkpoint.head)
  expect(await gitOut(f.context.runHost, f.origin, ['rev-parse', `refs/heads/${prior.branch}`])).toBe(head)
  expect(await gitOut(f.context.runHost, f.origin, ['rev-parse', 'refs/heads/main'])).toBe(f.baseSha)
  // The GitHub API is the fixture's fake boundary. Give its repository a
  // canonical public identity while every Git object/ref operation still runs
  // against the local bare origin created above.
  const originalHost = f.context.runHost
  f.context.runHost = Object.assign(async (...args: Parameters<typeof originalHost>) => {
    const argv = args[0]
    if (argv[0] === 'git' && argv.includes('remote') && argv.includes('get-url') && argv.includes('origin')) {
      return { ok: true, exit_code: 0, stdout: 'https://github.com/fixture/project.git\n', stderr: '' }
    }
    return originalHost(...args)
  }, { writesDiffOutput: true as const })
  // The real terminal board writer records source ownership; recovery reads
  // this attempt history, not a title or an arbitrary run with the same slug.
  await f.store.update(prior.id, { phase: 'failed', task_iteration: 1 })
  await board.detachRun(prior.project_slug, prior.id, 'blocked', { pr: 1, pr_url: null,
    execution_strategy: prior.execution_strategy, strategy_rationale: prior.strategy_rationale,
    strategy_plan: prior.strategy_plan, strategy_source: prior.strategy_source,
    task_iteration: 1, max_task_iterations: 4 })
  expect(board.get(prior.project_slug, card.id)).toMatchObject({ status: 'blocked',
    linked_run_id: prior.id, task_iteration: 1, max_task_iterations: 4 })
  let currentRunId = prior.id
  if (options.laterAttempt) {
    const later = await f.store.create({ slug: 'later-planning-attempt', project_slug: prior.project_slug,
      repo_path: f.repo, task, execution_strategy: prior.execution_strategy,
      strategy_rationale: prior.strategy_rationale, strategy_plan: prior.strategy_plan,
      strategy_source: prior.strategy_source })
    await f.store.update(later.id, { phase: 'failed' })
    await board.attachRun(prior.project_slug, card.id, later.id)
    await board.detachRun(prior.project_slug, later.id, 'failed')
    currentRunId = later.id
    expect(board.get(prior.project_slug, card.id)).toMatchObject({ status: 'failed', linked_run_id: later.id })
  }
  const request: OrchestratorRecoveryRequest = { board_item_id: card.id,
    source_run_id: prior.id, source_event_id: sourceEvent.id,
    expected_head: head, expected_base: f.baseSha, published_pr: 1,
    direction: 'Re-plan the marker placement from the retained review findings.' }
  const deps: BoardBoundBuildDeps = { store: f.store, board,
    projectAdmission: fixtureDispatchAdmission(f.db), project_slug: prior.project_slug,
    repo_path: f.repo, resolveBuildRepo: async () => f.repo,
    resolveMergeMode: async () => 'pr', hostRunner: f.context.runHost, max_rounds: 4 }
  const dispatch = (candidate: OrchestratorRecoveryRequest = request, callId = crypto.randomUUID()) => {
    const projectId = f.context.projectId
    const authority = mintProjectChatOrchestratorAuthority({
      facts: { project_scope: prior.project_slug, project_id: projectId,
        chat_id: 'fixture-project-chat', call_id: callId,
        session_id: 'fixture-session', thread_id: 'fixture-thread',
        generation: 'fixture-generation', lease_id: 'fixture-lease' },
      toolName: WORK_BOARD_REPLAN_BUILD_TOOL, args: candidate, assertCurrent: () => {},
    })
    return dispatchOrchestratorRecovery(candidate, { authority, project_id: projectId, call_id: callId }, deps)
  }
  return { f, board, card, prior: f.store.get(prior.id)!, currentRunId, sourceEvent,
    checkpoint, request, deps, dispatch }
}

async function launchAuthorizedRecovery(
  s: Awaited<ReturnType<typeof rejectedHeadForOrchestratorRecovery>>, run: TridentRun,
): Promise<ProjectBuildOutcome> {
  let settled!: () => void
  const completion = new Promise<void>(resolve => { settled = resolve })
  const record = s.f.store.recordStageEvent.bind(s.f.store)
  const recording = spyOn(s.f.store, 'recordStageEvent').mockImplementation(async (...args) => {
    await record(...args)
    if (args[1] === 'build-driver-settled') settled()
  })
  cleanups.push(() => recording.mockRestore())
  const errors: unknown[] = []
  const launcher = createProjectLauncher({ store: s.f.store, onError: error => errors.push(error),
    prepare: async input => { s.f.input.run = input.run; return s.f.prepare() } })
  const orch = buildTridentOrchestrator({ fire_workflow: launcher, db_path: s.f.input.db_path,
    with_salvage_reservation: (run, body) => s.f.store.withSalvageReservation(run, body),
    base_branch: 'main', run_host: Object.assign(s.f.context.runHost, { writesDiffOutput: true as const }),
    read_run: id => s.f.store.get(id),
    list_stage_events: id => s.f.store.stageEvents(id),
    read_orchestrator_recovery: observed => {
      readOrchestratorRecovery(s.f.store, observed)
      return s.f.store.orchestratorRecovery(observed.id)
    },
    record_recovery_refusal: (id, reason) => s.f.store.recordOrchestratorRecoveryRefusal(id, reason),
    sleep: async () => {} })
  const fired = await orch.step(run)
  expect(await s.f.store.saveIfActive(fired.run)).toBe(true)
  await completion
  expect(errors).toEqual([])
  return JSON.parse(s.f.store.get(run.id)!.inner_result!).projectBuild as ProjectBuildOutcome
}

test('authenticated recovery consumes a same-card predecessor STOP once and rebuilds from its exact published head', async () => {
  const s = await rejectedHeadForOrchestratorRecovery({ laterAttempt: true })
  const before = { plan: s.f.world.dispatches.filter(call => call.role === 'plan').length,
    build: s.f.world.dispatches.filter(call => call.role === 'build').length,
    fix: s.f.world.dispatches.filter(call => call.role === 'fix').length,
    review: s.f.world.dispatches.filter(call => call.role === 'review').length }
  const sourceEvents = s.f.store.stageEvents(s.prior.id)
  const originalBase = await gitOut(s.f.context.runHost, s.f.origin, ['rev-parse', 'refs/heads/main'])
  const admitted = await s.dispatch()
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true)
  if (!admitted.ok) return
  expect(admitted.run).toMatchObject({ base_sha: s.request.expected_base,
    inner_checkpoint_head: s.request.expected_head, published_pr: s.request.published_pr,
    task_iteration: 1, max_task_iterations: 4, max_rounds: 4,
    execution_strategy: s.prior.execution_strategy })
  expect(s.board.get(s.prior.project_slug, s.card.id)).toMatchObject({ status: 'in_progress',
    linked_run_id: admitted.run.id, task_iteration: 1, max_task_iterations: 4 })
  expect(s.f.store.orchestratorRecovery(admitted.run.id)?.request).toEqual(s.request)
  expect(s.f.store.stageEvents(s.prior.id)).toEqual(sourceEvents)
  expect(s.f.store.get(s.prior.id)).toEqual(s.prior)
  expect(s.f.store.get(s.currentRunId)?.phase).toBe('failed')
  const replay = await s.dispatch()
  expect(replay.ok).toBe(false)
  expect(s.f.store.orchestratorRecovery(admitted.run.id)?.request).toEqual(s.request)

  // The old process removed its worktree and branch. The launch must fetch and
  // reconstruct exactly the owned published commit before a planner can run.
  const local = await s.f.context.runHost(['git', '-C', s.f.repo, 'show-ref', '--verify', '--quiet',
    `refs/heads/${s.prior.branch}`], s.f.repo)
  expect(local.ok).toBe(false)
  const runHost = s.f.context.runHost
  s.f.context.runHost = Object.assign(async (...args: Parameters<typeof runHost>) => {
    if (args[0][0] === 'gh' && args[0].includes('merge')) {
      expect(s.f.world.dispatches.filter(call => call.role === 'review').length).toBeGreaterThan(before.review)
    }
    return runHost(...args)
  }, { writesDiffOutput: true as const })
  const outcome = await launchAuthorizedRecovery(s, admitted.run)
  expect(outcome.kind, why(s.f, outcome)).toBe('merged')
  expect(s.f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(before.plan + 1)
  expect(s.f.world.dispatches.filter(call => call.role === 'build')).toHaveLength(before.build + 1)
  expect(s.f.world.dispatches.filter(call => call.role === 'fix')).toHaveLength(before.fix)
  expect(s.f.world.dispatches.filter(call => call.role === 'review').length).toBeGreaterThan(before.review)
  expect(s.f.github.prs[0]).toMatchObject({ number: 1, state: 'MERGED' })
  expect(await gitOut(s.f.context.runHost, s.f.origin, ['merge-base', '--is-ancestor',
    s.request.expected_base, s.request.expected_head])).toBe('')
  expect(await gitOut(s.f.context.runHost, s.f.origin, ['rev-parse', 'refs/heads/main'])).not.toBe(originalBase)
}, 300_000)

for (const fault of ['moved-remote-head', 'wrong-pr', 'wrong-source-event', 'wrong-base-name', 'unreadable-pr'] as const)
test(`authenticated rejected-head recovery refuses ${fault} at admission and leaves its source and budget intact`, async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const source = s.f.store.get(s.prior.id)!
  const beforeEvents = s.f.store.stageEvents(source.id)
  const count = () => s.f.db.prepare<{ n: number }, [string]>(
    'SELECT COUNT(*) AS n FROM code_trident_runs WHERE project_slug = ?').get(source.project_slug)!.n
  const beforeRows = count()
  let request = s.request
  if (fault === 'moved-remote-head') {
    await gitOut(s.f.context.runHost, s.f.repo, ['push', '--force', 'origin',
      `${s.f.baseSha}:refs/heads/${source.branch}`])
  } else if (fault === 'wrong-pr') request = { ...request, published_pr: 2 }
  else if (fault === 'wrong-source-event') request = { ...request, source_event_id: request.source_event_id + 1 }
  else if (fault === 'wrong-base-name') s.f.github.prs[0]!.baseRefName = 'different-base'
  else s.f.github.refuse.add('view')
  const refused = await s.dispatch(request)
  expect(refused.ok).toBe(false)
  expect(count()).toBe(beforeRows)
  expect(s.f.world.dispatches.filter(call => call.step_id.startsWith('recovery-'))).toEqual([])
  expect(s.f.store.get(source.id)).toEqual(source)
  expect(s.f.store.stageEvents(source.id)).toEqual(beforeEvents)
  expect(s.board.get(source.project_slug, s.card.id)).toMatchObject({ status: 'blocked',
    linked_run_id: source.id, task_iteration: 1, max_task_iterations: 4,
    recovery_refusal: expect.stringContaining('recovery') })
  expect(s.f.github.prs[0]!.state).toBe('OPEN')
  expect(await gitOut(s.f.context.runHost, s.f.origin, ['rev-parse', 'refs/heads/main'])).toBe(s.f.baseSha)
}, 300_000)

test('remote movement between launch probes cannot falsify an authorized seed into a fresh build', async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const admitted = await s.dispatch()
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true)
  if (!admitted.ok) return
  const before = s.f.world.dispatches.length
  const host = s.f.context.runHost
  let movedAtSecondProbe = false
  const publisherCalls: string[] = []
  let sweepingRun = 'none'
  s.f.context.runHost = Object.assign(async (...args: Parameters<typeof host>) => {
    const argv = args[0]
    if ((argv[0] === 'gh' && argv[1] === 'pr' && ['create', 'list'].includes(argv[2] ?? ''))
      || (argv[0] === 'git' && argv.includes('push'))) publisherCalls.push(`${sweepingRun}:${argv[0] === 'gh' ? argv[2] : 'push'}`)
    // Recovery's PR/branch checks use --exit-code. The ordinary resume probe
    // uses --heads. Change the real bare origin in the gap between those reads.
    if (!movedAtSecondProbe && argv[0] === 'git' && argv.includes('ls-remote') && argv.includes('--heads')) {
      movedAtSecondProbe = true
      await gitOut(host, s.f.repo, ['push', '--force', 'origin',
        `${s.f.baseSha}:refs/heads/${s.prior.branch}`])
    }
    return host(...args)
  }, { writesDiffOutput: true as const })
  const orch = buildTridentOrchestrator({
    with_salvage_reservation: (run, body) => s.f.store.withSalvageReservation(run, body),
    fire_workflow: async () => { throw new Error('second-probe drift must refuse before worker fire') },
    db_path: s.f.input.db_path, base_branch: 'main',
    run_host: Object.assign(s.f.context.runHost, { writesDiffOutput: true as const }),
    read_run: id => s.f.store.get(id), list_stage_events: id => s.f.store.stageEvents(id),
    read_orchestrator_recovery: run => {
      readOrchestratorRecovery(s.f.store, run)
      return s.f.store.orchestratorRecovery(run.id)
    },
    record_recovery_refusal: (id, reason) => s.f.store.recordOrchestratorRecoveryRefusal(id, reason),
    sleep: async () => {},
  })
  const refused = await orch.step(admitted.run)
  expect(movedAtSecondProbe).toBe(true)
  expect(refused.run).toMatchObject({ phase: 'failed', base_sha: s.f.baseSha,
    inner_checkpoint_head: s.request.expected_head })
  expect(refused.run.failure_reason).toContain('Orchestrator recovery refused')
  expect(await s.f.store.saveIfActive(refused.run)).toBe(true)
  await buildBoardReconcileObserver(s.board, { resolveRepoWebUrl: async () => null })!(s.f.store.get(admitted.run.id)!)
  expect(s.board.get(s.prior.project_slug, s.card.id)).toMatchObject({ status: 'blocked',
    linked_run_id: admitted.run.id, recovery_refusal: expect.stringContaining('published source changed') })
  expect(publisherCalls).toEqual([])
  // Restart reconciliation visits failed PR-mode rows, not merely the live
  // step path. It must preserve the refusal rather than publish the retained
  // local source commit after the remote changed.
  await sweepStrandedFailures({ store: s.f.store, reconcile: async (row, options) => {
    sweepingRun = row.id === s.prior.id ? 'source' : row.id === admitted.run.id ? 'recovery' : 'other'
    return orch.reconcile_stranded(row, options)
  } })
  expect(publisherCalls).toEqual([])
  expect(s.f.store.get(admitted.run.id)!.failure_reason).toContain('Orchestrator recovery refused')
  expect(s.board.get(s.prior.project_slug, s.card.id)?.recovery_refusal).toContain('published source changed')
  expect(s.f.world.dispatches).toHaveLength(before)
  expect(s.f.github.prs[0]!.state).toBe('OPEN')
  expect(await gitOut(host, s.f.origin, ['rev-parse', 'refs/heads/main'])).toBe(s.f.baseSha)
}, 300_000)

test('a corrupt imported recovery checkpoint refuses before the outer publisher sees the retained branch', async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const admitted = await s.dispatch()
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true)
  if (!admitted.ok) return
  // Make a real branch available for stranded-build salvage. Without it, a
  // generic checkpoint failure could appear safe only because salvage has
  // nothing to inspect, not because the recovery refusal protected the branch.
  await prepareRecoveryBranch(admitted.run, s.request.expected_head, s.f.context.runHost,
    s.f.store.orchestratorRecovery(admitted.run.id)!)
  await s.f.store.recordStageEvent(admitted.run.id, 'build-mode-state', '{invalid-recovery-state')
  const before = s.f.world.dispatches.length
  const host = s.f.context.runHost
  const publisherCalls: string[] = []
  const guardedHost = Object.assign(async (...args: Parameters<typeof host>) => {
    if (args[0][0] === 'gh' && args[0][1] === 'pr' && ['create', 'list'].includes(args[0][2] ?? '')) {
      publisherCalls.push(args[0][2]!)
    }
    return host(...args)
  }, { writesDiffOutput: true as const })
  const orch = buildTridentOrchestrator({
    with_salvage_reservation: (run, body) => s.f.store.withSalvageReservation(run, body),
    fire_workflow: async () => { throw Error('corrupt recovery state must not fire workers') },
    db_path: s.f.input.db_path, base_branch: 'main', run_host: guardedHost,
    read_run: id => s.f.store.get(id), list_stage_events: id => s.f.store.stageEvents(id),
    read_orchestrator_recovery: run => {
      readOrchestratorRecovery(s.f.store, run)
      return s.f.store.orchestratorRecovery(run.id)
    },
    record_recovery_refusal: (id, reason) => s.f.store.recordOrchestratorRecoveryRefusal(id, reason),
    sleep: async () => {},
  })
  const refused = await orch.step(admitted.run)
  expect(refused.run.phase).toBe('failed')
  expect(refused.run.failure_reason).toContain('Orchestrator recovery refused')
  expect(await s.f.store.saveIfActive(refused.run)).toBe(true)
  await buildBoardReconcileObserver(s.board, { resolveRepoWebUrl: async () => null })!(s.f.store.get(admitted.run.id)!)
  expect(s.board.get(s.prior.project_slug, s.card.id)).toMatchObject({ status: 'blocked',
    linked_run_id: admitted.run.id, recovery_refusal: refused.run.failure_reason })
  expect(publisherCalls).toEqual([])
  expect(s.f.world.dispatches).toHaveLength(before)
  expect(s.f.github.prs[0]!.state).toBe('OPEN')
  expect(await gitOut(host, s.f.origin, ['rev-parse', 'refs/heads/main'])).toBe(s.f.baseSha)
}, 300_000)

test('restart sweep still salvages an ordinary failed build with real unpushed Git work', async () => {
  const f = await fixture({ dispatchTask: 'Record a note and preserve it after a failed publish' })
  const host = await createProjectBuildHost(await f.prepare())
  host.deps.publishGate = async () => ({ kind: 'blocked', on: 'fixture proof unavailable' })
  const failedBuild = await buildRun({ mode: 'implementation', start: 'fresh', run_id: f.row.id,
    workers: host.workers, repl_provider: 'anthropic', merge_mode: 'pr' },
  host.deps, new AbortController().signal)
  expect(failedBuild).toMatchObject({ kind: 'blocked', phase: 'publish' })
  const candidate = f.store.get(f.row.id)!
  const localHead = await gitOut(f.context.runHost, f.repo, ['rev-parse', candidate.branch!])
  expect(localHead).not.toBe(f.baseSha)
  await f.store.update(candidate.id, { phase: 'failed', failure_reason: 'fixture publish failed' })
  const runHost = Object.assign(async (...args: Parameters<typeof f.context.runHost>) => {
    const argv = args[0]
    if (argv[0] === 'gh' && argv[1] === 'pr' && argv[2] === 'list' && argv.includes('--jq')) {
      const pr = f.github.prs.find(row => row.headRefName === argv[argv.indexOf('--head') + 1])
      return { ok: true, exit_code: 0, stdout: pr ? String(pr.number) : '', stderr: '' }
    }
    return f.context.runHost(...args)
  }, { writesDiffOutput: true as const })
  const orch = buildTridentOrchestrator({ fire_workflow: async () => { throw Error('sweep must not fire workers') },
    with_salvage_reservation: (run, body) => f.store.withSalvageReservation(run, body),
    db_path: f.input.db_path, base_branch: 'main', run_host: runHost, sleep: async () => {},
    recovery_salvage_protected: id => f.store.isOrchestratorRecoverySalvageProtected(id),
    persist_refire_reset: async (id, patch) => { await f.store.update(id, patch) },
    leak_preflight: async input => ({ status: 'clean', head: input.head,
      findings: [], skipped_rules: [], attempts: 0, note: 'fixture scanner' }) })
  await sweepStrandedFailures({ store: f.store, reconcile: orch.reconcile_stranded })
  expect(f.store.get(candidate.id)!.pr).toBe(1)
  expect(f.store.get(candidate.id)!.failure_reason).toContain('build survived the failure')
  expect(f.github.prs).toMatchObject([{ number: 1, state: 'OPEN', headRefName: candidate.branch }])
  expect(await gitOut(f.context.runHost, f.origin, ['rev-parse', `refs/heads/${candidate.branch}`])).toBe(localHead)
}, 300_000)

test('a crash after the authorized checkpoint import resumes the same review and task budget', async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const admitted = await s.dispatch()
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true)
  if (!admitted.ok) return
  const decision = s.f.store.orchestratorRecovery(admitted.run.id)!
  await prepareRecoveryBranch(admitted.run, s.request.expected_head, s.f.context.runHost, decision)
  s.f.input.run = admitted.run
  const beforePlan = s.f.world.dispatches.filter(call => call.role === 'plan').length
  const first = await createProjectBuildHost(await s.f.prepare())
  const append = s.f.store.appendBuildModeState.bind(s.f.store)
  let imported = false
  const crashing = spyOn(s.f.store, 'appendBuildModeState').mockImplementation(async (...args) => {
    const saved = await append(...args)
    if (!imported && saved && JSON.parse(args[2]).checkpoint?.orchestratorReplan) {
      imported = true
      throw Error('fixture process died after durable recovery import')
    }
    return saved
  })
  let firstOutcome: BuildRunOutcome | null = null
  try {
    firstOutcome = await buildRun({ mode: 'implementation', start: 'resume', run_id: admitted.run.id,
      workers: first.workers, repl_provider: 'anthropic', merge_mode: 'pr',
      executionStrategy: admitted.run.execution_strategy, owned_pr: admitted.run.published_pr!,
      taskIteration: admitted.run.task_iteration },
    first.deps, new AbortController().signal)
  } catch (error) {
    expect(String(error)).toContain('fixture process died')
  } finally { crashing.mockRestore() }
  expect(imported).toBe(true)
  expect(firstOutcome?.kind ?? 'crashed').not.toBe('merged')
  expect(s.f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(beforePlan)
  const persisted = s.f.store.stageEvents(admitted.run.id).filter(event => event.stage === 'build-mode-state')
  expect(persisted).toHaveLength(1)
  expect(JSON.parse(persisted[0]!.meta!).checkpoint).toMatchObject({ stage: 'built', round: 3,
    replansUsed: 1, reviewBaseline: 'required' })
  s.f.input.run = s.f.store.get(admitted.run.id)!
  const recovered = await createProjectBuildHost(await s.f.prepare())
  const outcome = await recovered.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(s.f, outcome)).toBe('merged')
  expect(s.f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(beforePlan + 1)
  expect(s.f.store.get(admitted.run.id)).toMatchObject({ task_iteration: 1, max_task_iterations: 4,
    max_rounds: 4, base_sha: s.request.expected_base })
  expect(s.f.store.get(s.prior.id)).toEqual(s.prior)
}, 300_000)

for (const phase of ['plan', 'build'] as const)
test(`a lost ${phase} acknowledgement during authorized re-plan resumes the armed worker once`, async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const admitted = await s.dispatch()
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true)
  if (!admitted.ok) return
  await prepareRecoveryBranch(admitted.run, s.request.expected_head, s.f.context.runHost,
    s.f.store.orchestratorRecovery(admitted.run.id)!)
  s.f.input.run = admitted.run
  const before = s.f.world.dispatches.filter(call => call.role === phase).length
  const first = await createProjectBuildHost(await s.f.prepare())
  const runner = first.workers[phase].runner
  first.workers[phase].runner = { ...runner, run: async (...args) => {
    expect((await runner.run(...args)).kind).toBe('completed')
    return { kind: 'unknown', detail: 'fixture worker finished but its acknowledgement was lost' }
  } }
  const pending = await buildRun({ mode: 'implementation', start: 'resume', run_id: admitted.run.id,
    workers: first.workers, repl_provider: 'anthropic', merge_mode: 'pr',
    executionStrategy: admitted.run.execution_strategy, owned_pr: admitted.run.published_pr!,
    taskIteration: admitted.run.task_iteration },
  first.deps, new AbortController().signal)
  expect(pending).toMatchObject({ kind: 'unknown', phase })
  expect(s.f.world.dispatches.filter(call => call.role === phase)).toHaveLength(before + 1)
  const state = s.f.store.stageEvents(admitted.run.id).filter(event => event.stage === 'build-mode-state').at(-1)!
  expect(JSON.parse(state.meta!).checkpoint.pending).toMatchObject({ phase })
  s.f.input.run = s.f.store.get(admitted.run.id)!
  const recovered = await createProjectBuildHost(await s.f.prepare())
  const outcome = await recovered.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(s.f, outcome)).toBe('merged')
  expect(s.f.world.dispatches.filter(call => call.role === phase)).toHaveLength(before + 1)
  expect(s.f.store.get(admitted.run.id)).toMatchObject({ task_iteration: 1,
    max_task_iterations: 4, max_rounds: 4, base_sha: s.request.expected_base })
  expect(s.f.store.get(s.prior.id)).toEqual(s.prior)
}, 300_000)

test('a real remote move after launch setup but before the re-planner dispatch is durably refused', async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const admitted = await s.dispatch()
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true)
  if (!admitted.ok) return
  await prepareRecoveryBranch(admitted.run, s.request.expected_head, s.f.context.runHost,
    s.f.store.orchestratorRecovery(admitted.run.id)!)
  s.f.input.run = admitted.run
  const before = s.f.world.dispatches.length
  const host = await createProjectBuildHost(await s.f.prepare())
  const prepare = host.deps.prepareWork
  let movedAtWorkerBoundary = false
  host.deps.prepareWork = async (request, context) => {
    if (!movedAtWorkerBoundary && request.role === 'plan') {
      movedAtWorkerBoundary = true
      await gitOut(s.f.context.runHost, s.f.repo, ['push', '--force', 'origin',
        `${s.f.baseSha}:refs/heads/${s.prior.branch}`])
    }
    return prepare(request, context)
  }
  const outcome = await buildRun({ mode: 'implementation', start: 'resume', run_id: admitted.run.id,
    workers: host.workers, repl_provider: 'anthropic', merge_mode: 'pr',
    executionStrategy: admitted.run.execution_strategy, owned_pr: admitted.run.published_pr!,
    taskIteration: admitted.run.task_iteration }, host.deps, new AbortController().signal)
  expect(movedAtWorkerBoundary).toBe(true)
  expect(outcome.kind).toBe('unknown')
  expect(s.f.world.dispatches).toHaveLength(before)
  const refusal = s.f.db.prepare<{ refusal: string | null }, [string]>(
    'SELECT refusal FROM code_trident_orchestrator_recoveries WHERE run_id = ?').get(admitted.run.id)?.refusal
  expect(refusal).toContain('before worker dispatch')
  await s.f.store.update(admitted.run.id, { phase: 'failed', failure_reason: refusal ?? null })
  await buildBoardReconcileObserver(s.board, { resolveRepoWebUrl: async () => null })!(s.f.store.get(admitted.run.id)!)
  expect(s.board.get(s.prior.project_slug, s.card.id)).toMatchObject({ status: 'blocked',
    linked_run_id: admitted.run.id, recovery_refusal: refusal })
  expect(s.f.github.prs[0]!.state).toBe('OPEN')
  expect(await gitOut(s.f.context.runHost, s.f.origin, ['rev-parse', 'refs/heads/main'])).toBe(s.f.baseSha)
}, 300_000)

test('an ordinary dispatch cannot turn the same rejected checkpoint into an authorized re-plan', async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  await s.board.detachRun(s.prior.project_slug, s.prior.id, 'failed')
  const ordinary = await dispatchBoardBoundBuild({ task: s.prior.task, board_item_id: s.card.id }, s.deps)
  expect(ordinary.ok, JSON.stringify(ordinary)).toBe(true)
  if (!ordinary.ok) return
  expect(ordinary.run).toMatchObject({ inner_checkpoint: null, inner_checkpoint_head: null,
    task_iteration: 1, max_task_iterations: 4 })
  expect(s.f.store.orchestratorRecovery(ordinary.run.id)).toBeNull()
  expect(s.f.store.get(s.prior.id)).toEqual(s.prior)
}, 300_000)

test('only a live project-chat authority can race for the one-use rejected-head claim', async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const forged = await dispatchOrchestratorRecovery(s.request,
    { authority: {} as never, project_id: s.f.context.projectId, call_id: 'forged' }, s.deps)
  expect(forged.ok).toBe(false)
  expect(s.board.get(s.prior.project_slug, s.card.id)?.recovery_refusal).toBeNull()
  const [first, second] = await Promise.all([s.dispatch(), s.dispatch()])
  const admitted = [first, second].filter(result => result.ok)
  expect(admitted).toHaveLength(1)
  const run = admitted[0]
  if (!run?.ok) return
  expect(s.f.store.orchestratorRecovery(run.run.id)?.request).toEqual(s.request)
  expect(s.f.db.prepare<{ n: number }, [string]>(
    'SELECT COUNT(*) AS n FROM code_trident_orchestrator_recoveries WHERE source_run_id = ?')
    .get(s.prior.id)!.n).toBe(1)
  expect(s.board.get(s.prior.project_slug, s.card.id)).toMatchObject({ status: 'in_progress',
    linked_run_id: run.run.id, task_iteration: 1, max_task_iterations: 4 })
  expect(s.f.store.get(s.prior.id)).toEqual(s.prior)
}, 300_000)

for (const progress of ['repeated', 'worse', 'distinct-decreasing'] as const)
test(`authorized re-plan keeps its prior review baseline: ${progress}`, async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const admitted = await s.dispatch()
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true)
  if (!admitted.ok) return
  const oldPlan = s.f.world.dispatches.filter(call => call.role === 'plan').length
  const oldBuild = s.f.world.dispatches.filter(call => call.role === 'build').length
  const oldFix = s.f.world.dispatches.filter(call => call.role === 'fix').length
  s.f.world.blockersByRound = progress === 'worse' ? [0, 2, 2, 3] : [0, 2, 2, 1]
  s.f.world.repeatFirstFinding = progress === 'repeated'
  const outcome = await launchAuthorizedRecovery(s, admitted.run)
  expect(s.f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(oldPlan + 1)
  expect(s.f.world.dispatches.filter(call => call.role === 'build')).toHaveLength(oldBuild + 1)
  expect(s.f.store.get(admitted.run.id)).toMatchObject({ base_sha: s.request.expected_base,
    task_iteration: 1, max_task_iterations: 4, max_rounds: 4 })
  const firstState = s.f.store.stageEvents(admitted.run.id)
    .find(event => event.stage === 'build-mode-state')!
  expect(JSON.parse(firstState.meta!).checkpoint).toMatchObject({ stage: 'built', round: 3,
    replansUsed: 1, reviewBaseline: 'required',
    previousReview: s.checkpoint.reviewStop.current,
    orchestratorReplan: { direction: s.request.direction } })
  if (progress === 'distinct-decreasing') {
    expect(outcome.kind, why(s.f, outcome)).toBe('merged')
    expect(s.f.world.dispatches.filter(call => call.role === 'fix')).toHaveLength(oldFix + 1)
    expect(s.f.github.prs[0]!.state).toBe('MERGED')
    expect(await gitOut(s.f.context.runHost, s.f.origin, ['rev-parse', 'refs/heads/main'])).not.toBe(s.f.baseSha)
  } else {
    expect(outcome, why(s.f, outcome)).toMatchObject({ kind: 'blocked', phase: 'review',
      reviewStop: { trigger: progress === 'repeated' ? 'repeat-finding' : 'no-progress' } })
    expect(s.f.world.dispatches.filter(call => call.role === 'fix')).toHaveLength(oldFix)
    expect(s.f.github.prs[0]!.state).toBe('OPEN')
    expect(await gitOut(s.f.context.runHost, s.f.origin, ['rev-parse', 'refs/heads/main'])).toBe(s.f.baseSha)
  }
}, 300_000)

for (const fault of ['moved-head', 'moved-base-name', 'wrong-repository'] as const)
test(`a ${fault} after admission refuses at launch without workers and keeps the card BLOCKED`, async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const admitted = await s.dispatch()
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true)
  if (!admitted.ok) return
  const before = s.f.world.dispatches.length
  const sourceEvents = s.f.store.stageEvents(s.prior.id)
  if (fault === 'moved-head') {
    await gitOut(s.f.context.runHost, s.f.repo, ['push', '--force', 'origin',
      `${s.f.baseSha}:refs/heads/${s.prior.branch}`])
  } else if (fault === 'moved-base-name') {
    s.f.github.prs[0]!.baseRefName = 'different-base'
  } else {
    const host = s.f.context.runHost
    s.f.context.runHost = Object.assign(async (...args: Parameters<typeof host>) => {
      const result = await host(...args)
      if (args[0][0] === 'gh' && args[0].includes('view') && result.ok) {
        return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout),
          url: 'https://github.com/other/project/pull/1' }) }
      }
      return result
    }, { writesDiffOutput: true as const })
  }
  const orch = buildTridentOrchestrator({
    with_salvage_reservation: (run, body) => s.f.store.withSalvageReservation(run, body),
    fire_workflow: async () => { throw new Error('recovery launch must refuse before any worker') },
    db_path: s.f.input.db_path, base_branch: 'main',
    run_host: Object.assign(s.f.context.runHost, { writesDiffOutput: true as const }),
    read_run: id => s.f.store.get(id), list_stage_events: id => s.f.store.stageEvents(id),
    read_orchestrator_recovery: run => {
      readOrchestratorRecovery(s.f.store, run)
      return s.f.store.orchestratorRecovery(run.id)
    },
    record_recovery_refusal: (id, reason) => s.f.store.recordOrchestratorRecoveryRefusal(id, reason),
    sleep: async () => {},
  })
  const refused = await orch.step(admitted.run)
  expect(refused.run.phase).toBe('failed')
  expect(refused.run.failure_reason).toContain('Orchestrator recovery refused')
  expect(await s.f.store.saveIfActive(refused.run)).toBe(true)
  const reconcile = buildBoardReconcileObserver(s.board, { resolveRepoWebUrl: async () => null })!
  await reconcile(s.f.store.get(admitted.run.id)!)
  expect(s.board.get(s.prior.project_slug, s.card.id)).toMatchObject({ status: 'blocked',
    linked_run_id: admitted.run.id, task_iteration: 1, max_task_iterations: 4,
    recovery_refusal: expect.stringContaining('published source changed') })
  expect(s.f.store.get(s.prior.id)).toEqual(s.prior)
  expect(s.f.store.stageEvents(s.prior.id)).toEqual(sourceEvents)
  expect(s.f.world.dispatches).toHaveLength(before)
  expect(s.f.github.prs[0]!.state).toBe('OPEN')
  expect(await gitOut(s.f.context.runHost, s.f.origin, ['rev-parse', 'refs/heads/main'])).toBe(s.f.baseSha)
}, 300_000)

test.each([false, true])('native child durable ownership follows validated consuming results (malformed=%s)', async malformedNativeTrailer => {
  const f = await fixture({ malformedNativeTrailer })
  const outcome = await drive(f)
  const children = f.admission.listLeases('liveChild')
  if (malformedNativeTrailer) {
    expect(outcome.kind).toBe('unknown')
    expect(children).toHaveLength(1)
    await f.store.update(f.row.id, { phase: 'failed' })
    await f.admission.releaseBuild(null, f.row.id)
    const reopened = ProjectDb.open(join(f.dir, 'project.db'))
    cleanups.push(() => reopened.close())
    const restarted = new ProjectAdmission({ db: reopened, ownerHandle: 'e2e-owner', bootId: 'restart-child' })
    await reconcileBuildLeases({ admission: restarted, runs: new TridentRunStore(reopened), projectIdForRun: () => null })
    expect(restarted.listLeases('liveChild')).toEqual(children)
  } else {
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(children).toEqual([])
  }
}, 120_000)

async function drive(f: Awaited<ReturnType<typeof fixture>>): Promise<ProjectBuildOutcome> {
  const options = await f.prepare()
  const host = await createProjectBuildHost(options)
  return host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
}

/** Model the ORIGINAL pre-v5 dispatch using the existing low-level transport.
 * This fixture-only historical writer establishes real armed request evidence;
 * current project dispatch must never authorize this fresh legacy request. */
function historicalPlannerTransport(f: Awaited<ReturnType<typeof fixture>>, options: Awaited<ReturnType<typeof f.prepare>>, onDispatch = () => {}) {
  const trailer = projectBuildTrailerDecoder(() => f.store.get(f.row.id))
  const state = join(f.context.stateRoot, f.row.id)
  const execute = literalWorker(f.world)
  const historical = f.context.provider === 'anthropic'
    ? claudeInReplRunner({ state_dir: state, topic_id: 'historical', spec: { tools: [], model_preference: [] },
      composeActingTurn: async (_topic, spec) => { await execute('Execute the prompt in this JSON dispatch specification: ' + JSON.stringify(spec)); return '' },
      decodeTrailer: (bytes, request) => decodeProjectTrailer(bytes, request, trailer) })
    : createClaudeHeadlessRunner({ env: f.context.env, cwd: options.workers.plan.request.cwd, state_dir: state, schemas: trailer.schemas })
  const original = f.context.provider === 'anthropic' ? options.substrate.inRepl! : options.substrate.headless.anthropic!
  const wrapper = { ...original, run: (request: BoundedWorkRequest, placement: 'in-repl' | 'headless', signal: AbortSignal) => {
    if (request.role !== 'plan' || request.tools !== 'edit-and-run') return original.run(request, placement, signal)
    expect(request.step_id.startsWith(`${f.row.id}:`)).toBe(true)
    expect(request.step_id.endsWith(':plan:0')).toBe(true)
    onDispatch()
    return historical.run(request, placement, signal)
  } }
  if (f.context.provider === 'anthropic') options.substrate.inRepl = wrapper
  else options.substrate.headless.anthropic = wrapper
}

/** Reconstruct the admitted pre-v6 file-publication instructions, independent
 * of the current producer. These historical bytes must remain recoverable. */
function historicalPlannerBrief(current: string): string {
  const start = current.indexOf('\n\nCLOSED PLANNER RESULT.')
  const end = current.indexOf('\n\n' + JSON.stringify(PLAN_SCHEMA), start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const publication = [
    'Write your result file as a JSON object with EXACTLY these five fields:',
    '  "schema", "run_id", "step_id"  — copy each verbatim from the host context: `request.result.schema`, `request.run_id`, `request.step_id`. Do not invent or reformat them.',
    '  "kind"   — "completed" when you finished the role, or "blocked" when you could not.',
    '  "result" — when completed: { head, diff, pr, payload }. Omit when blocked.',
    'When blocked, add "on": a non-empty sentence saying what stopped you. Report blocked rather than inventing a result; a fabricated result is worse than a stopped run.',
    'The completed result must satisfy this outer snapshot contract. Copy `snapshot.pr` from the host context unchanged: null or { "number": positive integer, "head": string, "state": "OPEN" | "CLOSED" | "MERGED" }. Never replace it with a number or URL. The forge payload field `result.payload.prNumber` is separately a number or null; it does not replace `result.pr`. Measure head and diff for the resulting revision; the host independently checks the claim.',
    JSON.stringify(PROJECT_SNAPSHOT_SCHEMA),
    '`result.payload` must satisfy the plan trailer contract below. Read the host context for the measured snapshot.',
  ].join('\n\n')
  return (current.slice(0, start) + '\n\n' + publication + current.slice(end))
    .replace('Never publish a branch or merge; the host owns repository publication.', 'Never publish or merge; the host owns those actions.')
}

async function historicalV4Planner(f: Awaited<ReturnType<typeof fixture>>, options: Awaited<ReturnType<typeof f.prepare>>, onDispatch = () => {}) {
  const worker = options.workers.plan
  const path = worker.request.brief.path.replace('strategy-v6', 'strategy-v4')
  const brief = historicalPlannerBrief(await readFile(worker.request.brief.path, 'utf8'))
  await writeFile(path, brief)
  worker.request = { ...worker.request, tools: 'edit-and-run', network: true, brief: { path, integrity: briefIntegrity(brief) } }
  historicalPlannerTransport(f, options, onDispatch)
  return options
}

for (const phase of ['build', 'review'] as const) test.each(['exact', 'missing', 'foreign'] as const)(
  `legacy planner bindings survive original Codex headless ${phase} reservation: %s`, async evidence => {
  const f = await fixture({ codexReview: 'valid' })
  f.input.phase_models = { ...f.input.phase_models, [phase === 'build' ? 'build' : 'review_adversarial']: { model: 'sol' } }
  const options = await historicalV4Planner(f, await f.prepare())
  const env = { ...f.context.env, CODEX_HOME: f.input.codex_home! }
  const executions = join(f.dir, 'wrapper-executions')
  const script = join(f.dir, 'fixture-codex-build.sh')
  const diff = join(f.dir, 'fixture-codex.diff')
  await writeFile(diff, '')
  await writeFile(script, `#!/bin/bash\nprintf 'executed\\n' >> ${JSON.stringify(executions)}\nprintf 'NEUTRON_CODEX_BUILD_HEAD=${f.baseSha}\\nNEUTRON_CODEX_BUILD_DIFF=${diff}\\nNEUTRON_CODEX_BUILD_PR=\\n' > "$NEUTRON_CODEX_BUILD_TRAILER_FILE"\nprintf '%s\\n' '{"type":"thread.started","thread_id":"fixture-headless"}' '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'\n`)
  const build = createCodexHeadlessRunner({ env, buildScript: script, probe: { ok: true } })
  if (phase === 'build') {
    const transport = options.substrate.headless['openai-codex']!
    options.substrate.headless['openai-codex'] = { ...transport,
      run: (request, placement, signal) => request.role === 'build' ? build.run(request, placement, signal) : transport.run(request, placement, signal) }
  }
  const first = await createProjectBuildHost(options)
  const original = first.workers[phase].runner
  first.workers[phase].runner = { ...original, run: async (...args) => {
    expect((await original.run(...args)).kind).toBe('completed')
    return { kind: 'unknown', detail: 'Historical completed headless acknowledgement lost' }
  } }
  expect(await first.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal))
    .toMatchObject({ kind: 'unknown', phase })
  const pending = lastCheckpoint(f).pending as { recovery: { request: BoundedWorkRequest } }
  const request = pending.recovery.request
  const reservation = codexHeadlessReservation(request, env)
  const bytes = await readFile(reservation.path, 'utf8')
  expect(bytes).toBe(reservation.identity + '\n#dispatch-armed\n')
  expect(bytes).not.toBe(JSON.stringify(request) + '\n#dispatch-armed\n')
  if (evidence !== 'exact') {
    if (evidence === 'missing') await rm(reservation.path)
    else await writeFile(reservation.path, bytes.replace(request.model_id, 'foreign-model'))
    const uncertain = await createProjectBuildHost(await f.prepare())
    expect(await uncertain.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal))
      .toMatchObject({ kind: 'unknown', phase })
    await writeFile(reservation.path, bytes)
  }
  const resumedOptions = await f.prepare()
  expect(resumedOptions.workers.plan.request.tools).toBe('edit-and-run')
  const transport = resumedOptions.substrate.headless['openai-codex']!
  let recovered = 0
  resumedOptions.substrate.headless['openai-codex'] = { ...transport, recover: async (observed, placement, signal) => {
    expect(observed).toEqual(request)
    const result = await (phase === 'build' ? build : transport).recover!(observed, placement, signal)
    expect(result.kind).toBe('completed')
    recovered++
    // Stop at the tested recovery boundary; this fixture is not acceptance proof.
    return { kind: 'blocked', on: 'Fixture observed exact original headless recovery' }
  } }
  const resumed = await createProjectBuildHost(resumedOptions)
  expect(await resumed.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal))
    .toMatchObject({ kind: 'blocked', phase, on: 'Fixture observed exact original headless recovery' })
  expect(recovered).toBe(1)
  expect(f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(1)
  if (phase === 'build') expect(await readFile(executions, 'utf8')).toBe('executed\n')
  else expect((await readFile(f.codexCalls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    .filter(call => call.request.step_id === request.step_id)).toHaveLength(1)
}, 60_000)

test('missing project CI setup refuses before spending work, then an explicit binding completes the same run', async () => {
  const f = await fixture()
  const declaration = join(f.dir, 'project-repos.json')
  await rm(declaration)
  await expect(drive(f)).rejects.toThrow('requires ciWorkflow for selected repo "project" in project-repos.json')
  expect(f.commands).toEqual([])
  expect(f.world.dispatches).toEqual([])
  expect(f.context.attempts.list(f.row.id)).toEqual([])
  expect(f.store.get(f.row.id)!.worktree).toBeNull()
  await writeFile(declaration, JSON.stringify({
    repos: [{ name: 'project', path: 'code', remote: null, ciWorkflow: 'ci.yml' }], default: 'project',
  }))
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.github.prs[0]!.state).toBe('MERGED')
  expect(dispatchRoles(f.world)).toEqual(['plan', 'build', 'review', 'review', 'synthesis'])
}, 60_000)

test.each(['red', 'moved-head', 'malformed-configuration'] as const)(
  'explicit project CI binding preserves readiness refusal: %s', async fault => {
    const f = await fixture()
    const runHost = f.context.runHost
    f.context.runHost = async (...args) => {
      const [argv] = args
      const observed = await runHost(...args)
      if (fault === 'moved-head' && argv[0] === 'gh' && argv.at(-1) === 'headRefOid,mergeable') {
        return { ...observed, stdout: JSON.stringify({ headRefOid: 'f'.repeat(40), mergeable: 'MERGEABLE' }) }
      }
      if (fault === 'malformed-configuration' && argv[0] === 'gh' && argv[2]?.includes('/protection/required_status_checks')) {
        return { ...observed, stdout: '{}' }
      }
      return observed
    }
    if (fault === 'red') f.github.checkRuns.check_runs[0]!.conclusion = 'FAILURE'
    const outcome = await drive(f)
    expect(outcome.kind, why(f, outcome)).toBe(fault === 'red' ? 'blocked' : 'unknown')
    expect(f.github.prs[0]!.state).toBe('OPEN')
    expect(f.commands.some(argv => argv[0] === 'gh' && argv[2] === 'merge')).toBe(false)
    if (fault === 'red') {
      // Settled red enters the existing review/fix path with its CI veto intact.
      expect(dispatchRoles(f.world)).toContain('review')
    } else expect(dispatchRoles(f.world)).toEqual(['plan', 'build'])
  }, 60_000)

test.each(['draft', 'suggestion', 'busy', 'unreadable', 'empty'] as const)('adopted project composer %s preserves input or completes the build through Herdr', async state => {
  const { HerdrHost } = await import('@neutronai/runtime/adapters/claude-code/persistent/herdr-host.ts')
  const { FakeHerdrServer } = await import('@neutronai/runtime/adapters/claude-code/persistent/__tests__/herdr-fake-server.ts')
  const f = await fixture()
  f.register()
  const session = (await pool.get(f.key))!
  const worker = session.child.submitLine!
  const server = new FakeHerdrServer()
  let draft = state === 'draft' ? 'unsent owner text' : ''
  const original = draft
  const displayed = state === 'suggestion' ? '\x1b[2msuggested continuation\x1b[22m' : draft
  server.screen = `────────\n❯ ${displayed}\n────────\n${state === 'busy' ? 'Working (esc to interrupt)' : '? for shortcuts'}`
  const originalScreen = server.screen
  server.readFails = state === 'unreadable'
  const submitted: string[] = []
  let pasted = ''
  const host = new HerdrHost({ connect: async () => ({ call: async (method, params) => {
    const result = await server.call(method, params)
    if (method === 'pane.send_text') {
      pasted = String(params?.text).replace(/^\x1b\[200~/, '').replace(/\x1b\[201~$/, '')
      draft += pasted
    }
    if (method === 'pane.send_keys') {
      submitted.push(draft)
      draft = ''
      // The terminal records the entire submitted composer; the model seam
      // remains the fixture's literal worker over the host's dispatch payload.
      await worker(pasted)
    }
    return result
  } }), pollIntervalMs: 1000 })
  const child = await host.attach(server.paneId, { cwd: session.cwd, env: {} })
  cleanups.push(() => child.detach?.())
  pool.set(f.key, Promise.resolve({ ...session, child } as ReplSession))
  const outcome = await drive(f)
  if (state === 'empty') {
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(submitted.length).toBeGreaterThan(0)
    expect(submitted.every(line => line.startsWith('Execute the prompt in this JSON dispatch specification: '))).toBe(true)
  } else {
    expect(outcome).toMatchObject({ kind: 'blocked', on: expect.stringContaining('dispatch was not submitted') })
    expect(submitted).toEqual([])
    expect(server.delivered.filter(call => call.method === 'pane.send_text' || call.method === 'pane.send_keys')).toEqual([])
    expect(draft).toBe(original)
    expect(server.screen).toBe(originalScreen)
    expect(f.world.dispatches).toEqual([])
    expect(f.admission.listLeases('liveChild')).toEqual([])
  }
}, 60_000)

test.each(['missing', 'replayed'] as const)('published branch preservation consumes fresh build with %s earlier work', async mode => {
  const f = await fixture()
  const git = async (repo: string, args: string[]) => {
    const result = await spawnCapture(['git', '-C', repo, ...args], repo)
    expect(result.ok, result.stderr).toBe(true)
    return result.stdout.trim()
  }
  const prepared = await f.prepare()
  const row = f.store.get(f.row.id)!
  const priorTree = join(f.dir, 'prior-work')
  await git(f.repo, ['worktree', 'add', '--detach', priorTree, f.baseSha])
  await writeFile(join(priorTree, 'EARLIER.md'), 'Previously published task\n')
  await git(priorTree, ['add', 'EARLIER.md'])
  await git(priorTree, ['commit', '-m', 'Earlier task'])
  const prior = await git(priorTree, ['rev-parse', 'HEAD'])
  await git(f.repo, ['push', 'origin', `${prior}:refs/heads/${row.branch}`])
  const host = await createProjectBuildHost(prepared)
  if (mode === 'replayed') {
    const runner = host.workers.build.runner
    host.workers.build.runner = { ...runner, run: async (...args) => {
      await git(row.worktree!, ['commit', '--allow-empty', '-m', 'Fresh dispatch foundation'])
      await git(row.worktree!, ['cherry-pick', prior])
      const head = await git(row.worktree!, ['rev-parse', 'HEAD'])
      expect((await spawnCapture(['git', '-C', f.repo, 'merge-base', '--is-ancestor', prior, head], f.repo)).exit_code).toBe(1)
      return runner.run(...args)
    } }
  }
  const result = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  if (mode === 'missing') {
    expect(result, why(f, result)).toMatchObject({ kind: 'unknown', phase: 'publish', detail: expect.stringContaining('discard previously published work') })
    expect(await git(f.repo, ['ls-remote', '--heads', 'origin', `refs/heads/${row.branch}`])).toStartWith(prior)
    expect(f.commands.some(argv => argv[0] === 'gh' && argv.includes('create'))).toBe(false)
  } else {
    expect(result.kind, why(f, result)).toBe('merged')
    expect(await git(f.origin, ['show', 'refs/heads/main:EARLIER.md'])).toBe('Previously published task')
  }
}, 120_000)

test('fake GitHub projection freshly resolves each exact ref and preserves missing refs and pinned merge', async () => {
  const f = await fixture()
  const git = (cwd: string, args: string[]) => gitOut(spawnCapture, cwd, args)
  const moved = await git(f.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit-tree', `${f.baseSha}^{tree}`, '-p', f.baseSha, '-m', 'fixture moved head'])
  await git(f.origin, ['update-ref', 'refs/heads/topic', f.baseSha])
  f.github.prs.push({ number: 1, state: 'OPEN', baseRefName: 'main', headRefName: 'topic' })
  const fields = 'number,state,headRefName,baseRefName,baseRefOid,isCrossRepository,headRefOid,mergeable,isDraft'
  const view = async () => JSON.parse((await f.github.handle(['gh', 'pr', 'view', '1', '--json', fields])).stdout)
  expect(await view()).toEqual({ number: 1, state: 'OPEN', headRefName: 'topic', baseRefName: 'main',
    baseRefOid: f.baseSha, isCrossRepository: false, headRefOid: f.baseSha, mergeable: 'MERGEABLE', isDraft: false })
  await git(f.repo, ['push', 'origin', `${moved}:refs/heads/topic`])
  expect((await view()).headRefOid).toBe(moved)
  expect((await view()).baseRefOid).toBe(f.baseSha)
  await git(f.origin, ['update-ref', 'refs/heads/main', moved])
  expect((await view()).baseRefOid).toBe(moved)
  await git(f.origin, ['update-ref', '-d', 'refs/heads/topic'])
  // A descendant must never be borrowed as the missing branch's value.
  await git(f.origin, ['update-ref', 'refs/heads/topic/child', moved])
  expect(await view()).toMatchObject({ baseRefOid: moved, headRefOid: '' })
  await git(f.origin, ['update-ref', '-d', 'refs/heads/main'])
  expect(await view()).toMatchObject({ baseRefOid: '', headRefOid: '' })
  await git(f.origin, ['update-ref', '-d', 'refs/heads/topic/child'])
  await git(f.origin, ['update-ref', 'refs/heads/topic', moved])
  expect(await view()).toMatchObject({ baseRefOid: '', headRefOid: moved })
  await git(f.origin, ['update-ref', 'refs/heads/main', f.baseSha])
  expect((await f.github.handle(['gh', 'pr', 'merge', '1', '--match-head-commit', f.baseSha])).ok).toBe(false)
  expect(await git(f.origin, ['rev-parse', 'refs/heads/main'])).toBe(f.baseSha)
  expect(f.github.prs[0]!.state).toBe('OPEN')
  expect((await f.github.handle(['gh', 'pr', 'merge', '1', '--match-head-commit', moved])).ok).toBe(true)
  expect(await git(f.origin, ['rev-parse', 'refs/heads/main'])).toBe(moved)
  expect(f.github.prs[0]!.state).toBe('MERGED')
})

test('a pre-fire failed recovery successor cannot be re-dispatched as an ordinary build', async () => {
  const s = await rejectedHeadForOrchestratorRecovery()
  const admitted = await s.dispatch()
  expect(admitted.ok, JSON.stringify(admitted)).toBe(true)
  if (!admitted.ok) return
  const originalHost = s.f.context.runHost
  await prepareRecoveryBranch(admitted.run, s.request.expected_head, originalHost,
    s.f.store.orchestratorRecovery(admitted.run.id)!)
  const publisherCalls: string[] = []
  let ancestryFailed = false
  const guardedHost = Object.assign(async (...args: Parameters<typeof originalHost>) => {
    const argv = args[0]
    if ((argv[0] === 'gh' && argv[1] === 'pr' && (argv[2] === 'create' || (ancestryFailed && argv[2] === 'list')))
      || (argv[0] === 'git' && argv.includes('push'))) publisherCalls.push(argv.join(' '))
    // Recovery's own base ancestry has already passed. Fail the ordinary
    // launch containment probe, after both exact-head probes, and move origin
    // so an accidental salvage publisher has real work it would try to push.
    if (argv.includes('merge-base') && argv.includes('--is-ancestor')
      && argv.at(-2) === s.request.expected_head && argv.at(-1) === s.request.expected_base) {
      if (!ancestryFailed) await gitOut(originalHost, s.f.repo, ['push', '--force', 'origin',
        `${s.f.baseSha}:refs/heads/${s.prior.branch}`])
      ancestryFailed = true
      return { ok: false, exit_code: 128, stdout: '', stderr: 'fixture ancestry object unreadable' }
    }
    return originalHost(...args)
  }, { writesDiffOutput: true as const })
  const orch = buildTridentOrchestrator({
    with_salvage_reservation: (run, body) => s.f.store.withSalvageReservation(run, body),
    fire_workflow: async () => { throw Error('generic pre-fire recovery refusal must not fire') },
    db_path: s.f.input.db_path, base_branch: 'main', run_host: guardedHost, sleep: async () => {},
    read_run: id => s.f.store.get(id), list_stage_events: id => s.f.store.stageEvents(id),
    read_orchestrator_recovery: run => {
      readOrchestratorRecovery(s.f.store, run)
      return s.f.store.orchestratorRecovery(run.id)
    },
    record_recovery_refusal: (id, reason) => s.f.store.recordOrchestratorRecoveryRefusal(id, reason),
    recovery_salvage_protected: id => s.f.store.isOrchestratorRecoverySalvageProtected(id),
  })
  const beforeDispatches = s.f.world.dispatches.length
  const refused = await orch.step(admitted.run)
  expect(ancestryFailed).toBe(true)
  expect(refused.run.phase).toBe('failed')
  expect(refused.run.failure_reason).toStartWith('trident infra:')
  expect(refused.run.failure_reason).toContain('ancestry is UNKNOWN')
  expect(publisherCalls).toEqual([])
  expect(await s.f.store.saveIfActive(refused.run)).toBe(true)
  // Startup must protect the successor even before the card observer has
  // materialized a refusal string. The durable claim is sufficient evidence.
  await sweepStrandedFailures({ store: s.f.store, reconcile: orch.reconcile_stranded })
  expect(publisherCalls).toEqual([])
  const card = await s.board.detachRun(s.prior.project_slug, admitted.run.id, 'failed')
  expect(card).toMatchObject({ status: 'blocked', linked_run_id: admitted.run.id,
    recovery_refusal: expect.stringContaining('ancestry is UNKNOWN') })
  await sweepStrandedFailures({ store: s.f.store, reconcile: orch.reconcile_stranded })
  await orch.reconcile_stranded(s.f.store.get(admitted.run.id)!)
  expect(publisherCalls).toEqual([])
  expect(s.f.store.orchestratorRecovery(admitted.run.id)?.request).toEqual(s.request)
  expect(await gitOut(originalHost, s.f.origin, ['rev-parse', `refs/heads/${s.prior.branch}`])).toBe(s.f.baseSha)
  // Even an explicit move to upcoming cannot turn a consumed one-use recovery
  // into an unbound ordinary review of the same rejected head.
  await s.board.update(s.prior.project_slug, s.card.id, { status: 'upcoming' })
  const before = s.f.db.prepare<{ n: number }, []>('SELECT COUNT(*) AS n FROM code_trident_runs').get()!.n
  const ordinary = await dispatchBoardBoundBuild({ task: s.prior.task, board_item_id: s.card.id }, s.deps)
  expect(ordinary).toMatchObject({ ok: false, code: 'card_blocked' })
  expect(s.f.db.prepare<{ n: number }, []>('SELECT COUNT(*) AS n FROM code_trident_runs').get()!.n).toBe(before)
  expect(s.f.world.dispatches).toHaveLength(beforeDispatches)
  expect(s.f.github.prs[0]!.state).toBe('OPEN')
}, 300_000)

test('codegen_cancel stops the actual host suite and its detached test child without approving the run', async () => {
  const f = await fixture()
  const sibling = await fixture()
  // Exercise the production process runner, not the injected fixture host.
  delete f.context.runSuite
  delete sibling.context.runSuite
  const options = await f.prepare()
  const siblingOptions = await sibling.prepare()
  const cwd = options.workers.build.request.cwd
  const root = join(f.dir, 'suite-processes')
  const siblingRoot = join(sibling.dir, 'suite-processes')
  await mkdir(root)
  await mkdir(siblingRoot)
  const program = `import os, pathlib, signal, subprocess, sys, time
root = pathlib.Path(sys.argv[1])
role = sys.argv[2]
child = subprocess.Popen([sys.executable, __file__, str(root), 'child'], start_new_session=True) if role == 'parent' else None
signal.signal(signal.SIGTERM, signal.SIG_IGN)
(root / (role + '.pid')).write_text(str(os.getpid()))
deadline = time.monotonic() + 15
count = 0
while not (root / 'release').exists() and time.monotonic() < deadline:
    requested = (root / (role + '.probe')).exists()
    count += 1
    pending = root / (role + '.pending')
    pending.write_text(str(count))
    pending.replace(root / (role + '.heartbeat'))
    if requested:
        pending.write_text(str(count))
        pending.replace(root / (role + '.ack'))
        (root / (role + '.probe')).unlink()
    time.sleep(0.02)
if child:
    child.wait()
`
  for (const [suiteCwd, suiteRoot] of [[cwd, root], [siblingOptions.workers.build.request.cwd, siblingRoot]] as const) {
    await writeFile(join(suiteCwd, 'scripts', 'ci', 'cancellable-suite.py'), program)
    await writeFile(join(suiteCwd, 'scripts', 'ci', 'suite.sh'),
      `#!/usr/bin/env bash\nexec python3 scripts/ci/cancellable-suite.py '${suiteRoot.replaceAll("'", "'\\''")}' parent\n`)
  }
  const host = await createProjectBuildHost(options)
  const targetSignal = new AbortController(), siblingSignal = new AbortController()
  await sibling.store.update(sibling.row.id, { phase: 'task-build' })
  let settled = false
  const running = host.run({ mode: 'implementation', start: 'fresh' }, targetSignal.signal)
    .finally(() => { settled = true })
  const siblingRunning = runHostSuite({
    argv: ['python3', 'scripts/ci/cancellable-suite.py', siblingRoot, 'parent'],
    cwd: siblingOptions.workers.build.request.cwd, timeoutMs: 20_000, signal: siblingSignal.signal,
    isRunActive: () => sibling.store.get(sibling.row.id)?.phase === 'task-build',
  })
    .then(outcome => ({ outcome }), error => ({ error }))
  const heartbeat = async (suiteRoot: string, role: string, suffix = 'heartbeat') => {
    try {
      const value = Number(await readFile(join(suiteRoot, `${role}.${suffix}`), 'utf8'))
      return Number.isInteger(value) && value > 0 ? value : undefined
    } catch { return undefined }
  }
  // Ensure the original regression also cleans its deliberately resistant children.
  try {
    await until(async () => (await heartbeat(root, 'child') ?? 0) > 2
      && (await heartbeat(siblingRoot, 'child') ?? 0) > 2 || undefined, 400, 10)
    const cancel = routeCodegenCancel({ cancel: async ({ task_id }: { task_id: string }) => { throw new CodegenTaskNotFoundError(task_id) } } as unknown as CodegenOrchestrator,
      f.store, 'fixture-owner', buildTridentTerminator({ store: f.store }))
    const nativeLeases = f.admission.listLeases('liveChild')
    expect(await cancel.cancel({ task_id: f.row.id })).toMatchObject({ cancelled: true, phase: 'stopped' })
    await until(() => settled || undefined, 400, 10)
    const outcome = await running
    expect(outcome.kind).not.toBe('merged')
    const before = await Promise.all(['parent', 'child'].map(role => readFile(join(root, `${role}.heartbeat`), 'utf8')))
    // Preserve a full observation window for a surviving target descendant:
    // the sibling can acknowledge sooner than that descendant's next tick.
    await Bun.sleep(100)
    const siblingBefore = await Promise.all(['parent', 'child'].map(role => heartbeat(siblingRoot, role)))
    expect(siblingBefore.every(value => value !== undefined)).toBe(true)
    // Acknowledgement requires a heartbeat published after this post-cancel
    // request. A stale file or a still-live wrapper cannot satisfy the control.
    await Promise.all(['parent', 'child'].map(role => writeFile(join(siblingRoot, `${role}.probe`), '')))
    await until(async () => {
      const acks = await Promise.all(['parent', 'child'].map(role => heartbeat(siblingRoot, role, 'ack')))
      return acks.every((value, index) => value !== undefined && value > siblingBefore[index]!) || undefined
    }, 200, 10)
    expect(await Promise.all(['parent', 'child'].map(role => readFile(join(root, `${role}.heartbeat`), 'utf8')))).toEqual(before)
    expect(sibling.store.get(sibling.row.id)?.phase).toBe('task-build')
    expect(f.store.get(f.row.id)?.phase).toBe('stopped')
    expect(f.admission.listLeases('liveChild')).toEqual(nativeLeases)
    expect(f.world.dispatches.some(dispatch => dispatch.role === 'review' || dispatch.role === 'fix')).toBe(false)
    expect(f.github.prs.some(pr => pr.state === 'MERGED')).toBe(false)
    expect(f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-suite-receipt')
      .map(event => JSON.parse(event.meta!)).filter(record => record.receipt !== undefined)).toEqual([])
  } finally {
    targetSignal.abort(); siblingSignal.abort()
    // Each host owns a distinct random process claim. Release is also a finite
    // fallback if a mutant disables cancellation observation or signalling.
    await Promise.all([root, siblingRoot].map(suiteRoot => writeFile(join(suiteRoot, 'release'), '')))
    await Promise.all([running.catch(() => {}), siblingRunning])
  }
}, 30_000)

test('fake GitHub projection freshly resolves each exact ref and preserves missing refs and pinned merge', async () => {
  const f = await fixture()
  const git = (cwd: string, args: string[]) => gitOut(spawnCapture, cwd, args)
  const moved = await git(f.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit-tree', `${f.baseSha}^{tree}`, '-p', f.baseSha, '-m', 'fixture moved head'])
  await git(f.origin, ['update-ref', 'refs/heads/topic', f.baseSha])
  f.github.prs.push({ number: 1, state: 'OPEN', baseRefName: 'main', headRefName: 'topic' })
  const fields = 'number,state,headRefName,baseRefName,baseRefOid,isCrossRepository,headRefOid,mergeable,isDraft'
  const view = async () => JSON.parse((await f.github.handle(['gh', 'pr', 'view', '1', '--json', fields])).stdout)
  expect(await view()).toEqual({ number: 1, state: 'OPEN', headRefName: 'topic', baseRefName: 'main',
    baseRefOid: f.baseSha, isCrossRepository: false, headRefOid: f.baseSha, mergeable: 'MERGEABLE', isDraft: false })
  await git(f.repo, ['push', 'origin', `${moved}:refs/heads/topic`])
  expect((await view()).headRefOid).toBe(moved)
  expect((await view()).baseRefOid).toBe(f.baseSha)
  await git(f.origin, ['update-ref', 'refs/heads/main', moved])
  expect((await view()).baseRefOid).toBe(moved)
  await git(f.origin, ['update-ref', '-d', 'refs/heads/topic'])
  // A descendant must never be borrowed as the missing branch's value.
  await git(f.origin, ['update-ref', 'refs/heads/topic/child', moved])
  expect(await view()).toMatchObject({ baseRefOid: moved, headRefOid: '' })
  await git(f.origin, ['update-ref', '-d', 'refs/heads/main'])
  expect(await view()).toMatchObject({ baseRefOid: '', headRefOid: '' })
  await git(f.origin, ['update-ref', '-d', 'refs/heads/topic/child'])
  await git(f.origin, ['update-ref', 'refs/heads/topic', moved])
  expect(await view()).toMatchObject({ baseRefOid: '', headRefOid: moved })
  await git(f.origin, ['update-ref', 'refs/heads/main', f.baseSha])
  expect((await f.github.handle(['gh', 'pr', 'merge', '1', '--match-head-commit', f.baseSha])).ok).toBe(false)
  expect(await git(f.origin, ['rev-parse', 'refs/heads/main'])).toBe(f.baseSha)
  expect(f.github.prs[0]!.state).toBe('OPEN')
  expect((await f.github.handle(['gh', 'pr', 'merge', '1', '--match-head-commit', moved])).ok).toBe(true)
  expect(await git(f.origin, ['rev-parse', 'refs/heads/main'])).toBe(moved)
  expect(f.github.prs[0]!.state).toBe('MERGED')
})

test('Git fixture seed preserves independent mutable siblings and real option variants', async () => {
  const first = await fixture()
  const sibling = await fixture()
  const git = async (cwd: string, ...args: string[]) => {
    const result = await spawnCapture(['git', '-C', cwd, ...args], cwd)
    expect(result.ok, result.stderr).toBe(true)
    return result.stdout.trim()
  }
  expect(await git(first.repo, 'remote', 'get-url', 'origin')).toBe(first.origin)
  expect(await git(sibling.repo, 'remote', 'get-url', 'origin')).toBe(sibling.origin)
  await writeFile(join(sibling.repo, 'NOTES.md'), 'sibling mutation\n')
  await git(sibling.repo, 'add', 'NOTES.md')
  await git(sibling.repo, 'commit', '-m', 'test: sibling mutation')
  await git(sibling.repo, 'branch', 'sibling-only')
  await git(sibling.repo, 'push', 'origin', 'main', 'sibling-only')
  expect(await readFile(join(first.repo, 'NOTES.md'), 'utf8')).toBe('seed\n')
  expect(await git(first.repo, 'rev-parse', 'main')).toBe(first.baseSha)
  expect(await git(first.origin, 'rev-parse', 'main')).toBe(first.baseSha)
  expect(await git(first.origin, 'for-each-ref', '--format=%(refname)', 'refs/heads/sibling-only')).toBe('')
  expect(await git(sibling.origin, 'rev-parse', 'main')).not.toBe(first.baseSha)
  expect(first.store.get(sibling.row.id)).toBeNull()
  const later = await fixture()
  expect(await readFile(join(later.repo, 'NOTES.md'), 'utf8')).toBe('seed\n')
  expect(await git(later.repo, 'rev-parse', 'main')).toBe(first.baseSha)
  const variant = await fixture({ seedLedger: false })
  expect(await git(variant.repo, 'ls-tree', '--name-only', 'HEAD', 'IMPLEMENTATION_PLAN.md')).toBe('')
  expect(await git(first.repo, 'ls-tree', '--name-only', 'HEAD', 'IMPLEMENTATION_PLAN.md')).toBe('IMPLEMENTATION_PLAN.md')
  const specified = await fixture({ spec: true })
  expect(await readFile(join(specified.repo, 'SPEC.md'), 'utf8')).toContain('Record and verify notes.')
  const failing = await fixture({ suiteExit: 1 })
  expect((await spawnCapture(['bash', 'scripts/ci/suite.sh'], failing.repo)).exit_code).toBe(1)
  expect((await spawnCapture(['bash', 'scripts/ci/suite.sh'], first.repo)).ok).toBe(true)
})

for (const taskSequence of [false, true]) test(`terminal ${taskSequence ? 'task-sequence' : 'single'} runs one host suite for review and publication`, async () => {
  const f = await fixture({ taskSequence })
  f.input.test_strategy_intermediate = 'Intermediate stage 1 only.'
  let suites = 0
  const runSuite = f.context.runSuite!
  f.context.runSuite = async (...args) => { suites++; return runSuite(...args) }
  f.world.suiteReport = async () => ({ testsPassed: false, suiteOutcome: 'deferred', suiteEvidence: '' })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.world.builderObservations[0]?.scope).toBe('host-suite')
  expect(suites).toBe(1)
  const receipts = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-suite-receipt' && JSON.parse(event.meta!).receipt)
  expect(receipts).toHaveLength(1)
  expect(JSON.parse(receipts[0]!.meta!).receipt).toMatchObject({ scope: 'full-suite', round: 1, report: { hostExitCode: 0 } })
}, 120_000)

test('host-suite BUILD and FIX receive behavioral case selection and truthful subset guidance', async () => {
  const f = await fixture({ blockersByRound: [0, 1, 0] })
  const roles: string[] = []
  // Observe the request's actual brief and written context at the worker seam.
  // This proves delivery, not whether a model obeys the instructions.
  f.world.builderProbe = (request, brief, context) => {
    roles.push(request.role)
    expect(context.suiteScope).toBe('host-suite')
    expect(brief).toContain('host context `testStrategy`')
    expect(brief).toContain('`full-suite` requires the worker full suite for a wave member')
    expect(context.testStrategy).toContain('select affected behavioral cases within large consuming test files')
    expect(context.testStrategy).toContain('`bun test <file> -t <pattern>`')
    expect(context.testStrategy).toContain('positive and negative controls')
    expect(context.testStrategy).toContain('keep every required consuming file explicit')
    expect(context.testStrategy).toContain('nonzero\ntest count')
    expect(context.testStrategy).toContain('zero matches, skipped-only output or a missing summary is not a green stage 1')
    expect(context.testStrategy).toContain('exact commands, selected cases, observed counts and failures')
    expect(context.testStrategy).toContain('subset evidence only, never a full-suite pass')
    expect(context.testStrategy).toContain('Preserve all explicitly required typechecks and consuming-surface checks')
    expect(context.testStrategy).toContain('does not waive them or override a requirement to run a whole file')
    expect(context.testStrategy).toContain('STAGE 2 — HOST OWNED. Do not run the full suite')
    expect(context.testStrategy).toContain("Report testsPassed=false and suiteOutcome='deferred'")
  }
  f.world.suiteReport = async () => ({ testsPassed: false, suiteOutcome: 'deferred', suiteEvidence: '' })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(roles).toEqual(['build', 'fix'])
}, 120_000)

test('v2 pending builder reconstruction preserves every brief and its later fix contract', async () => {
  const f = await fixture({ blockersByRound: [0, 1, 0] })
  const prepared = await f.prepare()
  for (const [role, worker] of Object.entries(prepared.workers)) {
    const path = join(f.context.stateRoot, f.row.id, `${role}.strategy-v2.brief`)
    const current = await readFile(worker.request.brief.path, 'utf8')
    const brief = (role === 'plan' ? historicalPlannerBrief(current) : current).replace(/\n\nPLANNING WORK\.[^\n]*/, '').replace(
      'The host selects `suiteScope`: `full-suite` requires the worker full suite for a wave member; `subset` defers it for an intermediate task; `host-suite` leaves the full suite to host review after worker stage 1.',
      'The host selects `suiteScope` after validating this task: `full-suite` requires the full suite; only `subset` defers it for an intermediate task.')
    await writeFile(path, brief)
    worker.request = { ...worker.request, ...(role === 'plan' ? { tools: 'edit-and-run' as const, network: true } : {}), brief: { path, integrity: briefIntegrity(brief) } }
  }
  historicalPlannerTransport(f, prepared)
  const first = await createProjectBuildHost(prepared)
  const original = Object.fromEntries(Object.entries(first.workers).map(([role, worker]) => [role, worker.request.brief]))
  const runner = first.workers.build.runner
  first.workers.build.runner = { ...runner, run: async (...args) => {
    expect((await runner.run(...args)).kind).toBe('completed')
    return { kind: 'unknown', detail: 'completed worker acknowledgement lost' }
  } }
  expect(await buildRun({ mode: 'implementation', start: 'fresh', run_id: f.row.id,
    workers: first.workers, repl_provider: 'anthropic', merge_mode: 'pr' }, first.deps, new AbortController().signal))
    .toMatchObject({ kind: 'unknown', phase: 'build' })
  const recovered = await createProjectBuildHost(await f.prepare())
  expect(Object.fromEntries(Object.entries(recovered.workers).map(([role, worker]) => [role, worker.request.brief]))).toEqual(original)
  const outcome = await recovered.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'build')).toHaveLength(1)
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toHaveLength(1)
  for (const role of ['build', 'fix'] as const) {
    const context = JSON.parse(await readFile(workContextPath(recovered.workers[role].request.brief.path), 'utf8'))
    expect(context.suiteScope).toBe('full-suite')
    expect(context.testStrategy).toBe(f.input.test_strategy)
  }
}, 120_000)

// ── #1296: a stored legacy v2 brief is reconciled against CURRENT inputs. ──
// The legacy sentence stays a literal here: it is the independent oracle for the
// renderer's own copy, so a drift in either one reddens these tests.
const CURRENT_SUITE_SCOPE = 'The host selects `suiteScope`: `full-suite` requires the worker full suite for a wave member; `subset` defers it for an intermediate task; `host-suite` leaves the full suite to host review after worker stage 1.'
const LEGACY_SUITE_SCOPE = 'The host selects `suiteScope` after validating this task: `full-suite` requires the full suite; only `subset` defers it for an intermediate task.'
const LEGACY_ROLES = ['plan', 'build', 'review', 'fix'] as const

/** A v2-era run: only v2 briefs on disk, a completed build whose acknowledgement
 * was lost, and the pending build reservation that names the v2 brief. */
async function legacyV2LostBuildAck(f: Awaited<ReturnType<typeof fixture>>, commitWrapper: boolean) {
  const state = join(f.context.stateRoot, f.row.id)
  const prepared = await f.prepare()
  for (const [role, worker] of Object.entries(prepared.workers)) {
    const current = await readFile(worker.request.brief.path, 'utf8')
    let brief = (role === 'plan' ? historicalPlannerBrief(current) : current).replace(/\n\nPLANNING WORK\.[^\n]*/, '').replace(CURRENT_SUITE_SCOPE, LEGACY_SUITE_SCOPE)
    // Before #1238 the v2 builder brief carried no commit-wrapper paragraph.
    if (!commitWrapper) brief = brief.replace(/\n\nCommit only through the host wrapper[^\n]*/, '')
    expect(brief !== current).toBe(role !== 'review')
    const path = join(state, `${role}.strategy-v2.brief`)
    await writeFile(path, brief)
    await rm(worker.request.brief.path)
    worker.request = { ...worker.request, ...(role === 'plan' ? { tools: 'edit-and-run' as const, network: true } : {}), brief: { path, integrity: briefIntegrity(brief) } }
  }
  historicalPlannerTransport(f, prepared)
  const first = await createProjectBuildHost(prepared)
  const runner = first.workers.build.runner
  first.workers.build.runner = { ...runner, run: async (...args) => {
    expect((await runner.run(...args)).kind).toBe('completed')
    return { kind: 'unknown', detail: 'completed worker acknowledgement lost' }
  } }
  expect(await buildRun({ mode: 'implementation', start: 'fresh', run_id: f.row.id,
    workers: first.workers, repl_provider: 'anthropic', merge_mode: 'pr' }, first.deps, new AbortController().signal))
    .toMatchObject({ kind: 'unknown', phase: 'build' })
  const pending = lastCheckpoint(f).pending as { phase: string; recovery: { request: { brief: { path: string } } } }
  expect(pending).toMatchObject({ phase: 'build', step_id: `${f.row.id}:build:0` })
  expect(pending.recovery.request.brief.path).toBe(join(state, 'build.strategy-v2.brief.build.host'))
  const buildResult = await readFile(join(state, 'build.result'), 'utf8')
  expect(JSON.parse(buildResult)).toMatchObject({ kind: 'completed', step_id: `${f.row.id}:build:0` })
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['plan', 'build'])
  f.world.dispatches.length = 0
  return { state, pending, buildResult }
}

const legacyBriefEvents = (f: Awaited<ReturnType<typeof fixture>>, runId: string) => f.store.stageEvents(runId)
  .filter(event => event.stage === 'build-legacy-brief-reconciled').map(event => JSON.parse(event.meta!) as {
    role: string; decision: string; cause?: string; stored?: string; rendered?: string[] })

const exists = (path: string) => stat(path).then(() => true, () => false)
/** Specified enough for the real board dispatch to accept its retry. */
const LEGACY_TASK = 'Record a note in NOTES.md and verify the recovered legacy build keeps the recorded note'

for (const commitWrapper of [true, false]) test(`legacy v2 reservation with unchanged inputs recovers without a new dispatch (${commitWrapper ? 'with' : 'before'} the commit-wrapper line)`, async () => {
  const f = await fixture()
  const { state, buildResult } = await legacyV2LostBuildAck(f, commitWrapper)
  const outcome = await restartThroughGateway(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  // EXACT RECOVERY: no planner, builder or fixer turn; only the review it had not reached.
  expect(f.world.dispatches.filter(dispatch => ['plan', 'build', 'fix'].includes(dispatch.role))).toEqual([])
  expect(await readFile(join(state, 'build.result'), 'utf8')).toBe(buildResult)
  expect(legacyBriefEvents(f, f.row.id).map(event => [event.role, event.decision]))
    .toEqual(LEGACY_ROLES.map(role => [role, 'reused']))
  for (const role of LEGACY_ROLES) expect(await exists(join(state, `${role}.strategy-v3.brief`))).toBe(false)
  const merged = await spawnCapture(['git', '-C', f.origin, 'show', 'refs/heads/main:NOTES.md'], f.origin)
  expect(merged.stdout).toBe(`seed\n${f.row.id}:build:0`)
}, 120_000)

/** Refuse at prepare, then re-execute through the real cross-run retry. */
async function refuseThenRetry(f: Awaited<ReturnType<typeof fixture>>, change: 'task' | 'reflection',
  fault?: 'missing result' | 'foreign result' | 'changed journal' | 'disarmed reservation' | 'unfinished attempt'
    | 'stale invalidation' | 'changed original brief' | 'superseded invalidation') {
  const { state, pending, buildResult } = await legacyV2LostBuildAck(f, true)
  const task = change === 'task' ? 'Record a changed note in NOTES.md and verify the retried build records the changed note' : f.row.task
  if (change === 'task') {
    f.db.raw().query('UPDATE code_trident_runs SET task = ? WHERE id = ?').run(task, f.row.id)
    f.input.run = f.store.get(f.row.id)!
  } else f.input.reflection_context = 'Prefer one commit per change.'
  const checkpoints = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state').length
  const refusal = await f.prepare().then(() => null, (error: unknown) => error)
  // A thrown refusal naming the cause — a JSON, EEXIST or journal error is not this.
  expect(refusal).toBeInstanceOf(Error)
  expect((refusal as Error).message).toBe(change === 'task'
    ? 'Legacy v2 plan brief was rendered from different task text; its reserved result is invalidated and the step must be re-executed'
    : 'Legacy v2 build brief was rendered from different reflection guidance; its reserved result is invalidated and the step must be re-executed')
  expect(f.world.dispatches).toEqual([])
  expect(lastCheckpoint(f).pending).toEqual(pending)
  expect(f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state')).toHaveLength(checkpoints)
  expect(await readFile(join(state, 'build.result'), 'utf8')).toBe(buildResult)
  const events = legacyBriefEvents(f, f.row.id)
  // Semantic, not a whole-file compare: briefs without a reflection still match.
  expect(events.map(event => [event.role, event.decision, event.cause])).toEqual(change === 'task'
    ? LEGACY_ROLES.map(role => [role, 'invalidated', 'task'])
    : [['plan', 'reused', undefined], ['build', 'invalidated', 'reflection'], ['review', 'reused', undefined], ['fix', 'invalidated', 'reflection']])
  for (const event of events.filter(event => event.decision === 'invalidated')) {
    expect(event.rendered).toHaveLength(2)
    expect(event.rendered).not.toContain(event.stored)
    expect(await exists(join(state, `${event.role}.strategy-v3.brief`))).toBe(false)
  }

  // RE-EXECUTION is the retry's fresh step, never the reserved one again.
  const prior = f.store.get(f.row.id)!
  expect((await spawnCapture(['git', '-C', f.repo, 'worktree', 'remove', '--force', prior.worktree!], f.repo)).ok).toBe(true)
  // The invalidated build commit is unconsumed, unpublished work. The wrong-base
  // guard refuses to build over it on a same-slug retry until it is salvaged the
  // way the guard prescribes: a create-only tag, then the local branch released.
  const stale = await gitOut(spawnCapture, f.repo, ['rev-parse', `refs/heads/${prior.branch}`])
  await gitOut(spawnCapture, f.repo, ['tag', `trident-salvage/${prior.id}`, stale])
  await gitOut(spawnCapture, f.repo, ['branch', '-D', prior.branch!])
  await f.store.update(prior.id, { phase: 'failed', worktree: null })
  const buildAttempt = f.store.attempts(prior.id).find(row => row.role === 'build')!
  expect(buildAttempt.outcome).toBe('completed')
  expect(buildAttempt.ended_at).not.toBeNull()
  if (fault === 'missing result') await rm(join(state, 'build.result'))
  if (fault === 'foreign result') await writeFile(join(state, 'build.result'), JSON.stringify({
    ...JSON.parse(buildResult), step_id: 'foreign-step',
  }))
  if (fault === 'changed journal') {
    const path = join(state, `attempt-request-${createHash('sha256').update(JSON.stringify([prior.id, buildAttempt.step_id, 'dispatch'])).digest('hex')}.json`)
    const saved = JSON.parse(await readFile(path, 'utf8'))
    saved.request.model_id = 'changed-model'
    await writeFile(path, JSON.stringify(saved))
  }
  if (fault === 'disarmed reservation') {
    const path = join(state, `claude-step-${createHash('sha256').update(JSON.stringify([prior.id, buildAttempt.step_id])).digest('hex')}.json`)
    await writeFile(path, (await readFile(path, 'utf8')).replace('#dispatch-armed', '#not-armed'))
  }
  if (fault === 'unfinished attempt') f.db.raw().query(
    'UPDATE code_trident_attempts SET outcome = NULL, ended_at = NULL WHERE run_id = ? AND step_id = ?',
  ).run(prior.id, buildAttempt.step_id)
  if (fault === 'stale invalidation') {
    const checkpoint = f.store.stageEvents(prior.id).filter(row => row.stage === 'build-mode-state').at(-1)!
    await f.store.recordStageEvent(prior.id, checkpoint.stage, checkpoint.meta)
  }
  if (fault === 'changed original brief') await writeFile(join(state, 'build.strategy-v2.brief'), 'changed instructions')
  if (fault === 'superseded invalidation') await f.store.recordStageEvent(prior.id, 'build-legacy-brief-reconciled',
    JSON.stringify({ role: 'build', decision: 'reused', stored: briefIntegrity(await readFile(join(state, 'build.strategy-v2.brief'), 'utf8')) }))
  const originalEvents = f.store.stageEvents(prior.id)
  const originalAttempts = f.store.attempts(prior.id)
  const create = spyOn(f.store, 'create')
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'legacy-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board: { get: () => ({ id: 'legacy-card', title: task, design_doc_ref: null, linked_run_id: prior.id }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr',
  }).then(result => {
    if (fault) expect(create).not.toHaveBeenCalled()
    return result
  }).finally(() => { create.mockRestore() })
  if (fault) {
    expect(dispatched).toMatchObject({ ok: false, code: 'card_blocked', message: expect.stringContaining('unresolved build') })
    expect(f.world.dispatches).toEqual([])
    expect(f.store.stageEvents(prior.id)).toEqual(originalEvents)
    expect(f.store.attempts(prior.id)).toEqual(originalAttempts)
    return { brief: '', task }
  }
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) throw new Error('retry was not dispatched')
  // Launched as a dispatched run really is, so the gateway pins its base.
  const launched = await launchThroughGateway(f, dispatched.run.id, () => {})
  expect(launched.errors).toEqual([])
  expect(launched.outcome, launched.stepped.failure_reason ?? '').not.toBeNull()
  const outcome = launched.outcome!
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  const steps = f.world.dispatches.map(dispatch => dispatch.step_id)
  expect(steps).toContain(`${dispatched.run.id}:plan:0`)
  expect(steps).toContain(`${dispatched.run.id}:build:0`)
  expect(steps.some(step => step.startsWith(`${prior.id}:`))).toBe(false)
  expect(await readFile(join(state, 'build.result'), 'utf8')).toBe(buildResult)
  // Only the re-executed build landed; the invalidated commit was never consumed.
  const merged = await spawnCapture(['git', '-C', f.origin, 'show', 'refs/heads/main:NOTES.md'], f.origin)
  expect(merged.stdout).toBe(`seed\n${dispatched.run.id}:build:0`)
  const retried = legacyBriefEvents(f, dispatched.run.id)
  expect(retried).toEqual([])
  return { brief: await readFile(join(f.context.stateRoot, dispatched.run.id, 'build.strategy-v3.brief'), 'utf8'), task }
}

test('legacy v2 reservation refuses reuse after the task text changed and the retry re-executes the build', async () => {
  const f = await fixture({ dispatchTask: LEGACY_TASK })
  const { brief, task } = await refuseThenRetry(f, 'task')
  expect(brief.startsWith(`${task}\n\n`)).toBe(true)
}, 120_000)

test('legacy v2 reservation refuses reuse after the reflection changed and the retry re-executes the build', async () => {
  const f = await fixture({ dispatchTask: LEGACY_TASK })
  const { brief } = await refuseThenRetry(f, 'reflection')
  expect(brief.endsWith(buildReflectionGuidance('Prefer one commit per change.'))).toBe(true)
}, 120_000)

for (const fault of ['missing result', 'foreign result', 'changed journal', 'disarmed reservation',
  'unfinished attempt', 'stale invalidation', 'changed original brief', 'superseded invalidation'] as const)
test(`legacy reflection invalidation cannot buy fresh work with ${fault}`, async () => {
  const f = await fixture({ dispatchTask: LEGACY_TASK })
  await refuseThenRetry(f, 'reflection', fault)
}, 120_000)

test('missing legacy v2 evidence stays explicit uncertainty without a dispatch', async () => {
  const f = await fixture()
  const { state, pending, buildResult } = await legacyV2LostBuildAck(f, true)
  await rm(join(state, 'build.strategy-v2.brief'))
  const outcome = await restartThroughGateway(f)
  expect(outcome).toMatchObject({ kind: 'unknown', detail: 'Resume cannot validate the original pending worker request and context' })
  expect(f.world.dispatches).toEqual([])
  expect(lastCheckpoint(f).pending).toEqual(pending)
  expect(await readFile(join(state, 'build.result'), 'utf8')).toBe(buildResult)
  expect(legacyBriefEvents(f, f.row.id).map(event => [event.role, event.decision]))
    .toEqual([['plan', 'reused'], ['build', 'missing'], ['review', 'reused'], ['fix', 'reused']])
  expect(f.github.prs).toEqual([])
}, 120_000)

test('wave member retains worker full suite and returns before host review', async () => {
  const f = await fixture({ taskSequence: true, moreTasks: true })
  const host = await createProjectBuildHost(await f.prepare())
  const outcome = await host.run({ mode: 'wave', pinnedTaskId: 'T1', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('built')
  const context = JSON.parse(await readFile(workContextPath(host.workers.build.request.brief.path), 'utf8'))
  expect(context.suiteScope).toBe('full-suite')
  expect(context.testStrategy).toBe(f.input.test_strategy)
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'review')).toBe(false)
  expect(f.store.stageEvents(f.row.id).some(event => event.stage === 'build-suite-receipt')).toBe(false)
}, 120_000)

test('G070 repeated host red with large diagnostics still arbitrates when a fix removes the other panel blocker', async () => {
  const f = await fixture({ namedSuiteFailure: true, verboseSuiteDiagnostic: true, blockersByRound: [0, 1, 0], maxRounds: 3 })
  f.world.suiteReport = async () => ({ testsPassed: false, suiteOutcome: 'deferred', suiteEvidence: '' })
  const outcome = await drive(f)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', on: 'Review requires orchestrator arbitration: repeated finding' })
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toHaveLength(1)
  const rejected = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state')
    .map(event => JSON.parse(event.meta!).checkpoint).filter(checkpoint => checkpoint.stage === 'rejected')
  expect(rejected.at(-1).previousReview.blockingCount).toBe(1)
  expect(rejected[0].previousReview.blockingCount).toBe(4) // Three panel seats plus the host suite.
  expect(rejected.at(-1).previousReview.findings).toContain(rejected[0].previousReview.findings.find((value: string) => value.startsWith('host-suite:')))
}, 120_000)

test('same-round cached nonzero host receipt replays red without running the suite again', async () => {
  const f = await fixture({ suiteExit: 1 })
  let suites = 0
  const runSuite = f.context.runSuite!
  f.context.runSuite = async (...args) => { suites++; return runSuite(...args) }
  let host = await createProjectBuildHost(await f.prepare())
  const measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('Expected measured fixture')
  const first = await host.deps.publicationSuite(measured.value)
  expect(first).toMatchObject({ kind: 'known', findings: [{ advisory: false }] })
  host = await createProjectBuildHost(await f.prepare())
  expect(await host.deps.publicationSuite(measured.value)).toEqual(first)
  expect(suites).toBe(1)
}, 120_000)

test('G070 permits a different host failure with large diagnostics, fewer blockers and an eventual green suite', async () => {
  const f = await fixture({ namedSuiteFailure: true, verboseSuiteDiagnostic: true, blockersByRound: [0, 1, 0], maxRounds: 3 })
  f.world.suiteReport = async () => ({ testsPassed: false, suiteOutcome: 'deferred', suiteEvidence: '' })
  let suites = 0
  const runSuite = f.context.runSuite!
  f.context.runSuite = async (...args) => {
    const result = await runSuite(...args)
    suites++
    if (suites === 2) {
      const log = join(f.context.stateRoot, f.row.id, 'suite-round-2.log')
      await writeFile(log, (await readFile(log, 'utf8')).replaceAll('pre-existing red', 'different remaining failure'))
    }
    return suites === 3 ? { ...result, ok: true, exit_code: 0 } : result
  }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toHaveLength(2)
  expect(suites).toBe(3)
}, 120_000)

for (const preserveProof of [true, false])
test(`G072 repaired full host suite permits distinct decreasing code repairs only with proof: ${preserveProof}`, async () => {
  const f = await fixture({ namedSuiteFailure: 'generic-until-fix', blockersByRound: [0, 2, 1, 0], maxRounds: 3 })
  f.world.suiteReport = async () => ({ testsPassed: false, suiteOutcome: 'deferred', suiteEvidence: '' })
  const exits: number[] = []
  const runSuite = f.context.runSuite!
  f.context.runSuite = async (...args) => {
    const result = await runSuite(...args)
    exits.push(result.exit_code)
    return result
  }
  const host = await createProjectBuildHost(await f.prepare())
  if (!preserveProof) {
    const observe = host.deps.reviewSuite!
    host.deps.reviewSuite = async (...args) => {
      const observed = await observe(...args)
      if (observed.kind !== 'known') return observed
      const { fullSuitePassed: _proof, ...withoutProof } = observed
      return withoutProof
    }
  }
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe(preserveProof ? 'merged' : 'unknown')
  if (!preserveProof) expect(outcome).toMatchObject({ detail: 'Review progress cannot compare unidentified host suite failures' })
  expect(exits).toEqual(preserveProof ? [1, 0, 0] : [1, 0])
  for (const [role, count] of [['plan', 1], ['build', 1], ['fix', preserveProof ? 2 : 1], ['synthesis', preserveProof ? 3 : 2]] as const) {
    expect(f.world.dispatches.filter(dispatch => dispatch.role === role), role).toHaveLength(count)
  }
  expect(lastCheckpoint(f)).toMatchObject(preserveProof ? { stage: 'approved', round: 3 } : { stage: 'rejected', round: 2 })
}, 120_000)

for (const changed of [false, true]) test(`G072 generic red with fewer blockers remains undecidable, changed=${changed}`, async () => {
  const f = await fixture({ namedSuiteFailure: 'generic', blockersByRound: [0, 1, 0], maxRounds: 3 })
  f.world.suiteReport = async () => ({ testsPassed: false, suiteOutcome: 'deferred', suiteEvidence: '' })
  let suites = 0
  const runSuite = f.context.runSuite!
  f.context.runSuite = async (...args) => {
    const result = await runSuite(...args)
    suites++
    if (changed && suites === 2) {
      const log = join(f.context.stateRoot, f.row.id, 'suite-round-2.log')
      await writeFile(log, 'tests/different.test.sh: a different failure\n')
    }
    return result
  }
  const outcome = await drive(f)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'unknown', detail: 'Review progress cannot compare unidentified host suite failures' })
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toHaveLength(1)
  expect(lastCheckpoint(f).previousReview).toEqual({ blockingCount: 1, unknownIdentities: true, findings: [] })
}, 120_000)

for (const format of ['bun', 'generic'] as const)
for (const evidence of (format === 'bun' ? ['valid', 'empty', 'changed-failure', 'mixed-crash', 'ansi-crash', 'large-file-header', 'oversized-file-header', 'oversized-log', 'panel-veto'] : ['valid', 'empty', 'changed-run']) as readonly string[])
test(`${format} host red reaches targeted base comparison and preserves ${evidence}`, async () => {
  const f = await fixture({ namedSuiteFailure: format === 'bun' ? true : 'generic', verboseSuiteDiagnostic: format === 'bun', maxRounds: 2,
    ...(evidence === 'panel-veto' ? { commentRounds: [2] } : {}) })
  let suites = 0
  let comparisons = 0
  const runSuite = f.context.runSuite!
  f.context.runSuite = async (...args) => {
    const result = await runSuite(...args)
    suites++
    if (['changed-failure', 'mixed-crash', 'ansi-crash', 'large-file-header', 'oversized-file-header', 'oversized-log'].includes(evidence) && suites === 2) {
      const log = join(f.context.stateRoot, f.row.id, 'suite-round-2.log')
      const text = await readFile(log, 'utf8')
      await writeFile(log, evidence === 'mixed-crash' ? `${text}\nerror: Cannot find module './broken-by-diff'\n`
        : evidence === 'ansi-crash' ? `${text}\n${'\x1b[31m'.repeat(4_000)}SyntaxError: invalid module\n`
        : evidence.endsWith('file-header') ? text.replace(/^(\(fail\))/m, `tests/${'x'.repeat(evidence === 'large-file-header' ? 21_689 : 65_537)}.test.ts:\n$1`)
        : evidence === 'oversized-log' ? `${text}\n${'x'.repeat(65_537)}\n` : text.replaceAll('pre-existing red', 'new regression'))
    }
    return result
  }
  f.world.suiteReport = async (role, context) => {
    if (role !== 'fix') return { testsPassed: false, suiteOutcome: 'failed-preexisting', suiteEvidence: 'unrelated stage-1 base red' }
    const findings = context.findings.join('\n')
    expect(findings).toContain('suite-round-1.log')
    const file = format === 'bun' ? 'preexisting.test.ts' : 'preexisting.test.sh'
    expect(findings).toContain(file)
    const identity = findings.match(/host-suite:[a-f0-9]{64}/)?.[0]
    if (format === 'bun') expect(identity).toBeDefined()
    const base = await spawnCapture(['git', 'show', `${f.baseSha}:tests/${file}`], f.repo)
    expect(base.ok).toBe(true)
    const directory = join(f.dir, 'targeted-base')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, file), base.stdout)
    const compared = await spawnCapture(format === 'bun' ? ['bun', 'test', `./${file}`] : ['bash', `./${file}`], directory)
    comparisons++
    expect(compared.exit_code).toBe(1)
    if (evidence === 'changed-run') {
      const events = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-suite-receipt')
      for (const event of events) {
        const value = JSON.parse(event.meta!)
        if (value.receipt) value.receipt.runId = 'different-run'
        f.db.raw().query('UPDATE code_trident_stage_events SET meta = ? WHERE id = ?').run(JSON.stringify(value), event.id)
      }
    }
    return { testsPassed: false, suiteOutcome: 'failed-preexisting',
      suiteEvidence: evidence === 'empty' ? '' : `${identity ?? 'generic runner'}; tests/${file}: pre-existing red failed at base ${f.baseSha} without the diff; targeted test exit ${compared.exit_code}` }
  }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe(evidence === 'valid' ? 'merged' : 'blocked')
  expect(comparisons).toBe(1)
  expect(suites).toBe(2)
}, 120_000)

for (const attribution of ['direct', 'wrapped'] as const) for (const fix of [false, true])
test(`host commit recovery merges unattended with ${attribution} attribution, fix=${fix}`, async () => {
  const f = await fixture({ blockersByRound: fix ? [0, 1] : [] })
  f.world.commitAttribution = attribution
  // Make the consuming mutation reader and prover run on the replacement OID;
  // a documentation-only exemption would miss a broken artifact projection.
  f.world.mutationArgv = 'valid'
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.github.prs[0]!.state).toBe('MERGED')
  const receipts = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-commit-recovery')
  expect(receipts).toHaveLength(attribution === 'direct' ? (fix ? 2 : 1) : 0)
  const publicHead = await gitOut(spawnCapture, f.origin, ['rev-parse', 'refs/heads/main'])
  const messages = await gitOut(spawnCapture, f.origin, ['log', '--format=%B', `${f.baseSha}..${publicHead}`])
  expect(messages).not.toContain('Claude-Session:')
  expect(messages).toContain('Co-Authored-By: Fixture')
  for (const receipt of receipts) {
    const value = JSON.parse(receipt.meta!)
    const role = value.step.includes(':fix:') ? 'fix' : 'build'
    const original = await readFile(join(f.context.stateRoot, f.row.id, `${role}.result`), 'utf8')
    expect(createHash('sha256').update(original).digest('hex')).toBe(value.artifact)
    expect(JSON.parse(original).result.head).toBe(value.from)
    expect(JSON.parse(original).result.payload.commitSha).toBe(value.from)
    expect(value.to).not.toBe(value.from)
    const before = await gitOut(spawnCapture, f.repo, ['cat-file', 'commit', value.from])
    const after = await gitOut(spawnCapture, f.repo, ['cat-file', 'commit', value.to])
    expect(before).toContain('Claude-Session:')
    expect(after).not.toContain('Claude-Session:')
    expect(after.split('\n\n')[0]).toBe(before.split('\n\n')[0])
  }
}, 120_000)

test('historical carrier checkpoints remain refused on resume and are not adopted by an unpublished PR retry', async () => {
  const task = 'Write a small documented behavior and verify the completed change'
  const f = await fixture({ dispatchTask: task })
  f.world.commitAttribution = 'direct'
  const priorHost = await createProjectBuildHost(await f.prepare())
  // Reproduce the old host, whose completed builder checkpoint preceded G166
  // and which had no host recovery effect at the worker boundary.
  delete priorHost.deps.recoverBuildCommit
  const first = await buildRun({ mode: 'implementation', start: 'fresh', run_id: f.row.id, workers: priorHost.workers,
    repl_provider: 'anthropic', merge_mode: 'pr' }, priorHost.deps, new AbortController().signal)
  expect(first).toMatchObject({ kind: 'blocked', phase: 'publish', on: expect.stringContaining('Claude-Session trailer') })
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint).toMatchObject({ stage: 'built', round: 1 })
  expect(checkpoint.pending).toBeUndefined()
  f.world.dispatches.length = 0
  const next = await createProjectBuildHost(await f.prepare())
  const retried = await buildRun({ mode: 'implementation', start: 'resume', run_id: f.row.id, workers: next.workers,
    repl_provider: 'anthropic', merge_mode: 'pr' }, next.deps, new AbortController().signal)
  expect(retried).toMatchObject({ kind: 'blocked', phase: 'publish', on: expect.stringContaining('Claude-Session trailer') })
  expect(f.world.dispatches).toEqual([])
  expect(f.github.prs).toEqual([])
  const prior = f.store.get(f.row.id)!
  expect(await gitOut(spawnCapture, f.repo, ['rev-parse', `refs/heads/${prior.branch}`])).toBe(String(checkpoint.head))
  await f.store.update(prior.id, { phase: 'failed', worktree: null })
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'retry-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board: { get: () => ({ id: 'retry-card', title: task, design_doc_ref: null, linked_run_id: prior.id }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr', hostRunner: f.context.runHost,
  })
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  // PR retry admission proves the remote tip, which G166 never published.
  // This is a fresh build request, not authorization to repair the old object.
  expect(dispatched.run.inner_checkpoint_head).toBeNull()
  expect(f.store.stageEvents(dispatched.run.id).some(event => event.stage === 'build-retry-source')).toBe(false)
  expect(f.store.stageEvents(dispatched.run.id).some(event => event.stage === 'build-commit-recovery')).toBe(false)
}, 120_000)

for (const mergeMode of ['local', 'pr'] as const) for (const carrier of [false, true]) {
  test(`G166 consuming pre-merge ${mergeMode}: own carrier=${carrier}, public-base carrier excluded`, async () => {
    const f = await fixture({ mergeMode })
    const options = await f.prepare()
    const run = f.store.get(f.row.id)!
    const git = (cwd: string, args: string[]) => gitOut(spawnCapture, cwd, args)
    // The launch pin predates a public carrier. This is ordinary upstream
    // history and must not poison admission of the run's own clean work.
    await git(f.repo, ['commit', '--allow-empty', '-m', 'Public base', '-m', 'Claude-Session: public-fixture'])
    const publicBase = await git(f.repo, ['rev-parse', 'HEAD'])
    await git(f.repo, ['push', 'origin', 'main'])
    await git(run.worktree!, ['rebase', 'main'])
    if (carrier) await git(run.worktree!, ['commit', '--allow-empty', '-m', 'Own ancestor', '-m', 'cLaUdE-sEsSiOn: fixture'])
    const ancestor = await git(run.worktree!, ['rev-parse', 'HEAD'])
    await writeFile(join(run.worktree!, 'NOTES.md'), 'completed fixture work\n')
    await git(run.worktree!, ['add', 'NOTES.md'])
    await git(run.worktree!, ['commit', '-m', 'Discuss Claude-Session: as data', '-m', 'Co-Authored-By: Fixture <fixture@example.invalid>'])
    const reviewed = await git(run.worktree!, ['rev-parse', 'HEAD'])
    if (mergeMode === 'pr') {
      await git(run.worktree!, ['push', 'origin', run.branch!])
      f.github.prs.push({ number: 1, state: 'OPEN', headRefName: run.branch!, baseRefName: 'main', isDraft: true })
      await f.store.update(run.id, { pr: 1, published_pr: 1 })
    }
    // Exercise the consuming composition's merge effect directly, deliberately
    // independent of publication. A pre-push refusal cannot make this pass.
    const host = await createProjectBuildHost(options)
    const measured = await host.deps.measure()
    expect(measured.kind).toBe('known')
    if (measured.kind !== 'known') throw new Error(measured.detail)
    expect(measured.value.head).toBe(reviewed)
    f.commands.length = 0
    const target = mergeMode === 'pr' ? f.origin : f.repo
    if (carrier) {
      await expect(host.deps.merge(measured.value)).rejects.toThrow(
        `Publication branch carries a Claude-Session trailer on 1 commit(s) above the launch base: ${ancestor}`)
      expect(await git(target, ['rev-parse', 'refs/heads/main'])).toBe(publicBase)
      expect(f.commands.some(argv => argv[0] === 'gh' && ['ready', 'merge'].includes(argv[2]!))).toBe(false)
      if (mergeMode === 'pr') expect(f.github.prs[0]).toMatchObject({ state: 'OPEN', isDraft: true })
    } else {
      await host.deps.merge(measured.value)
      expect(await git(target, ['show', 'refs/heads/main:NOTES.md'])).toBe('completed fixture work')
      if (mergeMode === 'pr') expect(f.github.prs[0]).toMatchObject({ state: 'MERGED', isDraft: false })
    }
    expect(f.commands.some(argv => argv.includes('cat-file') && argv.includes('commit'))).toBe(true)
  }, 120_000)
}

for (const productionChange of [false, true])
test(`publication mutation uses the launch pin with stale local main: ${productionChange ? 'production still requires proof' : 'docs and tests remain exempt'}`, async () => {
  const f = await fixture()
  const git = (args: string[]) => gitOut(f.world.run, f.repo, args)
  // Upstream production code landed after this checkout's local main. The run
  // launches from that newer commit, as a real fetched project build does.
  await mkdir(join(f.repo, 'src'), { recursive: true })
  await writeFile(join(f.repo, 'src/upstream.ts'), 'export const value = 1\n')
  await git(['add', '--', 'src/upstream.ts'])
  await git(['commit', '-m', 'feat: upstream code'])
  await git(['push', 'origin', 'main'])
  const launchBase = await git(['rev-parse', 'HEAD'])
  await git(['checkout', '--detach', launchBase])
  await git(['update-ref', 'refs/heads/main', f.baseSha, launchBase])
  await f.store.update(f.row.id, { base_sha: launchBase })
  f.input.run = f.store.get(f.row.id)!
  f.world.extraBuildFiles = {
    'tests/upstream.test.ts': "import { test, expect } from 'bun:test'\nimport { value } from '../src/upstream.ts'\ntest('value', () => expect(value).toBeGreaterThan(0))\n",
    ...(productionChange ? { 'src/upstream.ts': 'export const value = 2\n' } : {}),
  }

  const outcome = await drive(f)
  if (productionChange) {
    expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', phase: 'publish', on: expect.stringContaining('repeated finding') })
    expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toHaveLength(1)
    expect(f.github.prs.some(pr => pr.state === 'MERGED')).toBe(false)
  } else {
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(f.github.prs[0]).toMatchObject({ state: 'MERGED', baseRefName: 'main' })
  }
  const mutationRanges = f.commands.filter(argv => argv.includes('diff') && argv.includes('--name-status'))
    .map(argv => argv.find(arg => arg.includes('...'))!)
  expect(mutationRanges.length).toBeGreaterThan(0)
  const builtHead = mutationRanges[0]!.split('...')[1]!
  expect(await git(['rev-parse', 'refs/heads/main'])).toBe(f.baseSha)
  // Positive control: the obsolete range really does include production code.
  expect((await git(['diff', '--name-only', `refs/heads/main...${builtHead}`])).split('\n')).toContain('src/upstream.ts')
  expect((await git(['diff', '--name-only', `${launchBase}...${builtHead}`])).split('\n').sort()).toEqual([
    'NOTES.md', ...(productionChange ? ['src/upstream.ts'] : []), 'tests/upstream.test.ts',
  ])
}, 120_000)

test('attempt accounting consumes a full build with missing metadata and attributes each role and review seat', async () => {
  const f = await fixture()
  expect((await drive(f)).kind).toBe('merged')
  const attempts = f.context.attempts.list(f.row.id)
  expect(attempts.map(row => row.role).sort()).toEqual(['build', 'plan', 'review', 'review', 'synthesis'])
  expect(attempts.filter(row => row.review_seat !== null).map(row => row.review_seat).sort()).toEqual(['review_adversarial', 'synthesis'])
  for (const attempt of attempts) {
    expect(attempt).toMatchObject({ run_id: f.row.id, outcome: 'completed', placement: 'in-repl', provider: 'anthropic' })
    expect(attempt.task_id).toBe(`${f.row.id}:task:0`)
    expect(attempt.head_sha).toMatch(/^[a-f0-9]{40}$/)
    expect(attempt.requested_model.length).toBeGreaterThan(0)
    expect(attempt.resolved_model.length).toBeGreaterThan(0)
    expect(attempt.started_at!).toBeGreaterThanOrEqual(attempt.prepared_at!)
    expect(attempt.ended_at!).toBeGreaterThanOrEqual(attempt.started_at!)
    expect(f.context.attempts.receipt(attempt)).toBeNull()
  }
  expect(new TridentPhaseUsageStore(f.db).list(f.row.id)!.every(row => row.status === 'unknown')).toBe(true)
  const intervals = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-stage-ended').map(event => JSON.parse(event.meta!))
  expect(intervals.map(value => value.stage)).toContain('cleanup')
  expect(intervals.map(value => value.stage)).toContain('publication-proof')
  expect(intervals.map(value => value.stage)).toContain('dependency-preparation')
  for (const interval of intervals) expect(interval.ended_at).toBeGreaterThanOrEqual(interval.started_at)
})

test.each(['standalone', 'synthesis', 'standalone-throws'] as const)('review stage measures the admitted producer join wall interval: %s finishes last', async last => {
  const f = await fixture()
  f.input.phase_models = { ...f.input.phase_models, review_rubric: { model: 'fable' } }
  const options = await f.prepare()
  const epoch = Date.now()
  let now = epoch, settled = false
  const clock = spyOn(Date, 'now').mockImplementation(() => now)
  const latch = () => {
    let release!: () => void
    return { promise: new Promise<void>(resolve => { release = resolve }), release: () => release() }
  }
  const holds = { standalone: latch(), seats: latch(), synthesis: latch() }
  const entered = latch(), synthesisEntered = latch(), standaloneDone = latch(), panelDone = latch()
  const starts: string[] = [], ends: string[] = []
  const events = (kind: string) => f.store.stageEvents(f.row.id).filter(event => event.stage === kind)
    .map(event => JSON.parse(event.meta!)).filter(event => event.stage === 'review-and-synthesis')
  const execute = async <T>(seat: string, operation: () => Promise<T>): Promise<T> => {
    starts.push(seat)
    // The durable interval precedes every producer, including synthesis.
    expect(events('build-stage-started')).toHaveLength(1)
    expect(events('build-stage-ended')).toEqual([])
    if (seat === 'synthesis') {
      expect(ends.sort()).toEqual(expect.arrayContaining(['review_adversarial', 'review_rubric']))
      synthesisEntered.release()
    } else if (starts.length === 3) entered.release()
    await holds[seat === 'standalone' || seat === 'synthesis' ? seat : 'seats'].promise
    try {
      if (seat === 'standalone' && last === 'standalone-throws') throw Error('scripted standalone failure')
      return await operation()
    } finally {
      ends.push(seat)
      if (seat === 'standalone') standaloneDone.release()
    }
  }
  const runner = options.substrate.inRepl!
  options.substrate.inRepl = { ...runner, run: (...args) => args[0].role === 'review' && args[0].result.schema !== 'verdict'
    ? execute('standalone', () => runner.run(...args)) : runner.run(...args) }
  const runnerFor = options.policy.review!.runnerFor
  options.policy.review!.runnerFor = (...args) => {
    const selected = runnerFor(...args)
    return selected && { ...selected, run: (...runArgs) => execute(args[1].id, () => selected.run(...runArgs)) }
  }
  let running: Promise<ProjectBuildOutcome> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => reject(Error(`Review timing barrier incomplete: ${starts}; ${ends}`)), 10_000)
  })
  const wait = (barrier: ReturnType<typeof latch>) => Promise.race([barrier.promise, timeout])
  try {
    const host = await createProjectBuildHost(options)
    const artifact = host.deps.reviewArtifact!
    host.deps.reviewArtifact = async (...args) => {
      expect(events('build-stage-started')).toEqual([])
      const result = await artifact(...args)
      now = epoch + 200
      return result
    }
    const panel = host.deps.observeReview
    host.deps.observeReview = async (...args) => {
      try { return await panel(...args) } finally { panelDone.release() }
    }
    const ci = host.deps.reviewCi!
    host.deps.reviewCi = async (...args) => {
      // Post-join CI must not inflate the producer interval.
      if (starts.length) now = epoch + 900
      return ci(...args)
    }
    running = host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
      .then(outcome => { settled = true; return outcome })
    await wait(entered)
    expect(starts.sort()).toEqual(['review_adversarial', 'review_rubric', 'standalone'])
    now = epoch + 220
    holds.seats.release()
    await wait(synthesisEntered)
    now = epoch + 240
    holds[last === 'synthesis' ? 'standalone' : 'synthesis'].release()
    await wait(last === 'synthesis' ? standaloneDone : panelDone)
    expect(events('build-stage-ended')).toEqual([])
    expect(settled).toBe(false)
    now = epoch + 270
    holds[last === 'synthesis' ? 'synthesis' : 'standalone'].release()
    const outcome = await running
    expect(outcome.kind, why(f, outcome)).toBe(last === 'standalone-throws' ? 'blocked' : 'merged')
    if (last === 'standalone-throws') expect(outcome).toMatchObject({ on: expect.stringContaining('scripted standalone failure') })
    const intervals = events('build-stage-ended')
    expect(events('build-stage-started')).toHaveLength(1)
    expect(intervals).toHaveLength(1)
    const standalone = f.context.attempts.list(f.row.id).find(row => row.role === 'review' && row.review_seat === null)!
    expect(intervals[0]).toMatchObject({ run_id: f.row.id, task_id: `${f.row.id}:task:0`,
      head_sha: standalone.head_sha, step_id: standalone.step_id, round: 1,
      started_at: epoch + 200, ended_at: epoch + 270 })
    // Concurrent producer durations overlap; wall time is the enclosing interval.
    expect(intervals[0].ended_at - intervals[0].started_at).toBe(70)
    const attempts = f.context.attempts.list(f.row.id).filter(row => row.role === 'review' || row.role === 'synthesis')
    expect(attempts.reduce((sum, row) => sum + row.ended_at! - row.started_at!, 0)).toBeGreaterThan(70)
    expect(attempts.every(row => row.started_at! >= intervals[0].started_at && row.ended_at! <= intervals[0].ended_at)).toBe(true)
    expect(starts).toHaveLength(4)
    expect(ends).toHaveLength(4)
  } finally {
    for (const hold of Object.values(holds)) hold.release()
    await running
    clearTimeout(deadline)
    clock.mockRestore()
  }
}, 30_000)

test.each(['valid', 'wrong-run'] as const)('attempt accounting retains actual headless transport usage with %s result identity', async codexReview => {
  const f = await fixture({ codexReview })
  const result = await drive(f)
  expect(result.kind === 'merged').toBe(codexReview === 'valid')
  const attempts = f.context.attempts.list(f.row.id).filter(row => row.provider === 'openai-codex')
  expect(attempts).toHaveLength(1)
  expect(attempts[0]).toMatchObject({ review_seat: 'review_codex', phase: 'review_codex', requested_model: 'sol', resolved_model: 'gpt-6-sol', placement: 'headless' })
  const receipt = f.context.attempts.receipt(attempts[0]!)!
  expect(receipt).toMatchObject({ source: 'codex-cli-jsonl', input_tokens: null, output_tokens: 3, cost_usd: null })
  expect(attempts[0]!.outcome === 'completed').toBe(codexReview === 'valid')
  expect(new TridentPhaseUsageStore(f.db).list(f.row.id)!.find(row => row.phase === 'review_codex')).toMatchObject({ input_tokens: null, output_tokens: 3 })
})

test('attempt accounting consumes native child measurements through the actual Open acting-turn binding', async () => {
  const f = await fixture({ nativeUsage: true })
  expect((await drive(f)).kind).toBe('merged')
  const attempts = f.context.attempts.list(f.row.id)
  expect(attempts).toHaveLength(5)
  for (const attempt of attempts) expect(f.context.attempts.receipt(attempt)).toMatchObject({
    source: 'claude-repl-jsonl', input_tokens: 7, output_tokens: 3,
    cache_read_tokens: 2, cache_creation_tokens: 0, cost_usd: null, model_reported: attempt.resolved_model,
  })
  expect(new TridentPhaseUsageStore(f.db).list(f.row.id)!.find(row => row.phase === 'review_adversarial')).toMatchObject({
    input_tokens: 14, output_tokens: 6, cache_read_tokens: 4,
  })
  // Selected metric: each attempt's receipt input_tokens only. knownTokens is NOT total billed tokens, cache tokens or cost.
  const supportedOutcomes: ReadonlyArray<string | null> = ['completed', 'failed']
  const inputTokenRecords = attempts.map(attempt => {
    // Supported outcomes are asserted, never coerced into completed/failed.
    expect(supportedOutcomes).toContain(attempt.outcome)
    const inputTokens = f.context.attempts.receipt(attempt)?.input_tokens ?? null
    return { attemptId: JSON.stringify([attempt.run_id, attempt.step_id, attempt.attempt_id]), outcome: attempt.outcome, tokens: inputTokens }
  })
  // Five completed attempts, each measured at 7 input tokens; the host still merged above.
  expect(summarizeUsageCoverage(inputTokenRecords)).toEqual({ knownTokens: 35, unknownAttempts: 0, complete: true })
})

test('attempt accounting keeps a provider-reported model without usage, merges unattended, and leaves every counter unknown', async () => {
  const f = await fixture()
  const options = await f.prepare()
  const real = options.substrate.inRepl!
  const reported = (role: string, model: string) => `provider-reported-${role}-${model}`
  options.substrate.inRepl = { ...real, async run(request, placement, signal) {
    const result = await real.run(request, placement, signal)
    if (result.kind !== 'completed') return result
    const { observation: _none, ...validated } = result
    return { ...validated, usage: null, model_reported: reported(request.role, request.model_id), thread_id: null }
  } }
  const host = await createProjectBuildHost(options)
  expect((await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)).kind).toBe('merged')
  expect(f.github.prs[0]).toMatchObject({ state: 'MERGED' })
  const attempts = f.context.attempts.list(f.row.id)
  expect(attempts.map(row => row.role).sort()).toEqual(['build', 'plan', 'review', 'review', 'synthesis'])
  for (const attempt of attempts) {
    expect(attempt.outcome).toBe('completed')
    const receipt = f.context.attempts.receipt(attempt)!
    expect(receipt).toMatchObject({ source: 'bounded-worker-metadata', model_reported: reported(attempt.role, attempt.resolved_model),
      input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_creation_tokens: null, cost_usd: null })
    expect(Number.isFinite(receipt.observed_at)).toBe(true)
    expect(receipt.observed_at).toBeGreaterThanOrEqual(attempt.started_at!)
    // Requested, resolved and reported models remain three independent facts.
    expect(attempt.requested_model.length).toBeGreaterThan(0)
    expect(attempt.resolved_model.length).toBeGreaterThan(0)
    expect(receipt.model_reported).not.toBe(attempt.requested_model)
    expect(receipt.model_reported).not.toBe(attempt.resolved_model)
  }
  expect(new TridentPhaseUsageStore(f.db).list(f.row.id)!.every(row => row.status === 'unknown' && row.input_tokens === null)).toBe(true)
  // Selected metric: each attempt's receipt input_tokens only. knownTokens is NOT total billed tokens, cache tokens or cost.
  const supportedOutcomes: ReadonlyArray<string | null> = ['completed', 'failed']
  const inputTokenRecords = attempts.map(attempt => {
    // Supported outcomes are asserted, never coerced into completed/failed.
    expect(supportedOutcomes).toContain(attempt.outcome)
    const inputTokens = f.context.attempts.receipt(attempt)?.input_tokens ?? null
    return { attemptId: JSON.stringify([attempt.run_id, attempt.step_id, attempt.attempt_id]), outcome: attempt.outcome, tokens: inputTokens }
  })
  // All five input counts stay unknown (never zero); incomplete coverage did not veto the merge above.
  expect(summarizeUsageCoverage(inputTokenRecords)).toEqual({ knownTokens: 0, unknownAttempts: 5, complete: false })
}, 120_000)

test('attempt accounting keeps explicit zero on successful work and partial usage on a failed build without authorizing it', async () => {
  const f = await fixture()
  const options = await f.prepare()
  const real = options.substrate.inRepl!
  options.substrate.inRepl = { ...real, async run(request, placement, signal) {
    const result = await real.run(request, placement, signal)
    const observed = { source: 'claude-cli-json' as const, started_at_ms: Date.now(), finished_at_ms: Date.now(), observed_at_ms: Date.now(),
      model_reported: request.model_id, thread_id: null, usage: { input_tokens: request.role === 'plan' ? 0 : 23,
        output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: null, cost_usd: null } }
    return request.role === 'build' ? { kind: 'failed' as const, class: 'infra' as const, detail: 'partial transport failure', observation: observed }
      : { ...result, observation: observed }
  } }
  const host = await createProjectBuildHost(options)
  expect((await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)).kind).toBe('failed')
  const attempts = f.context.attempts.list(f.row.id)
  expect(attempts).toHaveLength(2)
  expect(attempts.find(row => row.role === 'build')!.outcome).toBe('failed')
  const phases = new TridentPhaseUsageStore(f.db).list(f.row.id)!
  expect(phases.find(row => row.phase === 'decomposition')).toMatchObject({ input_tokens: 0, output_tokens: 0, status: 'partial' })
  expect(phases.find(row => row.phase === 'build')).toMatchObject({ input_tokens: 23, output_tokens: 0, status: 'partial' })
  expect(f.github.prs.some(pr => pr.state === 'MERGED')).toBe(false)
  // Selected metric: each attempt's receipt input_tokens only. knownTokens is NOT total billed tokens, cache tokens or cost.
  const supportedOutcomes: ReadonlyArray<string | null> = ['completed', 'failed']
  const inputTokenRecords = attempts.map(attempt => {
    // Supported outcomes are asserted, never coerced into completed/failed.
    expect(supportedOutcomes).toContain(attempt.outcome)
    const inputTokens = f.context.attempts.receipt(attempt)?.input_tokens ?? null
    return { attemptId: JSON.stringify([attempt.run_id, attempt.step_id, attempt.attempt_id]), outcome: attempt.outcome, tokens: inputTokens }
  })
  // Measured zero (plan) plus the failed build's 23 input tokens; complete coverage cannot authorize the failed run above.
  expect(summarizeUsageCoverage(inputTokenRecords)).toEqual({ knownTokens: 23, unknownAttempts: 0, complete: true })
})

test('attempt accounting reopens the production host and consumes the same transport receipt without replay or double counting', async () => {
  const f = await fixture()
  const options = await f.prepare()
  const real = options.substrate.inRepl!
  const observedAt = Date.now()
  options.substrate.inRepl = { ...real, async run(request, placement, signal) {
    return { ...await real.run(request, placement, signal), observation: {
      source: 'claude-cli-json', started_at_ms: observedAt, finished_at_ms: observedAt, observed_at_ms: observedAt,
      model_reported: request.model_id, thread_id: null, usage: { input_tokens: 19, output_tokens: 2,
        cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cost_usd: null },
    } }
  } }
  let host = await createProjectBuildHost(options)
  const measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('fixture revision must be measurable')
  const request: BoundedWorkRequest = { ...host.workers.plan.request, run_id: f.row.id,
    step_id: `${f.row.id}:plan:0`, role: 'plan', needs_approval_decision: false }
  const execute = async () => {
    await host.deps.prepareWork(request, { snapshot: measured.value, previous: null, findings: [] })
    expect((await host.workers.plan.runner.run(request, 'in-repl', new AbortController().signal)).kind).toBe('completed')
  }
  await execute()
  const first = f.context.attempts.list(f.row.id)
  await execute()
  // A new composition and ledger object has no in-memory usage baseline to carry.
  options.attempts = new TridentAttemptLedger(f.db)
  host = await createProjectBuildHost(options)
  await execute()
  expect(f.context.attempts.list(f.row.id)).toEqual(first)
  expect(f.world.dispatches).toHaveLength(1)
  expect(new TridentPhaseUsageStore(f.db).list(f.row.id)!.find(row => row.phase === 'decomposition')).toMatchObject({ input_tokens: 19, output_tokens: 2 })
})

test('worktree-add diagnostics preserve a terminal predecessor and allow retry after explicit release', async () => {
  const f = await fixture()
  await f.prepare()
  const prior = f.store.get(f.row.id)!
  const holder = prior.worktree!
  const branch = prior.branch!
  const before = await gitOut(spawnCapture, holder, ['rev-parse', 'HEAD'])
  await f.store.update(prior.id, { phase: 'failed' })
  const retry = await f.store.create({ slug: prior.slug, project_slug: prior.project_slug,
    repo_path: f.repo, task: prior.task, branch })
  await f.store.update(retry.id, { base_sha: f.baseSha })
  f.input.run = f.store.get(retry.id)!
  const start = f.commands.length
  await expect(f.prepare()).rejects.toThrow('reason=branch-held; exit=128; timed_out=false; diagnostic_recorded=true')
  const events = f.store.stageEvents(retry.id).filter(event => event.stage === 'build-worktree-add-failed')
  expect(events).toHaveLength(1)
  expect(JSON.parse(events[0]!.meta!)).toEqual({ operation: 'git-worktree-add', reason: 'branch-held', exit_code: 128, timed_out: false })
  expect(events[0]!.meta).not.toContain(f.dir)
  expect(events[0]!.meta).not.toContain(branch)
  expect(await gitOut(spawnCapture, holder, ['symbolic-ref', 'HEAD'])).toBe(`refs/heads/${branch}`)
  expect(await gitOut(spawnCapture, holder, ['rev-parse', 'HEAD'])).toBe(before)
  expect(f.commands.slice(start).some(argv => argv.includes('--force') || argv.includes('remove') || argv.includes('checkout'))).toBe(false)
  expect(f.world.dispatches).toHaveLength(0)

  // The fixture explicitly releases its clean old tree; preparation has no
  // authority to infer worker quiescence from a terminal database row.
  await gitOut(spawnCapture, f.repo, ['worktree', 'remove', holder])
  const host = await createProjectBuildHost(await f.prepare())
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.store.stageEvents(retry.id).filter(event => event.stage === 'build-worktree-add-failed')).toHaveLength(1)
}, 300_000)

for (const scenario of [
  { stderr: 'fatal: private-path already exists', reason: 'path-exists', exit: 128 },
  { stderr: 'fatal: private-path is already registered', reason: 'path-exists', exit: 128 },
  { stderr: 'fatal: private-path Permission denied', reason: 'permission', exit: 128 },
  { stderr: 'fatal: private-path No space left on device', reason: 'storage-full', exit: 128 },
  { stderr: 'private-path already checked out', reason: 'timeout', exit: 137, timedOut: true },
  { stderr: 'private-path', reason: 'unclassified', exit: 128 },
  { stderr: `${'x'.repeat(4096)} Permission denied private-path`, reason: 'unclassified', exit: 128 },
  { stderr: 'private-path', reason: 'observation-error', exit: null },
] as const) test(`worktree-add diagnostics persist only bounded categories: ${scenario.reason}/${scenario.stderr.length}`, async () => {
  const f = await fixture()
  const original = f.context.runHost
  f.context.runHost = async (...args) => {
    if (!args[0].includes('worktree') || !args[0].includes('add')) return original(...args)
    if (scenario.exit === null) throw new Error(scenario.stderr)
    return { ok: false, exit_code: scenario.exit, stderr: scenario.stderr, stdout: 'private-stdout',
      timed_out: 'timedOut' in scenario }
  }
  let detail = ''
  try { await f.prepare() } catch (error) { detail = String(error) }
  expect(detail).toContain(`reason=${scenario.reason}`)
  expect(detail).not.toContain('private-')
  expect(detail.length).toBeLessThan(220)
  const events = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-worktree-add-failed')
  expect(events).toHaveLength(1)
  expect(JSON.parse(events[0]!.meta!)).toEqual({ operation: 'git-worktree-add', reason: scenario.reason,
    exit_code: scenario.exit, timed_out: scenario.exit === null ? null : 'timedOut' in scenario })
  expect(events[0]!.meta!.length).toBeLessThan(140)
  expect(f.world.dispatches).toHaveLength(0)
})

async function codexOwnerWithClaude(identity: ClaudeFixtureResult = 'valid') {
  const f = await fixture()
  const ownerHome = await mkdtemp(join(tmpdir(), 'project-build-cross-provider-'))
  cleanups.push(() => rm(ownerHome, { recursive: true, force: true }))
  const bin = join(ownerHome, 'bin')
  const calls = join(ownerHome, 'claude-calls.jsonl')
  await mkdir(bin)
  await writeFile(join(bin, 'claude'), fakeClaude(calls, identity), { mode: 0o700 })
  f.context.stateRoot = join(ownerHome, '.trident', 'project-builds')
  f.context.provider = 'openai-codex'
  f.context.env = { PATH: `${bin}:${process.env.PATH ?? ''}`, CLAUDE_CODE_OAUTH_TOKEN: 'fixture-selected-claude',
    GH_TOKEN: 'must-not-reach-claude', NEUTRON_REPLY_SINK: 'must-not-reach-claude' }
  f.input.phase_models = { ...f.input.phase_models, decomposition: { model: 'opus' },
    build: { model: 'sol' }, review_adversarial: { model: 'opus' }, synthesis: { model: 'opus' } }
  const children: BoundedWorkRequest[] = []
  const execute = literalWorker(f.world)
  const guard = new CodexOwnerBindings(async () => ({ cwd: f.context.projectDir, codexHome: ownerHome, credentialIdentity: 'fixture', env: {} }))
  cleanups.push(() => guard.close())
  f.context.codexOwnerBindings = {
    guardBuildRunner: (project, worker) => guard.guardBuildRunner(project, worker),
    actingTurn: project => async turn => {
      expect(project).toBe(f.context.projectId)
      children.push(turn.request)
      await execute('Execute the prompt in this JSON dispatch specification: ' + JSON.stringify(turn.spec))
      return { kind: 'turn-ended' }
    },
  }
  return { ...f, calls, children }
}

test('configured cross-provider Claude planning retains its enforced read-only surface', async () => {
  const f = await codexOwnerWithClaude()
  expect((await drive(f)).kind).toBe('merged')
  const calls = (await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const plan = calls.find(call => call.request.role === 'plan')
  expect(plan.request.tools).toBe('edit')
  expect(plan.argv[plan.argv.indexOf('--tools') + 1]).toBe('Read,Glob,Grep')
  expect(plan.argv[plan.argv.indexOf('--mcp-config') + 1]).toBe('{"mcpServers":{}}')
  expect(f.children.map(request => request.role)).toEqual(['build'])
})

test.each(['needs-write', 'needs-probe', 'execution-denied'] as const)('configured read-only Claude planner reports typed blocked for %s without fallback', async reason => {
  const f = await codexOwnerWithClaude(reason)
  const outcome = await drive(f)
  expect(outcome).toMatchObject({ kind: 'blocked', phase: 'plan' })
  expect(f.children).toEqual([])
  expect(f.github.prs).toEqual([])
  const calls = (await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(calls.map(call => call.request.role)).toEqual(['plan'])
  expect(calls[0].argv[calls[0].argv.indexOf('--tools') + 1]).toBe('Read,Glob,Grep')
  expect(calls[0].prompt).toContain('Your tools are read-only')
})

test.each(['usage-limit', 'transport-error'] as const)('Codex %s retains reviewer veto and only retries infrastructure failures', async codexReview => {
  const f = await fixture({ codexReview })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).not.toBe('merged')
  const calls = (await readFile(f.codexCalls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(calls).toHaveLength(codexReview === 'usage-limit' ? 1 : 2)
  expect(calls.every(call => call.request.role === 'review')).toBe(true)
  expect(JSON.stringify(outcome)).toContain(codexReview === 'usage-limit' ? 'rate-limited' : 'deferred')
  expect(lastCheckpoint(f).pending === undefined).toBe(codexReview === 'usage-limit')
}, 300_000)

test.each(['current', 'historical', 'historical after fix'] as const)('a %s settled rate-limit refusal lets a new run review the published build without rebuilding', async version => {
  const task = 'Record a note in NOTES.md and verify the resulting change with the complete regression suite'
  const afterFix = version === 'historical after fix'
  const f = await fixture({ codexReview: afterFix ? 'valid' : 'usage-limit', dispatchTask: task,
    ...(afterFix ? { blockersByRound: [0, 1, 0] } : {}) })
  const firstHost = await createProjectBuildHost(await f.prepare())
  if (afterFix) {
    const runner = firstHost.workers.fix.runner
    firstHost.workers.fix.runner = { ...runner, run: async (...args) => {
      await writeFile(join(f.dir, 'bin', 'codex'), fakeCodex(f.codexCalls, 'usage-limit'))
      return runner.run(...args)
    } }
  }
  const first = await firstHost.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(first.kind, why(f, first)).toBe('blocked')
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint).toMatchObject({ stage: afterFix ? 'fixed' : 'built', round: afterFix ? 2 : 1 })
  expect(checkpoint.pending).toBeUndefined()
  if (version !== 'current') {
    // Reproduce the pre-repair producer: all workers settled, but its latest
    // durable checkpoint still holds the original review reservation.
    const historical = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state'
      && JSON.parse(event.meta!).checkpoint.pending?.phase === 'review').at(-1)!
    await f.store.recordStageEvent(f.row.id, 'build-mode-state', historical.meta)
  }
  const prior = f.store.get(f.row.id)!
  await f.store.update(prior.id, { phase: 'failed', worktree: null })
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'retry-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board: { get: () => ({ id: 'retry-card', title: task, design_doc_ref: null, linked_run_id: prior.id }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr',
  })
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  expect(dispatched.run.inner_checkpoint_head).toBe(String(checkpoint.head))
  expect(dispatched.run.task_iteration).toBe(prior.task_iteration)
  expect(dispatched.run.max_task_iterations).toBe(prior.max_task_iterations)
  if (version !== 'current') {
    expect(lastCheckpoint(f).pending).toMatchObject({ phase: 'review' })
    expect(readBuildRetrySource(f.store, dispatched.run)?.state.checkpoint as unknown).toEqual(checkpoint)
    const directory = join(f.context.stateRoot, prior.id)
    const seat = (await readdir(directory)).find(name => /^review-[a-f0-9]{64}$/.test(name))!
    const receiptPath = join(directory, seat, 'receipt.json')
    const receipt = await readFile(receiptPath, 'utf8')
    await writeFile(receiptPath, JSON.stringify({ ...JSON.parse(receipt), invalidated: 'input-changed' }))
    expect(() => readBuildRetrySource(f.store, dispatched.run)).toThrow('checkpoint changed')
    await writeFile(receiptPath, receipt)
  }
  await writeFile(join(f.dir, 'bin', 'codex'), fakeCodex(f.codexCalls, 'valid'))
  f.input.run = dispatched.run
  f.world.dispatches.length = 0
  const host = await createProjectBuildHost(await f.prepare())
  const outcome = await host.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.world.dispatches.some(row => ['plan', 'build', 'fix'].includes(row.role))).toBe(false)
  expect(standaloneReview(f.world).measuredHead).toBe(String(checkpoint.head))
}, 300_000)

for (const scenario of ['in-run', 'production', 'historical', 'historical-fixed', 'historical-fixed-model', 'historical-fixed-policy', 'historical-fixed-brief', 'historical-fixed-chain', 'historical-fixed-overlap', 'historical-fixed-disjoint', 'historical-fixed-unknown-base', 'ceiling', 'model', 'policy', 'brief', 'binding-chain'] as const)
test(`base drift refresh retains terminal task work and renews release evidence: ${scenario}`, async () => {
  const historicalFixed = scenario.startsWith('historical-fixed')
  const advanced = scenario === 'historical-fixed-overlap' || scenario === 'historical-fixed-disjoint'
  const historical = scenario !== 'in-run' && scenario !== 'production' && !historicalFixed
  const task = 'Record a note and preserve completed work across an overlapping base advance'
  const f = await fixture({ dispatchTask: task, taskSequence: true, maxRounds: 3 })
  f.world.extraBuildFiles = { 'tests/candidate.test.ts': "import { test, expect } from 'bun:test'\ntest('candidate', () => expect(true).toBe(true))\n" }
  await f.store.update(f.row.id, { task_iteration: 2 })
  f.input.run = f.store.get(f.row.id)!
  const host = await createProjectBuildHost(await f.prepare())
  const launchBase = f.store.get(f.row.id)!.base_sha
  if (historicalFixed) {
    // The deployed producer persisted the settled FIX, but discarded baseDrift.
    const append = f.store.appendBuildModeState.bind(f.store)
    spyOn(f.store, 'appendBuildModeState').mockImplementation((id, version, meta) => {
      const state = JSON.parse(meta)
      delete state.checkpoint.baseIntegration
      return append(id, version, JSON.stringify(state))
    })
    const proof = host.deps.publishGate
    host.deps.publishGate = async (...args) => lastCheckpoint(f).stage === 'fixed'
      ? { kind: 'blocked', on: 'Legacy mutation range includes upstream production' }
      : proof(...args)
  }
  const mergeGate = host.deps.mergeGate
  let oldHead = ''
  let baseHead = ''
  host.deps.mergeGate = async (...args) => {
    if (!baseHead) {
      oldHead = args[0].head
      // The base and candidate changed the same file. The bounded worker must
      // preserve both sides, including a textual conflict in this small fixture.
      await writeFile(join(f.repo, 'NOTES.md'), 'changed seed\n')
      // Upstream production belongs to the observed base, not this notes card.
      await writeFile(join(f.repo, 'upstream.ts'), 'export const upstream = true\n')
      await gitOut(f.context.runHost, f.repo, ['add', 'NOTES.md', 'upstream.ts'])
      await gitOut(f.context.runHost, f.repo, ['commit', '-m', 'test: advance overlapping base'])
      baseHead = await gitOut(f.context.runHost, f.repo, ['rev-parse', 'HEAD'])
      await gitOut(f.context.runHost, f.repo, ['push', 'origin', 'main'])
      f.world.integrateBase = baseHead
      if (scenario === 'production') f.world.extraBuildFiles = { ...f.world.extraBuildFiles, 'candidate.ts': 'export const candidate = true\n' }
    }
    const gate = await mergeGate(...args)
    // Reproduce the deployed host's unstructured G108 refusal. This retains
    // the same gate and exact approved checkpoint while ending the old run.
    return historical && gate.kind === 'blocked' ? { kind: 'blocked', on: gate.on } : gate
  }
  let outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  if (historicalFixed) {
    expect(outcome).toMatchObject({ kind: 'blocked', phase: 'publish' })
    const completedHead = String(lastCheckpoint(f).head)
    expect(lastCheckpoint(f)).toMatchObject({ stage: 'fixed', round: 2, remainingTasks: 0 })
    expect(lastCheckpoint(f).baseIntegration).toBeUndefined()
    await f.store.update(f.row.id, { phase: 'failed', worktree: null,
      inner_result: projectBuildResult(outcome, { ...f.input, run: f.store.get(f.row.id)! }) })
    const prior = f.store.get(f.row.id)!
    expect(retryModeSource(f.store, prior)?.state.checkpoint.baseIntegration).toMatchObject({
      head: oldHead, baseHead, integratedHead: completedHead,
    })
    const history = f.store.stageEvents(prior.id)
    for (const fault of ['observation', 'reservation', 'snapshot', 'round', 'identity'] as const) {
      const changed = structuredClone(history)
      const event = changed.filter(row => row.stage === 'build-mode-state').at(-2)!
      const meta = JSON.parse(event.meta!)
      if (fault === 'observation') delete meta.checkpoint.baseDrift
      else if (fault === 'reservation') delete meta.checkpoint.pending
      else if (fault === 'snapshot') meta.checkpoint.pending.recovery.snapshot.head = 'f'.repeat(40)
      else if (fault === 'round') meta.checkpoint.round++
      else meta.runId = 'foreign'
      event.meta = JSON.stringify(meta)
      const observed = spyOn(f.store, 'stageEvents').mockReturnValue(changed)
      try {
        if (fault === 'identity') expect(() => retryModeSource(f.store, prior)).toThrow()
        else expect(retryModeSource(f.store, prior)?.state.checkpoint.baseIntegration).toBeUndefined()
      } finally { observed.mockRestore() }
    }
    // The outer preservation harvest publishes this settled head to the same PR.
    await gitOut(f.context.runHost, f.repo, ['push', 'origin', `${completedHead}:refs/heads/${prior.branch}`])
    const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'integrated-retry' }, {
      store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
      board: { get: () => ({ id: 'integrated-retry', title: task, design_doc_ref: null, linked_run_id: prior.id }), attachRun: async () => {} },
      resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr', max_rounds: 3,
    })
    expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
    if (!dispatched.ok) return
    expect(dispatched.run.base_sha).toBe(launchBase)
    expect(dispatched.run.inner_checkpoint_head).toBe(completedHead)
    // New hosts retain the recovered observation under the retry's own identity.
    ;(f.store.appendBuildModeState as ReturnType<typeof spyOn>).mockRestore()
    f.input.run = dispatched.run
    if (scenario === 'historical-fixed-model' || scenario === 'historical-fixed-policy' || scenario === 'historical-fixed-brief') {
      if (scenario === 'historical-fixed-model') f.input.phase_models = { ...f.input.phase_models, build: { model: 'sonnet' } }
      else if (scenario === 'historical-fixed-policy') f.input.phase_models = { ...f.input.phase_models, build: { model: 'opus', effort: 'low' } }
      else f.input.reflection_context = 'Changed implementation instructions.'
      await expect(f.prepare()).rejects.toThrow('model, authority or brief changed')
      return
    }
    if (advanced) {
      const file = scenario === 'historical-fixed-overlap' ? 'NOTES.md' : 'new-upstream.ts'
      await writeFile(join(f.repo, file), scenario === 'historical-fixed-overlap' ? 'changed seed\nsecond base advance\n' : 'export const second = true\n')
      await gitOut(f.context.runHost, f.repo, ['add', file])
      await gitOut(f.context.runHost, f.repo, ['commit', '-m', 'test: advance base after settled integration'])
      baseHead = await gitOut(f.context.runHost, f.repo, ['rev-parse', 'HEAD'])
      await gitOut(f.context.runHost, f.repo, ['push', 'origin', 'main'])
      f.world.integrateBase = baseHead
    }
    if (scenario === 'historical-fixed-unknown-base') {
      const run = f.context.runHost
      f.context.runHost = async (argv, ...args) => {
        const result = await run(argv, ...args)
        if (argv[0] === 'gh' && argv.some(arg => arg.includes('baseRefOid'))) {
          const value = JSON.parse(result.stdout)
          delete value.baseRefOid
          return { ...result, stdout: JSON.stringify(value) }
        }
        return result
      }
    }
    const retry = await createProjectBuildHost(await f.prepare())
    if (scenario === 'historical-fixed-chain') {
      await retry.deps.modes!.loadResume()
      await f.store.update(dispatched.run.id, { phase: 'failed' })
      expect(retryModeSource(f.store, f.store.get(dispatched.run.id)!)?.mergeRefresh).toBeDefined()
      expect(retryModeSource(f.store, f.store.get(dispatched.run.id)!)?.mergeRefresh)
        .toEqual(retryModeSource(f.store, prior)?.mergeRefresh)
      return
    }
    outcome = await retry.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  }
  if (historical) {
    expect(outcome).toMatchObject({ kind: 'blocked', phase: 'merge' })
    expect(lastCheckpoint(f)).toMatchObject({ stage: 'approved', round: 1, remainingTasks: 0, head: oldHead })
    await f.store.update(f.row.id, { phase: 'failed', worktree: null,
      inner_result: projectBuildResult(outcome, { ...f.input, run: f.store.get(f.row.id)! }) })
    const prior = f.store.get(f.row.id)!
    const source = retryModeSource(f.store, prior)
    expect(source?.state.checkpoint).toMatchObject({ stage: 'built', head: oldHead, refreshBeforeReview: true })
    if (scenario === 'historical') {
      // The same real settled build is the positive control for every refusal.
      for (const inner_result of [JSON.stringify({ terminalCause: 'Base drift overlaps reviewed changes' }),
        JSON.stringify({ ...JSON.parse(prior.inner_result!), projectBuild: { kind: 'blocked', phase: 'review', recipient: 'orchestrator' } })]) {
        expect(retryModeSource(f.store, { ...prior, inner_result })).toBeNull()
      }
      const events = f.store.stageEvents(prior.id)
      for (const fault of ['head', 'pending', 'reviewStop', 'remainingTasks', 'identity'] as const) {
        const changed = structuredClone(events)
        const event = changed.filter(event => event.stage === 'build-mode-state').at(-1)!
        const meta = JSON.parse(event.meta!)
        if (fault === 'identity') meta.runId = 'foreign'
        else if (fault === 'head') meta.checkpoint.head = 'f'.repeat(40)
        else if (fault === 'pending') meta.checkpoint.pending = { phase: 'review', step_id: `${prior.id}:unknown` }
        else if (fault === 'reviewStop') meta.checkpoint.reviewStop = { trigger: 'no-progress' }
        else meta.checkpoint.remainingTasks = 1
        event.meta = JSON.stringify(meta)
        const observed = spyOn(f.store, 'stageEvents').mockReturnValue(changed)
        try {
          if (fault === 'identity') expect(() => retryModeSource(f.store, prior)).toThrow()
          else expect(retryModeSource(f.store, prior)).toBeNull()
        } finally { observed.mockRestore() }
      }
      for (const fault of ['unended', 'unknown', 'missing'] as const) {
        const attempts = structuredClone(f.store.attempts(prior.id))
        const synthesis = attempts.find(row => row.role === 'synthesis')!
        if (fault === 'unended') synthesis.ended_at = null
        else if (fault === 'unknown') synthesis.outcome = 'unknown'
        else attempts.splice(attempts.indexOf(synthesis), 1)
        const observed = spyOn(f.store, 'attempts').mockReturnValue(attempts)
        try { expect(retryModeSource(f.store, prior)).toBeNull() } finally { observed.mockRestore() }
      }
      expect(retryModeSource(f.store, prior)?.state.checkpoint.stage).toBe('built')
    }
    const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'drift-retry' }, {
      store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
      board: { get: () => ({ id: 'drift-retry', title: task, design_doc_ref: null, linked_run_id: prior.id }), attachRun: async () => {} },
      resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr', max_rounds: scenario === 'ceiling' ? 1 : 3,
    })
    expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
    if (!dispatched.ok) return
    expect(dispatched.run.inner_checkpoint_head).toBe(oldHead)
    expect(dispatched.run.task_iteration).toBe(prior.task_iteration)
    f.input.run = dispatched.run
    if (scenario === 'model' || scenario === 'policy' || scenario === 'brief') {
      f.world.dispatches.length = 0
      if (scenario === 'model') f.input.phase_models = { ...f.input.phase_models, build: { model: 'sonnet' } }
      else if (scenario === 'policy') f.input.phase_models = { ...f.input.phase_models, build: { model: 'opus', effort: 'low' } }
      else f.input.reflection_context = 'Changed implementation instructions.'
      await expect(f.prepare()).rejects.toThrow('model, authority or brief changed')
      expect(f.world.dispatches).toEqual([])
      return
    }
    const retry = await createProjectBuildHost(await f.prepare())
    if (scenario === 'binding-chain') {
      await retry.deps.modes!.loadResume()
      await f.store.update(dispatched.run.id, { phase: 'failed' })
      expect(retryModeSource(f.store, f.store.get(dispatched.run.id)!)?.mergeRefresh).toEqual(source!.mergeRefresh)
      expect(f.world.dispatches.some(call => call.role === 'fix')).toBe(false)
      return
    }
    outcome = await retry.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  }
  if (scenario === 'ceiling') {
    expect(outcome).toMatchObject({ kind: 'blocked', on: 'Review requires orchestrator arbitration: round ceiling' })
    expect(f.world.dispatches.filter(call => call.role === 'fix')).toEqual([])
    return
  }
  if (scenario === 'production') {
    expect(outcome).toMatchObject({ kind: 'blocked', phase: 'publish', on: expect.stringContaining('no-progress'),
      reviewStop: { current: { findings: [expect.stringContaining('candidate.ts')] } } })
    expect(f.github.prs.some(pr => pr.state === 'MERGED')).toBe(false)
    expect(f.world.dispatches.filter(call => call.role === 'fix')).toHaveLength(1)
    return
  }
  if (scenario === 'historical-fixed-unknown-base') {
    expect(outcome).toMatchObject({ kind: 'unknown', phase: 'publish' })
    expect(f.world.dispatches.filter(call => call.role === 'fix')).toHaveLength(1)
    expect(f.github.prs.some(pr => pr.state === 'MERGED')).toBe(false)
    return
  }
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.store.get(f.row.id)!.base_sha).toBe(launchBase)
  expect(f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(1)
  expect(f.world.dispatches.filter(call => call.role === 'build')).toHaveLength(1)
  expect(f.world.dispatches.filter(call => call.role === 'fix')).toHaveLength(advanced ? 2 : 1)
  const reviews = f.world.dispatches.filter(call => call.role === 'review' && call.schema === 'project-review')
  expect(reviews).toHaveLength(2)
  const newHead = reviews[1]!.measuredHead!
  expect(newHead).not.toBe(oldHead)
  expect(reviews[1]!.step_id).toContain(advanced ? ':review:3:' : ':review:2:')
  for (const ancestor of [oldHead, baseHead]) expect((await f.context.runHost(
    ['git', '-C', f.repo, 'merge-base', '--is-ancestor', ancestor, newHead], f.repo)).ok).toBe(true)
  expect(await gitOut(f.context.runHost, f.repo, ['show', `${newHead}:NOTES.md`])).toContain('changed seed')
  expect(await gitOut(f.context.runHost, f.repo, ['diff', '--name-only', `${launchBase}...${newHead}`])).toContain('upstream.ts')
  const changed = await gitOut(f.context.runHost, f.repo, ['diff', '--name-only', `${baseHead}...${newHead}`])
  expect(changed).toContain('tests/candidate.test.ts')
  expect(changed).not.toContain('upstream.ts')
}, 120_000)

for (const retryCase of ['healthy', 'legacy-v4', 'legacy-v5', 'unknown-plan-version', 'still-red', 'ceiling', 'model', 'policy', 'brief'] as const)
test(`settled proof-only fix retry retains the candidate but buys fresh proof and review: ${retryCase}`, async () => {
  const task = 'Record a note and verify the completed candidate with the required regression suite'
  const f = await fixture({ dispatchTask: task, suiteExit: 1, maxRounds: 3 })
  const healthy = retryCase === 'healthy' || retryCase === 'legacy-v4' || retryCase === 'legacy-v5'
  if (healthy) f.world.mutationArgv = 'valid'
  if (retryCase === 'legacy-v4') {
    const prepare = f.prepare
    let dispatched = false
    f.prepare = async () => {
      const prepared = await prepare()
      return dispatched ? prepared : historicalV4Planner(f, prepared, () => { dispatched = true })
    }
  }
  if (retryCase === 'legacy-v5' || retryCase === 'unknown-plan-version') {
    const prepare = f.prepare
    let first = true
    f.prepare = async () => {
      const prepared = await prepare()
      if (!first) return prepared
      first = false
      const worker = prepared.workers.plan
      const path = worker.request.brief.path.replace('strategy-v6', retryCase === 'legacy-v5' ? 'strategy-v5' : 'strategy-v7')
      const current = await readFile(worker.request.brief.path, 'utf8')
      const brief = retryCase === 'legacy-v5' ? historicalPlannerBrief(current) : current
      await writeFile(path, brief)
      worker.request = { ...worker.request, brief: { path, integrity: briefIntegrity(brief) } }
      expect(worker.request).toMatchObject({ tools: 'edit', network: false })
      return prepared
    }
  }
  f.world.unchangedFix = true
  f.world.suiteReport = async () => ({ testsPassed: false, suiteOutcome: 'deferred', suiteEvidence: '' })
  let suites = 0
  let repairedEnvironment = false
  const runSuite = f.context.runSuite!
  f.context.runSuite = async (...args) => {
    suites++
    const result = await runSuite(...args)
    return repairedEnvironment ? { ...result, ok: true, exit_code: 0 } : result
  }
  const first = await drive(f)
  expect(first).toMatchObject({ kind: 'failed', detail: 'Fix round did not move the measured branch head' })
  const original = lastCheckpoint(f)
  expect(original).toMatchObject({ stage: 'rejected', round: 1, pending: { phase: 'fix' },
    previousReview: { findings: [], blockingCount: 1, unknownIdentities: true } })
  const originalHead = original.head
  if (typeof originalHead !== 'string') throw new Error('Expected the settled proof-only fixture to retain its measured head')
  const originalEvents = f.store.stageEvents(f.row.id)
  await f.store.update(f.row.id, { phase: 'failed', worktree: null,
    failure_reason: first.kind === 'failed' ? first.detail : 'Unexpected fixture outcome' })
  const prior = f.store.get(f.row.id)!
  const source = retryModeSource(f.store, prior)
  if (retryCase === 'unknown-plan-version') {
    expect(source).toBeNull()
    expect(f.store.stageEvents(prior.id)).toEqual(originalEvents)
    return
  }
  expect(source?.state.checkpoint).toMatchObject({ stage: 'built', head: original.head, round: 2,
    previousReview: original.previousReview, findings: original.findings })
  expect(source?.state.checkpoint.pending).toBeUndefined()
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'proof-retry-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    max_rounds: retryCase === 'ceiling' ? 1 : 3,
    board: { get: () => ({ id: 'proof-retry-card', title: task, design_doc_ref: null, linked_run_id: prior.id }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr',
  })
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  expect(dispatched.run.inner_checkpoint_head).toBe(originalHead)
  expect(dispatched.run.task_iteration).toBe(prior.task_iteration)
  expect(dispatched.run.max_task_iterations).toBe(prior.max_task_iterations)
  const before = suites
  const commandsBeforeRetry = f.commands.length
  repairedEnvironment = retryCase !== 'still-red'
  f.world.dispatches.length = 0
  f.input.run = dispatched.run
  if (retryCase === 'model' || retryCase === 'policy' || retryCase === 'brief') {
    if (retryCase === 'model') f.input.phase_models = { ...f.input.phase_models, build: { model: 'sonnet' } }
    else if (retryCase === 'policy') f.input.phase_models = { ...f.input.phase_models, build: { model: 'opus', effort: 'low' } }
    else f.input.reflection_context = 'Changed implementation instructions.'
    await expect(f.prepare()).rejects.toThrow('model, authority or brief changed')
    expect(f.world.dispatches).toEqual([])
    expect(suites).toBe(before)
    return
  }
  const host = await createProjectBuildHost(await f.prepare())
  const outcome = await host.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe(healthy ? 'merged' : 'blocked')
  expect(f.world.dispatches.some(call => ['plan', 'build', 'fix'].includes(call.role))).toBe(false)
  if (retryCase === 'ceiling') {
    expect(outcome).toMatchObject({ kind: 'blocked', on: 'Review requires orchestrator arbitration: round ceiling' })
    expect(f.world.dispatches).toEqual([])
    expect(suites).toBe(before)
    return
  }
  if (retryCase === 'still-red') expect(outcome).toMatchObject({ kind: 'blocked', on: 'Review requires orchestrator arbitration: no-progress' })
  expect(standaloneReview(f.world).measuredHead).toBe(originalHead)
  expect(standaloneReview(f.world).step_id).toContain(':review:2:')
  expect(suites).toBe(before + 1)
  if (healthy) expect(f.commands.slice(commandsBeforeRetry).some(argv =>
    argv.includes('worktree') && argv.includes('add') && argv.includes(originalHead)
      && argv.some(arg => arg.includes('/proof-') && arg.endsWith(dispatched.run.id.slice(0, 8))))).toBe(true)
  expect(f.store.stageEvents(prior.id)).toEqual(originalEvents)
  const receipts = f.store.stageEvents(dispatched.run.id).filter(event => event.stage === 'build-suite-receipt')
  expect(receipts.some(event => JSON.parse(event.meta!).adoptedFrom !== undefined)).toBe(false)
}, 120_000)

test('settled proof-only fix retry rejects incomplete, altered or non-approving evidence', async () => {
  const f = await fixture({ suiteExit: 1, maxRounds: 3 })
  f.world.unchangedFix = true
  f.world.suiteReport = async () => ({ testsPassed: false, suiteOutcome: 'deferred', suiteEvidence: '' })
  const first = await drive(f)
  expect(first).toMatchObject({ kind: 'failed', detail: 'Fix round did not move the measured branch head' })
  await f.store.update(f.row.id, { phase: 'failed', worktree: null,
    failure_reason: first.kind === 'failed' ? first.detail : 'Unexpected outcome' })
  const prior = f.store.get(f.row.id)!
  const check = () => retryModeSource(f.store, prior)
  expect(check()).not.toBeNull()
  const events = f.store.stageEvents(prior.id)
  const latest = events.filter(event => event.stage === 'build-mode-state').at(-1)!
  const source = JSON.parse(latest.meta!)
  const root = join(f.context.stateRoot, prior.id)
  const files = (await readdir(root)).filter(name => /^review-[a-f0-9]{64}$/.test(name))
  const paths = [source.checkpoint.pending.recovery.request.result.path,
    source.checkpoint.pending.recovery.request.brief.path,
    ...files.flatMap(name => ['receipt.json', 'request.json', 'brief.json', 'result.json'].map(file => join(root, name, file)))]
  for (const path of paths) {
    const bytes = await readFile(path, 'utf8')
    await rm(path)
    expect(check(), `missing ${basename(path)}`).toBeNull()
    await writeFile(path, bytes)
    expect(check(), `restored ${basename(path)}`).not.toBeNull()
  }
  const changeJson = async (path: string, change: (value: any) => void) => {
    const bytes = await readFile(path, 'utf8')
    const value = JSON.parse(bytes); change(value)
    await writeFile(path, JSON.stringify(value))
    expect(check(), path).toBeNull()
    await writeFile(path, bytes)
    expect(check()).not.toBeNull()
  }
  const fixRequest = source.checkpoint.pending.recovery.request
  const fixJournal = join(root, `attempt-request-${createHash('sha256').update(JSON.stringify([prior.id, fixRequest.step_id, 'dispatch'])).digest('hex')}.json`)
  await changeJson(fixJournal, value => { value.request.budget.wall_ms++ })
  await changeJson(fixJournal, value => { value.request.model_id = 'foreign' })
  await changeJson(fixRequest.result.path, value => { value.step_id = `${prior.id}:fix:2` })
  await changeJson(fixRequest.result.path, value => { value.result.head = 'f'.repeat(40) })
  await changeJson(`${fixRequest.brief.path}.context.json`, value => { value.previous = [] })
  for (const name of files) {
    const receipt = join(root, name, 'receipt.json')
    for (const [field, value] of [['runId', 'foreign'], ['head', 'f'.repeat(40)], ['round', 2],
      ['provider', 'pi'], ['modelId', 'foreign'], ['status', 'unknown']] as const)
      await changeJson(receipt, record => { record.observation[field] = value })
    await changeJson(receipt, record => { record.observation.payload.verdict = 'REQUEST_CHANGES' })
    await changeJson(receipt, record => { record.state = 'pending' })
    await changeJson(receipt, record => { record.invalidated = 'input-changed' })
    await changeJson(join(root, name, 'request.json'), record => { record.network = !record.network })
  }
  for (const change of [
    (record: any) => { record.checkpoint.reviewStop = { trigger: 'no-progress' } },
    (record: any) => { record.checkpoint.replansUsed = 1 },
    (record: any) => { record.checkpoint.pending.recovery.request.model_id = 'changed-model' },
    (record: any) => { record.checkpoint.pending.recovery.request.network = false },
    (record: any) => { record.checkpoint.pending.recovery.request.budget.wall_ms++ },
    (record: any) => { delete record.checkpoint.pending.recovery },
  ]) {
    const value = structuredClone(source); change(value)
    const read = spyOn(f.store, 'stageEvents').mockImplementation(() => events.map(event => event.id === latest.id
      ? { ...event, meta: JSON.stringify(value) } : event))
    try { expect(check()).toBeNull() } finally { read.mockRestore() }
    expect(check()).not.toBeNull()
  }
  const attempts = f.store.attempts(prior.id)
  const fix = attempts.find(row => row.role === 'fix')!
  for (const patch of [{ outcome: null, ended_at: null }, { resolved_model: 'foreign' }, { head_sha: 'f'.repeat(40) }]) {
    const read = spyOn(f.store, 'attempts').mockImplementation(() => attempts.map(row => row === fix ? { ...row, ...patch } : row))
    try { expect(check()).toBeNull() } finally { read.mockRestore() }
    expect(check()).not.toBeNull()
  }
  // Remove an admitted seat from both discovery and the ledger. Its immutable
  // journal and the authenticated synthesis input still require that producer.
  const seat = attempts.find(row => row.role === 'review' && row.review_seat !== null)!
  const seatDirectory = join(root, seat.step_id.split(':')[0]!)
  const seatJournal = join(root, `attempt-request-${createHash('sha256').update(JSON.stringify([prior.id, seat.step_id, 'dispatch'])).digest('hex')}.json`)
  const census = spyOn(f.store, 'attempts').mockImplementation(() => attempts.filter(row => row !== seat))
  await rename(seatDirectory, `${seatDirectory}.saved`)
  await rename(seatJournal, `${seatJournal}.saved`)
  try { expect(check()).toBeNull() } finally {
    await rename(`${seatDirectory}.saved`, seatDirectory)
    await rename(`${seatJournal}.saved`, seatJournal)
    census.mockRestore()
  }
  expect(check()).not.toBeNull()
  const suite = events.filter(event => event.stage === 'build-suite-receipt').at(-1)!
  const changedSuite = JSON.parse(suite.meta!); changedSuite.receipt.report.hostExitCode = 0
  const read = spyOn(f.store, 'stageEvents').mockImplementation(() => events.map(event => event.id === suite.id
    ? { ...event, meta: JSON.stringify(changedSuite) } : event))
  try { expect(check()).toBeNull() } finally { read.mockRestore() }
  expect(check()).not.toBeNull()
  expect(f.store.stageEvents(prior.id)).toEqual(events)
}, 120_000)

test('settled proof-only fix retry never converts genuine code findings into proof-only eligibility', async () => {
  const f = await fixture({ suiteExit: 1, blockersByRound: [0, 1], maxRounds: 3 })
  f.world.unchangedFix = true
  f.world.suiteReport = async () => ({ testsPassed: false, suiteOutcome: 'failed-preexisting', suiteEvidence: 'Worker claims the environment was at fault.' })
  const first = await drive(f)
  expect(first).toMatchObject({ kind: 'failed', detail: 'Fix round did not move the measured branch head' })
  await f.store.update(f.row.id, { phase: 'failed', worktree: null,
    failure_reason: first.kind === 'failed' ? first.detail : 'Unexpected outcome' })
  expect(retryModeSource(f.store, f.store.get(f.row.id)!)).toBeNull()
  expect(lastCheckpoint(f)).toMatchObject({ stage: 'rejected', pending: { phase: 'fix' } })
}, 120_000)

test('historical review import refuses incomplete or foreign evidence and never edits the source', async () => {
  const f = await fixture({ codexReview: 'usage-limit' })
  expect((await drive(f)).kind).toBe('blocked')
  const historical = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state'
    && JSON.parse(event.meta!).checkpoint.pending?.phase === 'review').at(-1)!
  await f.store.recordStageEvent(f.row.id, 'build-mode-state', historical.meta)
  await f.store.update(f.row.id, { phase: 'failed', worktree: null })
  const prior = f.store.get(f.row.id)!
  const original = JSON.parse(historical.meta!)
  const root = join(f.context.stateRoot, prior.id)
  const names = (await readdir(root)).filter(name => /^review-[a-f0-9]{64}$/.test(name))
  const seats = await Promise.all(names.map(async name => ({ name,
    receipt: JSON.parse(await readFile(join(root, name, 'receipt.json'), 'utf8')) })))
  const completed = seats.find(seat => seat.receipt.observation.status === 'completed')!
  const limited = seats.find(seat => seat.receipt.observation.status === 'rate-limited')!
  const check = () => retryModeSource(f.store, prior)
  expect(check()?.state.checkpoint.pending).toBeUndefined()
  expect(check()?.state.checkpoint.head).toBe(original.checkpoint.head)
  for (const stage of ['task-built', 'approved', 'rejected']) {
    await f.store.recordStageEvent(prior.id, 'build-mode-state', JSON.stringify({ ...original,
      checkpoint: { ...original.checkpoint, stage } }))
    expect(check(), stage).toBeNull()
  }
  await f.store.recordStageEvent(prior.id, 'build-mode-state', historical.meta)
  const changes: Array<[string, (value: any) => void]> = [
    ['run', value => { value.observation.runId = 'another-run' }],
    ['head', value => { value.observation.head = 'f'.repeat(40) }],
    ['round', value => { value.observation.round++ }],
    ['provider', value => { value.observation.provider = 'pi' }],
    ['model', value => { value.observation.modelId = 'another-model' }],
    ['hash', value => { value.requestHash = '0'.repeat(64) }],
    ['invalidated', value => { value.invalidated = 'input-changed' }],
    ['pending', value => { value.state = 'pending' }],
    ['unknown', value => { value.observation.status = 'unknown' }],
    ['deferred', value => { value.observation.status = 'deferred' }],
    ['verdict', value => { value.observation.payload = { verdict: 'APPROVE' } }],
  ]
  const receiptPath = join(root, completed.name, 'receipt.json')
  const receiptBytes = await readFile(receiptPath, 'utf8')
  for (const [name, change] of changes) {
    const value = JSON.parse(receiptBytes); change(value)
    await writeFile(receiptPath, JSON.stringify(value))
    expect(check(), name).toBeNull()
    await writeFile(receiptPath, receiptBytes)
    expect(check(), `${name} restored`).not.toBeNull()
  }
  for (const path of [original.checkpoint.pending.recovery.request.result.path,
    original.checkpoint.pending.recovery.request.brief.path,
    original.checkpoint.pending.recovery.request.brief.path + '.context.json',
    join(root, limited.name, 'request.json')]) {
    const bytes = await readFile(path, 'utf8')
    await writeFile(path, '{}')
    expect(check(), path).toBeNull()
    await writeFile(path, bytes)
  }
  const req = JSON.parse(await readFile(join(root, completed.name, 'request.json'), 'utf8'))
  const journalName = `attempt-request-${createHash('sha256').update(JSON.stringify([prior.id, req.step_id, 'dispatch'])).digest('hex')}.json`
  // Independent census: deleting BOTH files cannot erase an admitted sibling.
  await rename(join(root, completed.name), join(f.dir, 'saved-review-seat'))
  await rename(join(root, journalName), join(f.dir, 'saved-review-journal'))
  expect(check()).toBeNull()
  await rename(join(f.dir, 'saved-review-seat'), join(root, completed.name))
  await rename(join(f.dir, 'saved-review-journal'), join(root, journalName))
  const journalOnly = JSON.parse(await readFile(join(root, journalName), 'utf8'))
  journalOnly.request.step_id = 'unaccounted-review'
  const journalOnlyPath = join(root, `attempt-request-${createHash('sha256')
    .update(JSON.stringify([prior.id, journalOnly.request.step_id, 'dispatch'])).digest('hex')}.json`)
  await writeFile(journalOnlyPath, JSON.stringify(journalOnly))
  expect(check()).toBeNull()
  await rm(journalOnlyPath)
  const standalone = original.checkpoint.pending.recovery.request
  const armPath = join(root, `claude-step-${createHash('sha256').update(JSON.stringify([prior.id, standalone.step_id])).digest('hex')}.json`)
  const arm = await readFile(armPath, 'utf8')
  await writeFile(armPath, JSON.stringify(standalone))
  expect(check()).toBeNull()
  await writeFile(armPath, arm)
  // A result symlink is not host-owned evidence, even when its bytes are valid.
  await rename(receiptPath, join(f.dir, 'saved-review-receipt'))
  await symlink(join(f.dir, 'saved-review-receipt'), receiptPath)
  expect(check()).toBeNull()
  await rm(receiptPath)
  await rename(join(f.dir, 'saved-review-receipt'), receiptPath)
  expect(check()).not.toBeNull()
  expect(lastCheckpoint(f)).toEqual(original.checkpoint)
  expect(f.github.prs.every(pr => pr.state === 'OPEN')).toBe(true)
}, 300_000)

test('operator-adopted Codex accounts preserve custody and selected home reaches the merged build', async () => {
  const f = await fixture({ codexReview: 'valid' })
  const rootHome = f.input.codex_home!
  const credentials = new ProjectCredentialStore(f.db, { crypto: new SecretsStore({ data_dir: f.dir, db: f.db }) })
  const rotation = new SqliteCodexRotationStore(f.db)
  const service = new CodexCredentialService({ store: credentials, rotation, codexHome: rootHome })
  const owner = asOwnerHandle('e2e-owner')
  const bundles = new Map<string, string>()
  for (const slot of ['default', 'second']) {
    const bytes = JSON.stringify({ tokens: { access_token: 'fixture-access', refresh_token: 'fixture-refresh', account_id: `fixture-${slot}` }, last_refresh: '2026-09-26T00:00:00Z' }) + '\n'
    bundles.set(slot, bytes)
    await mkdir(service.slotHome(slot), { recursive: true })
    await writeFile(join(service.slotHome(slot), 'auth.json'), bytes)
    expect(await service.adoptAccount(owner, { slot, accountId: `fixture-${slot}` })).toMatchObject({ ok: true, status: 'adopted' })
  }
  rotation.setCooldown(owner, 'second', { cooling_until: Date.now(), cooling_reason: 'unauthorized' })
  expect(await service.rotateAccount(owner, { to: 'second' })).toMatchObject({ ok: true, active: 'second' })
  f.input.codex_home = service.resolveActiveCodexHome(owner)!
  expect(f.input.codex_home).toBe(service.slotHome('second'))
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  const calls = (await readFile(f.codexCalls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(calls).toHaveLength(1)
  expect(calls[0].codexHome).toBe(service.slotHome('second'))
  expect(await service.rotateAccount(owner, { to: 'default' })).toMatchObject({ ok: true, active: 'default' })
  expect(service.resolveActiveCodexHome(owner)).toBe(rootHome)
  for (const [slot, bytes] of bundles) expect(await readFile(join(service.slotHome(slot), 'auth.json'), 'utf8')).toBe(bytes)
}, 300_000)

test.each([
  ['astra', 'gpt-6-astra'], ['sol', 'gpt-6-sol'], ['terra', 'gpt-5.6-terra'], ['luna', 'gpt-6-luna'],
] as const)('Codex owner forwards %s as %s to its native builder while Claude review stays headless', async (tier, model) => {
  const f = await codexOwnerWithClaude()
  f.input.phase_models!.build = { model: tier }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.children.map(request => request.role)).toEqual(['build'])
  expect(f.children[0]!.model_id).toBe(model)
  const calls = (await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(calls.map(call => call.request.role)).toEqual(['plan', 'review', 'review', 'synthesis'])
  for (const call of calls) {
    expect(call.request.run_id).toBe(f.row.id)
    expect(call.argv[call.argv.indexOf('--model') + 1]).toBe(call.request.model_id)
    expect(call.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('fixture-selected-claude')
    expect(call.env.GH_TOKEN).toBeUndefined()
    expect(call.env.NEUTRON_REPLY_SINK).toBeUndefined()
    expect(call.argv).toContain('--restricted')
    expect(call.argv).not.toContain('--fallback-model')
    const envelope = JSON.parse(await readFile(call.request.result.path, 'utf8'))
    expect(envelope).toMatchObject({ run_id: f.row.id, step_id: call.request.step_id, schema: call.request.result.schema, kind: 'completed' })
  }
}, 30_000)

async function preparedClaudePlanner(f: Awaited<ReturnType<typeof codexOwnerWithClaude>>) {
  const host = await createProjectBuildHost(await f.prepare())
  const measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('expected measured fixture')
  const request = (step: string): BoundedWorkRequest => ({ ...host.workers.plan.request,
    run_id: f.row.id, step_id: `${f.row.id}:plan:${step}`, role: 'plan', needs_approval_decision: false })
  const call = async (req: BoundedWorkRequest) => {
    await host.deps.prepareWork(req, { snapshot: measured.value, previous: null, findings: [] })
    return host.workers.plan.runner.run(req, 'headless', new AbortController().signal)
  }
  return { request, call }
}

test('prepared recurring Claude planning resumes its observed conversation after host reconstruction', async () => {
  const f = await codexOwnerWithClaude()
  const first = await preparedClaudePlanner(f)
  expect((await first.call(first.request('0'))).kind).toBe('completed')
  expect((await first.call(first.request('1'))).kind).toBe('completed')
  const restarted = await preparedClaudePlanner(f)
  expect((await restarted.call(restarted.request('2'))).kind).toBe('completed')
  const calls = (await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(calls).toHaveLength(3)
  const thread = calls[0].argv[calls[0].argv.indexOf('--session-id') + 1]
  expect(thread).toBeTruthy()
  expect(calls.map(call => call.request.thread)).toEqual([null, { id: thread }, { id: thread }])
  expect(calls.slice(1).map(call => call.argv[call.argv.indexOf('--resume') + 1])).toEqual([thread, thread])
  expect(f.children).toHaveLength(0)
}, 30_000)

for (const changed of ['model', 'credential', 'project', 'missing', 'corrupt', 'writer', 'whole-state'] as const)
test(`prepared recurring conversation refuses changed ${changed} and still admits its legitimate successor`, async () => {
  const f = await codexOwnerWithClaude()
  const first = await preparedClaudePlanner(f)
  expect((await first.call(first.request('0'))).kind).toBe('completed')
  const binding = join(f.context.stateRoot, f.row.id, 'worker-conversation-plan', 'binding.json')
  const saved = await readFile(binding, 'utf8')
  const restore: Array<() => Promise<void> | void> = []
  if (changed === 'credential') {
    f.context.env.CLAUDE_CODE_OAUTH_TOKEN = 'rotated-owner'
    restore.push(() => { f.context.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-selected-claude' })
  }
  if (changed === 'missing') { await rename(binding, `${binding}.saved`); restore.push(() => rename(`${binding}.saved`, binding)) }
  if (changed === 'corrupt') { await writeFile(binding, '{}'); restore.push(() => writeFile(binding, saved)) }
  if (changed === 'whole-state') {
    const state = join(f.context.stateRoot, f.row.id)
    await rename(state, `${state}.saved`)
    await mkdir(state)
    // Rebuild all host-owned transports/briefs exactly as restart does. Only
    // the SQLite initiation witness remains from the first conversation.
    restore.push(async () => { await rm(state, { recursive: true }); await rename(`${state}.saved`, state) })
  }
  const lock = join(f.context.stateRoot, f.row.id, 'worker-conversation-plan.writer.lock')
  if (changed === 'writer') { await writeFile(lock, ''); restore.push(() => rm(lock)) }
  if (changed === 'project') {
    f.context.projectId = 'another-project'
    await expect(preparedClaudePlanner(f)).rejects.toThrow('State directory belongs to a different project conversation or run')
    restore.push(() => { f.context.projectId = 'e2e-project' })
  } else {
    const candidate = changed === 'whole-state' ? await preparedClaudePlanner(f) : first
    const request = { ...candidate.request('1'), ...(changed === 'model' ? { model_id: 'claude-different-model' } : {}) }
    expect((await candidate.call(request)).kind).toBe('unknown')
  }
  expect((await readFile(f.calls, 'utf8')).trim().split('\n')).toHaveLength(1)
  for (const undo of restore.reverse()) await undo()
  const recovered = await preparedClaudePlanner(f)
  // Model-mismatched accounting is a distinct attempted step, so use a fresh
  // successor while keeping the same role's conversation ownership.
  expect((await recovered.call(recovered.request('2'))).kind).toBe('completed')
  const calls = (await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(calls).toHaveLength(2)
  expect(calls[1].argv).toContain('--resume')
  expect(calls[1].request.thread.id).toBe(JSON.parse(saved).thread)
}, 30_000)

for (const changed of ['none', 'head', 'strategy', 'dependencies', 'runtime', 'workspace', 'missing', 'corrupt', 'subset'] as const)
test(`prepared host suite receipt survives reconstruction and handles ${changed} inputs`, async () => {
  const f = await fixture({ bunWorkspace: true })
  const original = f.context.runSuite!
  let suites = 0
  f.context.runSuite = async (...args) => { suites++; return original(...args) }
  const prepared = await f.prepare()
  let host = await createProjectBuildHost(prepared)
  let measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('expected measured fixture')
  expect(await host.deps.publicationSuite(measured.value)).toMatchObject({ kind: 'known' })
  expect(suites).toBe(1)
  const receipt = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-suite-receipt').at(-1)!
  expect(JSON.parse(receipt.meta!).receipt).toMatchObject({ head: measured.value.head, scope: 'full-suite' })
  const worktree = f.store.get(f.row.id)!.worktree!
  if (changed === 'head') expect((await spawnCapture(['git', 'commit', '--allow-empty', '-m', 'test: moved revision'], worktree)).ok).toBe(true)
  if (changed === 'dependencies') {
    // The lockfile, manifest, and git head stay unchanged; installed bytes alone
    // must invalidate the proof acquired against the previous installation.
    await writeFile(join(worktree, 'node_modules', 'proof-input'), 'changed installation')
  }
  if (changed === 'runtime') {
    const directory = join(f.dir, 'alternate-runtime')
    await mkdir(directory)
    await copyFile(process.execPath, join(directory, 'bun'))
    await chmod(join(directory, 'bun'), 0o755)
    const path = process.env.PATH
    cleanups.push(() => { if (path === undefined) delete process.env.PATH; else process.env.PATH = path })
    process.env.PATH = `${directory}:${path ?? ''}`
  }
  if (changed === 'workspace') {
    const prior = `${worktree}.prior`
    await rename(worktree, prior)
    await mkdir(worktree)
    for (const entry of await readdir(prior)) await rename(join(prior, entry), join(worktree, entry))
    await rm(prior, { recursive: true })
  }
  if (changed === 'strategy') f.input.test_strategy += '\nAdditional host strategy identity.'
  if (changed === 'missing') f.db.raw().query('DELETE FROM code_trident_stage_events WHERE run_id = ? AND stage = ?').run(f.row.id, 'build-suite-receipt')
  if (changed === 'corrupt' || changed === 'subset') {
    const value = JSON.parse(receipt.meta!)
    if (changed === 'subset') value.receipt.scope = 'subset'
    await f.store.recordStageEvent(f.row.id, 'build-suite-receipt', changed === 'corrupt' ? '{' : JSON.stringify(value))
  }
  host = await createProjectBuildHost(await f.prepare())
  measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('expected measured fixture')
  expect(await host.deps.publicationSuite(measured.value)).toMatchObject({ kind: 'known' })
  expect(suites).toBe(changed === 'none' ? 1 : 2)
  expect(f.world.dispatches).toHaveLength(0)
}, 120_000)

for (const launcher of ['bare', 'package'] as const)
for (const changed of ['none', 'head', 'dependencies', 'environment', 'strategy', 'subset', 'legacy', 'red', 'invalidated',
  ...(launcher === 'package' ? ['hooks', 'config', 'tool-resolution', 'bash-shadow', 'node-absent', 'startup-env', 'runner', 'cost-profile', 'inner-env'] as const : [])] as const)
test(`prepared cross-run ${launcher} suite proof handles ${changed} inputs in a distinct retry worktree`, async () => {
  if (launcher === 'package') cleanups.push(isolatePackageLauncherEnvironment())
  // The outer CI shard selects this test, not the nested project's full suite.
  const outerShard = process.env.NEUTRON_TEST_SHARD
  cleanups.push(() => {
    if (outerShard === undefined) delete process.env.NEUTRON_TEST_SHARD
    else process.env.NEUTRON_TEST_SHARD = outerShard
  })
  delete process.env.NEUTRON_TEST_SHARD
  const task = 'Record a note in NOTES.md and verify the resulting change with the complete regression suite'
  const f = await fixture({ bunWorkspace: true, bunWorkspaceDefaultConfig: true, bunPackageSuite: launcher === 'package', dispatchTask: task,
    testStrategy: 'TEST EXECUTION: run the card regression.\n\nFull suite (stage 2), run exactly this:\n\n  bun test\n' })
  if (launcher === 'package') {
    f.input.test_strategy = buildTestStrategyDetail(f.repo, { cores: 2, active_runs: 1, mem_available_bytes: 4 * 1024 ** 3, base_branch: 'main' }).block
    expect(f.input.test_strategy).toContain('bun run test')
    expect(f.input.test_strategy).toContain('export NEUTRON_TEST_JOBS=')
  }
  let suites = 0
  const original = f.context.runSuite!
  f.context.runSuite = async (...args) => { suites++; return original(...args) }
  const preparedFirst = await f.prepare()
  const sourceWorktree = f.store.get(f.row.id)!.worktree!
  await writeFile(join(sourceWorktree, 'app', 'proof.test.ts'),
    'import { expect, test } from "bun:test"\nimport { message } from "fixture-dependency"\n'
    + `test("installed dependency is consumed", () => expect(message).toBe(${JSON.stringify(changed === 'red' ? 'wrong dependency' : 'dependency consumed')}))\n`
    + (launcher === 'package' ? 'test("package PATH is preserved", () => expect(Bun.spawnSync(["suite-local-helper"]).stdout.toString().trim()).toBe("package-local helper"))\n'
      // Bun 1.3.13 omits its file-count summary when every test is filtered out.
      // This real passing test gives the unmodified runner's discovery probe a
      // summary; the complete suite still executes every fixture test afterward.
      + 'test("__neutron_runtests_no_match__ fixture discovery control", () => expect(true).toBe(true))\n' : ''))
  expect((await spawnCapture(['git', 'add', 'app/proof.test.ts'], sourceWorktree)).ok).toBe(true)
  expect((await spawnCapture(['git', 'commit', '-m', 'test: real portable suite'], sourceWorktree)).ok).toBe(true)
  const first = await createProjectBuildHost(preparedFirst)
  // Keep the removed directory's inode allocated until the destination exists;
  // otherwise the filesystem may legitimately recycle it after host cleanup.
  const sourceDirectory = await open(sourceWorktree, 'r')
  cleanups.push(() => sourceDirectory.close())
  const sourceInode = (await sourceDirectory.stat()).ino
  first.deps.reviewReadiness = async snapshot => {
    const assessment = await first.deps.reviewSuite!(snapshot, 1)
    expect(assessment).toMatchObject({ kind: 'known' })
    if (assessment.kind === 'known') expect(assessment.findings.length).toBe(changed === 'red' ? 1 : 0)
    return { kind: 'unknown', detail: 'Publication interruption after completed full-suite proof' }
  }
  const interrupted = await first.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(interrupted.kind, why(f, interrupted)).toBe('unknown')
  expect(suites).toBe(1)
  const source = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-suite-receipt').at(-1)!
  const saved = JSON.parse(source.meta!)
  expect(saved).toMatchObject({ version: 2, receipt: { runId: f.row.id, round: 1, scope: 'full-suite', report: { hostExitCode: changed === 'red' ? 1 : 0 } } })
  expect(saved.portableIdentity).toMatch(/^[a-f0-9]{64}$/)
  if (['subset', 'legacy', 'invalidated'].includes(changed)) {
    const value = JSON.parse(source.meta!)
    if (changed === 'subset') value.receipt.scope = 'subset'
    if (changed === 'legacy') { value.version = 1; delete value.portableIdentity }
    if (changed === 'invalidated') delete value.receipt
    await f.store.recordStageEvent(f.row.id, 'build-suite-receipt', JSON.stringify(value))
  }
  await f.store.update(f.row.id, { phase: 'failed', worktree: null })
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'retry-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board: { get: () => ({ id: 'retry-card', title: task, design_doc_ref: null, linked_run_id: f.row.id }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr',
  })
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) throw Error('Expected dispatched retry')
  f.input.run = dispatched.run
  if (changed === 'strategy') f.input.test_strategy += '\nAdditional host strategy identity.'
  if (changed === 'environment') {
    const previous = process.env.PORTABLE_SUITE_FIXTURE_INPUT
    cleanups.push(() => {
      if (previous === undefined) delete process.env.PORTABLE_SUITE_FIXTURE_INPUT
      else process.env.PORTABLE_SUITE_FIXTURE_INPUT = previous
    })
    process.env.PORTABLE_SUITE_FIXTURE_INPUT = 'changed'
  }
  const prepared = await f.prepare()
  const destination = f.store.get(dispatched.run.id)!.worktree!
  if (launcher === 'package') {
    expect(destination.startsWith(join(f.repo, '.trident-worktrees') + '/')).toBe(true)
    expect((await stat(join(f.repo, 'node_modules/.bin'))).isDirectory()).toBe(true)
  }
  expect(destination).not.toBe(sourceWorktree)
  expect((await stat(destination)).ino).not.toBe(sourceInode)
  if (changed === 'head') expect((await spawnCapture(['git', 'commit', '--allow-empty', '-m', 'test: moved suite revision'], destination)).ok).toBe(true)
  if (changed === 'dependencies') await writeFile(join(destination, 'node_modules', 'proof-input'), 'changed installed input')
  if (changed === 'hooks') {
    const manifest = JSON.parse(await readFile(join(destination, 'package.json'), 'utf8'))
    manifest.scripts.pretest = 'true'
    await writeFile(join(destination, 'package.json'), JSON.stringify(manifest))
  }
  if (changed === 'config') await writeFile(join(destination, 'bunfig.toml'), '[run]\nshell = "system"\n')
  if (changed === 'runner') await appendFile(join(destination, 'scripts/run-tests.sh'), '\n# changed runner\n')
  // The measured shard profile is a runner input (#1447): one changed byte refuses reuse.
  if (changed === 'cost-profile') await appendFile(join(destination, 'scripts/lib/test-cost-profile.json'), '\n')
  if (changed === 'inner-env') await writeFile(join(destination, '.env'), 'ENV=/unread/fixture-startup\n')
  if (changed === 'tool-resolution' || changed === 'bash-shadow') {
    // An ancestor PATH shadow must invalidate even though it is outside the
    // destination's dependency tree and its Git revision has not moved.
    const shell = changed === 'tool-resolution' ? 'sh' : 'bash'
    const wrapper = join(f.repo, `node_modules/.bin/${shell}`), marker = join(f.dir, 'launcher-shadow-ran')
    const markerArg = `'${marker.replaceAll("'", "'\\''")}'`
    await writeFile(wrapper, `#!/bin/sh\nprintf 'executed' > ${markerArg}\nexec /bin/${shell} "$@"\n`, { mode: 0o755 })
    // Prove the wrapper really writes before asking measurement to refuse it.
    expect((await spawnCapture([wrapper, '-c', 'true'], destination)).ok).toBe(true)
    expect(await readFile(marker, 'utf8')).toBe('executed')
    await rm(marker)
    const observation = await projectSuiteIdentityMeasurement(destination, undefined, 'bun run test')
    expect(observation?.identity).toMatch(/^[a-f0-9]{64}$/)
    expect(observation?.portableIdentity).toBeUndefined()
    expect(await Bun.file(marker).exists()).toBe(false)
  }
  if (changed === 'node-absent') {
    const directory = join(f.dir, 'without-node'), previous = process.env.PATH
    await mkdir(directory)
    for (const name of ['git', 'bash', 'sh', 'python3', 'bun', 'dirname', 'sysctl', 'nproc', 'find', 'sort', 'grep', 'tail',
      'awk', 'mktemp', 'rm', 'sed', 'cat', 'wc', 'tr', 'sleep', 'head', 'date', 'readlink']) {
      const selected = Bun.which(name)
      if (selected) await symlink(selected, join(directory, name))
    }
    cleanups.push(() => { if (previous === undefined) delete process.env.PATH; else process.env.PATH = previous })
    process.env.PATH = directory
    expect(Bun.which('node', { PATH: directory })).toBeNull()
  }
  if (changed === 'startup-env') {
    const previous = process.env.ENV
    cleanups.push(() => { if (previous === undefined) delete process.env.ENV; else process.env.ENV = previous })
    process.env.ENV = '/unread/fixture-startup'
  }
  if (['hooks', 'config', 'runner', 'cost-profile'].includes(changed)) {
    expect((await spawnCapture(['git', 'add', '.'], destination)).ok).toBe(true)
    expect((await spawnCapture(['git', 'commit', '-m', 'test: changed launcher inputs'], destination)).ok).toBe(true)
  }
  if (launcher === 'package' && ['none', 'runner', 'cost-profile'].includes(changed)) {
    // The runner closure is byte-measured against the host. A new commit alone
    // would change the identity; a changed closure file must refuse portable
    // proof outright, while the unchanged closure still measures one.
    const observation = await projectSuiteIdentityMeasurement(destination, undefined, 'bun run test')
    expect(observation?.identity).toMatch(/^[a-f0-9]{64}$/)
    if (changed === 'none') expect(observation?.portableIdentity).toMatch(/^[a-f0-9]{64}$/)
    else expect(observation?.portableIdentity).toBeUndefined()
  }
  const host = await createProjectBuildHost(prepared)
  const measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('Expected measured retry')
  if (['head', 'hooks', 'config', 'runner', 'cost-profile'].includes(changed)) {
    // The review gate additionally binds the build checkpoint. A moved head
    // cannot inherit that authority even after publication acquires fresh proof.
    expect(await host.deps.reviewSuite!(measured.value, 1)).toMatchObject({ kind: 'unknown' })
    expect(await host.deps.publicationSuite(measured.value)).toMatchObject({ kind: 'known', findings: [] })
  } else {
    const assessment = await host.deps.reviewSuite!(measured.value, 1)
    expect(assessment).toMatchObject({ kind: 'known' })
    if (assessment.kind === 'known') expect(assessment.findings.length).toBe(changed === 'red' ? 1 : 0)
  }
  expect(suites).toBe(changed === 'none' ? 1 : 2)
  if (changed === 'bash-shadow') expect(await readFile(join(f.dir, 'launcher-shadow-ran'), 'utf8')).toBe('executed')
  const adopted = JSON.parse(f.store.stageEvents(dispatched.run.id).filter(event => event.stage === 'build-suite-receipt').at(-1)!.meta!)
  expect(adopted.receipt).toMatchObject({ runId: dispatched.run.id, head: measured.value.head, round: 1, scope: 'full-suite' })
  if (changed === 'none') expect(adopted.adoptedFrom).toEqual({ runId: f.row.id, eventId: source.id, round: 1 })
  else expect(adopted.adoptedFrom).toBeUndefined()
  expect(f.store.stageEvents(f.row.id).find(event => event.id === source.id)!.meta).toBe(source.meta)
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['plan', 'build'])
  if (changed === 'none') {
    f.world.dispatches.length = 0
    const completed = await host.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
    expect(completed.kind, why(f, completed)).toBe('merged')
    expect(suites).toBe(1)
    expect(f.world.dispatches.some(dispatch => ['plan', 'build', 'fix'].includes(dispatch.role))).toBe(false)
    expect(standaloneReview(f.world).measuredHead).toBe(measured.value.head)
  }
}, 120_000)

test('prepared host suite excludes shell startup files while executing the full suite', async () => {
  const f = await fixture({ bunWorkspace: true })
  const shellHome = join(f.dir, 'suite-shell-home')
  await mkdir(shellHome)
  const profile = join(shellHome, '.bash_profile')
  const startup = join(shellHome, 'startup.sh')
  const sentinel = join(shellHome, 'startup-consumed')
  await writeFile(profile, 'printf profile >> "$HOME/startup-consumed"\n')
  await writeFile(startup, 'printf environment >> "$HOME/startup-consumed"\n')
  // Both tripwires really write when consumed. The host must exclude both.
  expect((await spawnCapture(['bash', '--noprofile', '--norc', '-c', '. "$HOME/.bash_profile"'], shellHome,
    { HOME: shellHome, BASH_ENV: startup })).ok).toBe(true)
  expect(await readFile(sentinel, 'utf8')).toContain('environment')
  expect(await readFile(sentinel, 'utf8')).toContain('profile')
  await rm(sentinel)
  const original = f.context.runSuite!
  let suites = 0
  f.context.runSuite = async (argv, cwd, env, timeout) => {
    suites++
    expect(argv.slice(0, 4)).toEqual(['bash', '--noprofile', '--norc', '-c'])
    return original(argv, cwd, { HOME: shellHome, BASH_ENV: startup, ...env }, timeout)
  }
  const host = await createProjectBuildHost(await f.prepare())
  const measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('Expected measured suite fixture')
  expect(await host.deps.publicationSuite(measured.value)).toMatchObject({ kind: 'known', findings: [] })
  expect(suites).toBe(1)
  expect(await lstat(sentinel).then(() => true, () => false)).toBe(false)
}, 120_000)

test('shared dependency hardlink churn retains one host suite through publication', async () => {
  const f = await fixture({ bunWorkspace: true })
  const originalSuite = f.context.runSuite!
  const originalInstall = f.context.runInstall!
  let suites = 0, installs = 0, measuredChurn = 0
  f.context.runInstall = Object.assign(async (...args: Parameters<typeof originalInstall>) => {
    if (!args[0][2]!.includes('verify-workspace-deps.ts')) installs++
    return originalInstall(...args)
  }, { writesDiffOutput: true as const })
  f.context.runSuite = async (...args) => {
    suites++
    const worktree = f.store.get(f.row.id)!.worktree!
    const input = await realpath(Bun.resolveSync('fixture-dependency', join(worktree, 'app', 'check.ts')))
    const before = await stat(input, { bigint: true }), bytes = await readFile(input)
    const independent = join(f.dir, 'independent-install.js')
    await link(input, independent)
    expect((await stat(independent, { bigint: true })).ino).toBe(before.ino)
    const result = await originalSuite(...args)
    await rm(independent)
    expect((await stat(input, { bigint: true })).ctimeNs).not.toBe(before.ctimeNs)
    expect(await readFile(input)).toEqual(bytes)
    measuredChurn++
    return result
  }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect({ suites, installs, measuredChurn }).toEqual({ suites: 1, installs: 1, measuredChurn: 1 })
}, 120_000)

for (const suppressBytecode of [true, false])
test(`workspace Python import with bytecode suppression ${suppressBytecode} preserves the measured-input gate`, async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  const manifestPath = join(worktree, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  await writeFile(manifestPath, JSON.stringify({ ...manifest, dependencies: { 'fixture-app': 'workspace:*' } }))
  await writeFile(join(worktree, 'app', '.gitignore'), '__pycache__/\n')
  const module = join(worktree, 'app', 'observed.py')
  await writeFile(module, 'VALUE = 17\n')
  expect((await spawnCapture(['git', 'add', '.'], worktree)).ok).toBe(true)
  expect((await spawnCapture(['git', 'commit', '-m', 'test: observed Python workspace'], worktree)).ok).toBe(true)
  let suites = 0
  const original = f.context.runSuite!
  f.context.runSuite = async (...args) => {
    suites++
    const result = await original(...args)
    const imported = await spawnCapture(['python3', ...(suppressBytecode ? ['-B'] : []), '-c',
      'import importlib.util,sys; spec=importlib.util.spec_from_file_location("observed",sys.argv[1]); module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module); print(module.VALUE)', module], worktree, { PYTHONDONTWRITEBYTECODE: '' })
    expect(imported).toMatchObject({ ok: true, stdout: '17' })
    return result
  }
  const observe = async () => {
    const host = await createProjectBuildHost(await f.prepare())
    const measured = await host.deps.measure()
    if (measured.kind !== 'known') throw Error('expected measured Python workspace')
    return host.deps.publicationSuite(measured.value)
  }
  expect(await observe()).toMatchObject(suppressBytecode ? { kind: 'known', findings: [] }
    : { kind: 'unknown', detail: 'Suite inputs changed during host observation' })
  const receipt = JSON.parse(f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-suite-receipt').at(-1)!.meta!)
  expect(receipt.observation.delta).toEqual({ kind: 'known', changed: suppressBytecode ? [] : ['installed'] })
  expect(receipt.observation.hostExitCode).toBe(0)
  if (!suppressBytecode) expect(receipt).not.toHaveProperty('receipt')
  for (const privateValue of [worktree, module, 'observed.py', '__pycache__']) {
    expect(JSON.stringify(receipt.observation)).not.toContain(privateValue)
  }
  expect(suites).toBe(1)
  expect((await spawnCapture(['git', 'status', '--porcelain', '--untracked-files=all'], worktree)).stdout).toBe('')
  expect(await observe()).toMatchObject({ kind: 'known', findings: [] })
  expect(suites).toBe(suppressBytecode ? 1 : 2)
}, 120_000)

test('workspace scratch churn permits host receipt reuse while generated content changes require fresh proof', async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  const nested = join(worktree, 'app', 'tools')
  const manifestPath = join(worktree, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  await writeFile(manifestPath, JSON.stringify({ ...manifest, dependencies: { 'fixture-app': 'workspace:*' } }))
  await mkdir(nested)
  await writeFile(join(nested, '.gitignore'), 'scratch-*\ngenerated.js\n')
  expect((await spawnCapture(['git', 'add', '.'], worktree)).ok).toBe(true)
  expect((await spawnCapture(['git', 'commit', '-m', 'test: workspace scratch fixture'], worktree)).ok).toBe(true)
  const generated = join(nested, 'generated.js')
  await writeFile(generated, 'module.exports = 1')
  const rewriteGenerated = async (value: number) => {
    const original = await stat(generated)
    await writeFile(generated, `module.exports = ${value}`)
    await utimes(generated, original.atime, original.mtime)
  }
  let suites = 0, changeDuringSuite = false
  const original = f.context.runSuite!
  f.context.runSuite = async (...args) => {
    suites++
    const scratch = await mkdtemp(join(nested, 'scratch-'))
    await writeFile(join(scratch, 'temporary'), 'temporary test input')
    const result = await original(...args)
    await rm(scratch, { recursive: true })
    if (changeDuringSuite) await rewriteGenerated(3)
    return result
  }
  const observe = async () => {
    const host = await createProjectBuildHost(await f.prepare())
    const measured = await host.deps.measure()
    if (measured.kind !== 'known') throw Error('expected measured workspace fixture')
    return host.deps.publicationSuite(measured.value)
  }
  expect(await observe()).toMatchObject({ kind: 'known', findings: [] })
  expect(suites).toBe(1)
  // A reconstructed host must reuse the actual receipt despite scratch churn.
  expect(await observe()).toMatchObject({ kind: 'known', findings: [] })
  expect(suites).toBe(1)
  await rewriteGenerated(2)
  expect(await observe()).toMatchObject({ kind: 'known', findings: [] })
  expect(suites).toBe(2)
  await rewriteGenerated(1)
  changeDuringSuite = true
  expect(await observe()).toMatchObject({ kind: 'unknown', detail: 'Suite inputs changed during host observation' })
  expect(suites).toBe(3)
  changeDuringSuite = false
  expect(await observe()).toMatchObject({ kind: 'known', findings: [] })
  expect(suites).toBe(4)
  expect(await observe()).toMatchObject({ kind: 'known', findings: [] })
  expect(suites).toBe(4)
  expect(f.world.dispatches).toHaveLength(0)
}, 120_000)

async function preparedPanelFixture(options: Parameters<typeof fixture>[0] = {}) {
  const f = await fixture(options)
  f.register()
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  const move = async () => {
    await writeFile(join(worktree, 'NOTES.md'), `measured revision ${await gitOut(spawnCapture, worktree, ['rev-parse', 'HEAD'])}\n`)
    expect((await spawnCapture(['git', 'add', 'NOTES.md'], worktree)).ok).toBe(true)
    expect((await spawnCapture(['git', 'commit', '-m', 'test: measured panel revision'], worktree)).ok).toBe(true)
  }
  await move()
  const observe = async (round = 1) => {
    const host = await createProjectBuildHost(await f.prepare())
    const measured = await host.deps.measure()
    if (measured.kind !== 'known') throw Error('expected measured panel revision')
    return host.deps.observeReview(measured.value, round)
  }
  return { ...f, move, observe }
}

for (const role of ['review', 'synthesis'] as const) for (const kind of ['completed', 'blocked'] as const)
test(`passive late panel ${role} ${kind} consumes original live artifacts without redispatch`, async () => {
  const f = await preparedPanelFixture({ nativeUsage: true })
  const session = (await pool.get(f.key))!
  const submit = session.child.submitLine!.bind(session.child)
  let request!: BoundedWorkRequest
  let completed = ''
  let turns = 0
  session.child.submitLine = async line => {
    turns++
    await submit(line)
    const spec = JSON.parse(line.slice(line.indexOf('{')))
    const args = JSON.parse(String(spec.prompt).slice(String(spec.prompt).indexOf('{')))
    const data = String(args.prompt).split('\n').find(row => row.startsWith('Request (data): '))!
    const current: BoundedWorkRequest = JSON.parse(data.slice('Request (data): '.length))
    if (current.role === role && current.result.schema === 'verdict') {
      request = current
      completed = await readFile(request.result.path, 'utf8')
      // The native child has been bound, but its result is not yet readable as
      // a validated envelope when the bounded host observation finishes.
      await writeFile(request.result.path, '{}')
    }
  }
  expect((await f.observe()).kind).not.toBe('observed')
  expect(request.role).toBe(role)
  expect(request.result.path).toMatch(/\/review-[a-f0-9]{64}\/result\.json$/)
  const owned = f.admission.listLeases('liveChild')
  expect(owned).toHaveLength(1)
  const attempt = f.context.attempts.get({ run_id: request.run_id, step_id: request.step_id, attempt_id: 'dispatch' })
  expect(attempt?.outcome).toBe('unknown')
  await f.store.update(f.row.id, { phase: 'failed' })
  const reconcile = () => reconcileClaudeNativeDispatches({ stateRoot: f.context.stateRoot, admission: f.admission,
    runs: f.store, attempts: f.context.attempts, projectIdForRun: () => null, listProjectIds: () => [] })
  expect(await reconcile()).toMatchObject({ released: 0, kept: 1 })
  await rm(request.result.path)
  expect(await reconcile()).toMatchObject({ released: 0, kept: 1 })
  const envelope = JSON.parse(completed)
  await writeFile(request.result.path, JSON.stringify({ ...envelope, step_id: 'foreign' }))
  expect(await reconcile()).toMatchObject({ released: 0, kept: 1 })
  await writeFile(request.result.path, kind === 'completed' ? completed
    : JSON.stringify({ schema: request.result.schema, run_id: request.run_id, step_id: request.step_id, kind, on: 'Fixture child finished blocked.' }))
  expect(await reconcile()).toMatchObject({ released: 1, kept: 0 })
  expect(await reconcile()).toMatchObject({ released: 0, kept: 0 })
  expect(f.store.get(f.row.id)?.phase).toBe('failed')
  expect(f.context.attempts.get({ run_id: request.run_id, step_id: request.step_id, attempt_id: 'dispatch' })).toEqual(attempt)
  expect(turns).toBe(role === 'review' ? 1 : 2)
}, 30_000)

for (const changed of ['none', 'head', 'round', 'task', 'model', 'effort', 'credential', 'desired-credential', 'file-credential'] as const)
test(`prepared panel recovery purchases only the work invalidated by ${changed}`, async () => {
  const f = await preparedPanelFixture()
  const config = join(f.dir, 'selected-native-config')
  if (changed === 'file-credential') {
    const session = (await pool.get(f.key))!
    session.authFingerprint = ''
    supervisedBySessionKey.get(f.key)!.env!.CLAUDE_CODE_OAUTH_TOKEN = undefined
    supervisedBySessionKey.get(f.key)!.claudeConfigDir = config
    await mkdir(config)
    await writeFile(join(config, '.credentials.json'), '{"fixture":"original-account"}')
  }
  expect((await f.observe()).kind).toBe('observed')
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['review', 'synthesis'])
  if (changed === 'head') await f.move()
  if (changed === 'task') f.db.raw().query('UPDATE code_trident_runs SET task = ? WHERE id = ?').run('changed canonical task', f.row.id)
  if (changed === 'model') f.input.phase_models = { ...f.input.phase_models, review_adversarial: { model: 'fable' } }
  if (changed === 'effort') f.input.phase_models = { ...f.input.phase_models, review_adversarial: { model: 'opus', effort: 'low' } }
  if (changed === 'credential') (await pool.get(f.key))!.authFingerprint = 'fixture-replaced-child-credential'
  if (changed === 'desired-credential') supervisedBySessionKey.get(f.key)!.env!.CLAUDE_CODE_OAUTH_TOKEN = 'desired-but-not-spawned-credential'
  if (changed === 'file-credential') await writeFile(join(config, '.credentials.json'), '{"fixture":"changed-account"}')
  const expectedCalls = changed === 'none' || changed === 'desired-credential' ? 2 : changed === 'effort' ? 3 : 4
  expect((await f.observe(changed === 'round' ? 2 : 1)).kind).toBe('observed')
  expect(f.world.dispatches).toHaveLength(expectedCalls)
  // The newly accepted observations are themselves reusable after another host
  // reconstruction; invalidation cannot become permanent repeated work.
  expect((await f.observe(changed === 'round' ? 2 : 1)).kind).toBe('observed')
  expect(f.world.dispatches).toHaveLength(expectedCalls)
})

for (const damaged of ['missing', 'corrupt', 'foreign', 'pending', 'directory', 'whole-state'] as const)
test(`prepared panel recovery refuses ${damaged} host evidence without buying another verdict`, async () => {
  const f = await preparedPanelFixture()
  expect((await f.observe()).kind).toBe('observed')
  expect(f.world.dispatches).toHaveLength(2)
  const directory = dirname(f.world.dispatches[0]!.resultPath!)
  const path = join(directory, 'receipt.json')
  const original = await readFile(path, 'utf8')
  const restore: Array<() => Promise<void>> = []
  if (damaged === 'whole-state') {
    const state = join(f.context.stateRoot, f.row.id)
    await rename(state, `${state}.saved`)
    restore.push(async () => { await rm(state, { recursive: true }); await rename(`${state}.saved`, state) })
  } else if (damaged === 'directory') {
    await rename(directory, `${directory}.saved`)
    restore.push(() => rename(`${directory}.saved`, directory))
  } else {
    const value = JSON.parse(original)
    if (damaged === 'missing') await rm(path)
    else if (damaged === 'corrupt') await writeFile(path, '{')
    else if (damaged === 'foreign') await writeFile(path, JSON.stringify({ ...value, identity: 'another-request' }))
    else {
      await writeFile(path, JSON.stringify({ ...value, state: 'pending', observation: undefined }))
      // Without the original request there is no authority to ask the transport
      // to reconcile this pending slot, even if a result happens to exist.
      const request = join(directory, 'request.json')
      const bytes = await readFile(request, 'utf8')
      await rm(request)
      restore.push(() => writeFile(request, bytes))
    }
    restore.push(() => writeFile(path, original))
  }
  expect((await f.observe()).kind).not.toBe('observed')
  expect(f.world.dispatches).toHaveLength(2)
  for (const undo of restore) await undo()
  expect((await f.observe()).kind).toBe('observed')
  expect(f.world.dispatches).toHaveLength(2)
})

test('prepared panel recovery retains the consumed infrastructure retry and permits fresh review for a moved head', async () => {
  const f = await preparedPanelFixture()
  const paid: BoundedWorkRequest[] = []
  const observe = async () => {
    const options = await f.prepare()
    const original = options.substrate.inRepl!
    options.substrate.inRepl = { ...original, async run(request, placement, signal) {
      if (request.result.schema === 'verdict' && request.role === 'review') {
        paid.push(request)
        return { kind: 'failed', class: 'infra', detail: 'fixture infrastructure failure' }
      }
      return original.run(request, placement, signal)
    } }
    const host = await createProjectBuildHost(options)
    const measured = await host.deps.measure()
    if (measured.kind !== 'known') throw Error('expected measured panel revision')
    return host.deps.observeReview(measured.value, 1)
  }
  expect((await observe()).kind).toBe('blocked')
  expect(paid).toHaveLength(2)
  expect((await observe()).kind).toBe('blocked')
  expect(paid).toHaveLength(2)
  const retryDirectory = dirname(paid[1]!.result.path)
  await rename(retryDirectory, `${retryDirectory}.saved`)
  expect((await observe()).kind).toBe('blocked')
  expect(paid).toHaveLength(2)
  await rename(`${retryDirectory}.saved`, retryDirectory)
  await f.move()
  expect((await observe()).kind).toBe('blocked')
  expect(paid).toHaveLength(4)
})

test('prepared panel recovery reconciles a lost acknowledgement through the original native request without another paid turn', async () => {
  const f = await preparedPanelFixture()
  const options = await f.prepare()
  const runner = options.substrate.inRepl!
  let lost = false
  options.substrate.inRepl = { ...runner, async run(request, placement, signal) {
    const outcome = await runner.run(request, placement, signal)
    if (request.role === 'review' && !lost) {
      lost = true
      throw Error('fixture: acknowledgement lost after native result settled')
    }
    return outcome
  } }
  const host = await createProjectBuildHost(options)
  const measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('expected measured panel revision')
  expect((await host.deps.observeReview(measured.value, 1)).kind).not.toBe('observed')
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['review'])
  const originalStep = f.world.dispatches[0]!.step_id
  expect((await f.observe()).kind).toBe('observed')
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['review', 'synthesis'])
  expect(f.world.dispatches[0]!.step_id).toBe(originalStep)
  expect((await f.observe()).kind).toBe('observed')
  expect(f.world.dispatches).toHaveLength(2)
})

for (const damaged of ['missing', 'corrupt', 'unarmed', 'foreign'] as const)
test(`prepared pending panel refuses ${damaged} native reservation without repurchasing and recovers when restored`, async () => {
  const f = await preparedPanelFixture()
  const options = await f.prepare()
  const runner = options.substrate.inRepl!
  options.substrate.inRepl = { ...runner, async run(request, placement, signal) {
    const outcome = await runner.run(request, placement, signal)
    if (request.role === 'review') throw Error('fixture: lost native acknowledgement')
    return outcome
  } }
  const host = await createProjectBuildHost(options)
  const measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('expected measured panel revision')
  expect((await host.deps.observeReview(measured.value, 1)).kind).not.toBe('observed')
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['review'])
  const state = join(f.context.stateRoot, f.row.id)
  const names = (await readdir(state)).filter(name => /^claude-step-[a-f0-9]{64}\.json$/.test(name))
  // Positive control: damage the actual runner's single paid reservation, not
  // a fixture-only idempotence map or a guessed evidence path.
  expect(names).toHaveLength(1)
  const reservation = join(state, names[0]!)
  const original = await readFile(reservation, 'utf8')
  expect(original).toContain(f.world.dispatches[0]!.step_id)
  expect(original).toEndWith('\n#dispatch-armed\n')
  if (damaged === 'missing') await rm(reservation)
  else if (damaged === 'corrupt') await writeFile(reservation, '{')
  else if (damaged === 'unarmed') await writeFile(reservation, original.replace('\n#dispatch-armed\n', ''))
  else await writeFile(reservation, original.replace(f.row.id, 'foreign-run'))
  const recovered = await f.observe()
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['review'])
  expect(recovered.kind).not.toBe('observed')
  await writeFile(reservation, original)
  expect((await f.observe()).kind).toBe('observed')
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['review', 'synthesis'])
  expect((await f.observe()).kind).toBe('observed')
  expect(f.world.dispatches).toHaveLength(2)
})

test('prepared panel recovery cannot authorize a verdict across an actual child credential change during dispatch', async () => {
  const f = await preparedPanelFixture()
  const session = (await pool.get(f.key))!
  const originalCredential = session.authFingerprint
  const options = await f.prepare()
  const runner = options.substrate.inRepl!
  options.substrate.inRepl = { ...runner, async run(request, placement, signal) {
    if (request.role === 'review') session.authFingerprint = 'changed-during-actual-dispatch'
    return runner.run(request, placement, signal)
  } }
  const host = await createProjectBuildHost(options)
  const measured = await host.deps.measure()
  if (measured.kind !== 'known') throw Error('expected measured panel revision')
  expect((await host.deps.observeReview(measured.value, 1)).kind).not.toBe('observed')
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['review'])
  session.authFingerprint = originalCredential
  expect((await f.observe()).kind).not.toBe('observed')
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['review'])
})

test('Codex owner with unavailable selected Claude credentials refuses before any worker or publication', async () => {
  const f = await codexOwnerWithClaude()
  f.context.env.CLAUDE_CODE_OAUTH_TOKEN = 'wrong-selected-credential'
  await expect(drive(f)).rejects.toThrow('provider-not-connected')
  expect(f.children).toEqual([])
  await expect(readFile(f.calls, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.commands.some(argv => argv[0] === 'gh' && argv.includes('create'))).toBe(false)
})

test('Codex owner cannot substitute its native child for a missing configured Claude runner', async () => {
  const f = await codexOwnerWithClaude()
  const prepared = await f.prepare()
  delete prepared.substrate.headless.anthropic
  const host = await createProjectBuildHost(prepared)
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind).not.toBe('merged')
  expect(f.children).toEqual([])
  await expect(readFile(f.calls, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

test('Codex owner observes wrong Claude schema as unknown without building or publishing', async () => {
  const f = await codexOwnerWithClaude('wrong-schema')
  const outcome = await drive(f)
  expect(outcome.kind).not.toBe('merged')
  expect(f.children).toEqual([])
  const calls = (await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(calls.map(call => call.request.role)).toEqual(['plan'])
  await expect(readFile(calls[0].request.result.path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.commands.some(argv => argv[0] === 'gh' && argv.includes('create'))).toBe(false)
})

test('prepared Codex build/fix transport publishes canonical artifacts while unattested review remains unavailable', async () => {
  const f = await fixture()
  const ownerHome = await mkdtemp(join(tmpdir(), 'project-build-owner-home-'))
  cleanups.push(() => rm(ownerHome, { recursive: true, force: true }))
  f.context.stateRoot = join(ownerHome, '.trident', 'project-builds')
  f.context.provider = 'openai-codex'
  f.input.phase_models = { ...f.input.phase_models, build: { model: 'sol' }, review_adversarial: { model: 'sol' } }
  const children: BoundedWorkRequest[] = []
  const execute = literalWorker(f.world)
  const guard = new CodexOwnerBindings(async () => ({ cwd: f.context.projectDir, codexHome: ownerHome, credentialIdentity: 'fixture', env: {} }))
  f.context.codexOwnerBindings = {
    guardBuildRunner: (project, worker) => guard.guardBuildRunner(project, worker),
    actingTurn: project => async turn => {
      expect(project).toBe(f.context.projectId)
      expect(turn.request.result.path.startsWith(join(f.context.projectDir, '.neutron', 'build-results'))).toBe(true)
      expect(turn.request.brief.path.startsWith(f.context.stateRoot)).toBe(true)
      children.push(turn.request)
      await execute('Execute the prompt in this JSON dispatch specification: ' + JSON.stringify(turn.spec))
      return { kind: 'turn-ended' }
    },
  }
  await expect(f.prepare()).rejects.toThrow('lacks attested read-only child execution')
  f.input.phase_models = { ...f.input.phase_models, review_adversarial: { model: 'opus' } }
  const prepared = await f.prepare()
  for (const role of ['build', 'fix'] as const) {
    const request: BoundedWorkRequest = { ...prepared.workers[role].request, run_id: f.row.id, step_id: `${f.row.id}:${role}:0`, role, needs_approval_decision: false }
    // Exercise the prepared build runner without bypassing the full host's
    // review admission refusal. This is fixture-owned measured turn context.
    const snapshot = { head: await gitOut(f.world.run, request.cwd, ['rev-parse', 'HEAD']), diff: '', pr: null }
    await writeFile(workContextPath(request.brief.path), JSON.stringify({ request, snapshot, previous: {}, findings: [] }))
    expect((await prepared.substrate.inRepl!.run(request, 'in-repl', new AbortController().signal)).kind).toBe('completed')
  }
  expect(children.map(request => request.role)).toEqual(['build', 'fix'])
  const state = join(f.context.stateRoot, encodeURIComponent(f.row.id))
  for (const role of ['build', 'fix']) {
    const artifact = JSON.parse(await readFile(join(state, `${role}.result`), 'utf8'))
    expect(artifact.run_id).toBe(f.row.id)
    expect(artifact.kind).toBe('completed')
  }
  expect(prepared.substrate.inRepl!.supports('review', 'in-repl')).toMatchObject({ ok: false, reason: 'capability-unsupported' })
  expect(prepared.substrate.inRepl!.supports('synthesis', 'in-repl')).toMatchObject({ ok: false, reason: 'capability-unsupported' })
  await guard.close()
})

test.each(['valid', 'forbidden-edit', 'wrong-schema', 'restore-lost', 'ack-lost', 'restore-mismatch'] as const)('Codex owner restricted same-provider panel and synthesis: %s', async fault => {
  const f = await codexOwnerWithClaude()
  f.input.phase_models = { ...f.input.phase_models, review_adversarial: { model: 'sol' }, review_codex: { model: 'sol' }, synthesis: { model: 'sol' } }
  const native = await restrictedOwnerFixture({ projectId: f.context.projectId, cwd: f.context.projectDir, execute: literalWorker(f.world), childSettlesAfterMs: 30,
    ...(fault === 'forbidden-edit' ? { forbiddenEdit: true } : {}),
    ...(fault === 'wrong-schema' ? { wrongSchema: true } : {}),
    ...(fault === 'restore-lost' ? { drop: 'reviewRestore' } : {}),
    ...(fault === 'ack-lost' ? { drop: 'reviewAcknowledge' } : {}),
    ...(fault === 'restore-mismatch' ? { badRestore: true } : {}),
  })
  cleanups.push(() => native.close())
  f.context.codexOwnerBindings = native.bindings
  const before = await gitOut(f.world.run, f.origin, ['rev-parse', 'refs/heads/main'])
  const outcome = await drive(f)
  expect(native.errors).toEqual([])
  expect(native.opens()).toBe(1)
  if (fault === 'valid') {
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(native.children.map(child => child.role)).toEqual(['build', 'review', 'review', 'review', 'synthesis'])
    expect(native.wire.filter(message => message.operation === 'reviewRelease')).toHaveLength(4)
    expect(await gitOut(f.world.run, f.origin, ['rev-parse', 'refs/heads/main'])).not.toBe(before)
    expect(f.github.prs[0]?.state).toBe('MERGED')
    const events = []
    for await (const event of native.bindings.start(f.context.projectId, { prompt: 'next owner chat', tools: [], model_preference: [] }).events) events.push(event)
    expect(events.at(-1)?.kind).toBe('completion')
  } else {
    expect(outcome.kind, why(f, outcome)).not.toBe('merged')
    expect(await gitOut(f.world.run, f.origin, ['rev-parse', 'refs/heads/main'])).toBe(before)
    expect(f.github.prs.some(pr => pr.state === 'MERGED')).toBe(false)
    expect(native.wire.filter(message => message.operation === 'reviewRelease')).toHaveLength(0)
  }
  const claude = (await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(claude.map(call => call.request.role)).toEqual(['plan'])
}, 30_000)

test('Bun workspace dependencies are local before workers and publication consumes them', async () => {
  const f = await fixture({ bunWorkspace: true })
  f.input.test_strategy_intermediate = 'Run targeted checks only.'
  const prepared = await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  const consumed = await spawnCapture(['bun', 'app/check.ts'], worktree)
  expect(consumed.stdout).toBe('dependency consumed')
  expect(consumed.ok).toBe(true)
  await expect(readFile(join(worktree, 'lifecycle-ran'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.world.dispatches).toEqual([])
  const host = await createProjectBuildHost(prepared)
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  const state = join(f.context.stateRoot, encodeURIComponent(f.row.id))
  expect(await readFile(join(state, 'dependencies.log'), 'utf8')).toContain('Worktree-local dependency preparation completed')
  expect(await readFile(join(state, 'suite-round-1.log'), 'utf8')).toContain('dependency consumed')
}, 120_000)

test('Bun workspace recovery repairs missing dependencies before workers', async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  await rm(join(worktree, 'node_modules'), { recursive: true })
  await rm(join(worktree, 'app', 'node_modules'), { recursive: true })
  const broken = await spawnCapture(['bun', 'scripts/ci/verify-workspace-deps.ts'], worktree)
  expect(broken.ok).toBe(false)
  expect(broken.stderr).toContain('node_modules/.bun does not exist')
  f.input.run = f.store.get(f.row.id)!
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  const log = await readFile(join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies.log'), 'utf8')
  expect(log.match(/Worktree-local dependency preparation completed/g)).toHaveLength(2)
}, 120_000)

test('Bun workspace install admission refuses unknown and low space, then admits recovered capacity', async () => {
  const reserveBytes = 5_368_709_120n
  for (const observation of [null, -1n, reserveBytes - 1n, 'throws'] as const) {
    const f = await fixture({ bunWorkspace: true })
    const original = f.context.runInstall!
    let commands = 0
    f.context.runInstall = Object.assign(async (...args: Parameters<typeof original>) => {
      commands++
      return original(...args)
    }, { writesDiffOutput: true as const })
    f.context.measureInstallAvailableBytes = async worktree => {
      expect(worktree).toBe(f.store.get(f.row.id)!.worktree!)
      if (observation === 'throws') throw new Error('measurement unavailable')
      return observation
    }
    await expect(f.prepare()).rejects.toThrow('dependency install paused')
    expect(commands).toBe(0)
    expect(f.world.dispatches).toEqual([])
    const state = join(f.context.stateRoot, encodeURIComponent(f.row.id))
    await expect(readFile(join(state, 'dependencies-receipt.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    f.input.run = f.store.get(f.row.id)!
    // Exact boundary is eligible; it is a start-admission reserve, not an estimate
    // of the eventual install size or a promise against concurrent disk usage.
    f.context.measureInstallAvailableBytes = async () => reserveBytes + (observation === 'throws' ? 1n : 0n)
    await f.prepare()
    expect(commands).toBe(2)
    const worktree = f.store.get(f.row.id)!.worktree!
    expect((await spawnCapture(['bun', 'app/check.ts'], worktree)).stdout).toBe('dependency consumed')
  }
}, 120_000)

test('Bun workspace disk measurement reads the destination filesystem and unknown paths refuse', async () => {
  const f = await fixture({ bunWorkspace: true })
  const measured = await projectInstallAvailableBytes(f.repo)
  expect(typeof measured).toBe('bigint')
  expect(measured! >= 0n).toBe(true)
  expect(await projectInstallAvailableBytes(join(f.repo, 'absent-filesystem-probe'))).toBeNull()
})

test('Bun workspace unchanged recovery saves an install and still verifies before merging', async () => {
  const f = await fixture({ bunWorkspace: true })
  const original = f.context.runInstall!
  const calls: string[] = []
  f.context.runInstall = Object.assign(async (...args: Parameters<typeof original>) => {
    calls.push(args[0][2]!.includes('verify-workspace-deps.ts') ? 'verify' : 'install')
    return original(...args)
  }, { writesDiffOutput: true as const })
  await f.prepare()
  expect(calls).toEqual(['install', 'verify'])
  let measured = 0
  f.context.measureInstallAvailableBytes = async () => { measured++; return 0n }
  f.input.run = f.store.get(f.row.id)!
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(calls).toEqual(['install', 'verify', 'verify'])
  expect(measured).toBe(0)
}, 120_000)

test('package-local workspace resolution retains one host suite through publication', async () => {
  const f = await fixture({ bunWorkspace: true, bunWorkspaceSibling: true })
  // A wrong importer can bypass the correct package-local link and find this
  // stale ancestor. Actual project execution must keep consuming its local code.
  const ancestor = join(f.repo, 'node_modules', '@fixture', 'sdk')
  await mkdir(ancestor, { recursive: true })
  await writeFile(join(ancestor, 'package.json'), JSON.stringify({ name: '@fixture/sdk', main: 'index.js' }))
  await writeFile(join(ancestor, 'index.js'), 'exports.message = "stale ancestor"\n')
  const originalInstall = f.context.runInstall!
  const originalSuite = f.context.runSuite!
  let installs = 0, suites = 0
  f.context.runInstall = Object.assign(async (...args: Parameters<typeof originalInstall>) => {
    if (!args[0][2]!.includes('verify-workspace-deps.ts')) installs++
    return originalInstall(...args)
  }, { writesDiffOutput: true as const })
  f.context.runSuite = async (...args) => { suites++; return originalSuite(...args) }
  // Restricted ancestors allow known-path traversal but deny directory listing.
  // Keep writes for host state creation, and prove this is not a root bypass.
  await chmod(f.dir, 0o300)
  cleanups.push(() => chmod(f.dir, 0o700))
  await expect(readdir(f.dir)).rejects.toMatchObject({ code: 'EACCES' })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  const receipt = join(f.context.stateRoot, f.row.id, 'dependencies-receipt.json')
  const consumed = await spawnCapture(['bun', 'app/check.ts'], worktree)
  expect(consumed.ok, consumed.stderr).toBe(true)
  expect(consumed.stdout).toBe('dependency consumed')
  expect(JSON.parse(await readFile(receipt, 'utf8')).resolution).toMatch(/^[a-f0-9]{64}$/)
  f.input.run = f.store.get(f.row.id)!
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(installs).toBe(1)
  expect(suites).toBe(1)
  const receipts = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-suite-receipt' && JSON.parse(event.meta!).receipt)
  expect(receipts).toHaveLength(1)
}, 120_000)

for (const changed of ['root manifest', 'workspace manifest', 'lockfile', 'config', 'branch verifier',
  'revision', 'missing receipt', 'corrupt receipt', 'wrong receipt', 'missing modules', 'toolchain'] as const) {
  test(`Bun workspace receipt requires installation after changed ${changed}`, async () => {
    const f = await fixture({ bunWorkspace: true })
    await f.prepare()
    const worktree = f.store.get(f.row.id)!.worktree!
    const receipt = join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies-receipt.json')
    // Positive control: a real verified install created the observation we invalidate.
    expect(JSON.parse(await readFile(receipt, 'utf8')).key).toMatch(/^[a-f0-9]{64}$/)
    const originalPath = process.env.PATH
    if (changed === 'revision') {
      await gitOut(spawnCapture, worktree, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture revision'])
    } else if (changed === 'missing receipt' || changed === 'missing modules') {
      await rm(changed === 'missing receipt' ? receipt : join(worktree, 'node_modules'), { recursive: true })
    } else if (changed === 'corrupt receipt') await writeFile(receipt, 'invalid')
    else if (changed === 'wrong receipt') {
      const stored = JSON.parse(await readFile(receipt, 'utf8'))
      await writeFile(receipt, JSON.stringify({ ...stored, key: '0'.repeat(64) }))
    } else if (changed === 'toolchain') {
      const bin = join(f.dir, 'replacement-toolchain')
      await mkdir(bin)
      const actual = Bun.which('bun')!
      await writeFile(join(bin, 'bun'), `#!/bin/sh\nexec '${actual.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 })
      process.env.PATH = `${bin}:${originalPath}`
    } else {
      const path = join(worktree, {
        'root manifest': 'package.json', 'workspace manifest': 'app/package.json', 'lockfile': 'bun.lock',
        'config': 'bunfig.toml', 'branch verifier': 'scripts/ci/verify-workspace-deps.ts',
      }[changed])
      await writeFile(path, `${await readFile(path, 'utf8')}\n`)
    }
    const original = f.context.runInstall!
    const calls: string[] = []
    f.context.runInstall = Object.assign(async (...args: Parameters<typeof original>) => {
      calls.push(args[0][2]!.includes('verify-workspace-deps.ts') ? 'verify' : 'install')
      return original(...args)
    }, { writesDiffOutput: true as const })
    try {
      await f.prepare()
      expect(calls).toEqual(['install', 'verify'])
      expect(JSON.parse(await readFile(receipt, 'utf8')).key).toMatch(/^[a-f0-9]{64}$/)
    } finally { process.env.PATH = originalPath }
  }, 30_000)
}

test('Bun workspace reused receipt never hides verifier failure and failure invalidates success', async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const receipt = join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies-receipt.json')
  const stored = await readFile(receipt, 'utf8')
  expect(JSON.parse(stored).key).toMatch(/^[a-f0-9]{64}$/)
  const original = f.context.runInstall!
  const calls: string[] = []
  let failVerification = true
  f.context.runInstall = Object.assign(async (...args: Parameters<typeof original>) => {
    const verifier = args[0][2]!.includes('verify-workspace-deps.ts')
    calls.push(verifier ? 'verify' : 'install')
    if (verifier && failVerification) return { ok: false, exit_code: 3, stdout: '', stderr: 'verification failed' }
    return original(...args)
  }, { writesDiffOutput: true as const })
  await expect(f.prepare()).rejects.toThrow('workspace dependency verification did not complete successfully')
  expect(calls).toEqual(['verify'])
  await expect(readFile(receipt)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.world.dispatches).toEqual([])
  failVerification = false
  await f.prepare()
  expect(calls).toEqual(['verify', 'install', 'verify'])
}, 30_000)

test('Bun workspace receipt cannot borrow an ancestor after its local dependency disappears', async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  const ancestor = join(worktree, '..', 'node_modules', 'fixture-dependency')
  await mkdir(ancestor, { recursive: true })
  await writeFile(join(ancestor, 'package.json'), JSON.stringify({ name: 'fixture-dependency', main: 'index.js' }))
  await writeFile(join(ancestor, 'index.js'), 'exports.message = "borrowed dependency"')
  await rm(join(worktree, 'app', 'node_modules', 'fixture-dependency'))
  // Positive control: the old verifier really accepts the ancestor resolution.
  const verifier = fileURLToPath(new URL('../../scripts/ci/verify-workspace-deps.ts', import.meta.url))
  expect((await spawnCapture(['bun', '--config=/dev/null', '--no-env-file', verifier, worktree], f.dir)).ok).toBe(true)
  expect((await spawnCapture(['bun', 'app/check.ts'], worktree)).stderr).toContain('wrong dependency')
  const original = f.context.runInstall!
  let installs = 0
  f.context.runInstall = Object.assign(async (...args: Parameters<typeof original>) => {
    if (!args[0][2]!.includes('verify-workspace-deps.ts')) installs++
    return original(...args)
  }, { writesDiffOutput: true as const })
  await f.prepare()
  expect(installs).toBe(1)
  expect((await spawnCapture(['bun', 'app/check.ts'], worktree)).stdout).toBe('dependency consumed')
}, 30_000)

for (const shape of ['borrowed', 'hoisted'] as const) {
  test(`Bun workspace receipt tracks ${shape} peer dependencies`, async () => {
    const f = await fixture({ bunWorkspace: true, bunWorkspacePeer: true })
    await f.prepare()
    const worktree = f.store.get(f.row.id)!.worktree!
    const local = join(worktree, 'app', 'node_modules', 'fixture-peer')
    const target = await realpath(local)
    if (shape === 'borrowed') {
      const ancestor = join(worktree, '..', 'node_modules', 'fixture-peer')
      await mkdir(ancestor, { recursive: true })
      await writeFile(join(ancestor, 'package.json'), JSON.stringify({ name: 'fixture-peer', main: 'index.js' }))
      await writeFile(join(ancestor, 'index.js'), 'exports.message = "borrowed peer"')
    } else await symlink(target, join(worktree, 'node_modules', 'fixture-peer'))
    await rm(local)
    const before = await spawnCapture(['bun', 'app/check.ts'], worktree)
    if (shape === 'borrowed') expect(before.stderr).toContain('wrong peer')
    else expect(before.ok, before.stderr).toBe(true)
    const original = f.context.runInstall!
    let installs = 0
    f.context.runInstall = Object.assign(async (...args: Parameters<typeof original>) => {
      if (!args[0][2]!.includes('verify-workspace-deps.ts')) installs++
      return original(...args)
    }, { writesDiffOutput: true as const })
    await f.prepare()
    expect(installs).toBe(shape === 'borrowed' ? 1 : 0)
    const after = await spawnCapture(['bun', 'app/check.ts'], worktree)
    expect(after.ok, after.stderr).toBe(true)
  }, 30_000)
}

test('Bun workspace preparation never records external peer resolution as reusable evidence', async () => {
  const f = await fixture({ bunWorkspace: true, bunWorkspacePeer: true })
  const ancestor = join(f.dir, 'external-peer')
  await mkdir(ancestor)
  await writeFile(join(ancestor, 'package.json'), JSON.stringify({ name: 'fixture-peer', main: 'index.js' }))
  await writeFile(join(ancestor, 'index.js'), 'exports.message = "borrowed peer"')
  const original = f.context.runInstall!
  let borrow = true
  let installs = 0
  f.context.runInstall = Object.assign(async (...args: Parameters<typeof original>) => {
    if (args[0][2]!.includes('verify-workspace-deps.ts')) return original(...args)
    installs++
    const local = join(args[1]!, 'app', 'node_modules', 'fixture-peer')
    await rm(local, { force: true })
    const result = await original(...args)
    if (borrow) {
      await rm(local)
      await symlink(ancestor, local)
    }
    return result
  }, { writesDiffOutput: true as const })
  const receipt = join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies-receipt.json')
  await f.prepare()
  await expect(readFile(receipt)).rejects.toMatchObject({ code: 'ENOENT' })
  await f.prepare()
  expect(installs).toBe(2)
  await expect(readFile(receipt)).rejects.toMatchObject({ code: 'ENOENT' })
  borrow = false
  await f.prepare()
  expect(JSON.parse(await readFile(receipt, 'utf8')).resolution).toMatch(/^[a-f0-9]{64}$/)
  await f.prepare()
  expect(installs).toBe(3)
}, 30_000)

test('Bun workspace receipt preserves valid root-local hoisting and stable unresolved optional probes', async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  const local = join(worktree, 'app', 'node_modules', 'fixture-dependency')
  const target = await realpath(local)
  await symlink(target, join(worktree, 'node_modules', 'fixture-dependency'))
  await rm(local)
  const manifest = join(worktree, 'app', 'package.json')
  const parsed = JSON.parse(await readFile(manifest, 'utf8'))
  await writeFile(manifest, JSON.stringify({ ...parsed, optionalDependencies: { 'unavailable-fixture-optional': '*' } }))
  const original = f.context.runInstall!
  let installs = 0
  f.context.runInstall = Object.assign(async (...args: Parameters<typeof original>) => {
    if (!args[0][2]!.includes('verify-workspace-deps.ts')) {
      installs++
      // Model an installer that omits an unavailable optional package. All
      // resolution/verifier/receipt behavior remains the real consuming path.
      return { ok: true, exit_code: 0, stdout: '', stderr: '' }
    }
    return original(...args)
  }, { writesDiffOutput: true as const })
  await f.prepare()
  expect(installs).toBe(1)
  await f.prepare()
  expect(installs).toBe(1)
  expect((await spawnCapture(['bun', 'app/check.ts'], worktree)).stdout).toBe('dependency consumed')
}, 30_000)

test('Bun workspace receipt refuses a borrowed Bun store before workers', async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  const store = join(worktree, 'node_modules', '.bun')
  const borrowed = join(f.dir, 'borrowed-store')
  await rename(store, borrowed)
  await symlink(borrowed, store)
  f.context.runInstall = Object.assign(async () => { throw new Error('must refuse before commands') }, { writesDiffOutput: true as const })
  await expect(f.prepare()).rejects.toThrow('Bun store must be a worktree-local directory')
  expect(f.world.dispatches).toEqual([])
  await expect(readFile(join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies-receipt.json')))
    .rejects.toMatchObject({ code: 'ENOENT' })
}, 30_000)

for (const shape of ['failure', 'failure-installed', 'empty-success', 'empty-store', 'timeout', 'timeout-installed'] as const) {
  test(`Bun workspace install ${shape} cannot dispatch or publish`, async () => {
    const f = await fixture({ bunWorkspace: true })
    let installs = 0
    const original = f.context.runInstall!
    f.context.runInstall = Object.assign(async (argv: string[], cwd?: string, env?: Record<string, string>, timeout?: number) => {
      if (argv[2]?.includes('verify-workspace-deps.ts')) return original(argv, cwd, env, timeout)
      installs++
      expect(timeout).toBe(PROJECT_DEPENDENCIES_TIMEOUT_MS)
      if (shape === 'empty-store') await mkdir(join(cwd!, 'node_modules', '.bun'), { recursive: true })
      if (shape.endsWith('-installed')) expect((await original(argv, cwd, env, timeout)).ok).toBe(true)
      const failed = shape.startsWith('failure')
      return { ok: !failed, exit_code: failed ? 1 : 0,
        stdout: '', stderr: '', ...(shape.startsWith('timeout') ? { timed_out: true } : {}) }
    }, { writesDiffOutput: true as const })
    await expect(drive(f)).rejects.toThrow('Build dependency preparation failed')
    expect(installs).toBe(1)
    expect(f.world.dispatches).toEqual([])
    expect(f.github.prs).toEqual([])
    const log = await readFile(join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies.log'), 'utf8')
    expect(log).toContain('REFUSED:')
    await expect(readFile(join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies-receipt.json')))
      .rejects.toMatchObject({ code: 'ENOENT' })
  }, 30_000)
}

test('Bun workspace publication suite still refuses merge when dependencies disappear', async () => {
  const f = await fixture({ bunWorkspace: true })
  f.input.test_strategy_intermediate = 'Run targeted checks only.'
  const prepared = await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  await rm(join(worktree, 'node_modules'), { recursive: true })
  const host = await createProjectBuildHost(prepared)
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind).not.toBe('merged')
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'build')).toBe(true)
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
  expect(await gitOut(spawnCapture, f.origin, ['rev-parse', 'refs/heads/main'])).toBe(f.baseSha)
  expect(await readFile(join(f.context.stateRoot, encodeURIComponent(f.row.id), 'suite-round-1.log'), 'utf8'))
    .toContain('node_modules/.bun does not exist')
}, 120_000)

test('Bun workspace recovery rejects a shared node_modules symlink before installation', async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  await rm(join(worktree, 'node_modules'), { recursive: true })
  await mkdir(join(f.repo, 'node_modules'))
  await symlink(join(f.repo, 'node_modules'), join(worktree, 'node_modules'))
  f.context.runInstall = Object.assign(async () => { throw new Error('must reject before install') }, { writesDiffOutput: true as const })
  await expect(f.prepare()).rejects.toThrow('node_modules must be a worktree-local directory')
  expect(f.world.dispatches).toEqual([])
  expect(f.github.prs).toEqual([])
}, 30_000)

test('Bun workspace hung installer is killed by the bounded host watchdog', async () => {
  const f = await fixture({ bunWorkspace: true })
  f.context.runInstall = Object.assign((_argv: string[], cwd?: string, env?: Record<string, string>, timeout?: number) =>
    spawnCapture(['bash', '-c', 'exec sleep 60'], cwd, env, timeout), { writesDiffOutput: true as const })
  const nativeTimeout = globalThis.setTimeout
  const clock = spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    nativeTimeout(callback, ms === PROJECT_DEPENDENCIES_TIMEOUT_MS ? 20 : ms, ...args)
  ) as typeof setTimeout)
  try {
    await expect(drive(f)).rejects.toThrow('Build dependency preparation failed')
    const log = await readFile(join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies.log'), 'utf8')
    expect(log).toContain('timed_out=true')
    expect(f.world.dispatches).toEqual([])
    expect(f.github.prs).toEqual([])
  } finally { clock.mockRestore() }
}, 30_000)

test('Bun workspace preparation uses the host verifier without executing the branch verifier', async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  await writeFile(join(worktree, 'scripts', 'ci', 'verify-workspace-deps.ts'),
    'await Bun.write("branch-verifier-ran", "executed"); process.exit(0)\n')
  await f.prepare()
  await expect(readFile(join(worktree, 'branch-verifier-ran'))).rejects.toMatchObject({ code: 'ENOENT' })
  // Positive control: the replaced branch script is executable and produces the marker.
  const executed = await spawnCapture(['bun', 'scripts/ci/verify-workspace-deps.ts'], worktree)
  expect(executed.ok).toBe(true)
  expect(await readFile(join(worktree, 'branch-verifier-ran'), 'utf8')).toBe('executed')
}, 30_000)

test('Bun workspace preparation cannot execute branch bunfig preloads through the host verifier', async () => {
  const f = await fixture({ bunWorkspace: true })
  await f.prepare()
  const worktree = f.store.get(f.row.id)!.worktree!
  const marker = join(f.dir, 'branch-preload-ran')
  await writeFile(join(worktree, 'preload.ts'), `await Bun.write(${JSON.stringify(marker)}, "executed")\n`)
  await writeFile(join(worktree, 'bunfig.toml'), 'preload = ["./preload.ts"]\n[install]\nlinker = "isolated"\n')
  const verifier = fileURLToPath(new URL('../../scripts/ci/verify-workspace-deps.ts', import.meta.url))
  // Positive control reproduces the old invocation: a trusted absolute script
  // still runs the worktree's preload before checking any dependencies.
  const oldInvocation = await spawnCapture(['bun', verifier, worktree], worktree)
  expect(oldInvocation.ok, oldInvocation.stderr).toBe(true)
  expect(await readFile(marker, 'utf8')).toBe('executed')
  await rm(marker)
  const original = f.context.runInstall!
  const observed: string[] = []
  f.context.runInstall = Object.assign(async (argv: string[], cwd?: string, env?: Record<string, string>, timeout?: number) => {
    const result = await original(argv, cwd, env, timeout)
    // Observe each exact production command separately, including bun install
    // from the worktree; --ignore-scripts is not a runtime preload boundary.
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    observed.push(argv[2]?.includes('verify-workspace-deps.ts') ? 'verify' : 'install')
    return result
  }, { writesDiffOutput: true as const })
  await f.prepare()
  expect(observed).toEqual(['install', 'verify'])
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
  const log = await readFile(join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies.log'), 'utf8')
  expect(log.match(/workspace dependency verification: exit=0; timed_out=false/g)).toHaveLength(2)
  expect(f.world.dispatches).toEqual([])
}, 30_000)

for (const [kind, manifest] of [
  ['no manifest', undefined],
  ['npm workspace', { workspaces: ['app'], packageManager: 'npm@10.0.0' }],
  ['unmarked workspace', { workspaces: ['app'] }],
  ['Bun single package', { packageManager: 'bun@1.3.13' }],
] as const) {
  test(`non-Bun-workspace repository (${kind}) never invokes dependency installation and can merge`, async () => {
    const f = await fixture(manifest ? { manifest } : {})
    let installs = 0
    f.context.runInstall = Object.assign(async () => {
      installs++
      throw new Error('non-Bun repository must not be installed with Bun')
    }, { writesDiffOutput: true as const })
    const outcome = await drive(f)
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(installs).toBe(0)
  }, 120_000)
}

async function codexReviewEvidence(f: Awaited<ReturnType<typeof fixture>>) {
  const calls = (await readFile(f.codexCalls, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const state = join(f.context.stateRoot, encodeURIComponent(f.row.id))
  for (const entry of await readdir(state, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('review-')) continue
    const directory = join(state, entry.name)
    const brief = JSON.parse(await readFile(join(directory, 'brief.json'), 'utf8'))
    if (brief.seat !== 'review_codex') continue
    return { calls, brief, envelope: JSON.parse(await readFile(join(directory, 'result.json'), 'utf8')) }
  }
  throw new Error('Codex review evidence directory was not retained')
}

/**
 * Recreate what a fresh retry sees after its prior process published and then
 * died: the new worktree is still at the pinned base, while the real remote
 * branch and its open PR point at the prior process's different commit.
 */
async function seedPriorPublication(f: Awaited<ReturnType<typeof fixture>>, publishedPr: number) {
  const options = await f.prepare()
  const run = f.store.get(f.row.id)!
  if (!run.branch || !run.worktree) throw new Error('prepared run has no branch or worktree')
  const setup = async (args: string[]) => {
    const result = await spawnCapture(['git', '-C', f.repo, ...args], f.repo)
    if (!result.ok) throw new Error(`prior publication setup failed: ${result.stderr}`)
    return result.stdout.trim()
  }
  await setup(['switch', '-c', 'prior-publication', 'main'])
  await writeFile(join(f.repo, 'NOTES.md'), 'seed\nprior publication\n')
  await setup(['add', '--', 'NOTES.md'])
  await setup(['commit', '-m', 'test: prior publication'])
  const priorHead = await setup(['rev-parse', 'HEAD^{commit}'])
  await setup(['push', f.origin, `${priorHead}:refs/heads/${run.branch}`])
  await setup(['switch', 'main'])
  await setup(['branch', '-D', 'prior-publication'])
  f.github.prs.push({ number: 1, state: 'OPEN', headRefName: run.branch, baseRefName: 'main' })
  await f.store.update(f.row.id, { published_pr: publishedPr })
  return { options, branch: run.branch, worktree: run.worktree, priorHead }
}

/**
 * ONE DRIVER PROCESS THAT DOES NOT LIVE TO CLEAN UP.
 *
 * `createProjectBuildHost(...).run` wraps every build in `withProductionCleanup`
 * (`project-build-host.ts:104-112`), whose `finally` removes the worktree and
 * deletes the branch. A gateway that is KILLED mid-run never reaches that finally,
 * and the whole point of resume is what the next process finds on disk — so this
 * drives the same `buildRun` state machine over the same real `host.deps` and
 * `host.workers` and simply stops when the driver returns.
 *
 * The four fields below are the ONLY thing reconstructed here; they are exactly
 * what `project-build-host.ts:107` passes, read from the same places.
 */
async function driveUntilTheProcessDies(f: Awaited<ReturnType<typeof fixture>>, start: 'fresh' | 'resume'): Promise<BuildRunOutcome> {
  const host = await createProjectBuildHost(await f.prepare())
  return buildRun({ mode: 'implementation', start, run_id: f.row.id, workers: host.workers,
    repl_provider: 'anthropic', merge_mode: f.store.get(f.row.id)!.merge_mode },
  host.deps, new AbortController().signal)
}

for (const owned of [true, false]) for (const intermediate of [false, true]) test(`salvaged publication ${owned ? 'carries its creation receipt' : 'does not adopt a discovered PR'} into the real retry consumer${intermediate ? ' across an intermediate failed card attempt' : ''}`, async () => {
  const task = 'Record a note in NOTES.md and verify the note survives publication and retry'
  const f = await fixture({ dispatchTask: task })
  const firstHost = await createProjectBuildHost(await f.prepare())
  firstHost.deps.publishGate = async () => ({ kind: 'blocked', on: 'fixture proof infrastructure unavailable' })
  expect(await buildRun({ mode: 'implementation', start: 'fresh', run_id: f.row.id,
    workers: firstHost.workers, repl_provider: 'anthropic', merge_mode: 'pr' },
  firstHost.deps, new AbortController().signal)).toMatchObject({ kind: 'blocked', phase: 'publish' })
  const checkpoint = lastCheckpoint(f)
  const prior = f.store.get(f.row.id)!
  expect(checkpoint).toMatchObject({ stage: 'built', round: 1 })
  if (!owned) f.github.prs.push({ number: 1, state: 'OPEN', headRefName: prior.branch!, baseRefName: 'main' })
  const salvageHost = Object.assign(async (...args: Parameters<typeof f.context.runHost>) => {
    const argv = args[0]
    if (argv[0] === 'gh' && argv[1] === 'pr' && argv[2] === 'list' && argv.includes('--jq')) {
      const pr = f.github.prs.find(row => row.headRefName === argv[argv.indexOf('--head') + 1])
      return { ok: true, exit_code: 0, stdout: pr ? String(pr.number) : '', stderr: '' }
    }
    return f.context.runHost(...args)
  }, { writesDiffOutput: true as const })
  const orch = buildTridentOrchestrator({ fire_workflow: async () => { throw Error('No build dispatch during salvage') },
    db_path: f.input.db_path, base_branch: 'main', run_host: salvageHost, sleep: async () => {},
    with_salvage_reservation: (run, body) => f.store.withSalvageReservation(run, body),
    persist_refire_reset: async (id, patch) => { await f.store.update(id, patch) },
    leak_preflight: async input => ({ status: 'clean', head: input.head, findings: [], skipped_rules: [], attempts: 0, note: 'fixture scanner' }) })
  const salvaged = await orch.reconcile_stranded({ ...prior, phase: 'failed', failure_reason: 'proof infrastructure unavailable' })
  expect(salvaged).not.toBeNull()
  expect(salvaged!.pr).toBe(1)
  expect(salvaged!.published_pr).toBe(owned ? 1 : null)
  // The old driver is terminal and its worktree has been released before a new
  // launch claims the same branch; the saved build checkpoint survives cleanup.
  expect((await spawnCapture(['git', '-C', f.repo, 'worktree', 'remove', '--force', prior.worktree!], f.repo)).ok).toBe(true)
  await f.store.save({ ...salvaged!, worktree: null })
  const board = new WorkBoardStore(f.db)
  const card = await board.create('project', { title: task })
  await board.attachRun('project', card.id, prior.id)
  await board.detachRun('project', prior.id, 'failed', { pr: salvaged!.pr, pr_url: null })
  let missedRunId: string | null = null
  if (intermediate) {
    // The real failure shape: a later attempt at the same card died before it
    // could publish, on a different generated branch. Its observational PR is
    // deliberately populated; only the older run's receipt can authorize reuse.
    const missed = await f.store.create({ slug: 'continue-existing-card', project_slug: 'project',
      repo_path: f.repo, task: 'Continue the existing card after provider capacity returns',
      branch: 'trident/continue-existing-card', merge_mode: 'pr',
      execution_strategy: prior.execution_strategy })
    await f.store.update(missed.id, { phase: 'failed', pr: 1 })
    await board.attachRun('project', card.id, missed.id)
    await board.detachRun('project', missed.id, 'failed', { pr: 1, pr_url: null })
    missedRunId = missed.id
    expect(board.get('project', card.id)?.linked_run_id).toBe(missed.id)
  }
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: card.id }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board,
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr',
  })
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  // A fresh launch pins the remote base before preparing the build host. The
  // fixture calls the host directly, so reproduce that host-owned pin here.
  if (intermediate) await f.store.update(dispatched.run.id, { base_sha: prior.base_sha })
  f.world.dispatches.length = 0
  f.input.run = f.store.get(dispatched.run.id)!
  const host = await createProjectBuildHost(await f.prepare())
  const outcome = await host.run({ mode: 'implementation', start: intermediate ? 'fresh' : 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe(owned ? 'merged' : intermediate ? 'blocked' : 'unknown')
  if (!intermediate) expect(f.world.dispatches.some(call => ['plan', 'build'].includes(call.role))).toBe(false)
  if (intermediate && !owned) {
    expect(outcome).toMatchObject({ on: 'Fresh build already has a PR' })
    expect(f.world.dispatches).toEqual([])
  }
  expect(f.github.prs[0]!.state).toBe(owned ? 'MERGED' : 'OPEN')
  expect(f.github.prs).toHaveLength(1)
  if (missedRunId !== null) {
    expect(f.store.earlierCardPublication('project', card.id, missedRunId, f.repo, prior.branch!))
      .toBe(owned ? 1 : null)
    expect(f.store.earlierCardPublication('project', 'another-card', missedRunId, f.repo, prior.branch!)).toBeNull()
    expect(f.store.earlierCardPublication('project', card.id, missedRunId, `${f.repo}-foreign`, prior.branch!)).toBeNull()
    expect(f.store.earlierCardPublication('project', card.id, missedRunId, f.repo, 'trident/foreign')).toBeNull()
  }
}, 30_000)

// ─────────────────────────────────────────────────────────────────────────────
// OWNED PUBLISHED RETRY THROUGH OUTER LAUNCH (#1476)
//
// A terminal PR-mode predecessor whose native worker wrote a completed original
// result while the driver's acknowledgement was lost, so its latest checkpoint
// still records a pending build or fix. Its publication is witnessed, its linked
// checkout still holds the branch, and a normal Work Board retry is driven through
// `dispatchBoardBoundBuild`, the real outer orchestrator/launcher and actual
// `prepareProjectBuild`. Nothing jumps into the inner host: with the predecessor's
// checkout present, a broken launch or preparation cannot reach a worker.
// ─────────────────────────────────────────────────────────────────────────────

type OwnedRetryShape = 'completed-build' | 'unfinished-fix' | 'unknown-fix'
const OWNED_RETRY_SHAPES: readonly [OwnedRetryShape, string][] = [
  ['completed-build', 'completed build accounting whose driver acknowledgement was lost'],
  ['unfinished-fix', 'an unfinished fix attempt (ended_at and outcome null) stopped through the supported control'],
  ['unknown-fix', 'an explicitly unknown fix attempt'],
]
const WRONG_BASE_REFUSAL = "refusing to build on another lane's work"

async function ownedPublishedRetry(shape: OwnedRetryShape, options: { owned?: boolean } = {}) {
  const owned = options.owned ?? true
  const fix = shape !== 'completed-build'
  const task = 'Record a note in NOTES.md and verify the owned published retry reaches merge'
  const f = await fixture({ dispatchTask: task, maxRounds: 4, ...(fix ? { blockersByRound: [0, 1] } : {}) })
  const board = new WorkBoardStore(f.db)
  const card = await board.create('project', { title: task })
  await board.attachRun('project', card.id, f.row.id)
  const role = fix ? 'fix' : 'build'

  // THE PREDECESSOR: a real plan/build(/review/fix) whose original worker completes
  // and writes its result, after which the driver never acknowledges it.
  let dying = false
  let workerDone!: () => void
  const workerFinished = new Promise<void>(resolve => { workerDone = resolve })
  const append = f.store.appendBuildModeState.bind(f.store)
  let lost = false
  // The predecessor's driver never acknowledges the worker: its checkpoint write
  // never lands, exactly as if the process died there. Other runs are untouched.
  const losing = spyOn(f.store, 'appendBuildModeState').mockImplementation((...args) => {
    if (!dying || args[0] !== f.row.id) return append(...args)
    lost = true
    return new Promise<never>(() => {})
  })
  cleanups.push(() => losing.mockRestore())
  const host = await createProjectBuildHost(await f.prepare())
  const runner = host.workers[role].runner
  host.workers[role].runner = { ...runner, run: async (...args) => {
    const outcome = await runner.run(...args)
    expect(outcome.kind).toBe('completed')
    workerDone()
    if (shape === 'unknown-fix') return { kind: 'unknown', detail: 'fixture worker finished but its acknowledgement was lost' }
    // The driver process dies with the attempt still open: no accounting end.
    if (shape === 'unfinished-fix') return new Promise<never>(() => {})
    // Accounting records the completion; the checkpoint acknowledgement is lost.
    dying = true
    return outcome
  } }
  const driving = buildRun({ mode: 'implementation', start: 'fresh', run_id: f.row.id, workers: host.workers,
    repl_provider: 'anthropic', merge_mode: 'pr' }, host.deps, new AbortController().signal)
  if (shape === 'unknown-fix') expect(await driving).toMatchObject({ kind: 'unknown', phase: 'fix' })
  else void driving.catch(() => {})
  await workerFinished
  const step = `${f.row.id}:${fix ? 'fix:1' : 'build:0'}`
  await until(() => {
    const attempt = f.store.attempts(f.row.id).find(row => row.step_id === step && row.attempt_id === 'dispatch')
    return attempt && (shape === 'unfinished-fix' ? attempt.started_at !== null : attempt.ended_at !== null)
      && (shape !== 'completed-build' || lost) ? true : undefined
  }, 500, 10)
  const pending = JSON.parse(f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state').at(-1)!.meta!)
  expect(pending.checkpoint.pending).toMatchObject({ phase: role, step_id: step })

  // PUBLICATION. A fix predecessor already published its build through the normal
  // guarded publisher (its settled fix commit is local only). A build predecessor is
  // published by the real guarded salvage seam; an unowned PR is only DISCOVERED.
  let prior = f.store.get(f.row.id)!
  if (!fix) {
    if (!owned) f.github.prs.push({ number: 1, state: 'OPEN', headRefName: prior.branch!, baseRefName: 'main' })
    const salvageHost = Object.assign(async (...args: Parameters<typeof f.context.runHost>) => {
      const argv = args[0]
      if (argv[0] === 'gh' && argv[1] === 'pr' && argv[2] === 'list' && argv.includes('--jq')) {
        const pr = f.github.prs.find(row => row.headRefName === argv[argv.indexOf('--head') + 1])
        return { ok: true, exit_code: 0, stdout: pr ? String(pr.number) : '', stderr: '' }
      }
      return f.context.runHost(...args)
    }, { writesDiffOutput: true as const })
    const orch = buildTridentOrchestrator({ fire_workflow: async () => { throw Error('No build dispatch during salvage') },
      db_path: f.input.db_path, base_branch: 'main', run_host: salvageHost, sleep: async () => {},
      with_salvage_reservation: (run, body) => f.store.withSalvageReservation(run, body),
      persist_refire_reset: async (id, patch) => { await f.store.update(id, patch) },
      leak_preflight: async input => ({ status: 'clean', head: input.head, findings: [], skipped_rules: [], attempts: 0, note: 'fixture scanner' }) })
    const salvaged = await orch.reconcile_stranded({ ...prior, phase: 'failed', failure_reason: 'driver acknowledgement lost' })
    expect(salvaged).not.toBeNull()
    expect(salvaged!.pr).toBe(1)
    expect(salvaged!.published_pr).toBe(owned ? 1 : null)
    await f.store.save({ ...salvaged!, phase: prior.phase })
  }
  prior = f.store.get(f.row.id)!
  expect(prior.published_pr).toBe(owned ? 1 : null)
  expect(f.github.prs).toMatchObject([{ number: 1, state: 'OPEN', headRefName: prior.branch }])
  const publishedHead = await gitOut(f.context.runHost, f.origin, ['rev-parse', `refs/heads/${prior.branch}`])
  const settledHead = await gitOut(f.context.runHost, prior.worktree!, ['rev-parse', 'HEAD'])
  expect(await gitOut(f.context.runHost, f.repo, ['rev-parse', `refs/heads/${prior.branch}`])).toBe(settledHead)
  if (fix) expect(settledHead).not.toBe(publishedHead)
  else expect(settledHead).toBe(publishedHead)

  // TERMINAL through the supported control, then the board's real terminal writer
  // records the card's strategy and Task spend.
  const terminal = shape === 'unfinished-fix' ? 'stopped' : 'failed'
  expect((await buildTridentTerminator({ store: f.store }).terminate(prior.id, terminal,
    { reason: 'owned published retry fixture predecessor', runObservers: false })).won).toBe(true)
  prior = f.store.get(f.row.id)!
  await board.detachRun('project', prior.id, 'failed', { pr: 1, pr_url: null,
    execution_strategy: prior.execution_strategy, strategy_rationale: prior.strategy_rationale,
    strategy_plan: prior.strategy_plan, strategy_source: prior.strategy_source,
    task_iteration: 1, max_task_iterations: 4 })
  // The retained branch carries commits beyond the fetched base, so it is NOT
  // contained in it: a fresh launch meets exactly the wrong-base guard. (Main is
  // not advanced here: the fake GitHub merge is a fast-forward of origin/main;
  // the direct real-Git cases cover a moved base and its measured base_behind.)
  // The GitHub API is the fixture's fake boundary; give its repository a
  // canonical public identity while every Git operation runs against the local
  // origin, and answer `--jq` discovery the way gh does (a refused launch is
  // still swept by the real stranded-salvage path, which must only DISCOVER).
  const originalHost = f.context.runHost
  f.context.runHost = Object.assign(async (...args: Parameters<typeof originalHost>) => {
    const argv = args[0]
    if (argv[0] === 'git' && argv.includes('remote') && argv.includes('get-url') && argv.includes('origin')) {
      return { ok: true, exit_code: 0, stdout: 'https://github.com/fixture/project.git\n', stderr: '' }
    }
    if (argv[0] === 'gh' && argv[1] === 'pr' && argv[2] === 'list' && argv.includes('--jq')) {
      const pr = f.github.prs.find(row => row.state === 'OPEN' && row.headRefName === argv[argv.indexOf('--head') + 1])
      return { ok: true, exit_code: 0, stdout: pr ? String(pr.number) : '', stderr: '' }
    }
    return originalHost(...args)
  }, { writesDiffOutput: true as const })
  // The ONE host settlement witness the composer builds, over this fixture's
  // real admission and run stores, consumed by outer launch and preparation alike.
  const settled = publishedRetrySettlement({ admission: f.admission, runs: f.store })
  f.context.publishedRetrySettled = settled

  const state = join(f.context.stateRoot, encodeURIComponent(prior.id))
  const observe = async () => ({
    prior: f.store.get(prior.id), events: f.store.stageEvents(prior.id), attempts: f.store.attempts(prior.id),
    artifacts: Object.fromEntries(await Promise.all((await readdir(state)).sort().map(async name =>
      [name, (await lstat(join(state, name))).isFile() ? await readFile(join(state, name), 'utf8') : 'dir'] as const))),
  })
  // Observed with the plain process runner, never the (possibly faulted) host.
  const git = async () => ({
    refs: await gitOut(spawnCapture, f.repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']),
    origin: await gitOut(spawnCapture, f.origin, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']),
    worktrees: await gitOut(spawnCapture, f.repo, ['worktree', 'list', '--porcelain']),
    holder: await exists(prior.worktree!)
      ? await gitOut(spawnCapture, prior.worktree!, ['status', '--porcelain', '--untracked-files=all']) : null,
  })
  const dispatch = async () => {
    const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: card.id }, {
      store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
      board, resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr', max_task_iterations: 4,
    })
    expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
    if (!dispatched.ok) throw Error('retry was not dispatched')
    return dispatched.run
  }
  // The production composition (`gateway/composition/build-core-modules.ts`)
  // wires the orchestrator's `record_stage` into the run store, so every launch
  // stamps its telemetry on the run; these launches measure that event set.
  const stamps: Promise<unknown>[] = []
  const launch = async (runId: string, reader = (run: TridentRun) => readPublishedRetryHandoff(f.store, settled, run),
    onPrepare: (input: InnerLoopInput) => void | Promise<void> = () => {}) => {
    f.world.dispatches.length = 0
    f.world.plannerChoices.length = 0
    const launched = await launchThroughGateway(f, runId, onPrepare, { read_published_retry_handoff: reader,
      record_stage: (id, stage, meta) => { stamps.push(f.store.recordStageEvent(id, stage, meta ?? null).catch(() => {})) } })
    await Promise.all(stamps.splice(0))
    return launched
  }
  return { f, board, card, prior, task, publishedHead, settledHead, state, observe, git, dispatch, launch, settled }
}

type OwnedRetryWorld = Awaited<ReturnType<typeof ownedPublishedRetry>>
/** Commands that could discard, reset or force the predecessor's checkout or branch. */
const forcing = (w: OwnedRetryWorld, commands: string[][]) => commands.filter(argv =>
  argv.some(arg => arg === w.prior.worktree || arg.startsWith(`${w.prior.worktree}/`) || arg === w.prior.branch)
  && argv.some(arg => ['--force', '-f', '-B', '-D', 'reset', 'checkout'].includes(arg)))

for (const [shape, name] of OWNED_RETRY_SHAPES) {
  test(`owned published retry reaches merged through dispatch, outer launch and actual preparation: ${name}`, async () => {
    const w = await ownedPublishedRetry(shape)
    const { f, prior } = w
    const before = await w.observe()
    const retry = await w.dispatch()
    // The witnessed same-card publication arrives through the card lineage only;
    // no checkpoint, findings or approval is imported, and spend is carried.
    expect(retry).toMatchObject({ published_pr: 1, pr: null, inner_checkpoint: null, inner_checkpoint_head: null,
      inner_checkpoint_findings: null, branch: prior.branch, execution_strategy: prior.execution_strategy,
      task_iteration: 1, max_task_iterations: 4 })
    expect(f.store.stageEvents(retry.id).map(event => event.stage)).not.toContain('build-retry-source')
    const commandsBefore = f.commands.length
    const { stepped, outcome, errors } = await w.launch(retry.id)
    expect(errors).toEqual([])
    expect(stepped.failure_reason).toBeNull()
    expect(outcome?.kind, outcome ? why(f, outcome) : '').toBe('merged')
    const commands = f.commands.slice(commandsBefore)
    // Fresh planning and a real builder, then its own review, proof and pinned merge.
    expect(f.world.plannerChoices).toEqual(['full'])
    expect(f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(1)
    expect(f.world.dispatches.filter(call => call.role === 'build')).toHaveLength(1)
    expect(f.world.dispatches.some(call => call.role === 'review')).toBe(true)
    expect(f.store.attempts(retry.id).some(row => row.role === 'build' && row.outcome === 'completed')).toBe(true)
    expect(commands.some(argv => argv[0] === 'gh' && argv[2] === 'merge' && argv.includes('--match-head-commit'))).toBe(true)
    // The SAME PR merged; none was created.
    expect(commands.some(argv => argv[0] === 'gh' && argv[2] === 'create')).toBe(false)
    expect(f.github.prs).toMatchObject([{ number: 1, state: 'MERGED', headRefName: prior.branch }])
    for (const head of [w.publishedHead, w.settledHead]) {
      expect((await f.context.runHost(['git', '-C', f.origin, 'merge-base', '--is-ancestor', head, 'refs/heads/main'], f.origin)).ok).toBe(true)
    }
    const after = f.store.get(retry.id)!
    expect(after.base_sha).toBe(prior.base_sha)
    expect(after.execution_strategy).toBe(prior.execution_strategy)
    expect(after.published_pr).toBe(1)
    // The predecessor's checkout went through the existing lifecycle, nothing forced.
    expect(await exists(prior.worktree!)).toBe(false)
    expect(commands.some(argv => argv[0] === 'bash' && argv[1]!.endsWith('worktree-cleanup.sh')
      && argv[2] === f.repo && argv[3] === prior.branch && argv[4] === 'keep-branch')).toBe(true)
    expect(forcing(w, commands)).toEqual([])
    // Predecessor run, events, attempts, budgets and retained artifacts are untouched,
    // and its pending checkpoint is still no retry source.
    expect(await w.observe()).toEqual(before)
    expect(retryModeSource(f.store, f.store.get(prior.id)!)).toBeNull()
    expect(f.db.all('SELECT * FROM code_trident_branch_reservations')).toEqual([])
  }, 120_000)
}

test('owned published retry survives an intermediate retry refused before its first worker', async () => {
  // The incident's own card: a retry was refused at outer launch, so the card's
  // newest terminal attempt has no checkpoint. Here the refusal is this path's
  // own transient UNKNOWN (the owned PR could not be read once). The refused run
  // is saved and reconciled by the real board observer; the next normal retry
  // must still reach the settled predecessor and merge.
  const w = await ownedPublishedRetry('unfinished-fix')
  const { f, prior } = w
  const before = await w.observe()
  const refusedRetry = await w.dispatch()
  const host = f.context.runHost
  let failures = 0
  f.context.runHost = Object.assign(async (...args: Parameters<typeof host>) => {
    const argv = args[0]
    if (argv[0] === 'gh' && argv[1] === 'pr' && argv[2] === 'view' && failures++ === 0) {
      return { ok: false, exit_code: 1, stdout: '', stderr: 'HTTP 502: transient' }
    }
    return host(...args)
  }, { writesDiffOutput: true as const })
  const refused = await w.launch(refusedRetry.id)
  expect(refused.outcome).toBeNull()
  expect(refused.stepped.failure_reason).toContain('UNKNOWN authorises nothing')
  expect(f.world.dispatches).toEqual([])
  await f.store.save(refused.stepped)
  await buildBoardReconcileObserver(w.board, { resolveRepoWebUrl: async () => null })!(f.store.get(refusedRetry.id)!)
  expect(f.store.attempts(refusedRetry.id)).toEqual([])

  const retry = await w.dispatch()
  expect(retry).toMatchObject({ published_pr: 1, inner_checkpoint: null, branch: prior.branch,
    execution_strategy: prior.execution_strategy })
  const commandsBefore = f.commands.length
  const { stepped, outcome, errors } = await w.launch(retry.id)
  expect(errors).toEqual([])
  expect(stepped.failure_reason).toBeNull()
  expect(outcome?.kind, outcome ? why(f, outcome) : '').toBe('merged')
  const commands = f.commands.slice(commandsBefore)
  expect(f.world.plannerChoices).toEqual(['full'])
  expect(commands.some(argv => argv[0] === 'gh' && argv[2] === 'create')).toBe(false)
  expect(f.github.prs).toMatchObject([{ number: 1, state: 'MERGED', headRefName: prior.branch }])
  expect((await f.context.runHost(['git', '-C', f.origin, 'merge-base', '--is-ancestor', w.settledHead, 'refs/heads/main'], f.origin)).ok).toBe(true)
  expect(f.store.get(retry.id)!.base_sha).toBe(prior.base_sha)
  expect(forcing(w, commands)).toEqual([])
  expect(await w.observe()).toEqual(before)
  expect(f.db.all('SELECT * FROM code_trident_branch_reservations')).toEqual([])
}, 120_000)

// #1476 round 2: a retry that outer launch adopted but PREPARATION refused (a
// transient UNKNOWN hand-off, or a failed attach after the predecessor's checkout
// was already released) is a terminal card attempt whose `inner_result` is the
// launcher's own `inner-error`. It must not end the card's recovery.
const PREPARATION_REFUSALS = [
  ['the predecessor checkout still present (worktree-list-unreadable)', 'present'],
  ['the predecessor checkout already removed (one failed worktree add)', 'removed'],
] as const
for (const [variant, holder] of PREPARATION_REFUSALS) {
  test(`owned published retry survives an intermediate retry refused at preparation: ${variant}`, async () => {
    const w = await ownedPublishedRetry('unfinished-fix')
    const { f, prior } = w
    const before = await w.observe()
    const refusedRetry = await w.dispatch()
    const host = f.context.runHost
    let injected = 0
    f.context.runHost = Object.assign(async (...args: Parameters<typeof host>) => {
      const argv = args[0]
      const hit = argv[0] === 'git' && argv.includes('worktree')
        && (holder === 'present' ? argv.includes('list') && argv.includes('--porcelain') : argv.includes('add'))
      if (hit && injected++ === 0) return { ok: false, exit_code: 128, stdout: '', stderr: 'fatal: injected transient' }
      return host(...args)
    }, { writesDiffOutput: true as const })
    const commandsBefore = f.commands.length
    const refused = await w.launch(refusedRetry.id)
    f.context.runHost = host
    expect(injected).toBeGreaterThan(0)
    expect(refused.outcome).toBeNull()
    expect(refused.stepped.phase).toBe('failed')
    expect(refused.stepped.failure_reason).toContain('Build worktree creation was not confirmed')
    if (holder === 'present') expect(refused.stepped.failure_reason).toContain('handoff=unknown:worktree-list-unreadable')
    expect(f.world.dispatches).toEqual([])
    expect(forcing(w, f.commands.slice(commandsBefore))).toEqual([])
    // The predecessor's checkout is still held, or was released by the lifecycle
    // with the branch kept at the settled head.
    expect(await exists(prior.worktree!)).toBe(holder === 'present')
    expect(await gitOut(spawnCapture, f.repo, ['rev-parse', `refs/heads/${prior.branch}`])).toBe(w.settledHead)
    await f.store.save(refused.stepped)
    await buildBoardReconcileObserver(w.board, { resolveRepoWebUrl: async () => null })!(f.store.get(refusedRetry.id)!)
    const refusedRow = f.store.get(refusedRetry.id)!
    const refusedEvents = f.store.stageEvents(refusedRetry.id)
    // The exact preparation-refused shape: the launcher's inner-error over its own
    // reservation, the single worktree-add diagnostic, no attempt, no checkpoint.
    expect(JSON.parse(refusedRow.inner_result!)).toMatchObject({ ok: false, checkpoint: 'inner-error' })
    // Around it, only the launch telemetry production stamps on every launch.
    expect(refusedEvents.map(event => event.stage).filter(stage => !LAUNCH_TELEMETRY_EVENTS.includes(stage)))
      .toEqual(['build-worktree-add-failed'])
    expect(refusedEvents.map(event => event.stage)).toEqual(expect.arrayContaining(['launch-start', 'fire-dispatched']))
    expect(f.store.attempts(refusedRetry.id)).toEqual([])
    expect(refusedRow.inner_checkpoint).toBeNull()
    // The board observer recorded it as the card's newest terminal attempt.
    expect(f.store.linkedCardAttempts('project', refusedRetry.id)?.run_ids[0]).toBe(refusedRetry.id)

    const retry = await w.dispatch()
    expect(retry).toMatchObject({ published_pr: 1, pr: null, inner_checkpoint: null, branch: prior.branch,
      execution_strategy: prior.execution_strategy, task_iteration: 1, max_task_iterations: 4 })
    const retryCommands = f.commands.length
    const { stepped, outcome, errors } = await w.launch(retry.id)
    expect(errors).toEqual([])
    expect(stepped.failure_reason).toBeNull()
    expect(outcome?.kind, outcome ? why(f, outcome) : '').toBe('merged')
    const commands = f.commands.slice(retryCommands)
    expect(f.world.plannerChoices).toEqual(['full'])
    expect(f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(1)
    expect(commands.some(argv => argv[0] === 'gh' && argv[2] === 'create')).toBe(false)
    expect(commands.some(argv => argv[0] === 'gh' && argv[2] === 'merge' && argv.includes('--match-head-commit'))).toBe(true)
    expect(f.github.prs).toMatchObject([{ number: 1, state: 'MERGED', headRefName: prior.branch }])
    expect((await f.context.runHost(['git', '-C', f.origin, 'merge-base', '--is-ancestor', w.settledHead, 'refs/heads/main'], f.origin)).ok).toBe(true)
    const after = f.store.get(retry.id)!
    expect(after.base_sha).toBe(prior.base_sha)
    expect(after.execution_strategy).toBe(prior.execution_strategy)
    expect(forcing(w, commands)).toEqual([])
    expect(await exists(prior.worktree!)).toBe(false)
    // Neither predecessor is rewritten: the settled one and the refused one alike.
    expect(await w.observe()).toEqual(before)
    expect(f.store.get(refusedRetry.id)).toEqual(refusedRow)
    expect(f.store.stageEvents(refusedRetry.id)).toEqual(refusedEvents)
    expect(f.store.attempts(refusedRetry.id)).toEqual([])
    expect(retryModeSource(f.store, f.store.get(prior.id)!)).toBeNull()
    expect(f.db.all('SELECT * FROM code_trident_branch_reservations')).toEqual([])
  }, 120_000)
}

test('owned published retry: a discovered-but-unowned PR sibling refuses at dispatch and is untouched', async () => {
  const w = await ownedPublishedRetry('completed-build', { owned: false })
  const { f } = w
  const before = { rows: await w.observe(), git: await w.git(), card: w.board.get('project', w.card.id) }
  f.world.dispatches.length = 0
  const create = spyOn(f.store, 'create')
  try {
    const retry = await dispatchBoardBoundBuild({ task: w.task, board_item_id: w.card.id }, {
      store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
      board: w.board, resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr', max_task_iterations: 4,
    })
    expect(retry).toMatchObject({ ok: false, code: 'card_blocked', message: expect.stringContaining('unresolved build') })
    expect(create).not.toHaveBeenCalled()
    expect(f.world.dispatches).toEqual([])
    expect(f.github.prs).toMatchObject([{ number: 1, state: 'OPEN' }])
    expect({ rows: await w.observe(), git: await w.git(), card: w.board.get('project', w.card.id) }).toEqual(before)
  } finally { create.mockRestore() }
}, 120_000)

const OWNED_RETRY_CONTROLS: Record<string, { apply: (w: OwnedRetryWorld) => Promise<unknown>; refusal: string[] }> = {
  // Preparation: the retained checkout cannot be handed off.
  'a dirty retained checkout (untracked file)': { apply: w => writeFile(join(w.prior.worktree!, 'scratch.txt'), 'unsaved\n'),
    refusal: ['reason=branch-held', 'handoff=refused:holder-dirty'] },
  'a locked retained checkout': { apply: w => gitOut(w.f.context.runHost, w.f.repo, ['worktree', 'lock', w.prior.worktree!]),
    refusal: ['reason=branch-held', 'handoff=refused:holder-locked'] },
  'a holder at a path other than the predecessor worktree': {
    apply: w => gitOut(w.f.context.runHost, w.f.repo, ['worktree', 'move', w.prior.worktree!, join(w.f.repo, '.trident-worktrees', 'elsewhere')]),
    refusal: ['reason=branch-held', 'handoff=refused:holder-not-recorded-worktree'] },
  'an unreadable worktree listing': {
    apply: async w => {
      const host = w.f.context.runHost
      w.f.context.runHost = Object.assign(async (...args: Parameters<typeof host>) =>
        args[0].includes('worktree') && args[0].includes('list') && args[0].includes('--porcelain')
          ? { ok: false, exit_code: 128, stdout: '', stderr: 'fatal: injected' } : host(...args), { writesDiffOutput: true as const })
    }, refusal: ['reason=observation-error', 'handoff=unknown:worktree-list-unreadable'] },
  // Outer launch: no settled, unowned authority exists.
  'an active native writer of the predecessor': {
    apply: async w => {
      const admitted = await w.f.admission.forNativeChild(null).admit(w.prior.id, `${w.prior.id}:review:1`)
      expect(admitted.status).toBe('admitted')
    }, refusal: [WRONG_BASE_REFUSAL] },
  'a branch reservation held by another run': {
    apply: w => w.f.store.reserveBranch({ repo_path: w.f.repo, branch: w.prior.branch!, run_id: 'another-run', purpose: 'salvage' }),
    refusal: [WRONG_BASE_REFUSAL] },
}
for (const [control, { apply, refusal }] of Object.entries(OWNED_RETRY_CONTROLS)) {
  test(`owned published retry refuses without discarding retained work: ${control}`, async () => {
    const w = await ownedPublishedRetry('completed-build')
    const { f, prior } = w
    // The fault arrives after the normal dispatch and before outer launch.
    const retry = await w.dispatch()
    await apply(w)
    const before = { rows: await w.observe(), git: await w.git(),
      reservations: f.db.all('SELECT repo_path, branch, run_id, purpose FROM code_trident_branch_reservations') }
    const commandsBefore = f.commands.length
    const { stepped, outcome } = await w.launch(retry.id)
    expect(outcome).toBeNull()
    expect(stepped.phase).toBe('failed')
    for (const text of refusal) expect(stepped.failure_reason).toContain(text)
    if (refusal[0] !== WRONG_BASE_REFUSAL) {
      expect(f.store.stageEvents(retry.id).filter(event => event.stage === 'build-worktree-add-failed')).toHaveLength(1)
    }
    expect(f.world.dispatches).toEqual([])
    expect(forcing(w, f.commands.slice(commandsBefore))).toEqual([])
    expect(f.commands.slice(commandsBefore).some(argv => argv.some(arg => arg.endsWith('worktree-cleanup.sh')))).toBe(false)
    expect(f.github.prs).toMatchObject([{ number: 1, state: 'OPEN' }])
    expect({ rows: await w.observe(), git: await w.git(),
      reservations: f.db.all('SELECT repo_path, branch, run_id, purpose FROM code_trident_branch_reservations') }).toEqual(before)
    expect(prior.worktree).not.toBeNull()
  }, 120_000)
}

// #1476 round 3: outer launch ADOPTED the retained branch, then (before actual
// preparation) the predecessor's checkout was released and the local branch ref
// deleted. Preparation must still consult the hand-off and refuse, never recreate
// the branch at the predecessor's base pin without the retained work.
test('owned published retry refuses at preparation when the adopted branch vanished after outer launch', async () => {
  const w = await ownedPublishedRetry('completed-build')
  const { f, prior } = w
  const before = await w.observe()
  const retry = await w.dispatch()
  const commandsBefore = f.commands.length
  let prepared: InnerLoopInput | null = null
  const { stepped, outcome } = await w.launch(retry.id, undefined, async input => {
    prepared = input
    await gitOut(spawnCapture, f.repo, ['worktree', 'remove', prior.worktree!])
    await gitOut(spawnCapture, f.repo, ['update-ref', '-d', `refs/heads/${prior.branch}`])
  })
  // Outer launch adopted the branch: the launcher received the predecessor's pin.
  expect(prepared!.run.base_sha).toBe(prior.base_sha!)
  expect(outcome).toBeNull()
  expect(stepped.phase).toBe('failed')
  expect(stepped.failure_reason).toContain('handoff=unknown:branch-unreadable')
  expect(f.world.dispatches).toEqual([])
  expect(f.store.attempts(retry.id)).toEqual([])
  // The branch was not recreated and nothing was forced.
  const ref = await spawnCapture(['git', '-C', f.repo, 'show-ref', '--verify', '--quiet', `refs/heads/${prior.branch}`], f.repo)
  expect(ref.ok).toBe(false)
  expect(f.commands.slice(commandsBefore).some(argv => argv[0] === 'git' && argv.includes('worktree')
    && argv.includes('add'))).toBe(false)
  expect(forcing(w, f.commands.slice(commandsBefore))).toEqual([])
  // The published work still exists on origin and the predecessor is untouched.
  expect(await gitOut(spawnCapture, f.origin, ['rev-parse', `refs/heads/${prior.branch}`])).toBe(w.publishedHead)
  expect(await w.observe()).toEqual(before)
  expect(f.db.all('SELECT * FROM code_trident_branch_reservations')).toEqual([])
}, 120_000)

/** The state a restarted driver actually reads back (`production-host-effects.ts:235`). */
function lastCheckpoint(f: Awaited<ReturnType<typeof fixture>>) {
  const events = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state')
  return JSON.parse(events.at(-1)!.meta!).checkpoint as Record<string, unknown>
}

/** Recover through the outer gateway and its actual project launcher. */
async function restartThroughGateway(f: Awaited<ReturnType<typeof fixture>>) {
  const before = f.store.get(f.row.id)!
  expect(before.inner_checkpoint).toBeNull()
  expect(before.inner_checkpoint_head).toBeNull()
  await f.store.update(f.row.id, { inner_result: JSON.stringify({
    projectBuild: { kind: 'unknown', phase: 'plan', step_id: null, detail: 'prior gateway ended' },
    projectBuildReservation: { kind: 'in-process-driver', gateway_session: 'prior-gateway' },
  }) })
  let settled!: () => void
  const completion = new Promise<void>(resolve => { settled = resolve })
  const record = f.store.recordStageEvent.bind(f.store)
  const recording = spyOn(f.store, 'recordStageEvent').mockImplementation(async (...args) => {
    await record(...args)
    if (args[1] === 'build-driver-settled') settled()
  })
  cleanups.push(() => recording.mockRestore())
  const launcher = createProjectLauncher({ store: f.store, onError: error => { throw error }, prepare: async input => {
    expect(lastCheckpoint(f).stage).toBe(input.resume_checkpoint)
    expect(lastCheckpoint(f).head).toBe(input.resume_checkpoint_head)
    f.input.run = input.run
    return f.prepare()
  } })
  const orch = buildTridentOrchestrator({ fire_workflow: launcher, db_path: f.input.db_path,
    with_salvage_reservation: (run, body) => f.store.withSalvageReservation(run, body),
    base_branch: 'main', run_host: Object.assign(f.context.runHost, { writesDiffOutput: true as const }),
    read_run: id => f.store.get(id), list_stage_events: id => f.store.stageEvents(id),
    begin_project_build_driver_recovery: (id, reservation) => f.store.beginProjectBuildDriverRecovery(id, reservation),
    sleep: async () => {} })
  const advanced = await orch.step(f.store.get(f.row.id)!)
  expect(advanced.run.phase, advanced.run.failure_reason ?? advanced.note).not.toBe('failed')
  expect(await f.store.saveIfActive(advanced.run)).toBe(true)
  await completion
  expect(f.store.get(f.row.id)!.crash_recoveries).toBe(1)
  expect(f.store.get(f.row.id)!.base_sha).toBe(before.base_sha)
  return JSON.parse(f.store.get(f.row.id)!.inner_result!).projectBuild as ProjectBuildOutcome
}

/**
 * LAUNCH ANY ROW THROUGH THE OUTER GATEWAY, the way a dispatched run is really
 * started: the orchestrator's `step` → `launch` → `prepareLaunch`
 * (`trident/orchestrator.ts`) → the real project launcher → `createProjectBuildHost`
 * → `buildRun`. Unlike `restartThroughGateway` it asserts no crash-recovery
 * preconditions, so a RE-DISPATCHED row can be driven from its first fire.
 * `onPrepare` sees exactly what `prepareLaunch` handed the launcher. A launch that
 * ends `failed` before firing returns no outcome instead of waiting for a driver
 * that never started.
 */
async function launchThroughGateway(f: Awaited<ReturnType<typeof fixture>>, runId: string,
  onPrepare: (input: InnerLoopInput) => void | Promise<void>,
  extra: Pick<Parameters<typeof buildTridentOrchestrator>[0], 'read_published_retry_handoff' | 'record_stage'> = {}) {
  let settled!: () => void
  const completion = new Promise<void>(resolve => { settled = resolve })
  const record = f.store.recordStageEvent.bind(f.store)
  const recording = spyOn(f.store, 'recordStageEvent').mockImplementation(async (...args) => {
    await record(...args)
    if (args[0] === runId && args[1] === 'build-driver-settled') settled()
  })
  cleanups.push(() => recording.mockRestore())
  const errors: unknown[] = []
  const launcher = createProjectLauncher({ store: f.store, onError: error => { errors.push(error) }, prepare: async input => {
    await onPrepare(input)
    f.input.run = input.run
    return f.prepare()
  } })
  const orch = buildTridentOrchestrator({ fire_workflow: launcher, db_path: f.input.db_path,
    with_salvage_reservation: (run, body) => f.store.withSalvageReservation(run, body),
    base_branch: 'main', run_host: Object.assign(f.context.runHost, { writesDiffOutput: true as const }),
    read_run: id => f.store.get(id), list_stage_events: id => f.store.stageEvents(id),
    begin_project_build_driver_recovery: (id, reservation) => f.store.beginProjectBuildDriverRecovery(id, reservation),
    sleep: async () => {}, ...extra })
  const advanced = await orch.step(f.store.get(runId)!)
  // Restored as soon as this launch is done, so a later launch in the same test
  // (a retry after a refused one) wraps the real writer, not this spy.
  if (advanced.run.phase === 'failed') { recording.mockRestore(); return { stepped: advanced.run, outcome: null, errors } }
  expect(await f.store.saveIfActive(advanced.run)).toBe(true)
  await completion
  recording.mockRestore()
  return { stepped: advanced.run, errors,
    outcome: JSON.parse(f.store.get(runId)!.inner_result!).projectBuild as ProjectBuildOutcome }
}

/** The outcome plus the dispatch trail — a stop is only legible with both. */
function why(f: Awaited<ReturnType<typeof fixture>>, outcome: BuildRunOutcome | ProjectBuildOutcome): string {
  return JSON.stringify({ outcome, dispatches: f.world.dispatches })
}

for (const spec of [false, true]) for (const strategy of ['single', 'task_sequence'] as const)
test(`initial planner chooses ${strategy} through board and launcher ${spec ? 'with' : 'without'} SPEC.md`, async () => {
  const f = await fixture({ spec, taskSequence: strategy === 'task_sequence', moreTasks: true, seedLedger: false, hostLedger: true })
  const task = 'Record and verify both requested notes with the complete regression suite. MORE TASKS'
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'strategy-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board: { get: () => ({ id: 'strategy-card', title: task, design_doc_ref: null, linked_run_id: null }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr', hostRunner: f.context.runHost,
  })
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  expect(dispatched.run.execution_strategy).toBeNull()
  expect(dispatched.run.strategy_rationale).toBeNull()
  expect(dispatched.run.strategy_plan).toBeNull()
  const launched = await launchThroughGateway(f, dispatched.run.id, input => {
    expect(input.run.execution_strategy).toBeNull()
  })
  expect(launched.errors).toEqual([])
  expect(launched.outcome?.kind, JSON.stringify(launched.outcome)).toBe(strategy === 'single' ? 'merged' : 'continued')
  expect(f.world.dispatches.filter(d => d.role === 'plan')).toHaveLength(1)
  expect(f.world.dispatches.filter(d => d.role === 'build')).toHaveLength(1)
  expect(f.world.builderObservations).toHaveLength(1)
  const observed = f.world.builderObservations[0]!
  expect(observed).toMatchObject({ strategy, contextStrategy: strategy,
    rationale: 'The accepted plan determines the useful execution boundary.',
    scope: strategy === 'single' ? 'host-suite' : 'subset' })
  expect(JSON.parse(observed.plan as string)).toMatchObject({ strategy, implementationPlan: '- [ ] T1 record the note\n- [ ] T2 record another note\n' })
  expect(observed.previous).toMatchObject({ strategy, implementationPlan: '- [ ] T1 record the note\n- [ ] T2 record another note\n' })
  expect(f.world.selectedTasks).toEqual(strategy === 'single'
    ? ['- [ ] T1 record the note', '- [ ] T2 record another note'] : ['- [ ] T1 record the note'])
  expect(f.world.dispatches.some(d => d.role === 'review')).toBe(strategy === 'single')
  expect(f.github.prs).toHaveLength(strategy === 'single' ? 1 : 0)
}, 60_000)

for (const patch of [
  { strategy: undefined }, { strategy: 'parallel' }, { strategy: null },
  { rationale: '' }, { rationale: '   ' }, { strategy: 'single', unexpected: true },
  { implementationPlan: '' }, { executionSpec: '' }, { remainingTasks: -1 },
]) test(`invalid initial strategy prevents builder dispatch: ${JSON.stringify(patch)}`, async () => {
  const f = await fixture()
  f.world.plannerPatch = patch
  const outcome = await drive(f)
  expect(outcome).toMatchObject({ kind: 'unknown', phase: 'plan', detail: 'Trailer result failed host schema validation.' })
  expect(f.world.dispatches.map(d => d.role)).toEqual(['plan'])
  expect(f.world.builderObservations).toEqual([])
  expect(f.store.get(f.row.id)!.execution_strategy).toBeNull()
  expect(f.store.get(f.row.id)!.strategy_plan).toBeNull()
  expect(f.github.prs).toEqual([])
}, 30_000)

// ─────────────────────────────────────────────────────────────────────────────
// THE TESTS
// ─────────────────────────────────────────────────────────────────────────────

// Acquisition is driven through the same composed host as the successful build.
//
// EVERY DETAIL HERE IS DISTINCT, AND THAT IS THE ASSERTION (#1085). Three of these
// shapes — `missing`, `ambiguous-before`, `ambiguous-after` — used to answer with one
// string, "Project conversation session is missing or ambiguous". That string is the
// ONLY thing an operator receives: it travels out as the run's uncertainty detail via
// `runtime/workers/project-runners.ts`. So an instance that had lost its project REPL
// and an instance that was spawning two of them under one project id were, on the
// wire, the same event — and the acts they call for are opposites. The table pins the
// strings; `acquisitionDetails` below pins that no two of them are equal, so a future
// edit cannot quietly re-merge them and stay green.
const acquisitionCases = [
  ['missing', 'Project conversation session was NOT created: the spawn for project id "e2e-project" returned without error (none existed) and no live cc-agent session exists for it'],
  ['ambiguous-before', 'Project conversation session is AMBIGUOUS: 2 live cc-agent sessions carry project id "e2e-project"'],
  ['ambiguous-after', 'Project conversation session is AMBIGUOUS after a spawn: 2 live cc-agent sessions carry project id "e2e-project"'],
  ['reject', 'Project conversation session could not be started (none existed): start failed'],
  ['missing-pool', 'Project conversation is not ready'],
  ['pending', 'Project conversation is not ready'],
  ['empty', 'Project conversation child is unavailable'],
  ['exited', 'Project conversation child is unavailable'],
] as const

test('#1085 — the acquisition failures that call for different acts carry different strings', () => {
  // `missing-pool`/`pending` and `empty`/`exited` legitimately pair up: each pair is
  // one fact about one session reached two ways. The three that must NOT pair are the
  // ones about how many sessions exist.
  const distinct = ['missing', 'ambiguous-before', 'ambiguous-after', 'reject']
    .map(shape => acquisitionCases.find(([s]) => s === shape)![1])
  expect(new Set(distinct).size).toBe(distinct.length)
  // And each says WHICH of the two counts it saw, so the string is actionable rather
  // than merely unique.
  expect(distinct[0]).toContain('NOT created')
  expect(distinct[1]).toContain('AMBIGUOUS: 2')
  expect(distinct[2]).toContain('AMBIGUOUS after a spawn: 2')
})

for (const [shape, detail] of acquisitionCases) {
  test(`session acquisition: ${shape} stops as unknown before dispatch`, async () => {
    const f = await fixture()
    let spawns = 0
    const ambiguous = () => { f.register(); f.register({ key: `${f.key}-second` }) }
    if (shape === 'ambiguous-before') ambiguous()
    f.context.spawnProjectSession = async projectId => {
      expect(projectId).toBe(f.context.projectId)
      spawns++
      if (shape === 'reject') throw new Error('start failed')
      if (shape === 'ambiguous-after') ambiguous()
      if (shape === 'missing-pool') f.register({ state: 'missing' })
      if (shape === 'pending' || shape === 'empty' || shape === 'exited') f.register({ state: shape })
    }
    const outcome = await drive(f)
    expect(outcome).toMatchObject({ kind: 'unknown', phase: 'plan',
      detail: `Dispatch turn completion unknown: ${detail}` })
    expect(spawns).toBe(shape === 'ambiguous-before' ? 0 : 1)
    expect(f.world.dispatches).toEqual([])
    expect(f.github.prs).toEqual([])
  }, 30_000)
}

for (const state of ['ready', 'exited', 'rekeyed'] as const) {
  test(`session acquisition: ${state} session reaches merge`, async () => {
    const f = await fixture()
    // An adopted session can have a different map key. Selection uses its options.
    f.register({ key: state === 'rekeyed' ? `${f.key}-adopted` : f.key,
      state: state === 'exited' ? 'exited' : 'ready' })
    // Both filter clauses must exclude unrelated live sessions.
    f.register({ key: `${f.key}-other-project`, projectId: 'other-project' })
    f.register({ key: `${f.key}-other-substrate`, instanceId: 'cc-compose-e2e' })
    let spawns = 0
    f.context.spawnProjectSession = async () => { spawns++; f.register() }
    const outcome = await drive(f)
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(spawns).toBe(state === 'exited' ? 1 : 0)
    expect(f.world.dispatches[0]?.role).toBe('plan')
  }, 120_000)
}

test('session acquisition: hung prewarm expires and late completion never dispatches', async () => {
  const f = await fixture()
  let release!: () => void
  let started = false
  f.context.spawnProjectSession = () => {
    started = true
    return new Promise<void>(resolve => { release = resolve })
  }
  const host = await createProjectBuildHost(await f.prepare())
  const controller = new AbortController()
  const nativeTimeout = globalThis.setTimeout
  // Accelerate only the acquisition clock; keep the real worker wall and host intact.
  const clock = spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    nativeTimeout(callback, ms === PROJECT_SESSION_ACQUIRE_TIMEOUT_MS ? 20 : ms, ...args)
  ) as typeof setTimeout)
  const clear = spyOn(globalThis, 'clearTimeout')
  const watchdog = nativeTimeout(() => controller.abort(), 2_000)
  try {
    expect(PROJECT_SESSION_ACQUIRE_TIMEOUT_MS).toBe(35_000)
    const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, controller.signal)
    expect(started).toBe(true)
    expect(outcome).toMatchObject({ kind: 'unknown', phase: 'plan',
      // The timeout names the budget it blew AND what it was trying to repair, so a
      // reader can tell a cold first spawn from a respawn after a death (#1085).
      detail: `Dispatch turn completion unknown: Project conversation session acquisition timed out after ${PROJECT_SESSION_ACQUIRE_TIMEOUT_MS}ms (none existed)` })
    const timerIndex = clock.mock.calls.findIndex(call => call[1] === PROJECT_SESSION_ACQUIRE_TIMEOUT_MS)
    expect(timerIndex).toBeGreaterThanOrEqual(0)
    const acquisitionTimer = clock.mock.results[timerIndex]!.value
    expect(clear.mock.calls.some(([handle]) => handle === acquisitionTimer)).toBe(true)
    f.register()
    release()
    await new Promise(resolve => nativeTimeout(resolve, 50))
    expect(f.world.dispatches).toEqual([])
    expect(f.github.prs).toEqual([])
  } finally {
    release?.()
    controller.abort()
    clearTimeout(watchdog)
    clock.mockRestore()
    clear.mockRestore()
  }
}, 30_000)

test('legacy v4 planner retains its original writable grant and useful committed head for the builder', async () => {
  const f = await fixture()
  const prepared = await historicalV4Planner(f, await f.prepare())
  let probeHead = ''
  let delivered: { request: BoundedWorkRequest; brief: string } | undefined
  f.world.planProbe = async (request, brief) => {
    // This proves instruction delivery and a real writable handoff, not that a
    // model will obey the prose or that any measured production spend is saved.
    delivered = { request, brief }
    await writeFile(join(request.cwd, 'PROBE.md'), 'Useful preparation retained for the builder.\n')
    await gitOut(f.world.run, request.cwd, ['add', 'PROBE.md'])
    await gitOut(f.world.run, request.cwd, ['-c', 'user.email=worker@example.invalid', '-c', 'user.name=Worker',
      '-c', 'commit.gpgsign=false', 'commit', '-m', 'Record useful planning preparation'])
    probeHead = await gitOut(f.world.run, request.cwd, ['rev-parse', 'HEAD'])
  }
  const outcome = await (await createProjectBuildHost(prepared)).run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(delivered?.brief).toContain('Before a probe, name the specific planning uncertainty it resolves')
  expect(delivered?.brief).toContain('Do not build and validate a complete trial candidate, then discard or reset it solely for the builder to repeat')
  expect(delivered?.brief).toContain('Capture complete probe output to a log once and inspect that log')
  expect(delivered?.brief).toContain('A changed input still requires the affected builder validation and host proof')
  expect(delivered?.request).toMatchObject({ writable: true, tools: 'edit-and-run' })
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(probeHead).not.toBe(f.baseSha)
  expect(f.world.builderObservations[0]).toMatchObject({ snapshotHead: probeHead, scope: 'host-suite', strategy: 'single' })
  expect(f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(1)
  expect(f.world.dispatches.filter(call => call.role === 'build')).toHaveLength(1)
  expect(await gitOut(f.world.run, f.origin, ['show', 'refs/heads/main:PROBE.md'])).toBe('Useful preparation retained for the builder.')
  expect(await gitOut(f.world.run, f.origin, ['show', 'refs/heads/main:NOTES.md'])).toContain(`${f.row.id}:build:0`)
}, 60_000)

for (const version of [3, 4, 5]) test.each(['unchanged', 'changed task', 'changed planner contract', 'missing reservation', 'foreign reservation'] as const)(`planner work boundary preserves immutable v${version} planner inputs: %s`, async scenario => {
  const f = await fixture()
  const prepared = await f.prepare()
  const worker = prepared.workers.plan
  expect(worker.request.brief.path).toEndWith('plan.strategy-v6.brief')
  const current = await readFile(worker.request.brief.path, 'utf8')
  const historical = historicalPlannerBrief(current)
  const old = version === 3 ? historical.replace(/\n\nPLANNING WORK\.[^\n]*/, '') : historical
  expect(old).not.toBe(current)
  const priorPath = join(f.context.stateRoot, f.row.id, `plan.strategy-v${version}.brief`)
  await writeFile(priorPath, old)
  worker.request = { ...worker.request, tools: version === 5 ? 'edit' : 'edit-and-run', network: version !== 5, brief: { path: priorPath, integrity: briefIntegrity(old) } }
  historicalPlannerTransport(f, prepared)
  const first = await createProjectBuildHost(prepared)
  const runner = first.workers.plan.runner
  first.workers.plan.runner = { ...runner, run: async (...args) => {
    expect((await runner.run(...args)).kind).toBe('completed')
    return { kind: 'unknown', detail: 'completed planner acknowledgement lost' }
  } }
  expect(await first.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal))
    .toMatchObject({ kind: 'unknown', phase: 'plan' })
  if (scenario === 'missing reservation' || scenario === 'foreign reservation') {
    const hash = createHash('sha256').update(JSON.stringify([f.row.id, `${f.row.id}:plan:0`])).digest('hex')
    const reservation = join(f.context.stateRoot, f.row.id, `claude-step-${hash}.json`)
    const original = await readFile(reservation, 'utf8')
    if (scenario === 'missing reservation') await rm(reservation)
    else await writeFile(reservation, version === 5 ? original.replace('"tools":"edit"', '"tools":"edit-and-run"')
      : original.replace('"tools":"edit-and-run"', '"tools":"edit"'))
    const unknown = await createProjectBuildHost(await f.prepare())
    expect(await unknown.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)).toMatchObject({ kind: 'unknown', phase: 'plan' })
    expect(f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(1)
    await writeFile(reservation, original)
  }
  const retained = scenario === 'changed planner contract' ? `${old}\nUnrecognized planner instructions.\n` : old
  if (scenario === 'changed task' || scenario === 'changed planner contract') {
    if (scenario === 'changed task') {
      f.db.raw().query('UPDATE code_trident_runs SET task = ? WHERE id = ?').run('Different planning inputs', f.row.id)
      f.input.run = f.store.get(f.row.id)!
    } else await writeFile(priorPath, retained)
    await expect(f.prepare()).rejects.toThrow(version === 3 ? 'Stored v3 planner brief does not match current inputs' : `Stored v${version} planner inputs changed`)
  } else {
    const recovered = await createProjectBuildHost(await f.prepare())
    expect(recovered.workers.plan.request).toEqual(first.workers.plan.request)
    expect((await recovered.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)).kind).toBe('merged')
  }
  expect(await readFile(priorPath, 'utf8')).toBe(retained)
  expect(await readFile(worker.request.brief.path.replace(`strategy-v${version}`, 'strategy-v6'), 'utf8')).toBe(current)
  expect(f.world.dispatches.filter(call => call.role === 'plan')).toHaveLength(1)
}, 60_000)

test('every dispatched brief states its worker or host publication boundary', async () => {
  const f = await fixture()
  const options = await f.prepare()
  for (const role of ['plan', 'build', 'review', 'fix'] as const) {
    const brief = await readFile(options.workers[role].request.brief.path, 'utf8')
    // THE REGRESSION TEST FOR #1033, stated as behaviour rather than as text: a
    // worker that writes exactly what the brief names must produce something the
    // decoder accepts. Reverting the brief to "Return a result object with head,
    // diff, pr and payload" empties this set and this assertion fails first.
    if (role === 'plan') {
      expect([...envelopeFieldsNamedBy(brief)]).toEqual([])
      expect(brief).toContain('Pass only the plan object as payload')
      expect(brief).not.toContain('Write your result file as a JSON object')
      expect(brief).not.toContain(JSON.stringify(PROJECT_SNAPSHOT_SCHEMA))
      expect(brief).toContain(JSON.stringify(PLAN_SCHEMA))
      continue
    }
    expect([...envelopeFieldsNamedBy(brief)].sort(), `${role} brief`).toEqual([...ENVELOPE_FIELDS].sort())
    const schemas = brief.split('\n\n').filter(part => part.startsWith('{"type":"object"')).map(part => JSON.parse(part))
    expect(schemas, `${role} outer snapshot contract`).toContainEqual(PROJECT_SNAPSHOT_SCHEMA)
    expect(brief).toContain('Copy `snapshot.pr` from the host context unchanged')
    expect(brief).toContain('result.payload.prNumber')
  }
}, 120_000)

test('numeric outer PR stops a valid build payload before review or publication', async () => {
  const f = await fixture()
  f.world.numericBuildPr = true
  const outcome = await drive(f)
  expect(outcome).toMatchObject({ kind: 'unknown', detail: expect.stringContaining('result.pr must be null or an object') })
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['plan', 'build'])
  expect(f.github.prs).toEqual([])
}, 30_000)

test.each(['approve', 'standalone', 'synthesis', 'missing-seat'] as const)('all-producer barrier crosses the real session lock and preserves vetoes: %s', async verdict => {
  const started: string[] = []
  let release!: () => void, allStarted!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const entered = new Promise<void>(resolve => { allStarted = resolve })
  const f = await fixture({
    ...(verdict === 'standalone' || verdict === 'synthesis' ? { reviewVeto: verdict } : {}),
    unavailableSeatRounds: verdict === 'missing-seat' ? [1] : [],
    reviewChild: async (_request, seat) => { started.push(seat); if (started.length === 3) allStarted(); await hold },
  })
  f.input.phase_models = { ...f.input.phase_models, review_rubric: { model: 'fable' } }
  let settled = false
  const running = drive(f).then(result => { settled = true; return result })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // The deadline prevents a broken serial implementation leaving children
    // behind; success depends on the barrier, never on elapsed-time estimates.
    await Promise.race([entered, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(`Producers did not reach barrier: ${started.join(',')}`)), 10_000)
    })])
    expect([...started].sort()).toEqual(['review_adversarial', 'review_rubric', 'standalone'])
    expect(settled).toBe(false)
    expect(f.world.dispatches.filter(call => call.role === 'review' || call.role === 'synthesis')).toEqual([])
    expect(f.github.prs.every(pr => pr.state === 'OPEN')).toBe(true)
  } finally { clearTimeout(timer); release(); await running }
  const outcome = await running
  expect(outcome.kind, why(f, outcome)).toBe(verdict === 'approve' ? 'merged' : 'blocked')
  if (verdict === 'standalone' || verdict === 'synthesis') {
    expect(outcome).toMatchObject({ kind: 'blocked', on: 'Review has an unresolved verdict without nonblocking findings' })
  }
  expect(started).toHaveLength(3)
  expect(f.world.dispatches.filter(call => call.role === 'synthesis')).toHaveLength(verdict === 'missing-seat' ? 0 : 1)
  if (verdict !== 'approve') expect(f.github.prs.every(pr => pr.state === 'OPEN')).toBe(true)
}, 30_000)

for (const [first, fault] of [
  ['readiness', 'none'], ['suite', 'none'],
  ['readiness', 'readiness-unknown'], ['readiness', 'readiness-throw'],
  ['suite', 'suite-unknown'], ['suite', 'suite-throw'],
  ['suite', 'red'], ['suite', 'moved-head'],
] as const)
test(`consuming host admission overlaps without early dispatch or cleanup: ${first} first, ${fault}`, async () => {
  const producers: string[] = [], started: string[] = [], finished: string[] = []
  const f = await fixture({ suiteExit: fault === 'red' ? 1 : 0,
    reviewChild: async (_request, seat) => { producers.push(seat) } })
  f.input.phase_models = { ...f.input.phase_models, review_rubric: { model: 'fable' } }
  const releases = { readiness: () => {}, suite: () => {} }
  const held = (name: keyof typeof releases) => new Promise<void>(resolve => { releases[name] = resolve })
  const readinessHold = held('readiness'), suiteHold = held('suite')
  let bothStarted!: () => void
  const entered = new Promise<void>(resolve => { bothStarted = resolve })
  const start = (name: string) => { started.push(name); if (started.length === 2) bothStarted() }
  const runSuite = f.context.runSuite!, runHost = f.context.runHost
  let suiteCalls = 0, cleanupCalls = 0
  f.context.runHost = Object.assign(async (...args: Parameters<typeof runHost>) => {
    if (args[0].some(value => value.endsWith('/worktree-cleanup.sh'))) cleanupCalls++
    return runHost(...args)
  }, { writesDiffOutput: true as const })
  f.context.runSuite = async (...args) => {
    suiteCalls++
    if (suiteCalls === 1) {
      start('suite'); await suiteHold; finished.push('suite')
      if (fault === 'suite-throw') throw Error('fixture suite acquisition failed')
      if (fault === 'suite-unknown') return { ok: false, exit_code: 1, stdout: '', stderr: '', timed_out: true }
      if (fault === 'moved-head') {
        expect((await spawnCapture(['git', 'commit', '--allow-empty', '-m', 'test: move review candidate'],
          f.store.get(f.row.id)!.worktree!)).ok).toBe(true)
      }
    }
    return runSuite(...args)
  }
  const host = await createProjectBuildHost(await f.prepare())
  const readiness = host.deps.reviewReadiness!
  let readinessCalls = 0
  host.deps.reviewReadiness = async (...args) => {
    if (++readinessCalls === 1) {
      start('readiness'); await readinessHold; finished.push('readiness')
      if (fault === 'readiness-throw') throw Error('fixture readiness acquisition failed')
      if (fault === 'readiness-unknown') return { kind: 'unknown', detail: 'fixture readiness unavailable' }
    }
    return readiness(...args)
  }
  let settled = false, timer: ReturnType<typeof setTimeout> | undefined
  const running = host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
    .then(outcome => { settled = true; return outcome })
  try {
    await Promise.race([entered, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(`Host checks did not overlap: ${started}`)), 10_000)
    })])
    releases[first]()
    await until(() => finished.includes(first) || undefined)
    // Allow the released observer to propagate an exception/refusal to the driver.
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    expect(cleanupCalls).toBe(0)
    expect(producers).toEqual([])
    expect(f.world.dispatches.map(call => call.role)).toEqual(['plan', 'build'])
  } finally {
    clearTimeout(timer); releases.readiness(); releases.suite(); await running
  }
  const outcome = await running
  expect(cleanupCalls).toBe(1)
  if (fault === 'none') {
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect([...producers].sort()).toEqual(['review_adversarial', 'review_rubric', 'standalone'])
    expect(suiteCalls).toBe(1) // Publication retains the existing receipt.
  } else {
    expect(outcome.kind, why(f, outcome)).toBe(fault === 'red' ? 'blocked' : 'unknown')
    expect(f.github.prs.every(pr => pr.state === 'OPEN')).toBe(true)
    if (fault === 'red') {
      expect(producers.length).toBeGreaterThan(0) // Red proof enters review with its veto intact.
      expect(outcome).toMatchObject({ on: expect.stringContaining('Review') })
    } else {
      expect(producers).toEqual([])
      if (fault === 'moved-head') expect(outcome).toMatchObject({ detail: 'Suite input identity is unavailable after host observation' })
    }
  }
}, 60_000)

test.each(['readiness', 'suite', 'ci', 'artifact'] as const)('unavailable admission prevents every review producer in the consuming host: %s', async stop => {
  const started: string[] = []
  const f = await fixture({ reviewChild: async (_request, seat) => { started.push(seat) } })
  f.input.phase_models = { ...f.input.phase_models, review_rubric: { model: 'fable' } }
  const host = await createProjectBuildHost(await f.prepare())
  if (stop === 'readiness') host.deps.reviewReadiness = async () => ({ kind: 'unknown', detail: 'fixture readiness unavailable' })
  if (stop === 'suite') host.deps.reviewSuite = async () => ({ kind: 'unknown', detail: 'fixture suite unavailable' })
  if (stop === 'ci') host.deps.reviewCi = async () => ({ kind: 'blocked', on: 'fixture CI unavailable' })
  if (stop === 'artifact') host.deps.reviewArtifact = async () => ({ kind: 'unknown', detail: 'fixture artifact unavailable' })
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind).toBe(stop === 'ci' ? 'blocked' : 'unknown')
  expect(started).toEqual([])
  expect(f.world.dispatches.map(call => call.role)).toEqual(['plan', 'build'])
  expect(f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-stage-started' || event.stage === 'build-stage-ended')
    .map(event => JSON.parse(event.meta!)).filter(event => event.stage === 'review-and-synthesis')).toEqual([])
}, 30_000)

/** Same task, providers, gates and scripted verdicts in both schedules. The
 * baseline reconstructs the serial paid-review constraint measured in #1196;
 * removing the setup receipt recreates pre-receipt preparation. No live timing,
 * pricing or historical recovery count is synthesized by this fixture. */
async function efficiencyBenchmark(scenario: EfficiencyScenario, scheduling: EfficiencyReport['scheduling'],
  options: { mergeMode?: 'pr' | 'local' } = {}): Promise<EfficiencyReport> {
  const trace = new EfficiencyTrace()
  let serial = Promise.resolve()
  let pending: Array<() => void> = []
  let barrierExpired = false
  const timers = new Set<ReturnType<typeof setTimeout>>()
  cleanups.push(() => { for (const timer of timers) clearTimeout(timer); for (const release of pending) release() })
  const f = await fixture({ bunWorkspace: true, efficiencyTrace: trace,
    ...(options.mergeMode === undefined ? {} : { mergeMode: options.mergeMode }),
    blockersByRound: scenario === 'code-fix' ? [0, 1] : [],
    reviewChild: async (_request, seat) => {
      if (scheduling === 'serial-baseline') {
        const next = serial.then(() => trace.during(`review:${seat}`, async () => {}, 10))
        serial = next
        return next
      }
      const finish = trace.begin(`review:${seat}`, 10)
      await new Promise<void>(resolve => {
        // Deadline is only a deadlock escape for a regressed serial producer.
        // Release its child so the real transport can drain; never abandon a
        // result writer and wait for the much longer provider budget.
        const timer = setTimeout(() => {
          barrierExpired = true
          const batch = pending; pending = []; for (const release of batch) release()
        }, 10_000)
        timers.add(timer)
        pending.push(() => { clearTimeout(timer); timers.delete(timer); resolve() })
        if (pending.length === 3) { const batch = pending; pending = []; for (const release of batch) release() }
      })
      finish()
    },
  })
  f.input.phase_models = { ...f.input.phase_models, review_rubric: { model: 'fable' } }
  const counts = { plan: 0, build: 0, fix: 0, review: 0, synthesis: 0, install: 0, verify: 0, proof: 0 }
  const suite = f.context.runSuite!
  f.context.runSuite = Object.assign(async (...args: Parameters<typeof suite>) =>
    trace.during('proof', () => suite(...args)), { writesDiffOutput: true as const })
  const install = f.context.runInstall!
  f.context.runInstall = Object.assign(async (...args: Parameters<typeof install>) => {
    const stage = args[0][2]!.includes('verify-workspace-deps.ts') ? 'verify' : 'install'
    counts[stage]++
    return trace.during(stage, () => install(...args))
  }, { writesDiffOutput: true as const })
  const prepare = async () => trace.during('prepare', async () => {
    if (scheduling === 'serial-baseline') await rm(join(f.context.stateRoot, encodeURIComponent(f.row.id), 'dependencies-receipt.json'), { force: true })
    f.input.run = f.store.get(f.row.id)!
    return f.prepare()
  })
  // A stable second preparation is the positive reuse control. Recovery after a
  // committed build legitimately changes the receipt's revision and installs.
  await prepare()
  const outcomes: string[] = []
  const run = async (start: 'fresh' | 'resume', die = false) => {
    const host = await createProjectBuildHost(await prepare())
    if (scenario === 'pending-interruption' && start === 'fresh') {
      const runner = host.workers.review.runner
      host.workers.review.runner = { ...runner, run: async (...args) => {
        await runner.run(...args)
        // The actual provider evidence exists, but this process loses its
        // acknowledgement before the driver clears the durable pending identity.
        throw Error('scripted acknowledgement lost after completed review')
      } }
    }
    for (const key of ['admissionGate', 'reviewReadiness', 'reviewArtifact', 'reviewCi', 'reviewSuite', 'reviewGate', 'publicationSuite', 'publishGate', 'mergeGate'] as const) {
      const original = host.deps[key]!
      // Observe the real gate result. This wrapper never supplies a verdict.
      Object.assign(host.deps, { [key]: async (...args: never[]) => {
        const value = await trace.during(`gate:${key}`, () => (original as (...args: never[]) => Promise<{ kind: string }>)(...args))
        trace.decisions.push(`${key}:${value.kind}`)
        return value
      } })
    }
    // The same configured mode the host passes (project-build-host.ts: run.merge_mode).
    const outcome = die ? await buildRun({ mode: 'implementation', start, run_id: f.row.id, workers: host.workers,
      repl_provider: 'anthropic', merge_mode: f.store.get(f.row.id)!.merge_mode }, host.deps, new AbortController().signal)
      : await host.run({ mode: 'implementation', start }, new AbortController().signal)
    outcomes.push(outcome.kind)
    return outcome
  }
  if (scenario === 'unchanged-head' || scenario === 'moved-head') {
    const refusedAction = scenario === 'moved-head' ? 'merge' : 'create'
    f.github.refuse.add(refusedAction)
    const first = await run('fresh', true)
    expect(first).toMatchObject({ kind: 'unknown', phase: scenario === 'moved-head' ? 'merge' : 'publish' })
    if (scenario === 'moved-head') {
      expect(lastCheckpoint(f)).toMatchObject({ stage: 'approved' })
      const worktree = f.store.get(f.row.id)!.worktree!
      await writeFile(join(worktree, 'MOVED.md'), 'external revision\n')
      await gitOut(f.world.run, worktree, ['add', 'MOVED.md'])
      await gitOut(f.world.run, worktree, ['commit', '-m', 'advance assigned branch'])
    }
    f.github.refuse.delete(refusedAction)
    await run('resume')
  } else if (scenario === 'interruption') {
    f.github.refuse.add('merge')
    expect(await run('fresh', true)).toMatchObject({ kind: 'unknown', phase: 'merge' })
    expect(lastCheckpoint(f)).toMatchObject({ stage: 'approved' })
    const approvedHead = lastCheckpoint(f).head
    f.github.refuse.delete('merge')
    expect(await run('resume')).toMatchObject({ kind: 'merged', snapshot: { head: approvedHead } })
  } else if (scenario === 'pending-interruption') {
    expect(await run('fresh', true)).toMatchObject({ kind: 'blocked', phase: 'review', on: 'infra-only: Review producer failed during the review join: Error: scripted acknowledgement lost after completed review' })
    const pending = lastCheckpoint(f).pending
    const reviewStep = `${f.row.id}:review:1:head:${lastCheckpoint(f).head}`
    expect(pending).toMatchObject({ phase: 'review', step_id: reviewStep,
      recovery: { request: { run_id: f.row.id, step_id: reviewStep, role: 'review' }, snapshot: { head: lastCheckpoint(f).head } } })
    const completed = JSON.parse(await readFile(join(f.dir, 'state', f.row.id, 'review.result'), 'utf8'))
    expect(completed).toMatchObject({ kind: 'completed', step_id: reviewStep, result: { head: lastCheckpoint(f).head } })
    expect(await run('resume')).toMatchObject({ kind: 'merged', snapshot: { head: completed.result.head } })
    expect(lastCheckpoint(f).pending).toBeUndefined()
  } else await run('fresh')
  for (const call of f.world.dispatches) counts[call.role as 'plan' | 'build' | 'fix' | 'review' | 'synthesis']++
  counts.proof = f.commands.filter(argv => argv[0] === 'bash' && argv[1] === '--noprofile' && (argv[4] ?? '').includes('bash scripts/ci/suite.sh')).length
  // Both schedules run in this test. Retire the first fixture's identity so the
  // second project's acquisition cannot select the predecessor's granted roots.
  pool.delete(f.key)
  supervisedBySessionKey.delete(f.key)
  const models = f.context.attempts.list(f.row.id).map(attempt => ({ role: attempt.role, seat: attempt.review_seat,
    provider: attempt.provider, requested: attempt.requested_model, resolved: attempt.resolved_model, placement: attempt.placement }))
  return { scope: { fixture: 'project-build-e2e-scripted-v1', task: f.row.task,
    gates: { observed: [...new Set(trace.decisions.map(decision => decision.split(':')[0]!))].sort(),
      suite_strategy: f.input.test_strategy ?? '', intermediate_strategy: f.input.test_strategy_intermediate ?? null,
      // The run's configured merge mode, never a literal: a different mode is a
      // different workload and must read as unmatched.
      max_rounds: f.input.max_rounds, merge_mode: f.store.get(f.row.id)!.merge_mode },
    models: [...new Set(models.map(model => JSON.stringify(model)))].sort().map(model => JSON.parse(model)) },
    timing_unit: 'scripted-workload-unit', barrier_complete: !barrierExpired, scenario, scheduling, counts, decisions: trace.decisions, intervals: trace.intervals, outcomes,
    usage: { tokens: null, cost: null, source: 'scripted-provider-no-usage' } }
}

test.each([...EFFICIENCY_SCENARIOS])('deterministic efficiency benchmark: %s', async scenario => {
  const before = await efficiencyBenchmark(scenario, 'serial-baseline')
  const after = await efficiencyBenchmark(scenario, 'concurrent')
  const comparison = compareEfficiency(before, after)
  if (process.env.TRIDENT_EFFICIENCY_REPORT === '1') console.log(JSON.stringify({ before, after, comparison }))
  expect(comparison).toEqual({ kind: 'matched' })
  assertEfficient(after)
  expect(() => assertEfficient(before)).toThrow('Independent reviews serialized')
  expect(after.decisions).toEqual(before.decisions)
  expect(after.outcomes).toEqual(before.outcomes)
  expect(after.counts).toEqual({ ...before.counts, install: before.counts.install - 1 })
  expect(after.counts.proof).toBe(scenario === 'code-fix' || scenario === 'moved-head' ? 2 : 1)
  expect(after.usage).toEqual({ tokens: null, cost: null, source: 'scripted-provider-no-usage' })
  // The machine-readable record is emitted on demand; no private run paths or
  // generated timestamps enter the fixed scenario comparison.
}, 120_000)

test('deterministic efficiency benchmark scope fidelity: repeated gate observations match, a configured local merge mode does not', async () => {
  const pr = await efficiencyBenchmark('fresh', 'concurrent')
  const local = await efficiencyBenchmark('fresh', 'concurrent', { mergeMode: 'local' })
  // The scope reports each run's configured mode, so a reintroduced literal is
  // caught even if the observed gate sets of the two modes happen to differ.
  expect(pr.scope!.gates.merge_mode).toBe('pr')
  expect(local.scope!.gates.merge_mode).toBe('local')
  // Positive: the same real workload, with every gate observed twice and in a
  // different order, is the same workload in both comparison directions.
  expect(pr.scope!.gates.observed.length).toBeGreaterThan(0)
  const repeated = structuredClone(pr)
  repeated.scope!.gates.observed = [...pr.scope!.gates.observed, ...pr.scope!.gates.observed].reverse()
  expect(compareEfficiency(pr, repeated)).toEqual({ kind: 'matched' })
  expect(compareEfficiency(repeated, pr)).toEqual({ kind: 'matched' })
  // Negative: a genuinely different configured workload is unmatched, never a saving.
  expect(compareEfficiency(pr, local)).toEqual({ kind: 'unmatched', reasons: ['gates'] })
  expect(compareEfficiency(local, pr)).toEqual({ kind: 'unmatched', reasons: ['gates'] })
  // Exact work is preserved in both modes; scripted usage stays unknown.
  assertEfficient(pr)
  assertEfficient(local)
  expect(local.outcomes).toEqual(['merged'])
  expect(local.counts).toEqual(pr.counts)
  expect(local.usage).toEqual({ tokens: null, cost: null, source: 'scripted-provider-no-usage' })
}, 240_000)

test('pr mode drives plan, build, review, publish and merge to a terminal merged outcome', async () => {
  const f = await fixture()
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')

  // The sequence actually dispatched, not merely the ending.
  const roles = f.world.dispatches.map(d => d.role)
  expect(roles.slice(0, 3)).toEqual(['plan', 'build', 'review'])
  // The review panel and its synthesis ran through the same real transport.
  expect(roles.filter(role => role === 'review').length).toBeGreaterThanOrEqual(2)
  expect(roles).toContain('synthesis')
  // Every dispatch wrote the full envelope, because every brief asked for it.
  for (const dispatch of f.world.dispatches) {
    expect(dispatch.wrote, `${dispatch.role} ${dispatch.step_id}`).toEqual([...ENVELOPE_FIELDS].sort())
  }

  // G063's receipt is the HOST'S OWN suite run (#1040), not the builder's claim:
  // once, in the run worktree, of the command the strategy named.
  //
  // Matched by CONTENT, not by exact argv. The host no longer passes the bare
  // command: it wraps it so the child's stdout and stderr are redirected to the
  // run's own log instead of being captured into gateway memory, which the gateway
  // never reads and which `run-tests.sh` makes unbounded. An equality assertion here
  // pinned the WRAPPER's shape as if it were the contract; what this case actually
  // owns is that the named command ran exactly once, in the worktree.
  const suiteRuns = f.commands.filter(argv =>
    argv[0] === 'bash' && argv[1] === '--noprofile' && (argv[4] ?? '').includes('bash scripts/ci/suite.sh'))
  expect(suiteRuns).toHaveLength(1)
  // And the transcript is redirected away from the gateway rather than captured.
  expect(suiteRuns[0]![4]).toMatch(/>>.*suite-round-\d+\.log.* 2>&1/)

  // Publication and merge really happened: real push, real PR, real base move.
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('MERGED')
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout.trim()).not.toBe(f.baseSha)
  expect(f.store.get(f.row.id)!.pr).toBe(1)
  expect(['cleaned', 'preserved']).toContain(outcome.cleanup.kind)
}, 300_000)

test('owned draft reaches ready only after approval, host suite and merge gates, then merges unattended', async () => {
  const f = await fixture()
  f.github.settings.draftCreated = true
  const host = await createProjectBuildHost(await f.prepare())
  const mergeGate = host.deps.mergeGate
  let gatePassed = false
  host.deps.mergeGate = async (...args) => {
    expect(f.github.prs[0]?.isDraft).toBe(true)
    expect(f.store.get(f.row.id)?.published_pr).toBe(f.github.prs[0]?.number)
    expect(f.world.dispatches.some(dispatch => dispatch.role === 'synthesis')).toBe(true)
    expect(f.commands.some(argv => argv[0] === 'bash' && (argv[4] ?? '').includes('bash scripts/ci/suite.sh'))).toBe(true)
    const result = await mergeGate(...args)
    gatePassed = result.kind === 'allow'
    return result
  }
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(gatePassed).toBe(true)
  expect(f.github.prs[0]).toMatchObject({ state: 'MERGED', isDraft: false })
  const writes = f.commands.filter(argv => argv[0] === 'gh' && ['ready', 'merge'].includes(argv[2]!))
  expect(writes).toEqual([['gh', 'pr', 'ready', '1'], ['gh', 'pr', 'merge', '1', '--squash', '--match-head-commit', expect.any(String)]])
}, 300_000)

for (const stop of ['suite', 'review', 'ci'] as const) test(`owned draft is never readied when ${stop} gate refuses`, async () => {
  const f = await fixture({ suiteExit: stop === 'suite' ? 1 : 0, maxRounds: 1,
    ...(stop === 'review' ? { blockersByRound: [0, 1] } : {}) })
  f.github.settings.draftCreated = true
  const host = await createProjectBuildHost(await f.prepare())
  if (stop === 'ci') {
    const mergeGate = host.deps.mergeGate
    host.deps.mergeGate = async (...args) => {
      f.github.checkRuns.check_runs[0]!.conclusion = 'FAILURE'
      return mergeGate(...args)
    }
  }
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).not.toBe('merged')
  expect(f.commands.some(argv => argv[0] === 'gh' && ['ready', 'merge'].includes(argv[2]!))).toBe(false)
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs.every(pr => pr.state === 'OPEN' && pr.isDraft)).toBe(true)
}, 300_000)

test.each(['repairs', 'exhausts'] as const)('host verdict repair %s through the production decoder and panel', async verdictRepair => {
  const f = await fixture({ verdictRepair, blockersByRound: [0, 1, 0] })
  const outcome = await drive(f)
  expect(f.world.repairPaths).toEqual(['$.findings[0].rule'])
  const seatCalls = f.world.dispatches.filter(row => row.schema === 'verdict' && row.role === 'review')
  expect(seatCalls.slice(0, 2).map(row => row.step_id.split(':').at(-1))).toEqual(['0', '1'])
  expect(seatCalls[0]!.resultPath).not.toBe(seatCalls[1]!.resultPath)
  if (verdictRepair === 'repairs') {
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(f.world.dispatches.some(row => row.role === 'fix')).toBe(true)
  } else {
    expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', phase: 'review',
      on: expect.stringContaining('repair exhausted: Review verdict missing-field at $.findings[0].rule') })
    expect(seatCalls).toHaveLength(2)
    expect(f.world.dispatches.some(row => row.role === 'synthesis' || row.role === 'fix')).toBe(false)
    expect(f.github.prs[0]!.state).toBe('OPEN')
  }
}, 300_000)

test('a synthesis worker guided by the exact verdict schema reaches MERGED unattended', async () => {
  const f = await fixture({ synthesisShape: 'schema-guided' })
  const outcome = await drive(f)
  expect(f.world.synthesisSchemaSeen).toEqual([true])
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('MERGED')
}, 300_000)

test('independent valid synthesis findings enter the fix loop instead of stopping at a trailer mismatch', async () => {
  // The review-role worker and the recorded synthesis are separate model turns.
  // Round 1 gives both a valid major finding, but synthesis independently names
  // its finding. This reproduces the live stop without relying on its private
  // run data. The recorded panel must request a fix without requiring the
  // unrelated review worker to produce a byte-for-byte echo.
  const f = await fixture({ blockersByRound: [0, 1, 0], synthesisShape: 'independent' })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'synthesis')).toBe(true)
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'fix')).toBe(true)
  expect(f.github.prs[0]?.state).toBe('MERGED')
}, 300_000)

test('an extra synthesis payload field still blocks review and leaves the PR open', async () => {
  const f = await fixture({ synthesisShape: 'malformed' })
  const outcome = await drive(f)
  expect(f.world.synthesisSchemaSeen).toHaveLength(1)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', phase: 'review',
    recipient: 'orchestrator', on: expect.stringContaining('infra-only: Review panel host observation failed') })
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout.trim()).toBe(f.baseSha)
}, 300_000)

test.each(['missing', 'reconciled'] as const)('fresh retry with %s prior work rebuilds its owned open PR from a different real head', async mode => {
  const f = await fixture()
  const seeded = await seedPriorPublication(f, 1)
  expect(await gitOut(spawnCapture, seeded.worktree, ['rev-parse', 'HEAD^{commit}'])).toBe(f.baseSha)
  expect(seeded.priorHead).not.toBe(f.baseSha)

  const host = await createProjectBuildHost(seeded.options)
  if (mode === 'reconciled') {
    const runner = host.workers.build.runner
    host.workers.build.runner = { ...runner, run: async (...args) => {
      // The retry still starts from the pinned base. Its worker must reconcile
      // already-published work before authoring the new note, not silently drop
      // the prior process's content merely because it owns the same PR.
      await gitOut(spawnCapture, seeded.worktree, ['merge', '--ff-only', seeded.priorHead])
      expect(await gitOut(spawnCapture, seeded.worktree, ['rev-parse', 'HEAD'])).toBe(seeded.priorHead)
      return runner.run(...args)
    } }
  }
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  if (mode === 'missing') {
    expect(outcome, why(f, outcome)).toMatchObject({ kind: 'unknown', phase: 'publish',
      detail: expect.stringContaining('discard previously published work') })
    expect(await gitOut(spawnCapture, f.origin, ['rev-parse', `refs/heads/${seeded.branch}^{commit}`])).toBe(seeded.priorHead)
    expect(await gitOut(spawnCapture, f.origin, ['show', `refs/heads/${seeded.branch}:NOTES.md`])).toBe('seed\nprior publication')
    expect(await gitOut(spawnCapture, f.origin, ['rev-parse', 'refs/heads/main^{commit}'])).toBe(f.baseSha)
    expect(f.github.prs).toEqual([{ number: 1, state: 'OPEN', headRefName: seeded.branch, baseRefName: 'main' }])
    expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['plan', 'build'])
    expect(f.commands.some(argv => argv[0] === 'gh' && argv.includes('create'))).toBe(false)
    return
  }
  expect(outcome.kind, why(f, outcome)).toBe('merged')

  const finalHead = await gitOut(spawnCapture, f.origin, ['rev-parse', `refs/heads/${seeded.branch}^{commit}`])
  expect(finalHead).not.toBe(seeded.priorHead)
  expect(await gitOut(spawnCapture, f.origin, ['rev-parse', 'refs/heads/main^{commit}'])).toBe(finalHead)
  expect(await gitOut(spawnCapture, f.origin, ['show', 'refs/heads/main:NOTES.md'])).toContain('prior publication\n')
  expect(f.github.prs).toEqual([{ number: 1, state: 'MERGED', headRefName: seeded.branch, baseRefName: 'main' }])
  expect(f.store.get(f.row.id)).toMatchObject({ pr: 1, published_pr: 1 })
  const roles = f.world.dispatches.map(dispatch => dispatch.role)
  expect(roles.slice(0, 3)).toEqual(['plan', 'build', 'review'])
  expect(roles.filter(role => role === 'review').length).toBeGreaterThanOrEqual(2)
  expect(roles).toContain('synthesis')
  expect(f.commands.filter(argv => argv[0] === 'bash' && argv[1] === '--noprofile'
    && (argv[4] ?? '').includes('bash scripts/ci/suite.sh'))).toHaveLength(1)
}, 300_000)

test('fresh retry refuses an open PR whose durable publication provenance names another PR', async () => {
  const f = await fixture()
  const seeded = await seedPriorPublication(f, 2)
  const host = await createProjectBuildHost(seeded.options)
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)

  expect(outcome).toMatchObject({ kind: 'blocked', phase: 'plan', on: 'Fresh build already has a PR' })
  expect(f.world.dispatches).toEqual([])
  expect(f.github.prs).toEqual([{ number: 1, state: 'OPEN', headRefName: seeded.branch, baseRefName: 'main' }])
  expect(await gitOut(spawnCapture, f.origin, ['rev-parse', `refs/heads/${seeded.branch}^{commit}`])).toBe(seeded.priorHead)
  expect(f.store.get(f.row.id)).toMatchObject({ pr: null, published_pr: 2 })
}, 300_000)

test.each([
  [undefined, 'gpt-6-astra'], ['astra', 'gpt-6-astra'], ['sol', 'gpt-6-sol'],
  ['terra', 'gpt-5.6-terra'], ['luna', 'gpt-6-luna'],
] as const)('configured Codex review forwards tier %s as %s through the read-only runner and merges', async (tier, model) => {
  const f = await fixture({ codexReview: 'valid' })
  if (tier === undefined) delete f.input.phase_models!.review_codex
  else f.input.phase_models!.review_codex = { model: tier }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')

  const evidence = await codexReviewEvidence(f)
  const invocations = (await readFile(`${f.codexCalls}.invocations`, 'utf8')).trim().split('\n').map(row => JSON.parse(row))
  expect(invocations).toContainEqual(['--version'])
  expect(invocations).toContainEqual(['login', 'status'])
  expect(evidence.calls).toHaveLength(1)
  const call = evidence.calls[0] as {
    argv: string[]
    cwd: string
    request: BoundedWorkRequest
    brief: { seat: string; snapshot: { head: string }; round: number }
  }
  const run = f.store.get(f.row.id)!
  expect(call.argv).toEqual([
    'exec', '--json', '--ignore-user-config', '--ignore-rules', '-m', model,
    '-c', 'sandbox_mode="read-only"', '--output-schema', expect.any(String),
    '-o', expect.any(String), '-',
  ])
  expect(call.argv.join(' ')).not.toMatch(/danger-full-access|workspace-write|approve-for-me|auto_review|approval_policy|approvals_reviewer|model_reasoning_effort/)
  expect(run.worktree).not.toBeNull()
  expect(call.cwd).toBe(run.worktree!)
  expect(call.request).toMatchObject({ run_id: f.row.id, role: 'review', model_id: model,
    writable: false, network: true, tools: 'read-only', needs_approval_decision: false,
    result: { schema: 'verdict' } })
  expect(call.brief).toMatchObject({ seat: 'review_codex', round: 1,
    snapshot: { head: evidence.brief.snapshot.head } })
  expect(evidence.envelope).toEqual({ schema: 'verdict', run_id: f.row.id,
    step_id: call.request.step_id, kind: 'completed', result: { verdict: 'APPROVE', findings: [] } })
  expect(Object.keys(evidence.envelope).sort()).toEqual([...ENVELOPE_FIELDS].sort())

  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('MERGED')
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout.trim()).toBe(evidence.brief.snapshot.head)
  expect(originMain.stdout.trim()).not.toBe(f.baseSha)
}, 300_000)

for (const [label, auth] of [
  ['bare key', 'sk-fixture'],
  ['API key', JSON.stringify({ OPENAI_API_KEY: 'metered' })],
  ['mixed OAuth and API key', JSON.stringify({ OPENAI_API_KEY: 'metered', tokens: { access_token: 'fixture', refresh_token: 'fixture' } })],
  ['malformed account', '{'],
] as const) {
  test(`Codex review ${label} fails admission before plan or build`, async () => {
    const f = await fixture({ codexReview: 'valid' })
    await writeFile(join(f.input.codex_home!, 'auth.json'), auth)
    await expect(drive(f)).rejects.toThrow('Review seat review_codex: provider-not-connected')
    expect(f.world.dispatches).toHaveLength(0)
    expect(f.github.prs).toHaveLength(0)
    await expect(readFile(f.codexCalls, 'utf8')).rejects.toThrow()
    await expect(readFile(`${f.codexCalls}.invocations`, 'utf8')).rejects.toThrow()
  }, 300_000)
}

test('missing Codex review runner constructs but blocks the consuming build before merge', async () => {
  const f = await fixture({ codexReview: 'valid' })
  const options = await f.prepare()
  const runnerFor = options.policy.review!.runnerFor
  options.policy.review!.runnerFor = (model, seat) => seat.id === 'review_codex' ? undefined : runnerFor(model, seat)
  const host = await createProjectBuildHost(options)
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)

  expect(outcome, why(f, outcome)).toMatchObject({
    kind: 'blocked', phase: 'review', recipient: 'orchestrator',
    on: 'Review seat review_codex (openai-codex) is unavailable',
  })
  expect(f.world.dispatches.map(dispatch => dispatch.role))
    .toEqual(['plan', 'build', 'review', 'review'])
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'synthesis')).toBe(false)
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'fix')).toBe(false)
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout.trim()).toBe(f.baseSha)
  await expect(readFile(f.codexCalls, 'utf8')).rejects.toThrow()
}, 300_000)

test('a Codex review envelope for another run is observed but cannot merge', async () => {
  const f = await fixture({ codexReview: 'wrong-run' })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).not.toBe('merged')

  // Positive control: this is a rejected RESULT, not an unavailable seat or a
  // fake that never ran. The production runner reached the local CLI exactly once.
  const calls = (await readFile(f.codexCalls, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  expect(calls).toHaveLength(1)
  expect(calls[0]!.request).toMatchObject({ run_id: f.row.id, role: 'review', result: { schema: 'verdict' } })
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout.trim()).toBe(f.baseSha)
}, 300_000)

test('a missing full-suite command stops with its own cause and runs no suite', async () => {
  const f = await fixture({ testStrategy: 'TEST EXECUTION: stage 1 only\n' })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('unknown')
  if (outcome.kind === 'unknown') {
    expect(outcome.phase).toBe('review')
    expect(outcome.detail).toContain('No full-suite command is derivable from the test strategy')
    expect(outcome.detail).not.toContain('Host-observed review suite exit code is missing or unreadable')
  }
  expect(f.commands.filter(argv => argv[0] === 'bash' && argv[1] === '--noprofile' && (argv[4] ?? '').includes('suite.sh'))).toEqual([])
}, 300_000)

test('task_sequence strategy with a single task reaches the same terminal merged outcome', async () => {
  const f = await fixture({ taskSequence: true })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.world.dispatches.map(d => d.role).slice(0, 3)).toEqual(['plan', 'build', 'review'])
  // Selection happens in the initial plan; subsequent task work carries its iteration.
  expect(f.world.dispatches[0]!.step_id).toBe(`${f.row.id}:plan:0`)
  expect(f.world.dispatches[1]!.step_id).toBe(`${f.row.id}:task:0:build:0`)
  expect(f.github.prs[0]!.state).toBe('MERGED')
}, 300_000)

// ── THE FIRST TWO LIVE FAILURES, REPRODUCED THROUGH THE SAME DRIVER ──────────

test('an admission host exception reaches the outcome with its cause attached', async () => {
  // FAILURE 1 (#1009). The first acceptance dispatch stopped at admission, and
  // the refusal said only "Project admission host observation failed" — the
  // catch discarded `error`, so the dispatch bought a stop with no diagnosis.
  // `projectAdmission` (`gates/project-admission.ts:75`) now wraps with
  // `unknownCause`. Reverting that to a bare `catch { … }` drops the second half
  // of this assertion.
  const f = await fixture()
  const options = await f.prepare()
  const real = options.production.runHost
  options.production.runHost = Object.assign(async (argv: string[], ...rest: unknown[]) => {
    if (argv.includes('check-ref-format')) throw new Error('admission host is offline')
    return (real as Runner)(argv, ...(rest as [string?, Record<string, string>?, number?]))
  }, { writesDiffOutput: true as const }) as typeof real
  const host = await createProjectBuildHost(options)
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('unknown')
  if (outcome.kind === 'unknown') {
    expect(outcome.phase).toBe('plan')
    expect(outcome.detail).toContain('Project admission host observation failed')
    // The cause itself — the half #1009 restored.
    expect(outcome.detail).toContain('admission host is offline')
  }
  // Admission stops before any worker is dispatched.
  expect(f.world.dispatches).toEqual([])
}, 120_000)

test('a clobbered run row stops the build and names the field that moved', async () => {
  // FAILURE 2 (#1032), AS THE DRIVER EXPERIENCED IT. The second acceptance
  // dispatch died at plan round 0 because the orchestrator's post-fire row write
  // spread the PRE-launch snapshot back over the row, putting `worktree: null`
  // over the worktree `prepareProjectBuild` had just persisted, and the driver's
  // next `row()` refused.
  //
  // WHAT THIS DOES AND DOES NOT COVER. The WRITE that clobbered the row lives in
  // `trident/orchestrator.ts`, upstream of this harness's entry point, and is
  // fixed by an injected `read_run` — that half is covered by
  // `trident/orchestrator.test.ts`, not here. What IS covered here is the
  // driver's response to the clobbered row, on the real store, and that the
  // refusal names WHICH field moved (#1031) rather than all four.
  const f = await fixture()
  const options = await f.prepare()
  await f.store.update(f.row.id, { worktree: null })
  await expect(createProjectBuildHost(options)).rejects.toThrow('initialized run with matching identity')

  // …and, exactly as the live dispatch had it, when the clobber lands AFTER the
  // host is bound and the driver's very first `row()` meets it: plan, round 0,
  // before any gate runs and before any worker is dispatched.
  const fresh = await fixture()
  const host = await createProjectBuildHost(await fresh.prepare())
  await fresh.store.update(fresh.row.id, { worktree: null })
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind, why(fresh, outcome)).toBe('unknown')
  if (outcome.kind === 'unknown') {
    expect(outcome.phase).toBe('plan')
    // ONE field named, not all four (#1031). `worktree` is the field that moved;
    // `branch`, `repo_path` and `project_slug` did not, and must not appear.
    expect(outcome.detail).toContain('Build run identity changed: worktree no longer matches')
    for (const intact of ['branch', 'repo_path', 'project_slug']) expect(outcome.detail).not.toContain(intact)
  }
  expect(fresh.world.dispatches).toEqual([])
}, 180_000)

test('task_sequence strategy with remaining tasks hands off after the build instead of merging', async () => {
  const f = await fixture({ taskSequence: true, moreTasks: true })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('continued')
  if (outcome.kind === 'continued') expect(outcome.remainingTasks).toBe(1)
  // The handoff is consumed before the iteration advances (`advanceTask`).
  const events = f.store.stageEvents(f.row.id).filter(e => e.stage === 'build-mode-state')
  expect(JSON.parse(events.at(-1)!.meta!).iteration).toBe(1)
  expect(f.world.dispatches.map(d => d.role)).toEqual(['plan', 'build'])
}, 300_000)

for (const mergeMode of ['pr', 'local'] as const)
for (const boundary of ['before-ledger', 'before-commit', 'commit-uncheckpointed', 'after-ledger', 'zero-conflict'] as const)
test(`same-run task-sequence crash ${boundary} in ${mergeMode} cannot publish unfinished tasks`, async () => {
  const f = await fixture({ mergeMode, taskSequence: true, moreTasks: true, seedLedger: false, hostLedger: true })
  const host = await createProjectBuildHost(await f.prepare())
  const save = host.deps.modes!.saveCheckpoint
  const commit = host.deps.modes!.commitPlan
  if (boundary === 'before-commit' || boundary === 'commit-uncheckpointed') {
    host.deps.modes!.commitPlan = async value => {
      if (boundary === 'commit-uncheckpointed') expect((await commit(value)).kind).toBe('known')
      throw new Error('simulated process death after durable intermediate build')
    }
  }
  let builtCheckpoints = 0
  host.deps.modes!.saveCheckpoint = async checkpoint => {
    await save(checkpoint)
    if (checkpoint.stage === 'built' && checkpoint.head && !checkpoint.pending && checkpoint.remainingTasks === 1) {
      builtCheckpoints++
      if (boundary !== 'before-commit' && boundary !== 'commit-uncheckpointed'
        && builtCheckpoints === (boundary === 'after-ledger' ? 2 : 1)) {
        throw new Error('simulated process death after durable intermediate build')
      }
    }
  }
  const first = await buildRun({ mode: 'implementation', start: 'fresh', taskIteration: 0,
    run_id: f.row.id, workers: host.workers, repl_provider: 'anthropic', merge_mode: mergeMode },
  host.deps, new AbortController().signal)
  expect(first).toMatchObject({ kind: 'unknown', phase: 'build', detail: 'simulated process death after durable intermediate build' })
  expect(lastCheckpoint(f)).toMatchObject({ stage: 'built', remainingTasks: 1 })
  expect(lastCheckpoint(f).pending).toBeUndefined()
  expect(f.store.get(f.row.id)!.task_iteration).toBe(1)
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['plan', 'build'])
  expect(f.github.prs).toEqual([])
  const interruptedHead = lastCheckpoint(f).head
  // The accepted plan persisted by the host's strategy selection, read before
  // recovery (the resumed host re-selects and may replace it).
  const acceptedPlan = JSON.parse(f.store.get(f.row.id)!.strategy_plan!) as { implementationPlan: unknown }
  const acceptedLedger = decodeLedger(acceptedPlan.implementationPlan)
  expect(acceptedLedger).toEqual({ ok: true, ledger: { tasks: [
    { label: 'T1 record the note', completed: false },
    { label: 'T2 record another note', completed: false },
  ] } })
  if (!acceptedLedger.ok) throw new Error(acceptedLedger.reason)
  if (boundary === 'zero-conflict') {
    const event = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state').at(-1)!
    const state = JSON.parse(event.meta!)
    state.checkpoint.remainingTasks = 0
    await f.store.recordStageEvent(f.row.id, 'build-mode-state', JSON.stringify(state))
    expect(JSON.parse(f.store.get(f.row.id)!.strategy_plan!).remainingTasks).toBe(1)
  }

  f.world.dispatches.length = 0
  if (boundary === 'commit-uncheckpointed') {
    const interrupted = await createProjectBuildHost(await f.prepare())
    const persist = interrupted.deps.modes!.saveCheckpoint
    interrupted.deps.modes!.saveCheckpoint = async checkpoint => {
      await persist(checkpoint)
      throw new Error('simulated second process death after ledger recovery')
    }
    const again = await buildRun({ mode: 'implementation', start: 'resume', taskIteration: 1,
      run_id: f.row.id, workers: interrupted.workers, repl_provider: 'anthropic', merge_mode: mergeMode },
    interrupted.deps, new AbortController().signal)
    expect(again).toMatchObject({ kind: 'unknown', detail: 'simulated second process death after ledger recovery' })
    expect(f.store.get(f.row.id)!.task_iteration).toBe(1)
    expect(f.world.dispatches).toEqual([])
  }
  const resumed = await createProjectBuildHost(await f.prepare())
  const outcome = await resumed.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  if (boundary === 'zero-conflict') {
    expect(outcome, why(f, outcome)).toMatchObject({ kind: 'unknown',
      detail: expect.stringContaining('Task ledger intent is invalid') })
    expect(f.world.dispatches).toEqual([])
    expect(f.github.prs).toEqual([])
    return
  }
  expect(outcome.kind, why(f, outcome)).toBe('continued')
  expect(f.world.dispatches).toEqual([])
  expect(f.github.prs).toEqual([])
  expect(lastCheckpoint(f)).toMatchObject({ stage: 'task-built', remainingTasks: 1 })
  if (boundary === 'after-ledger') expect(lastCheckpoint(f).head).toBe(interruptedHead)
  else expect(lastCheckpoint(f).head).not.toBe(interruptedHead)
  const events = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state')
  expect(JSON.parse(events.at(-1)!.meta!).iteration).toBe(1)
  expect(f.store.get(f.row.id)!.task_iteration).toBe(1)
  const ledger = `.trident/ledgers/${f.store.get(f.row.id)!.branch}.md`
  const committed = await spawnCapture(['git', '-C', f.repo, 'show', `${lastCheckpoint(f).head}:${ledger}`], f.repo)
  expect(committed.stdout.trim()).toBe('- [x] T1 record the note\n- [ ] T2 record another note')
  // Decode the recovered branch-owned ledger from the RAW committed blob bytes:
  // spawnCapture trims both ends, which would hide a leading blank line, a second
  // trailing LF or a trailing CR/space from the strict decoder. The only
  // normalization is the decoder's own single optional trailing LF.
  const rawProc = Bun.spawn(['git', '-C', f.repo, 'show', `${lastCheckpoint(f).head}:${ledger}`],
    { cwd: f.repo, stdout: 'pipe', stderr: 'pipe' })
  const [rawLedger, rawStderr] = await Promise.all([new Response(rawProc.stdout).text(), new Response(rawProc.stderr).text()])
  expect({ exit: await rawProc.exited, stderr: rawStderr }).toEqual({ exit: 0, stderr: '' })
  const recoveredLedger = decodeLedger(rawLedger)
  if (!recoveredLedger.ok) throw new Error(recoveredLedger.reason)
  // Exactly the accepted plan with task one, and only task one, completed.
  const delta = compareLedgerDelta(acceptedLedger.ledger, recoveredLedger.ledger)
  expect(delta).toEqual({ ok: true, completedLabel: 'T1 record the note',
    after: { completed: 1, remaining: 1, firstUnchecked: '- [ ] T2 record another note' } })
  if (!delta.ok) throw new Error(delta.reason)
  // Derivative wrong-order completion: the captured accepted plan with the task
  // AFTER its first unchecked one completed instead. Same labels, same totals as
  // the recovered ledger, so only the skipped-task rule can reject it.
  const firstOpen = acceptedLedger.ledger.tasks.findIndex(task => !task.completed)
  const skippedTo = acceptedLedger.ledger.tasks.findIndex((task, index) => index > firstOpen && !task.completed)
  expect([firstOpen, skippedTo]).toEqual([0, 1])
  const wrongOrder = { tasks: acceptedLedger.ledger.tasks.map((task, index) =>
    index === skippedTo ? { ...task, completed: true } : task) }
  expect(wrongOrder.tasks.map(task => task.label)).toEqual(recoveredLedger.ledger.tasks.map(task => task.label))
  expect(wrongOrder.tasks.filter(task => task.completed)).toHaveLength(delta.after.completed)
  expect(compareLedgerDelta(acceptedLedger.ledger, wrongOrder))
    .toEqual({ ok: false, reason: `task ${firstOpen}: first unchecked task not completed` })
  const main = await spawnCapture(['git', '-C', mergeMode === 'pr' ? f.origin : f.repo, 'show', 'main:NOTES.md'], f.repo)
  expect(main.stdout.trim()).toBe('seed')

  // Synthetic sequence trace (tests/fixtures/trident-sequence-trace), built ONLY
  // from host observations: the fixture run identity, the accepted plan's task
  // count, the ledger delta's completed task, and the recovery outcome's kind and
  // remainder. An outcome kind outside the trace grammar throws; never coerced.
  // This is a synthetic consumer, not authentication of live run evidence.
  const traceKind = (kind: string): SequenceEventKind => {
    switch (kind) {
      case 'continued': return 'continued'
      case 'merged': return 'merged'
      default: throw new Error(`outcome kind ${kind} has no sequence-trace event`)
    }
  }
  if (outcome.kind !== 'continued') throw new Error(`recovery outcome is ${outcome.kind}, not continued`)
  const taskCount = acceptedLedger.ledger.tasks.length
  const firstTask = delta.after.completed
  expect(f.world.selectedTasks[firstTask - 1]).toBe(`- [ ] ${acceptedLedger.ledger.tasks[firstTask - 1]!.label}`)
  const observedTrace = { runId: f.row.id, taskCount, events: [
    { task: firstTask, kind: traceKind(outcome.kind), remainingTasks: outcome.remainingTasks },
  ] }
  const decodedPrefix = decodeSequenceTrace(observedTrace)
  if (!decodedPrefix.ok) throw new Error(decodedPrefix.reason)
  // The validator's own statement that the unfinished task cannot publish.
  expect(validateCompletedSequence(decodedPrefix.trace))
    .toEqual({ status: 'incomplete', runId: f.row.id, taskCount: 2, completedTasks: 1, nextTask: 2 })
  // Derivative premature merge: the observed intermediate event re-kinded merged.
  const prematureMerge = decodeSequenceTrace({ ...observedTrace,
    events: observedTrace.events.map(event => ({ ...event, kind: 'merged' })) })
  if (!prematureMerge.ok) throw new Error(prematureMerge.reason)
  expect(validateCompletedSequence(prematureMerge.trace))
    .toEqual({ status: 'rejected', reason: 'event 0: merged before the final task' })

  // Recovery produced a real continuation: its next reader can build T2.
  const next = await createProjectBuildHost(await f.prepare())
  const terminal = await next.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(terminal.kind, why(f, terminal)).toBe('merged')
  expect(f.world.plannerChoices).toEqual(['full', 'next'])
  expect(f.world.selectedTasks).toEqual(['- [ ] T1 record the note', '- [ ] T2 record another note'])
  expect(delta.after.firstUnchecked).toBe(f.world.selectedTasks[1]!)
  // Task two: the selected task's position in the accepted plan, the terminal
  // outcome's kind, and the terminal durable built checkpoint's own remainder
  // read from stage-event history (independently asserted zero).
  const secondTask = acceptedLedger.ledger.tasks.findIndex(task => `- [ ] ${task.label}` === f.world.selectedTasks[1]) + 1
  expect(secondTask).toBe(firstTask + 1)
  const durableBuilt = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state')
    .map(event => JSON.parse(event.meta!).checkpoint as Record<string, unknown> | undefined)
    .filter(checkpoint => checkpoint?.stage === 'built' && checkpoint.head && !checkpoint.pending)
  const terminalBuilt = durableBuilt.at(-1)
  if (terminalBuilt === undefined) throw new Error('no durable built checkpoint in stage-event history')
  expect(terminalBuilt.head).not.toBe(interruptedHead)
  expect(terminalBuilt.remainingTasks).toBe(0)
  const completedTrace = { ...observedTrace, events: [...observedTrace.events,
    { task: secondTask, kind: traceKind(terminal.kind), remainingTasks: terminalBuilt.remainingTasks }] }
  const decodedCompleted = decodeSequenceTrace(completedTrace)
  if (!decodedCompleted.ok) throw new Error(decodedCompleted.reason)
  expect(validateCompletedSequence(decodedCompleted.trace)).toEqual({ status: 'accepted', runId: f.row.id, taskCount: 2 })
  // Derivative reorder of the observed completed trace.
  const reordered = decodeSequenceTrace({ ...completedTrace, events: [...completedTrace.events].reverse() })
  if (!reordered.ok) throw new Error(reordered.reason)
  expect(validateCompletedSequence(reordered.trace)).toEqual({ status: 'rejected', reason: 'event 0: task is not the next task' })
  expect(f.world.dispatches[0]).toMatchObject({ role: 'plan', step_id: `${f.row.id}:task:1:plan:0` })
  if (mergeMode === 'local') expect(f.commands.some(argv => argv[0] === 'gh')).toBe(false)
}, 300_000)

for (const cap of [1, 2])
test(`clean task handoff checks cap ${cap} before dispatching the next planner`, async () => {
  const f = await fixture({ mergeMode: 'local', taskSequence: true, moreTasks: true, seedLedger: false, hostLedger: true })
  f.db.runSync('UPDATE code_trident_runs SET max_task_iterations = ? WHERE id = ?', [cap, f.row.id])
  const board = new WorkBoardStore(f.db)
  const card = await board.create(f.row.project_slug, { title: 'Clean handoff budget' })
  await board.attachRun(f.row.project_slug, card.id, f.row.id)
  const host = await createProjectBuildHost(await f.prepare())
  const commit = host.deps.modes!.commitPlan
  host.deps.modes!.commitPlan = async value => {
    expect((await commit(value)).kind).toBe('known')
    throw new Error('simulated process death after Git commit')
  }
  expect(await buildRun({ mode: 'implementation', start: 'fresh', taskIteration: 0,
    run_id: f.row.id, workers: host.workers, repl_provider: 'anthropic', merge_mode: 'local' },
  host.deps, new AbortController().signal)).toMatchObject({ kind: 'unknown', detail: 'simulated process death after Git commit' })
  expect(f.store.get(f.row.id)!.task_iteration).toBe(1)
  f.world.dispatches.length = 0
  const recovered = await createProjectBuildHost(await f.prepare())
  expect(await recovered.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal))
    .toMatchObject({ kind: 'continued', remainingTasks: 1 })
  expect(lastCheckpoint(f).stage).toBe('task-built')
  expect(f.world.dispatches).toEqual([])
  expect(board.get(f.row.project_slug, card.id)!.task_iteration).toBe(1)

  const next = await createProjectBuildHost(await f.prepare())
  const outcome = await next.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  if (cap === 1) {
    expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', on: 'task iteration budget is exhausted' })
    expect(f.world.dispatches).toEqual([])
    const again = await createProjectBuildHost(await f.prepare())
    expect(await again.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal))
      .toMatchObject({ kind: 'blocked', on: 'task iteration budget is exhausted' })
    expect(f.world.dispatches).toEqual([])
    expect(f.github.prs).toEqual([])
  } else {
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(f.world.dispatches.map(d => d.role).slice(0, 2)).toEqual(['plan', 'build'])
    expect(f.world.plannerChoices).toEqual(['full', 'next'])
    expect(f.world.selectedTasks).toEqual(['- [ ] T1 record the note', '- [ ] T2 record another note'])
  }
  // Only the intermediate handoff is charged by this host; terminal harvesting
  // belongs to the outer orchestrator and is outside this fixture.
  expect(f.store.get(f.row.id)!.task_iteration).toBe(1)
  expect(board.get(f.row.project_slug, card.id)!.task_iteration).toBe(1)
}, 300_000)

for (const cap of [1, 2])
test(`task ledger interrupted handoff preserves spend at a differing head with cap ${cap}`, async () => {
  const f = await fixture({ mergeMode: 'local', taskSequence: true, moreTasks: true, seedLedger: false, hostLedger: true })
  f.db.runSync('UPDATE code_trident_runs SET max_task_iterations = ? WHERE id = ?', [cap, f.row.id])
  const board = new WorkBoardStore(f.db)
  const card = await board.create(f.row.project_slug, { title: 'Ledger interruption budget' })
  await board.attachRun(f.row.project_slug, card.id, f.row.id)
  const host = await createProjectBuildHost(await f.prepare())
  const commit = host.deps.modes!.commitPlan
  host.deps.modes!.commitPlan = async value => {
    expect((await commit(value)).kind).toBe('known')
    throw new Error('simulated process death after Git commit')
  }
  expect(await buildRun({ mode: 'implementation', start: 'fresh', taskIteration: 0,
    run_id: f.row.id, workers: host.workers, repl_provider: 'anthropic', merge_mode: 'local' },
  host.deps, new AbortController().signal)).toMatchObject({ kind: 'unknown', detail: 'simulated process death after Git commit' })
  expect(f.store.get(f.row.id)!.task_iteration).toBe(1)
  expect(board.get(f.row.project_slug, card.id)!.task_iteration).toBe(1)
  const worktree = f.store.get(f.row.id)!.worktree!
  await writeFile(join(worktree, 'unrelated.md'), 'An unrelated change invalidates ledger adoption.\n')
  await gitOut(f.world.run, worktree, ['add', '--', 'unrelated.md'])
  await gitOut(f.world.run, worktree, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '-m', 'Unrelated change'])
  f.world.dispatches.length = 0
  const restarted = await createProjectBuildHost(await f.prepare())
  const outcome = await restarted.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  if (cap === 1) {
    expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', on: 'task iteration budget is exhausted' })
    expect(f.world.dispatches).toEqual([])
    const again = await createProjectBuildHost(await f.prepare())
    expect(await again.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal))
      .toMatchObject({ kind: 'blocked', on: 'task iteration budget is exhausted' })
    expect(f.world.dispatches).toEqual([])
  } else {
    expect(outcome.kind, why(f, outcome)).toBe('continued')
    expect(f.world.dispatches.map(d => d.role)).toEqual(['plan', 'build'])
    expect(f.world.dispatches.every(d => d.step_id.includes(':task:1:'))).toBe(true)
    expect(f.world.plannerChoices).toEqual(['full', 'full'])
  }
  expect(f.store.get(f.row.id)!.task_iteration).toBe(cap)
  expect(board.get(f.row.project_slug, card.id)!.task_iteration).toBe(cap)
  expect(f.github.prs).toEqual([])
}, 300_000)

for (const mergeMode of ['pr', 'local'] as const)
test(`same-run terminal task-sequence crash in ${mergeMode} resumes review without rebuilding`, async () => {
  const f = await fixture({ mergeMode, taskSequence: true })
  const host = await createProjectBuildHost(await f.prepare())
  const save = host.deps.modes!.saveCheckpoint
  host.deps.modes!.saveCheckpoint = async checkpoint => {
    await save(checkpoint)
    if (checkpoint.stage === 'built' && checkpoint.head && !checkpoint.pending) {
      throw new Error('simulated process death after terminal build')
    }
  }
  const first = await buildRun({ mode: 'implementation', start: 'fresh', taskIteration: 0,
    run_id: f.row.id, workers: host.workers, repl_provider: 'anthropic', merge_mode: mergeMode },
  host.deps, new AbortController().signal)
  expect(first).toMatchObject({ kind: 'unknown', phase: 'build' })
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint).toMatchObject({ stage: 'built', remainingTasks: 0 })
  f.world.dispatches.length = 0
  const resumed = await createProjectBuildHost(await f.prepare())
  const outcome = await resumed.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(dispatchRoles(f.world)).toEqual(['review', 'review', 'synthesis'])
  expect(standaloneReview(f.world).measuredHead).toBe(checkpoint.head as string)
  const merged = await spawnCapture(['git', '-C', mergeMode === 'pr' ? f.origin : f.repo, 'show', 'main:NOTES.md'], f.repo)
  expect(merged.stdout.trim()).toBe(`seed\n${f.row.id}:task:0:build:0`)
}, 300_000)

for (const proposal of ['details', 'tick', 'drop', 'reorder'] as const)
test(`full task refresh preserves unfinished tasks through the production host: ${proposal}`, async () => {
  const f = await fixture({ taskSequence: true, moreTasks: true, seedLedger: false, hostLedger: true })
  await f.store.update(f.row.id, { task_iteration: 4 })
  f.world.plannerPatch = { implementationPlan: '- [ ] T1 record the note\n- [ ] T2 record another note\n- [ ] T3 record the final note',
    topTask: '- [ ] T1 record the note', remainingTasks: 2 }
  const firstHost = await createProjectBuildHost(await f.prepare())
  const first = await buildRun({ mode: 'implementation', start: 'fresh', taskIteration: 4,
    run_id: f.row.id, workers: firstHost.workers, repl_provider: 'anthropic', merge_mode: 'pr' },
  firstHost.deps, new AbortController().signal)
  expect(first.kind, why(f, first)).toBe('continued')
  const accepted = f.store.get(f.row.id)!.strategy_plan
  f.world.dispatches.length = 0
  f.world.plannerPatch = {
    implementationPlan: proposal === 'details' ? '- [x] T1 record the note\n- [ ] T2 record another note\n- [ ] T3 record the final note'
      : proposal === 'tick' ? '- [x] T1 record the note\n- [x] T2 record another note\n- [ ] T3 record the final note'
      : proposal === 'drop' ? '- [x] T1 record the note\n- [ ] T3 record the final note'
      : '- [x] T1 record the note\n- [ ] T3 record the final note\n- [ ] T2 record another note',
    topTask: proposal === 'details' ? '- [ ] T2 record another note' : '- [ ] T3 record the final note',
    remainingTasks: proposal === 'details' || proposal === 'reorder' ? 1 : 0,
    executionSpec: 'Append another verified note and commit it.',
  }
  const resumed = await createProjectBuildHost(await f.prepare())
  const outcome = await resumed.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(f.world.plannerChoices).toEqual(['full', 'full'])
  if (proposal === 'details') {
    expect(outcome.kind, why(f, outcome)).toBe('continued')
    expect(f.world.selectedTasks).toEqual(['- [ ] T1 record the note', '- [ ] T2 record another note'])
    expect(f.world.dispatches.map(d => d.role)).toEqual(['plan', 'build'])
  } else {
    expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', phase: 'plan',
      on: 'Planner cannot change the host-owned pending task sequence' })
    expect(f.world.selectedTasks).toEqual(['- [ ] T1 record the note'])
    expect(f.world.dispatches.map(d => d.role)).toEqual(['plan'])
    expect(f.store.get(f.row.id)!.strategy_plan).toBe(accepted)
  }
}, 300_000)

test('task_sequence continuation probes the committed plan and selects its next unchecked task', async () => {
  const f = await fixture({ taskSequence: true, moreTasks: true })

  // Keep the first process's worktree and mode checkpoint, as a real process exit
  // would, then construct a fresh composed host over those durable artifacts.
  const firstHost = await createProjectBuildHost(await f.prepare())
  const first = await buildRun({ mode: 'implementation', start: 'fresh', taskIteration: 0,
    run_id: f.row.id, workers: firstHost.workers, repl_provider: 'anthropic', merge_mode: 'pr' },
  firstHost.deps, new AbortController().signal)
  expect(first.kind, why(f, first)).toBe('continued')
  expect(f.world.selectedTasks).toEqual(['- [ ] T1 record the note'])

  f.world.dispatches.length = 0
  const resumed = await createProjectBuildHost(await f.prepare())
  const outcome = await resumed.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', phase: 'publish' })
  expect(f.world.dispatches[0]).toMatchObject({ role: 'plan', step_id: `${f.row.id}:task:1:plan:0` })
  expect(f.world.plannerChoices).toEqual(['full', 'next'])
  expect(f.world.selectedTasks).toEqual([
    '- [ ] T1 record the note',
    '- [ ] T2 record another note',
  ])
}, 300_000)

// ── A RETRY OF A RALPH HANDOFF (spec item a-retry-must-resume-from-the-checkpoint) ──
//
// The case above keeps ONE row alive and leaves the ledger to the worker and the
// seed commit, so it says nothing about the two things a RETRY depends on: the
// ledger the HOST commits at the handoff, and the dispatch → `prepareLaunch` path
// that carries the dead run's checkpoint onto a NEW row. Here the seed commit has
// no ledger and the worker never writes one (`seedLedger: false`, `hostLedger:
// true`), so the only ledger anywhere is `commitLedger`'s, at the branch's own
// `.trident/ledgers/<branch>.md` — and the retry is driven through the real dispatch
// and the real gateway launch.

const CONTINUATION_TASK = 'Record a note in NOTES.md and verify the resulting change with the complete regression suite. MORE TASKS'
const HANDOFF_LEDGER = '- [x] T1 record the note\n- [ ] T2 record another note\n'
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
/** The git blob id of `text` — an exact-bytes comparison (`spawnCapture` trims stdout). */
const blobId = (text: string) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex')

/** Iteration 1 of a task-sequence card on the fixture's own row, handed back, then killed. */
async function handOffThenDie(f: Awaited<ReturnType<typeof fixture>>, mergeMode: 'pr' | 'local') {
  const host = await createProjectBuildHost(await f.prepare())
  const first = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(first.kind, why(f, first)).toBe('continued')
  if (first.kind === 'continued') expect(first.remainingTasks).toBe(1)
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint.stage).toBe('task-built')
  const states = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state')
  expect(JSON.parse(states.at(-1)!.meta!).iteration).toBe(1)
  const h2 = String(checkpoint.head)
  expect(h2).toMatch(/^[0-9a-f]{40}$/)
  const prior = f.store.get(f.row.id)!
  const branch = prior.branch!
  const ledger = taskLedgerPath(branch)!
  expect(ledger).toBe(`.trident/ledgers/${branch}.md`)
  // THE HOST'S LEDGER COMMIT IS THE HANDOFF HEAD, and it is the only ledger there is:
  // the worker's build commit beneath it carries none, and neither does the base.
  expect(await gitOut(spawnCapture, f.repo, ['rev-parse', '--verify', `${h2}:${ledger}`])).toBe(blobId(HANDOFF_LEDGER))
  expect(await gitOut(spawnCapture, f.repo, ['diff-tree', '--no-commit-id', '--name-only', '-r', h2])).toBe(ledger)
  expect(await gitOut(spawnCapture, f.repo, ['log', '-1', '--format=%s', h2])).toBe('chore(trident): task ledger — 1 remaining')
  expect((await spawnCapture(['git', '-C', f.repo, 'cat-file', '-e', `${h2}^:${ledger}`], f.repo)).ok).toBe(false)
  expect((await spawnCapture(['git', '-C', f.repo, 'cat-file', '-e', `${f.baseSha}:${ledger}`], f.repo)).ok).toBe(false)
  // Nothing lands at the repo root: no shared file for two cards' PRs to meet on.
  expect((await spawnCapture(['git', '-C', f.repo, 'cat-file', '-e', `${h2}:IMPLEMENTATION_PLAN.md`], f.repo)).ok).toBe(false)
  // The handoff's cleanup PRESERVED the local ref (it holds unpushed work).
  expect(await gitOut(spawnCapture, f.repo, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])).toBe(h2)
  if (mergeMode === 'pr') {
    // …and origin has never seen it: a remote read of this branch answers nothing.
    expect((await spawnCapture(['git', '-C', f.origin, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`], f.origin)).ok).toBe(false)
    expect(f.github.prs).toEqual([])
  }
  await f.store.update(prior.id, { phase: 'failed', worktree: null })
  return { prior: f.store.get(prior.id)!, h2, branch }
}

function redispatchContinuation(f: Awaited<ReturnType<typeof fixture>>, priorId: string, mergeMode: 'pr' | 'local') {
  return dispatchBoardBoundBuild({ task: CONTINUATION_TASK, board_item_id: 'card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board: { get: () => ({ id: 'card', title: CONTINUATION_TASK, design_doc_ref: null, linked_run_id: priorId }),
      attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => mergeMode,
    hostRunner: f.context.runHost,
  })
}

for (const mergeMode of ['local', 'pr'] as const)
test(`a ${mergeMode} retry of a run that died after a task-sequence handoff resumes from the host's committed ledger`, async () => {
  const f = await fixture({ taskSequence: true, moreTasks: true, mergeMode, dispatchTask: CONTINUATION_TASK,
    seedLedger: false, hostLedger: true })
  // NO MUTATION NOMINATION, deliberately. Every change this card makes is prose
  // (NOTES.md), and the final diff also carries the host's ledger. The ledger sits at
  // the branch's own `.trident/ledgers/<branch>.md`, which the gate reads as inert
  // prose, so the card keeps the prose-only exemption and merges with nothing to
  // nominate. At the repo-root IMPLEMENTATION_PLAN.md (executable prose) it could not
  // merge at all: it owed a proof and had no legal target.
  const { prior, h2, branch } = await handOffThenDie(f, mergeMode)
  expect(f.world.plannerChoices).toEqual(['full'])
  const board = new WorkBoardStore(f.db)
  const card = await board.create('project', { title: CONTINUATION_TASK })
  await board.attachRun('project', card.id, prior.id)
  await board.detachRun('project', prior.id, 'failed')
  const history = board.get('project', card.id)!.attempts!
  expect(history).toHaveLength(1)
  expect(history[0]).toMatchObject({ run_id: prior.id, outcome: 'failed', pr: null, pr_url: null })

  // ── THE DISPATCH: the dead run's checkpoint and round travel onto a NEW row.
  const dispatchStart = f.commands.length
  const dispatched = await dispatchBoardBoundBuild({ task: CONTINUATION_TASK, board_item_id: card.id }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board, resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => mergeMode,
    hostRunner: f.context.runHost,
  })
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  const run = dispatched.run
  expect(run.id).not.toBe(prior.id)
  expect(board.get('project', card.id)).toMatchObject({ linked_run_id: run.id, pr: null, attempts: history })
  expect(run.inner_checkpoint).toBe('task-built')
  expect(run.inner_checkpoint_head).toBe(h2)
  expect(run.base_sha).toBe(f.baseSha)
  expect(run.task_iteration).toBe(1)
  expect(run.max_task_iterations).toBe(prior.max_task_iterations)
  expect(run.execution_strategy).toBe('task_sequence')
  expect(run.strategy_rationale).toBe(prior.strategy_rationale)
  expect(run.strategy_plan).toBe(prior.strategy_plan)
  const links = f.store.stageEvents(run.id).filter(event => event.stage === 'build-retry-source')
  expect(links).toHaveLength(1)
  expect(JSON.parse(links[0]!.meta!)).toMatchObject({ priorRunId: prior.id, head: h2, runId: run.id })
  // The TIP PROOF is a local `git rev-parse`, never a remote read, in either mode.
  // In `pr` mode the dispatch's merged-PR probe (`makeDispatchLandedProbe`) is its
  // only `gh` call — a landing check, not the tip proof.
  const dispatchArgvs = f.commands.slice(dispatchStart)
  expect(dispatchArgvs.filter(argv => argv.includes('ls-remote'))).toEqual([])
  expect(dispatchArgvs.filter(argv => argv[0] === 'gh').map(argv => argv.slice(0, 3).concat(argv.slice(5, 7))))
    .toEqual(mergeMode === 'pr' ? [['gh', 'pr', 'list', '--state', 'merged']] : [])
  expect(dispatchArgvs).toContainEqual(['git', '-C', f.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])

  // ── THE LAUNCH, through the real gateway.
  f.world.dispatches.length = 0
  f.world.plannerChoices.length = 0
  f.world.committedPlans.length = 0
  f.world.selectedTasks.length = 0
  const launchStart = f.commands.length
  let seen: { checkpoint: unknown; head: unknown; prs: number; commands: number } | undefined
  const launched = await launchThroughGateway(f, run.id, input => {
    seen = { checkpoint: input.resume_checkpoint, head: input.resume_checkpoint_head,
      prs: f.github.prs.length, commands: f.commands.length }
  })
  expect(launched.errors).toEqual([])
  expect({ checkpoint: seen?.checkpoint, head: seen?.head }).toEqual({ checkpoint: 'task-built', head: h2 })
  // `prepareLaunch` did not falsify the seed.
  expect(launched.stepped.inner_checkpoint).toBe('task-built')
  expect(launched.stepped.base_sha).toBe(f.baseSha)
  const outcome = launched.outcome!
  expect(outcome.kind, why(f, outcome)).toBe('merged')

  // ACCEPTANCE 2: the continuation opened on the COMMITTED plan, not a full re-plan.
  expect(f.world.plannerChoices).toEqual(['next'])
  expect(f.world.dispatches[0]).toMatchObject({ role: 'plan', step_id: `${run.id}:task:1:plan:0` })
  expect(f.world.committedPlans).toEqual([HANDOFF_LEDGER])
  expect(f.world.selectedTasks).toEqual(['- [ ] T2 record another note'])
  expect(f.world.dispatches.some(dispatch => dispatch.step_id.startsWith(`${prior.id}:`))).toBe(false)
  // The plan turn's host context as the worker read it off disk (`project-build-host.ts`
  // writes the admitted brief path and its context beside it). Use the actual
  // worker reservation, so a filename-version change cannot hide the assertion.
  const planReservation = f.store.stageEvents(run.id).filter(event => event.stage === 'build-mode-state')
    .map(event => JSON.parse(event.meta!).checkpoint?.pending?.recovery?.request)
    .find(request => request?.role === 'plan')
  expect(planReservation?.step_id).toBe(`${run.id}:task:1:plan:0`)
  const planContext = JSON.parse(await readFile(workContextPath(planReservation.brief.path), 'utf8'))
  expect(planContext.request.step_id).toBe(`${run.id}:task:1:plan:0`)
  expect(planContext.planner).toBe('next')
  expect(planContext.committedPlan).toMatchObject({ found: true, body: HANDOFF_LEDGER, sha256: sha256(HANDOFF_LEDGER), uncheckedCount: 1 })
  // The merged revision is the BUILDER's head, and it carries the handoff's ledger:
  // the final iteration commits none, because review and publication bind every
  // worker receipt to the head the builder reported (`trident/build-run.ts`).
  const merged = await gitOut(spawnCapture, mergeMode === 'pr' ? f.origin : f.repo, ['rev-parse', '--verify', 'refs/heads/main^{commit}'])
  const subjects = (await gitOut(spawnCapture, mergeMode === 'pr' ? f.origin : f.repo, ['log', '--format=%s', `${f.baseSha}..${merged}`])).split('\n')
  expect(subjects).toContain(`work: build ${run.id}:task:1:build:0`)
  expect(subjects.filter(subject => subject.startsWith('chore(trident): task ledger'))).toEqual(['chore(trident): task ledger — 1 remaining'])
  expect(await gitOut(spawnCapture, f.repo, ['rev-parse', '--verify', `${merged}:${taskLedgerPath(branch)!}`])).toBe(blobId(HANDOFF_LEDGER))
  expect((await spawnCapture(['git', '-C', f.repo, 'cat-file', '-e', `${merged}:IMPLEMENTATION_PLAN.md`], f.repo)).ok).toBe(false)
  // The prose-only exemption carried the merge: no nomination was ever made.
  expect(f.world.mutationArgv).toBeUndefined()

  // ACCEPTANCE 3: the resume never leaned on the fire-time PR probe.
  if (mergeMode === 'local') {
    expect(f.commands.filter(argv => argv[0] === 'gh')).toEqual([])
    expect(f.github.prs).toEqual([])
    expect(await gitOut(spawnCapture, f.origin, ['for-each-ref', '--format=%(refname) %(objectname)']))
      .toBe(`refs/heads/main ${f.baseSha}`)
  } else {
    // The probe DID run before the fire, and answered nothing — there was no PR.
    expect(f.commands.slice(launchStart, seen!.commands))
      .toContainEqual(['gh', 'pr', 'list', '--head', branch, '--json', 'number', '--jq', '.[0].number // empty'])
    expect(seen!.prs).toBe(0)
    expect(f.github.prs).toHaveLength(1)
    expect(f.github.prs[0]).toMatchObject({ headRefName: branch, state: 'MERGED' })
  }
}, 300_000)

test('a task-sequence retry whose branch moved after the handoff carries no checkpoint, says why, and never adopts the moved branch', async () => {
  const f = await fixture({ taskSequence: true, moreTasks: true, mergeMode: 'local', dispatchTask: CONTINUATION_TASK,
    seedLedger: false, hostLedger: true })
  const { prior, h2, branch } = await handOffThenDie(f, 'local')
  const advanced = await gitOut(spawnCapture, f.repo, ['commit-tree', `${h2}^{tree}`, '-p', h2,
    '-m', 'test: branch advances after the handoff'])
  await gitOut(spawnCapture, f.repo, ['update-ref', `refs/heads/${branch}`, advanced])

  const lines: string[] = []
  const logging = spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')) })
  let dispatched: Awaited<ReturnType<typeof redispatchContinuation>>
  try { dispatched = await redispatchContinuation(f, prior.id, 'local') } finally { logging.mockRestore() }
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  const run = dispatched.run
  expect(run.inner_checkpoint).toBeNull()
  expect(run.inner_checkpoint_head).toBeNull()
  expect(f.store.stageEvents(run.id).some(event => event.stage === 'build-retry-source')).toBe(false)
  const seedLine = lines.find(line => line.includes('event=dispatch_resume_seed'))
  expect(seedLine).toContain('reason=branch_tip_moved')
  // The budget is the card's, and it still travels when the checkpoint does not.
  expect(run.task_iteration).toBe(prior.task_iteration)
  expect(run.max_task_iterations).toBe(prior.max_task_iterations)

  // THE LAUNCH NEITHER CONTINUES NOR BUILDS ON THE MOVED BRANCH. With no checkpoint
  // the row is a fresh launch, and the branch now carries commits this run did not
  // make and origin never saw, so the wrong-base guard refuses before any worker —
  // which means no planner of either kind, and certainly no `next` off a ledger the
  // branch no longer ends at.
  f.world.dispatches.length = 0
  f.world.plannerChoices.length = 0
  let seen: { checkpoint: unknown } | undefined
  const launched = await launchThroughGateway(f, run.id, input => { seen = { checkpoint: input.resume_checkpoint } })
  expect(launched.errors).toEqual([])
  expect(launched.outcome).toBeNull()
  expect(launched.stepped.phase).toBe('failed')
  expect(launched.stepped.failure_reason).toContain('not on origin/main')
  expect(launched.stepped.failure_reason).toContain('refusing to build on another lane')
  expect(seen).toBeUndefined()
  expect(f.world.plannerChoices).toEqual([])
  expect(f.world.dispatches).toEqual([])
  // The moved commit is untouched.
  expect(await gitOut(spawnCapture, f.repo, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])).toBe(advanced)
}, 300_000)

// ── FIX ROUNDS ───────────────────────────────────────────────────────────────

test('a REQUEST_CHANGES panel dispatches a fix worker and the re-review merges', async () => {
  // THE ROUND THE DRIVER SPENDS MOST OF ITS LIFE IN, and the first case here that
  // reaches `work('fix')`, `checkFixLineage`, `reviewProgress` and a second pass
  // through publication.
  const f = await fixture({ blockersByRound: [0, 1] })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')

  // Exact phase sequence and counts, preserving panel review before synthesis;
  // the independent standalone review can finish anywhere within that cohort.
  expect(dispatchRoles(f.world)).toEqual([
    'plan', 'build', 'review', 'review', 'synthesis',
    'fix', 'review', 'review', 'synthesis',
  ])
  // The fix carries the host's round-1 identity (`build-run.ts:308`).
  const fix = f.world.dispatches.find(dispatch => dispatch.role === 'fix')!
  expect(fix.step_id).toBe(`${f.row.id}:fix:1`)
  expect(fix.schema).toBe('project-build')
  // Every dispatch still wrote the whole envelope, fix and second panel included.
  for (const dispatch of f.world.dispatches) {
    expect(dispatch.wrote, `${dispatch.role} ${dispatch.step_id}`).toEqual([...ENVELOPE_FIELDS].sort())
  }

  // THE FIX COMMIT IS WHAT LANDED. Three notes reached the base branch: the seed,
  // the round-0 build and the round-1 fix — so the merged revision is the FIXED
  // one, not the reviewed-then-rejected one.
  // (`spawnCapture` trims its stdout — `trident/git-mode.ts:1223` — so the file's
  // real trailing newline is not part of this comparison.)
  const merged = await spawnCapture(['git', '-C', f.origin, 'show', 'refs/heads/main:NOTES.md'], f.origin)
  expect(merged.stdout).toBe(`seed\n${f.row.id}:build:0\n${f.row.id}:fix:1`)

  // The driver recorded the rejection BEFORE dispatching the fix, and the fix
  // before the approval (`build-run.ts:553`, `:399`, `:560`).
  const stages = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state')
    .map(event => JSON.parse(event.meta!).checkpoint.stage)
  expect(stages.filter((stage, index) => stage !== stages[index - 1]))
    .toEqual(['built', 'rejected', 'fixed', 'approved'])

  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('MERGED')
}, 300_000)

test('a COMMENT panel stops as an unresolved verdict and never merges', async () => {
  const f = await fixture({ commentRounds: [1] })
  const outcome = await drive(f)
  expect(outcome, why(f, outcome)).toMatchObject({
    kind: 'blocked', phase: 'review', recipient: 'orchestrator',
    on: 'Review has an unresolved verdict without nonblocking findings',
  })
  expect(dispatchRoles(f.world))
    .toEqual(['plan', 'build', 'review', 'review', 'synthesis'])
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toEqual([])
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout).toBe(f.baseSha)
}, 300_000)

test('an unavailable panel seat stops by configured seat and never synthesizes or merges', async () => {
  const f = await fixture({ unavailableSeatRounds: [1] })
  const outcome = await drive(f)
  expect(outcome, why(f, outcome)).toMatchObject({
    kind: 'blocked', phase: 'review', recipient: 'orchestrator',
    on: 'Review seat review_adversarial (anthropic) is unavailable',
  })
  expect(f.world.dispatches.map(dispatch => dispatch.role))
    .toEqual(['plan', 'build', 'review', 'review'])
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'synthesis')).toBe(false)
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'fix')).toBe(false)
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout).toBe(f.baseSha)
}, 300_000)

test('a typed subscription quota-limited synthesis stops without quotaLimits enrichment, trailer, replay, fix or merge', async () => {
  const f = await fixture({ rateLimitedSynthesis: true })
  const outcome = await drive(f)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', phase: 'review', recipient: 'orchestrator',
    on: expect.stringContaining('launch-unknown') })
  expect(dispatchRoles(f.world)).toEqual(['plan', 'build', 'review', 'review', 'synthesis'])
  expect(f.world.dispatches.find(call => call.role === 'synthesis')?.wrote).toEqual([])
  expect(f.admission.listLeases('liveChild').map(lease => JSON.parse(lease.workRef)))
    .toEqual([[f.row.id, f.world.dispatches.find(call => call.role === 'synthesis')!.step_id]])
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout).toBe(f.baseSha)
}, 30_000)

test.each(['adopted-relay', 'adopted-relay-missing-scope'] as const)('a registered adopted parent consumes original relay authority or refuses before planning: %s', async mode => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: mode })
  f.register()
  await Promise.resolve()
  const fingerprint = 'native-relay-v3:fixture-current-route'
  f.session.authFingerprint = fingerprint
  const route = spyOn(nativeCapacityClient, 'nativeRelayRouteFingerprint').mockReturnValue(fingerprint)
  const admit = spyOn(f.context.nativeChildAdmission, 'admit')
  cleanups.push(() => { route.mockRestore(); admit.mockRestore() })
  const registrations = f.capacity!.requests.filter(request => request.kind === 'claude-native-register')
  const launch = readNativeParentLaunchEvidence(f.session)
  if (mode === 'adopted-relay') {
    expect(registrations).toHaveLength(2)
    expect(registrations[1]!.scopeToken).toBe(registrations[0]!.scopeToken)
    expect(launch?.relay?.registration.body).toMatchObject({ parentPid: process.pid, parentSessionId: f.session.sessionId })
    expect(nativeCapacityClient.nativeRelayScopeCurrent(launch!.relay!)).toBe(true)
  } else {
    expect(registrations).toHaveLength(1)
    expect(launch).toBeUndefined()
  }
  const outcome = await drive(f)
  if (mode === 'adopted-relay') {
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(f.world.dispatches[0]!.role).toBe('plan')
    expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(1)
    expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(1)
  } else {
    expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', phase: 'plan' })
    expect(admit).not.toHaveBeenCalled()
    expect(f.nativeInputs).toEqual([])
    expect(f.github.prs).toEqual([])
  }
  expect(f.admission.listLeases('liveChild')).toHaveLength(0)
}, 30_000)

test.each(['fresh', 'queued', 'alias', 'restart'] as const)('native same-ID continuation consumes the retained synthesis and reaches the existing merge gates: %s', async parent => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: parent === 'restart' ? 'restart' : 'available', nativeQueuedOrdinary: parent === 'queued',
    ...(parent === 'alias' ? { nativeCapacity: 'alias' } : {}) })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(1)
  expect(f.nativeInputs.filter(line => line.includes('synthesis:'))).toHaveLength(1)
  expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(1)
  const saved = f.db.get<{ preparation: string }>('SELECT preparation FROM claude_native_continuations')!
  if (parent === 'restart') expect(JSON.parse(saved.preparation).childGeneration).toBe('gateway-recovered-generation')
  expect(JSON.parse(saved.preparation).capacity.body).toMatchObject({ kind: 'claude-native-observation', childId: 'quota',
    capacity: { modelId: parent === 'alias' ? 'claude-fable-5-1' : 'claude-opus-4-6', accountGeneration: 'a'.repeat(64), status: 'available' } })
  if (parent === 'alias') expect(JSON.parse(saved.preparation).request.model_id).toBe('fable')
  expect(f.admission.listLeases('liveChild')).toHaveLength(0)
  expect(f.github.prs[0]!.state).toBe('MERGED')
}, 30_000)

test.each(['available', 'spent execution'] as const)('native writer queue credit bounds authenticated same-child continuation beyond the prequeue wall: %s', async capacity => {
  let originalWall = 0
  let queuedRequest!: BoundedWorkRequest
  let signedDeadline = 0
  let capacityTimer: ReturnType<typeof setTimeout> | undefined
  cleanups.push(() => { clearTimeout(capacityTimer) })
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: 'available', nativeWriterQueue: true,
    nativeCapacity: capacity === 'spent execution' ? 'all-full' : 'available',
    beforeNativeQuota: async () => {
      const dispatch = readClaudeNativeDispatchReceipt(join(f.context.stateRoot, f.row.id), queuedRequest) as SignedNativeDispatchRecord
      expect(dispatch.body.phase).toBe('submission-started')
      signedDeadline = dispatch.body.deadlineMs!
      expect(signedDeadline).toBeGreaterThan(originalWall + 1_000)
      // Capacity returning after the actual execution allowance is spent must
      // not turn queue credit into another recovery budget.
      if (capacity === 'spent execution') capacityTimer = setTimeout(() => f.capacity!.setMode('available'), Math.max(1, originalWall + 1_700 - Date.now()))
      await Bun.sleep(Math.max(1, originalWall + 100 - Date.now()))
      expect(Date.now()).toBeGreaterThan(originalWall)
    } })
  f.capacity!.setRetryDelay(1)
  const options = await f.prepare()
  const runner = options.substrate.inRepl!, run = runner.run.bind(runner)
  runner.run = async (request, placement, signal) => {
    if (request.role !== 'synthesis') return run(request, placement, signal)
    const release = await f.session.acquireTurn()
    originalWall = Date.now() + 2_000
    queuedRequest = { ...request, budget: { wall_ms: 2_000 } }
    const running = run(queuedRequest, placement, signal)
    try {
      for (let n = 0; n < 200 && (f.session as ReplSession).turnSlotHeld < 2; n++) await Bun.sleep(5)
      expect((f.session as ReplSession).turnSlotHeld).toBe(2)
      await Bun.sleep(1_200)
      release()
      return await running
    } finally { release(); await running }
  }
  const host = await createProjectBuildHost(options)
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  if (capacity === 'spent execution') {
    expect(outcome.kind, why(f, outcome)).toBe('blocked')
    expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(0)
    expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(0)
    expect(f.admission.listLeases('liveChild')).toHaveLength(1)
    expect((f.session as ReplSession).turnSlotHeld).toBe(1)
    expect(f.github.prs[0]!.state).toBe('OPEN')
    return
  }
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(1)
  expect(f.nativeInputs.filter(line => line.includes('synthesis:'))).toHaveLength(1)
  expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(1)
  const preparation = JSON.parse(f.db.get<{ preparation: string }>('SELECT preparation FROM claude_native_continuations')!.preparation)
  expect(preparation.intent.deadlineMs).toBe(signedDeadline)
  const dispatch = readClaudeNativeDispatchReceipt(join(f.context.stateRoot, f.row.id), queuedRequest) as SignedNativeDispatchRecord
  expect(dispatch.body.deadlineMs).toBe(signedDeadline)
  expect(f.admission.listLeases('liveChild')).toEqual([])
  expect((f.session as ReplSession).turnSlotHeld).toBe(0)
  expect(f.github.prs[0]!.state).toBe('MERGED')
}, 30_000)

test('repeated native quota episodes wait visibly and resume the same child through the original merge gates', async () => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: 'repeated', nativeCapacity: 'all-full', nativeQuotaWithoutRequestId: true })
  f.capacity!.setRetryDelay(1)
  const record = f.store.recordStageEvent.bind(f.store)
  f.store.recordStageEvent = async (id, stage, meta) => {
    await record(id, stage, meta)
    if (stage === 'claude-quota-waiting') f.capacity!.setMode('available')
  }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(2)
  expect(f.nativeInputs.filter(line => line.includes('synthesis:'))).toHaveLength(1)
  const claims = f.db.all<{ preparation: string }>('SELECT preparation FROM claude_native_continuations ORDER BY rowid').map(row => JSON.parse(row.preparation))
  expect(claims).toHaveLength(2)
  expect(claims[1].lease).toEqual(claims[0].lease)
  expect(claims[1].request).toEqual(claims[0].request)
  expect(claims[1].intent.deadlineMs).toBe(claims[0].intent.deadlineMs)
  expect(claims[1].intent.episodeId).not.toBe(claims[0].intent.episodeId)
  expect(f.store.stageEvents(f.row.id).filter(event => event.stage.startsWith('claude-quota-')).map(event => event.stage))
    .toEqual(['claude-quota-waiting', 'claude-quota-resumed', 'claude-quota-waiting', 'claude-quota-resumed'])
  expect(f.capacity!.requests.filter(row => row.kind === 'claude-native-prepare-continuation')).toHaveLength(2)
  expect(f.capacity!.requests.filter(row => row.kind === 'claude-native-promote-continuation').map(row => row.toolUseId))
    .toEqual(expect.arrayContaining(['continuation-tool-1', 'continuation-tool-2']))
  expect(f.admission.listLeases('liveChild')).toHaveLength(0)
  expect(f.github.prs[0]!.state).toBe('MERGED')
}, 30_000)

test('terminal acknowledgement retains durable quota waiting while native HTTP is quarantined, verified promotion clears it', async () => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: 'held-ack', nativeCapacity: 'all-full' })
  f.capacity!.setRetryDelay(1)
  const record = f.store.recordStageEvent.bind(f.store)
  let promotionClearedProjection = false
  f.store.recordStageEvent = async (id, stage, meta) => {
    await record(id, stage, meta)
    if (stage === 'claude-quota-waiting') f.capacity!.setMode('available')
    if (stage === 'claude-quota-resumed') {
      expect(deriveQuotaWait(f.store.get(id)!, f.store.quotaWaitEvents(id))).toBeNull()
      promotionClearedProjection = true
    }
  }
  const running = drive(f)
  const until = Date.now() + 10_000
  while (!f.nativeInputs.some(line => line.startsWith('Invoke SendMessage')) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10))
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(1)
  await new Promise(resolve => setTimeout(resolve, 150))
  const restartedStore = new TridentRunStore(f.db)
  let outcome: ProjectBuildOutcome
  try {
    const waitingBinding = restartedStore.stageEvents(f.row.id).filter(row => row.stage === 'claude-native-child-bound').at(-1)!
    const binding = JSON.parse(waitingBinding.meta!)
    const checkpoint = JSON.parse(restartedStore.stageEvents(f.row.id).filter(row => row.stage === 'build-mode-state').at(-1)!.meta!).checkpoint
    expect(binding.parentStepId).toBe(checkpoint.pending.step_id)
    expect(binding.stepId).not.toBe(binding.parentStepId)
    const preparation = JSON.parse(f.db.get<{ preparation: string }>('SELECT preparation FROM claude_native_continuations')!.preparation)
    const dispatch = readClaudeNativeDispatchReceipt(join(f.context.stateRoot, f.row.id), preparation.request) as SignedNativeDispatchRecord
    expect(dispatch.body.parentStepId).toBe(binding.parentStepId)
    const selected = restartedStore.quotaWaitEvents(f.row.id)
    expect(selected).toHaveLength(3)
    expect(deriveQuotaWait(restartedStore.get(f.row.id)!, selected)).not.toBeNull()
    expect(restartedStore.stageEvents(f.row.id).filter(row => row.stage.startsWith('claude-quota-')).at(-1)?.stage).toBe('claude-quota-waiting')
    expect(f.store.stageEvents(f.row.id).filter(row => row.stage === 'claude-quota-resumed')).toHaveLength(0)
    expect(f.capacity!.requests.filter(row => row.kind === 'claude-native-promote-continuation')).toHaveLength(0)
    expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(1)
  } finally {
    await f.releaseNativeContinuation()
    outcome = await running
  }
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(promotionClearedProjection).toBe(true)
  expect(f.store.stageEvents(f.row.id).filter(row => row.stage.startsWith('claude-quota-')).map(row => row.stage))
    .toEqual(['claude-quota-waiting', 'claude-quota-resumed'])
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(1)
}, 30_000)

for (const mode of ['unavailable', 'foreign-launch', 'lost-ack', 'adopted', 'adopted-unavailable'] as const) test(`native same-ID continuation refuses ${mode} without a replacement Agent or merge`, async () => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: mode })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('blocked')
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(mode === 'lost-ack' ? 1 : 0)
  expect(f.nativeInputs.filter(line => line.includes('synthesis:'))).toHaveLength(1)
  expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(mode === 'lost-ack' ? 1 : 0)
  expect(f.admission.listLeases('liveChild')).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
}, 30_000)

test.each(['unknown', 'forged', 'wrong-modelId', 'wrong-childId', 'wrong-leaseId', 'wrong-eventDigest', 'wrong-requestDigest', 'wrong-instanceId', 'wrong-bootId', 'wrong-challenge', 'stale', 'disconnect', 'restart-revoked', 'foreign-process', 'missing-scope', 'native-success', 'native-unknown', 'observation-sessionId', 'observation-nativeAgentId', 'observation-parentAgentId'])('native capacity refuses %s without spending continuation or child ownership', async mode => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: mode === 'restart-revoked' ? 'restart' : 'available', nativeCapacity: mode })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('blocked')
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(0)
  expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(0)
  expect(f.admission.listLeases('liveChild')).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
}, 30_000)

test.each(['capacity', 'original-result'] as const)('native quota without requestId waits visibly and reaches merge after %s arrives', async clearedBy => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: 'available', nativeCapacity: 'all-full', nativeQuotaWithoutRequestId: true })
  f.capacity!.setRetryDelay(10)
  const record = f.store.recordStageEvent.bind(f.store)
  let waited = false
  f.store.recordStageEvent = async (runId, stage, meta) => {
    await record(runId, stage, meta)
    if (stage !== 'claude-quota-waiting') return
    waited = true
    expect(f.store.stageEvents(runId).at(-1)).toMatchObject({ stage: 'claude-quota-waiting' })
    const waiting = JSON.parse(meta!)
    expect(waiting).toMatchObject({ childId: 'quota', retryAtMs: expect.any(Number) })
    expect(f.admission.listLeases('liveChild').filter(lease => lease.workRef === JSON.stringify([runId, waiting.stepId]))).toHaveLength(1)
    expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(0)
    if (clearedBy === 'capacity') f.capacity!.setMode('available')
    else await f.finishNativeQuota()
  }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(waited).toBe(true)
  expect(f.store.stageEvents(f.row.id).filter(event => event.stage.startsWith('claude-quota-')).map(event => event.stage))
    .toEqual(['claude-quota-waiting', 'claude-quota-resumed'])
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(clearedBy === 'capacity' ? 1 : 0)
  expect(f.nativeInputs.filter(line => line.includes('synthesis:'))).toHaveLength(1)
  expect(f.admission.listLeases('liveChild')).toHaveLength(0)
  expect(f.capacity!.requests.filter(row => row.kind === 'claude-native-observe')).toHaveLength(clearedBy === 'capacity' ? 2 : 1)
}, 30_000)

test.each(['unknown', 'forged', 'native-unknown', 'observation-nativeAgentId'] as const)('native quota without requestId cannot authorize continuation with %s capacity', async nativeCapacity => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: 'available', nativeCapacity, nativeQuotaWithoutRequestId: true })
  const outcome = await drive(f)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', on: expect.stringContaining('capacity-unavailable') })
  expect(f.capacity!.requests.some(row => row.kind === 'claude-native-bind-child')).toBe(true)
  if (nativeCapacity !== 'forged') expect(f.capacity!.requests.some(row => row.kind === 'claude-native-observe')).toBe(true)
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(0)
  expect(f.nativeInputs.filter(line => line.includes('synthesis:'))).toHaveLength(1)
  expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(0)
  expect(f.store.stageEvents(f.row.id).filter(event => event.stage.startsWith('claude-quota-'))).toHaveLength(0)
  expect(f.admission.listLeases('liveChild')).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
}, 30_000)

test('an arbitrary native API error without requestId cannot wake quota continuation', async () => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: 'available', nativeCapacity: 'all-full',
    nativeQuotaWithoutRequestId: true, nativeQuotaError: 'api_error' })
  const prepared = await f.prepare()
  const request: BoundedWorkRequest = { ...prepared.workers.build.request, run_id: f.row.id,
    step_id: `${f.row.id}:synthesis:arbitrary-error`, role: 'synthesis', needs_approval_decision: false, budget: { wall_ms: 1000 } }
  const outcome = await prepared.substrate.inRepl!.run(request, 'in-repl', new AbortController().signal)
  expect(outcome.kind).toBe('unknown')
  expect(f.nativeInputs.filter(line => line.includes('synthesis:'))).toHaveLength(1)
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(0)
  expect(f.capacity!.requests.filter(row => row.kind === 'claude-native-observe')).toHaveLength(0)
  expect(f.store.stageEvents(f.row.id).filter(event => event.stage.startsWith('claude-quota-'))).toHaveLength(0)
  expect(f.admission.listLeases('liveChild')).toHaveLength(1)
}, 10_000)

test.each(['deadline', 'cancelled'] as const)('native quota waiting preserves the original child on %s', async mode => {
  const f = await fixture({ rateLimitedSynthesis: true, nativeContinuation: 'available', nativeCapacity: 'all-full' })
  const prepared = await f.prepare(), controller = new AbortController()
  const record = f.store.recordStageEvent.bind(f.store)
  f.store.recordStageEvent = async (runId, stage, meta) => {
    await record(runId, stage, meta)
    if (stage === 'claude-quota-waiting' && mode === 'cancelled') controller.abort()
  }
  const request: BoundedWorkRequest = { ...prepared.workers.build.request, run_id: f.row.id,
    step_id: `${f.row.id}:synthesis:quota-budget`, role: 'synthesis', needs_approval_decision: false, budget: { wall_ms: 1000 } }
  const outcome = await prepared.substrate.inRepl!.run(request, 'in-repl', controller.signal)
  expect(['blocked', 'unknown']).toContain(outcome.kind)
  expect(f.nativeInputs.filter(line => line.startsWith('Invoke SendMessage'))).toHaveLength(0)
  expect(f.db.all('SELECT * FROM claude_native_continuations')).toHaveLength(0)
  expect(f.admission.listLeases('liveChild')).toHaveLength(1)
  expect(f.store.stageEvents(f.row.id).filter(event => event.stage.startsWith('claude-quota-')).map(event => event.stage))
    .toEqual(['claude-quota-waiting', 'claude-quota-wait-ended'])
  expect(f.capacity!.requests.filter(row => row.kind === 'claude-native-observe')).toHaveLength(1)
}, 10_000)

test('a design-gap escalation re-plans and rebuilds instead of dispatching a fix', async () => {
  // THE RE-PLAN BRANCH (`build-run.ts:564-574`). The panel reaches it only through a
  // valid self-declared claim: `escalate.kind === 'design-gap'`, a nonempty
  // `whatIsMissing`, a verdict that is not APPROVE, and no re-plan already spent
  // (`gates/escalation.ts:85-96,140`). It then runs plan AND build again rather
  // than a fix, which is the whole difference between the two branches.
  const f = await fixture({ blockersByRound: [0, 1], replanRounds: [1] })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')

  expect(dispatchRoles(f.world)).toEqual([
    'plan', 'build', 'review', 'review', 'synthesis',
    'plan', 'build', 'review', 'review', 'synthesis',
  ])
  // NO fix worker ran, and the replacement pair carries round 1's identity.
  expect(f.world.dispatches.map(dispatchStep).filter(id => id.startsWith(f.row.id)))
    .toEqual([`${f.row.id}:plan:0`, `${f.row.id}:build:0`, `${f.row.id}:review:1`,
      `${f.row.id}:plan:1`, `${f.row.id}:build:1`, `${f.row.id}:review:2`])

  // What landed is the REBUILD on top of the reviewed commit, not a fix.
  const merged = await spawnCapture(['git', '-C', f.origin, 'show', 'refs/heads/main:NOTES.md'], f.origin)
  expect(merged.stdout).toBe(`seed\n${f.row.id}:build:0\n${f.row.id}:build:1`)
  expect(f.github.prs[0]!.state).toBe('MERGED')
}, 300_000)

for (const interrupted of [false, true])
for (const scenario of ['no-progress', 'repeat', 'decreasing', 'host-only', 'host-only-ceiling', 'no-progress-replan', 'repeat-replan', 'no-progress-replan-spent', 'repeat-replan-spent', 'repeat-approve',
  ...(interrupted ? [] : ['decreasing-replan-spent', 'repeat-infra-approval'] as const)] as const) test(`review arithmetic STOP terminal transport (${scenario}${interrupted ? ', checkpoint interruption' : ''})`, async () => {
  const repeated = scenario.startsWith('repeat')
  const replan = scenario.includes('replan')
  const spentReplan = scenario.endsWith('spent')
  const hostOnly = scenario.startsWith('host-only')
  const f = await fixture({ taskSequence: true, blockersByRound: scenario.startsWith('no-progress') ? [0, 8, 17] : [0, 8, 7, 0],
    repeatFirstFinding: repeated, replanRounds: spentReplan ? [1, 2] : replan ? [2] : [],
    ...(scenario === 'host-only-ceiling' ? { maxRounds: 2 } : {}) })
  if (hostOnly) f.world.mutationArgv = 'bare'
  const panelApproved = scenario === 'repeat-approve'
  const lateInfrastructure = scenario === 'repeat-infra-approval'
  if (panelApproved || lateInfrastructure) f.world.minorRounds = new Set([2])
  if (lateInfrastructure) f.world.unapprovedMinorSynthesis = true
  const board = new WorkBoardStore(f.db)
  const card = await board.create(f.row.project_slug, { title: 'Review recovery evidence' })
  await board.attachRun(f.row.project_slug, card.id, f.row.id)
  const nexus = new NexusStore({ owner_home: join(f.dir, 'nexus') })
  cleanups.push(() => nexus.closeAll())
  const terminalObserver = buildTridentTerminalObserver({ nexus,
    observers: [buildBoardReconcileObserver(board, { resolveRepoWebUrl: async () => null })!] })
  let settled!: () => void
  const completion = new Promise<void>(resolve => { settled = resolve })
  const record = f.store.recordStageEvent.bind(f.store)
  const recording = spyOn(f.store, 'recordStageEvent').mockImplementation(async (...args) => {
    await record(...args)
    if (args[1] === 'build-driver-settled') settled()
  })
  cleanups.push(() => recording.mockRestore())
  const errors: unknown[] = []
  const launcher = createProjectLauncher({ store: f.store, onError: error => errors.push(error), prepare: async input => {
    f.input.run = input.run
    return f.prepare()
  } })
  const orch = buildTridentOrchestrator({ fire_workflow: launcher, db_path: f.input.db_path,
    with_salvage_reservation: (run, body) => f.store.withSalvageReservation(run, body),
    base_branch: 'main', run_host: Object.assign(f.context.runHost, { writesDiffOutput: true as const }),
    read_run: id => f.store.get(id), sleep: async () => {} })
  if (interrupted) {
    const host = await createProjectBuildHost(await f.prepare())
    const save = host.deps.modes!.saveCheckpoint
    host.deps.modes!.saveCheckpoint = async checkpoint => {
      await save(checkpoint)
      if (checkpoint.stage === 'rejected' && checkpoint.round === 2 && !checkpoint.pending) {
        throw new Error('simulated process death after durable review rejection')
      }
    }
    const stopped = await buildRun({ mode: 'implementation', start: 'fresh', taskIteration: 0,
      run_id: f.row.id, workers: host.workers, repl_provider: 'anthropic', merge_mode: 'pr' },
    host.deps, new AbortController().signal)
    expect(stopped).toMatchObject({ kind: 'unknown', detail: 'simulated process death after durable review rejection' })
    const saved = lastCheckpoint(f)
    expect(saved).toMatchObject({ stage: 'rejected', round: 2 })
    expect(saved.pending).toBeUndefined()
    const dispatchCount = f.world.dispatches.length
    const spend = f.store.get(f.row.id)!.task_iteration
    recording.mockRestore() // The recovery helper owns its own settlement observer.
    const recovered = await restartThroughGateway(f)
    expect(f.store.get(f.row.id)!.task_iteration).toBe(spend)
    if (scenario === 'decreasing') {
      expect(saved.reviewStop).toBeUndefined()
      expect(recovered.kind, why(f, recovered)).toBe('merged')
      expect(f.world.dispatches[dispatchCount]?.role).toBe('fix')
    } else {
      expect(recovered.kind, why(f, recovered)).toBe('blocked')
      expect(f.world.dispatches).toHaveLength(dispatchCount)
      if (recovered.kind === 'blocked') expect(saved.reviewStop).toEqual(recovered.reviewStop)
      expect(lastCheckpoint(f)).toEqual(saved)
    }
  } else {
    const advanced = await orch.step(f.store.get(f.row.id)!)
    expect(await f.store.saveIfActive(advanced.run)).toBe(true)
    await completion
  }
  expect(errors).toEqual([])
  const outcome: ProjectBuildOutcome = JSON.parse(f.store.get(f.row.id)!.inner_result!).projectBuild
  if (lateInfrastructure) {
    // The real panel records repeated minor findings before discovering that
    // its synthesis did not earn an approval checkpoint. Keep that late refusal
    // distinct from an authored decision or a proven arithmetic STOP.
    expect(outcome).toMatchObject({ kind: 'blocked', on: 'infra-only: Review recorded approval checkpoint is missing' })
    if (outcome.kind !== 'blocked') return
    expect(outcome.reviewStop).toBeUndefined()
    expect(lastCheckpoint(f).reviewStop).toBeUndefined()
    expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toHaveLength(1)
    const terminal = await orch.step(f.store.get(f.row.id)!)
    expect(await f.store.saveIfActive(terminal.run)).toBe(true)
    expect(terminal.run).toMatchObject({ inner_verdict: 'REVIEW_NOT_RUN', inner_checkpoint: 'inner-error', phase: 'failed' })
    expect(deriveEscalationBlock(terminal.run)).toBeNull()
    await terminalObserver(terminal.run)
    expect(await board.get(f.row.project_slug, card.id)).toMatchObject({ status: 'failed' })
    const events = await nexus.readRecent(f.row.project_slug, { limit: 100 })
    expect(events).toHaveLength(1)
    expect(events[0]?.kind).toBe('handoff')
    expect(events[0]?.body).toContain('REVIEW_NOT_RUN')
    expect(f.github.prs[0]!.state).toBe('OPEN')
    expect((await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)).stdout).toBe(f.baseSha)
    return
  }
  if (scenario === 'decreasing-replan-spent') {
    // An exhausted re-plan alone is not arithmetic evidence. Keep its refusal,
    // but do not invent a durable arithmetic veto or authorize more work.
    expect(outcome).toMatchObject({ kind: 'blocked', on: expect.stringContaining('design-gap') })
    if (outcome.kind !== 'blocked') return
    expect(outcome.reviewStop).toBeUndefined()
    expect(lastCheckpoint(f).reviewStop).toBeUndefined()
    expect(f.world.dispatches.filter(dispatch => dispatch.role === 'plan')).toHaveLength(2)
    expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toHaveLength(0)
    const terminal = await orch.step(f.store.get(f.row.id)!)
    expect(await f.store.saveIfActive(terminal.run)).toBe(true)
    expect(deriveEscalationBlock(terminal.run)).toBeNull()
    await terminalObserver(terminal.run)
    expect(await board.get(f.row.project_slug, card.id)).toMatchObject({ status: 'failed' })
    expect(f.github.prs[0]!.state).toBe('OPEN')
    expect((await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)).stdout).toBe(f.baseSha)
    return
  }
  if (scenario === 'decreasing') {
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    const terminal = await orch.step(f.store.get(f.row.id)!)
    expect(await f.store.saveIfActive(terminal.run)).toBe(true)
    expect(deriveEscalationBlock(terminal.run)).toBeNull()
    await terminalObserver(terminal.run)
    expect(await board.get(f.row.project_slug, card.id)).toMatchObject({ status: 'done' })
    expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix').map(dispatch => dispatch.step_id))
      .toEqual([`${f.row.id}:task:0:fix:1`, `${f.row.id}:task:0:fix:2`])
    expect(f.github.prs[0]!.state).toBe('MERGED')
    const events = await nexus.readRecent(f.row.project_slug, { limit: 100 })
    expect(events.find(event => event.kind === 'decision')?.actor_kind).toBe('argus')
    expect(events.find(event => event.kind === 'decision')?.body).toContain('APPROVE')
    return
  }
  expect(outcome.kind, why(f, outcome)).toBe('blocked')
  if (outcome.kind !== 'blocked') return
  if (hostOnly) {
    expect(outcome.reviewStop).toMatchObject({ trigger: 'repeat-finding', round: 2 })
    expect(outcome.reviewStop?.reviewedHead).toBeUndefined()
    expect(f.world.dispatches.some(dispatch => dispatch.role === 'review')).toBe(false)
    const terminal = await orch.step(f.store.get(f.row.id)!)
    expect(await f.store.saveIfActive(terminal.run)).toBe(true)
    expect(terminal.run).toMatchObject({ inner_verdict: 'REVIEW_NOT_RUN', inner_checkpoint: 'inner-error', phase: 'failed' })
    await terminalObserver(terminal.run)
    expect(await board.get(f.row.project_slug, card.id)).toMatchObject({ status: 'blocked' })
    const events = await nexus.readRecent(f.row.project_slug, { limit: 100 })
    expect(events).toHaveLength(1)
    expect(events[0]?.kind).toBe('handoff')
    expect(events[0]?.body).toContain('REVIEW_NOT_RUN')
    return
  }
  // Each of the fixture's three reviewers reports the configured count; the
  // host records their total and deduplicates identities independently.
  expect(outcome.reviewStop).toMatchObject({ trigger: repeated ? 'repeat-finding' : 'no-progress', round: 2,
    panelDecision: panelApproved ? 'approve' : spentReplan ? 'blocked' : replan ? 're-plan' : 'fix',
    previous: { blockingCount: 24 }, current: { blockingCount: panelApproved ? 0 : repeated ? 21 : 51 } })
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix').map(dispatch => dispatch.step_id)).toEqual(spentReplan ? [] : [`${f.row.id}:task:0:fix:1`])
  expect(lastCheckpoint(f)).toMatchObject({ stage: 'rejected', round: 2 })
  if (replan) {
    // Real decoded panel declarations reach `re-plan`; arithmetic wins before
    // another planner runs, but its rejected round must still be recoverable.
    expect(lastCheckpoint(f)).toMatchObject({ replansUsed: spentReplan ? 1 : 0, previousReview: outcome.reviewStop?.current })
    expect(f.world.dispatches.filter(dispatch => dispatch.role === 'plan')).toHaveLength(spentReplan ? 2 : 1)
  }
  expect(outcome.reviewStop?.reviewedHead).toBe(String(lastCheckpoint(f).head))
  // Consume the real launcher's stored result through harvest and the board writer.
  const terminal = await orch.step(f.store.get(f.row.id)!)
  expect(await f.store.saveIfActive(terminal.run)).toBe(true)
  expect(terminal.run.phase).toBe('failed')
  expect(terminal.run).toMatchObject({ inner_verdict: 'REQUEST_CHANGES', inner_checkpoint: panelApproved ? 'argus-approved' : 'argus-request-changes', round: 2 })
  expect(JSON.parse(terminal.run.inner_result!).reviewedHead).toBe(lastCheckpoint(f).head)
  expect(JSON.parse(terminal.run.inner_result!).projectBuild.reviewStop.panelDecision)
    .toBe(panelApproved ? 'approve' : spentReplan ? 'blocked' : replan ? 're-plan' : 'fix')
  expect(terminal.run.failure_reason).toContain('BLOCKED')
  const escalation = deriveEscalationBlock(terminal.run)
  expect(escalation).toMatchObject({ kind: 'not-converging', round: 2, triggers: [repeated ? 'repeat-finding' : 'no-progress'] })
  expect(escalation?.evidence).toContain(`24 -> ${panelApproved ? 0 : repeated ? 21 : 51}`)
  await terminalObserver(terminal.run)
  const events = await nexus.readRecent(f.row.project_slug, { limit: 100 })
  expect(events).toHaveLength(2)
  expect(events.find(event => event.kind === 'handoff')?.body).toContain('REQUEST_CHANGES')
  expect(events.find(event => event.kind === 'handoff')?.body).toContain('round 2')
  expect(events.find(event => event.kind === 'decision')?.actor_kind).toBe('argus')
  expect(events.find(event => event.kind === 'decision')?.body).toContain(panelApproved ? 'APPROVE' : 'REQUEST_CHANGES')
  if (panelApproved) expect(events.find(event => event.kind === 'decision')?.body).not.toContain('REQUEST_CHANGES')
  expect(events.some(event => event.body.includes('REVIEW_NOT_RUN'))).toBe(false)
  expect(await board.get(f.row.project_slug, card.id)).toMatchObject({ status: 'blocked', linked_run_id: f.row.id, completed_at: null })
  const prompt = buildTerminalBuildWakePrompt({ run: terminal.run, board_item_id: card.id })
  expect(prompt).toContain('Escalation evidence')
  expect(prompt).toContain(repeated ? 'repeat-finding' : 'no-progress')
  expect(f.github.prs[0]!.state).toBe('OPEN')
  expect((await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)).stdout).toBe(f.baseSha)
}, 300_000)

test('a second unconverged round stops at the row-configured ceiling, not at a verdict', async () => {
  // G071 AND THE CEILING, TOGETHER. Round 1 raises two blockers and round 2 raises
  // one: `reviewProgress` allows the second round because the count strictly fell
  // (`gates/review-progress.ts:20`) and the identities differ, so the run reaches
  // `round >= maxRounds` with work still outstanding (`build-run.ts:576`) instead of
  // being stopped earlier by progress arithmetic. The cap is this ROW's
  // (`build-host.ts:140-144`), pinned here at 2.
  const f = await fixture({ blockersByRound: [0, 2, 1], maxRounds: 2 })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('blocked')
  if (outcome.kind === 'blocked') {
    expect(outcome.on).toBe('Review requires orchestrator arbitration: round ceiling')
    expect(outcome.phase).toBe('review')
    expect(outcome.recipient).toBe('orchestrator')
  }
  // Exactly one fix ran — the round-1 one. Round 2 was rejected and then stopped.
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix').map(d => d.step_id))
    .toEqual([`${f.row.id}:fix:1`])
  // The rejection is recorded BEFORE the ceiling stop, so the orchestrator resumes
  // from a row that knows round 2 was rejected (`build-run.ts:548-555`).
  const last = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-mode-state').at(-1)!
  expect(JSON.parse(last.meta!).checkpoint.stage).toBe('rejected')
  expect(JSON.parse(last.meta!).checkpoint.round).toBe(2)
  // Nothing merged: the PR was published for review but the base never moved.
  expect(f.github.prs[0]!.state).toBe('OPEN')
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout).toBe(f.baseSha)
}, 300_000)

test('a finding repeated after a fix stops before another fix is dispatched', async () => {
  const f = await fixture({ blockersByRound: [0, 2, 1], repeatFirstFinding: true })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('blocked')
  if (outcome.kind === 'blocked') {
    expect(outcome.on).toBe('Review requires orchestrator arbitration: repeated finding')
    expect(outcome.phase).toBe('review')
    expect(outcome.recipient).toBe('orchestrator')
  }
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix').map(d => d.step_id))
    .toEqual([`${f.row.id}:fix:1`])
  expect(lastCheckpoint(f)).toMatchObject({ stage: 'rejected', round: 2 })
  expect(f.github.prs[0]!.state).toBe('OPEN')
}, 300_000)

// ── RESUME ACROSS A DRIVER RESTART ───────────────────────────────────────────

for (const strategy of ['single', 'task_sequence', 'wave'] as const)
test(`historical pending ${strategy} planner recovers its original schema and reservation`, async () => {
  const f = await fixture({ taskSequence: strategy !== 'single', moreTasks: true, seedLedger: false, hostLedger: true })
  const mode = strategy === 'wave' ? { mode: 'wave' as const, pinnedTaskId: 'T1' } : { mode: 'implementation' as const }
  f.db.raw().query("UPDATE code_trident_runs SET execution_strategy = ?, strategy_source = 'legacy', strategy_rationale = ? WHERE id = ?")
    .run(strategy === 'wave' ? 'single' : strategy, 'Execution strategy preserved from the legacy run selection.', f.row.id)
  f.input.run = f.store.get(f.row.id)!
  const prepared = await f.prepare()
  for (const [role, worker] of Object.entries(prepared.workers)) {
    const path = join(f.context.stateRoot, f.row.id, `${role}.brief`)
    const currentBrief = await readFile(worker.request.brief.path, 'utf8')
    const originalBrief = (role === 'plan' ? historicalPlannerBrief(currentBrief) : currentBrief).replace(/\n\nPLANNING WORK\.[^\n]*/, '')
    if (role === 'plan') expect(originalBrief).not.toBe(currentBrief)
    await writeFile(path, originalBrief)
    worker.request = { ...worker.request, brief: { integrity: briefIntegrity(originalBrief), path },
      ...(role === 'plan' ? { tools: 'edit-and-run' as const, network: true } : {}),
      result: { ...worker.request.result, ...(role === 'plan' ? { schema: 'project-plan' } : {}) } }
  }
  historicalPlannerTransport(f, prepared)
  const host = await createProjectBuildHost(prepared)
  const runner = host.workers.plan.runner
  host.workers.plan.runner = { ...runner, async run(...args) {
    const outcome = await runner.run(...args)
    expect(outcome.kind).toBe('completed')
    return { kind: 'unknown', detail: 'fixture: completed historical planner acknowledgement lost' }
  } }
  expect(await buildRun({ ...mode, start: 'fresh', run_id: f.row.id, workers: host.workers,
    repl_provider: 'anthropic', merge_mode: 'pr' }, host.deps, new AbortController().signal))
    .toMatchObject({ kind: 'unknown', phase: 'plan' })
  const event = f.store.stageEvents(f.row.id).filter(row => row.stage === 'build-mode-state').at(-1)!
  const state = JSON.parse(event.meta!)
  const recovery = state.checkpoint.pending.recovery
  recovery.inputs.mode = strategy === 'single' ? 'pr' : strategy === 'wave' ? 'wave' : 'ralph'
  if (strategy === 'task_sequence') recovery.inputs.ralphRound = recovery.inputs.taskIteration ?? 0
  delete recovery.inputs.taskIteration
  delete recovery.executionStrategy
  await f.store.recordStageEvent(f.row.id, 'build-mode-state', JSON.stringify(state))
  const original = await readFile(join(f.context.stateRoot, f.row.id, 'plan.result'), 'utf8')
  expect(JSON.parse(original)).toMatchObject({ schema: 'project-plan', step_id: state.checkpoint.pending.step_id })
  expect(JSON.parse(original).result.payload.strategy).toBeUndefined()
  f.world.dispatches.length = 0
  f.input.run = f.store.get(f.row.id)!
  const outcome = strategy === 'wave'
    ? await (await createProjectBuildHost(await f.prepare())).run({ ...mode, start: 'resume' }, new AbortController().signal)
    : await restartThroughGateway(f)
  expect(outcome.kind, why(f, outcome)).toBe(strategy === 'single' ? 'merged' : strategy === 'wave' ? 'built' : 'continued')
  expect(f.world.dispatches.filter(d => d.role === 'plan')).toEqual([])
  expect(f.world.dispatches.filter(d => d.role === 'build')).toHaveLength(1)
  expect(f.world.builderObservations[0]).toMatchObject({ strategy: strategy === 'wave' ? 'single' : strategy,
    scope: strategy === 'task_sequence' ? 'subset' : strategy === 'wave' ? 'full-suite' : 'host-suite' })
  if (strategy === 'wave') {
    expect(f.world.selectedTasks).toEqual(['- [ ] T1 record the note'])
    expect(f.world.dispatches.some(d => d.role === 'review')).toBe(false)
    expect(f.github.prs).toEqual([])
  }
  expect(await readFile(join(f.context.stateRoot, f.row.id, 'plan.result'), 'utf8')).toBe(original)
}, 30_000)

for (const strategy of ['single', 'task_sequence'] as const) for (const source of ['legacy', 'planner'] as const)
for (const fault of source === 'legacy' && strategy === 'single'
  ? ['none', 'provider', 'model', 'effort', 'budget', 'tools', 'cwd', 'result-path', 'brief-path', 'brief-integrity'] : ['none'])
test(`historical pending ${strategy} builder recovers only with ${source} provenance${fault === 'none' ? '' : ` and rejects changed ${fault}`}`, async () => {
  const f = await fixture({ taskSequence: strategy === 'task_sequence', moreTasks: true, seedLedger: false, hostLedger: true })
  const prepared = await f.prepare()
  for (const [role, worker] of Object.entries(prepared.workers)) {
    const path = join(f.context.stateRoot, f.row.id, `${role}.brief`)
    const currentBrief = await readFile(worker.request.brief.path, 'utf8')
    const originalBrief = (role === 'plan' ? historicalPlannerBrief(currentBrief) : currentBrief).replace(/\n\nPLANNING WORK\.[^\n]*/, '')
    if (role === 'plan') expect(originalBrief).not.toBe(currentBrief)
    await writeFile(path, originalBrief)
    worker.request = { ...worker.request, brief: { integrity: briefIntegrity(originalBrief), path },
      ...(role === 'plan' ? { tools: 'edit-and-run' as const, network: true } : {}) }
  }
  historicalPlannerTransport(f, prepared)
  // The native pending reservation is created using the original path and
  // integrity before dispatch. Recovery cannot manufacture a replacement.
  const host = await createProjectBuildHost(prepared)
  const runner = host.workers.build.runner
  host.workers.build.runner = { ...runner, async run(...args) {
    const outcome = await runner.run(...args)
    expect(outcome.kind).toBe('completed')
    return { kind: 'unknown', detail: 'fixture: completed historical builder acknowledgement lost' }
  } }
  expect(await buildRun({ mode: 'implementation', start: 'fresh', run_id: f.row.id, workers: host.workers,
    repl_provider: 'anthropic', merge_mode: 'pr' }, host.deps, new AbortController().signal))
    .toMatchObject({ kind: 'unknown', phase: 'build' })
  const event = f.store.stageEvents(f.row.id).filter(row => row.stage === 'build-mode-state').at(-1)!
  const state = JSON.parse(event.meta!)
  const recovery = state.checkpoint.pending.recovery
  const originalStep = state.checkpoint.pending.step_id
  // Reconstruct the previous writer's durable shape, leaving the genuine native
  // build reservation and result artifact byte-for-byte intact.
  recovery.inputs.mode = strategy === 'single' ? 'pr' : 'ralph'
  if (strategy === 'task_sequence') recovery.inputs.ralphRound = recovery.inputs.taskIteration ?? 0
  delete recovery.inputs.taskIteration
  delete recovery.executionStrategy
  delete recovery.inputs.executionStrategy
  recovery.inputs.workers.plan.request.result.schema = 'project-plan'
  for (const plan of [recovery.plan, recovery.previous]) {
    delete plan.strategy
    delete plan.rationale
  }
  if (strategy === 'single') {
    // The historical single driver kept the accepted payload only in previous
    // and ignored its remainder when assigning the complete change.
    recovery.plan = null
    recovery.previous.remainingTasks = 1
  }
  const originalWorker = recovery.inputs.workers.build
  if (fault === 'provider') originalWorker.provider = 'openai-codex'
  if (fault === 'model') originalWorker.request.model_id = 'different-model'
  if (fault === 'effort') originalWorker.request.effort = 'xhigh'
  if (fault === 'budget') originalWorker.request.budget.wall_ms += 1
  if (fault === 'tools') originalWorker.request.tools = 'read-only'
  if (fault === 'cwd') originalWorker.request.cwd = f.repo
  if (fault === 'result-path') originalWorker.request.result.path += '.unreserved'
  if (fault === 'brief-path') originalWorker.request.brief.path += '.unreserved'
  if (fault === 'brief-integrity') originalWorker.request.brief.integrity = 'sha256:changed'
  // Keep the two checkpoint copies coherent. Only comparison with the actual
  // host-owned routing and immutable files can refuse this forged authority.
  if (fault !== 'none') recovery.request = { ...originalWorker.request,
    run_id: f.row.id, step_id: originalStep, role: 'build', needs_approval_decision: false }
  await f.store.recordStageEvent(f.row.id, 'build-mode-state', JSON.stringify(state))
  if (source === 'legacy') {
    f.db.raw().query("UPDATE code_trident_runs SET strategy_source = 'legacy', strategy_plan = NULL WHERE id = ?").run(f.row.id)
  }
  if (source === 'legacy' && fault === 'none') {
    const resumed = await createProjectBuildHost(await f.prepare())
    const normalized = (await resumed.deps.modes!.loadResume())!.pending!.recovery!
    expect(await resumed.deps.validateLegacyPendingRequest!(normalized.inputs.workers)).toEqual({ kind: 'allow' })
    expect(normalized.inputs as Record<string, unknown>).toEqual({ mode: 'implementation', run_id: f.row.id, repl_provider: 'anthropic', merge_mode: 'pr',
      taskIteration: 0, maxRounds: f.row.max_rounds, workers: normalized.inputs.workers })
    expect(normalized.request).toEqual({ ...normalized.inputs.workers.build!.request,
      run_id: f.row.id, step_id: originalStep, role: 'build', needs_approval_decision: false })
  }
  const spend = f.store.get(f.row.id)!.task_iteration
  const artifact = await readFile(join(f.context.stateRoot, f.row.id, 'build.result'), 'utf8')
  f.world.dispatches.length = 0
  const outcome = await restartThroughGateway(f)
  expect(outcome.kind, why(f, outcome)).toBe(source === 'planner' || fault !== 'none' ? 'unknown' : strategy === 'single' ? 'merged' : 'continued')
  // Changed pending identities fail the armed-reservation check before the
  // older schema-migration validator can authorize the historical binding.
  if (fault !== 'none') expect(outcome).toMatchObject({ kind: 'unknown',
    detail: 'Original worker brief is not the reserved legacy artifact' })
  expect(f.world.dispatches.some(d => d.role === 'plan' || d.role === 'build')).toBe(false)
  expect(f.store.get(f.row.id)!.execution_strategy).toBe(strategy)
  // A recovered completed builder consumes its task at the durable handoff,
  // before outer harvest. Refused recovery and single builds spend no task.
  expect(f.store.get(f.row.id)!.task_iteration).toBe(spend + (outcome.kind === 'continued' ? 1 : 0))
  if (source === 'legacy' && strategy === 'task_sequence') {
    const handoff = f.store.stageEvents(f.row.id).filter(row => row.stage === 'build-mode-state').at(-1)!
    expect(JSON.parse(handoff.meta!)).toMatchObject({ iteration: spend + 1, checkpoint: { stage: 'task-built' } })
  }
  expect(await readFile(join(f.context.stateRoot, f.row.id, 'build.result'), 'utf8')).toBe(artifact)
  expect(JSON.parse(artifact).step_id).toBe(originalStep)
  if (source === 'planner' || fault !== 'none') {
    expect(lastCheckpoint(f).pending).toEqual(state.checkpoint.pending)
    expect(f.github.prs).toEqual([])
  }
}, 30_000)

for (const progress of ['valid', 'missing', 'null', 'invalid'] as const)
test(`pending native fix recovery preserves repeated-finding enforcement with ${progress} progress`, async () => {
  const f = await fixture({ blockersByRound: [0, 2, 1], repeatFirstFinding: true })
  const host = await createProjectBuildHost(await f.prepare())
  const runner = host.workers.fix.runner
  host.workers.fix.runner = { ...runner, async run(...args) {
    const result = await runner.run(...args)
    expect(result.kind).toBe('completed')
    return { kind: 'unknown', detail: 'fixture: completed fix acknowledgement lost' }
  } }
  expect(await buildRun({ mode: 'implementation', start: 'fresh', run_id: f.row.id, workers: host.workers,
    repl_provider: 'anthropic', merge_mode: 'pr' }, host.deps, new AbortController().signal))
    .toMatchObject({ kind: 'unknown', phase: 'fix' })
  const event = f.store.stageEvents(f.row.id).filter(row => row.stage === 'build-mode-state').at(-1)!
  const state = JSON.parse(event.meta!)
  expect(state.checkpoint.pending).toMatchObject({ phase: 'fix', step_id: `${f.row.id}:fix:1`,
    recovery: { previousReview: { blockingCount: 6 } } })
  expect(state.checkpoint.pending.recovery.previousReview.findings.length).toBe(2)
  if (progress === 'missing') delete state.checkpoint.pending.recovery.previousReview
  if (progress === 'null') state.checkpoint.pending.recovery.previousReview = null
  if (progress === 'invalid') state.checkpoint.pending.recovery.previousReview = { findings: [' '], blockingCount: 6 }
  if (progress !== 'valid') await f.store.recordStageEvent(f.row.id, 'build-mode-state', JSON.stringify(state))
  const before = f.world.dispatches.length
  const outcome = await restartThroughGateway(f)
  if (progress === 'valid') {
    expect(outcome).toMatchObject({ kind: 'blocked', phase: 'review', on: 'Review requires orchestrator arbitration: repeated finding' })
    expect(dispatchRoles({ ...f.world, dispatches: f.world.dispatches.slice(before) })).toEqual(['review', 'review', 'synthesis'])
  } else {
    expect(outcome.kind).toBe('unknown')
    expect(f.world.dispatches).toHaveLength(before)
  }
  expect(f.world.dispatches.filter(call => call.role === 'fix')).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
}, 30_000)

for (const scenario of ['missing', 'missing-repeated', 'missing-exhausted', 'outside-diff', 'outside-diff-repeated', 'outside-diff-exhausted', 'bare', 'valid', 'repeated', 'exhausted', 'forged-fix', 'wrong-head-fix', 'wrong-run', 'wrong-step'] as const)
test(`unchanged-tip retry consumes prior ${scenario} mutation nomination despite new worker brief`, async () => {
  const missing = scenario.startsWith('missing')
  const outsideDiff = scenario.startsWith('outside-diff')
  const sequenced = missing || outsideDiff
  const repeated = scenario === 'repeated' || scenario.endsWith('-repeated')
  const exhausted = scenario === 'exhausted' || scenario.endsWith('-exhausted')
  const argv = missing ? 'missing' : scenario === 'valid' || outsideDiff ? 'valid' : 'bare'
  const needsRepair = outsideDiff || argv !== 'valid'
  const task = 'Implement a bounded numeric limit and verify clamping and below-limit preservation with separate behavioural regression tests'
  const f = await fixture({ dispatchTask: task, taskSequence: sequenced, maxRounds: exhausted ? 1 : 5 })
  if (sequenced) {
    f.world.mutationFile = 'tests/fixtures/trident-sequence-trace/cli.ts'
    await f.store.update(f.row.id, { task_iteration: 2 })
    f.input.run = f.store.get(f.row.id)!
  }
  if (outsideDiff) f.world.mutationClaimFile = 'scripts/ci/suite.sh'
  f.world.mutationArgv = argv
  f.github.refuse.add('create')
  const priorHost = await createProjectBuildHost(await f.prepare())
  // Reconstruct the old host's terminal refusal without altering the saved
  // worker result or the unchanged checkpoint that a real retry must carry.
  const priorGate = priorHost.deps.publishGate
  priorHost.deps.publishGate = async (...args) => {
    const result = await priorGate(...args)
    return result.kind === 'repair-nomination' ? { kind: 'blocked', on: result.finding } : result
  }
  const first = await priorHost.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(first.kind, why(f, first)).toBe(needsRepair ? 'blocked' : 'unknown')
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint).toMatchObject({ stage: 'built', round: 1 })
  expect(checkpoint.pending).toBeUndefined()
  const prior = f.store.get(f.row.id)!
  // Seed the historical publication boundary already observed on the failed
  // prior: its exact checkpoint is the open remote PR's head. No live PR exists.
  const pushed = await spawnCapture(['git', '-C', f.repo, 'push', 'origin', `${checkpoint.head}:refs/heads/${prior.branch}`], f.repo)
  expect(pushed.ok).toBe(true)
  f.github.prs.push({ number: 1, state: 'OPEN', headRefName: prior.branch!, baseRefName: 'main' })
  await f.store.update(prior.id, { phase: 'failed', worktree: null, pr: 1, published_pr: 1 })
  const originalArtifact = await readFile(join(f.context.stateRoot, prior.id, 'build.result'), 'utf8')
  if (missing) expect(JSON.parse(originalArtifact).result.payload.mutationClaim).toBeNull()
  else expect(JSON.parse(originalArtifact).result.payload.mutationClaim.guard)
    .toEqual(argv === 'bare' ? ['tests/limit.test.ts'] : ['bun', 'test', 'tests/limit.test.ts'])
  if (scenario === 'forged-fix' || scenario === 'wrong-head-fix') {
    const forged = JSON.parse(originalArtifact)
    forged.step_id = `${prior.id}:fix:1`
    if (scenario === 'wrong-head-fix') forged.result.head = f.baseSha
    forged.result.payload.mutationClaim.guard = ['bun', 'test', 'tests/limit.test.ts']
    forged.result.payload.mutationClaim.control = ['bun', 'test', 'tests/control.test.ts']
    await writeFile(join(f.context.stateRoot, prior.id, 'fix.result'), JSON.stringify(forged))
  }
  const invalidIdentity = scenario === 'wrong-run' || scenario === 'wrong-step'
  if (invalidIdentity) {
    const envelope = JSON.parse(originalArtifact)
    if (scenario === 'wrong-run') envelope.run_id = 'unrelated-run'
    else envelope.step_id = `${prior.id}:build:42`
    await writeFile(join(f.context.stateRoot, prior.id, 'build.result'), JSON.stringify(envelope))
  }
  const retainedArtifact = await readFile(join(f.context.stateRoot, prior.id, 'build.result'), 'utf8')
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'retry-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    max_rounds: exhausted ? 1 : 5,
    board: { get: () => ({ id: 'retry-card', title: task, design_doc_ref: null, linked_run_id: prior.id }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr',
  })
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  expect(dispatched.run.inner_checkpoint_head).toBe(String(checkpoint.head))
  expect(dispatched.run.published_pr).toBe(1)
  expect(dispatched.run.task_iteration).toBe(prior.task_iteration)
  expect(dispatched.run.max_task_iterations).toBe(prior.max_task_iterations)
  f.world.dispatches.length = 0
  f.github.refuse.delete('create')
  // Any genuinely requested new worker could return the corrected executable
  // nomination; the reproduction proves whether the loop ever asks one.
  f.world.mutationArgv = repeated ? argv : 'valid'
  if (!repeated) delete f.world.mutationClaimFile
  let settled!: () => void
  const completion = new Promise<void>(resolve => { settled = resolve })
  const record = f.store.recordStageEvent.bind(f.store)
  const recording = spyOn(f.store, 'recordStageEvent').mockImplementation(async (...args) => {
    await record(...args)
    if (args[1] === 'build-driver-settled') settled()
  })
  cleanups.push(() => recording.mockRestore())
  const launcher = createProjectLauncher({ store: f.store, onError: () => {}, prepare: async input => {
    f.input.run = input.run
    const options = await f.prepare()
    expect(await readFile(options.workers.fix.request.brief.path, 'utf8')).toContain('executable argv arrays')
    return options
  } })
  const orch = buildTridentOrchestrator({ fire_workflow: launcher, db_path: f.input.db_path,
    with_salvage_reservation: (run, body) => f.store.withSalvageReservation(run, body),
    base_branch: 'main', run_host: Object.assign(f.context.runHost, { writesDiffOutput: true as const }),
    read_run: id => f.store.get(id), sleep: async () => {} })
  const advanced = await orch.step(dispatched.run)
  expect(await f.store.saveIfActive(advanced.run)).toBe(true)
  await completion
  const terminal = await orch.step(f.store.get(dispatched.run.id)!)
  expect(await f.store.saveIfActive(terminal.run)).toBe(true)
  const result = JSON.parse(f.store.get(dispatched.run.id)!.inner_result!).projectBuild
  const blocked = repeated || exhausted || invalidIdentity
  expect(result.kind, JSON.stringify(result)).toBe(blocked ? 'blocked' : 'merged')
  if (blocked) expect(result.on).toContain(invalidIdentity ? 'mutation' : repeated ? 'repeated finding' : 'round ceiling')
  expect(f.world.dispatches.some(dispatch => ['plan', 'build'].includes(dispatch.role))).toBe(false)
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix').map(dispatch => dispatch.step_id))
    .toEqual(needsRepair && !exhausted && !invalidIdentity ? [`${dispatched.run.id}${sequenced ? ':task:2' : ''}:fix:1`] : [])
  expect(f.github.prs[0]!.state).toBe(blocked ? 'OPEN' : 'MERGED')
  const checkpoints = f.store.stageEvents(dispatched.run.id).filter(event => event.stage === 'build-mode-state')
    .map(event => JSON.parse(event.meta!).checkpoint)
  if (needsRepair && !invalidIdentity) expect(checkpoints).toContainEqual(expect.objectContaining({ stage: 'rejected', head: checkpoint.head, round: 1 }))
  if (repeated) expect(checkpoints.at(-1)).toMatchObject({ stage: 'rejected', round: 2 })
  if (sequenced && blocked) {
    expect(f.store.get(dispatched.run.id)!.inner_verdict).toBe('REVIEW_NOT_RUN')
    expect(f.world.dispatches.some(dispatch => dispatch.role === 'review')).toBe(false)
  }
  expect(await readFile(join(f.context.stateRoot, prior.id, 'build.result'), 'utf8')).toBe(retainedArtifact)
}, 300_000)

for (const nomination of ['bare', 'missing', 'outside-diff'] as const)
for (const mergeMode of ['local', 'pr'] as const)
test(`${mergeMode} ${nomination} nomination gets one bounded fix and a fresh review before merge`, async () => {
  const f = await fixture({ mergeMode, maxRounds: 3 })
  f.world.mutationArgv = nomination === 'outside-diff' ? 'valid' : nomination
  if (nomination === 'outside-diff') {
    f.world.mutationFile = 'tests/support/limit.ts'
    f.world.mutationClaimFile = 'scripts/ci/suite.sh'
  }
  const host = await createProjectBuildHost(await f.prepare())
  const prepare = host.deps.prepareWork
  host.deps.prepareWork = async (request, context) => {
    if (request.role === 'fix') {
      expect(context.findings.join('\n')).toContain(nomination === 'missing' ? 'nominated no mutation'
        : nomination === 'outside-diff' ? 'is not in this branch' : 'not a test runner on the prover allowlist')
      f.world.mutationArgv = 'valid'
      delete f.world.mutationClaimFile
    }
    await prepare(request, context)
  }
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.world.dispatches.filter(dispatch => dispatch.step_id.startsWith(`${f.row.id}:`)
    && ['review', 'fix'].includes(dispatch.role)).map(dispatchStep))
    .toEqual([...(mergeMode === 'local' ? [`${f.row.id}:review:1`] : []), `${f.row.id}:fix:1`, `${f.row.id}:review:2`])
  if (mergeMode === 'local') expect(f.github.prs).toEqual([])
  else expect(f.github.prs[0]!.state).toBe('MERGED')
}, 300_000)

for (const mergeMode of ['pr', 'local'] as const)
for (const scenario of ['unmoved', 'branch', 'branch-and-base', 'before-dispatch', ...(mergeMode === 'pr' ? ['pre-fire'] as const : [])] as const)
test(`an orchestrated ${mergeMode} retry survives launch falsification: ${scenario}`, async () => {
  const task = 'Record a note in NOTES.md and verify the resulting change with the complete regression suite'
  const f = await fixture({ dispatchTask: task, mergeMode })
  f.github.refuse.add('create')
  const priorHost = await createProjectBuildHost(await f.prepare())
  if (mergeMode === 'local') priorHost.deps.reviewReadiness = async () => ({ kind: 'unknown', detail: 'Simulated stop before review' })
  const first = await priorHost.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(first.kind, why(f, first)).toBe('unknown')
  const checkpoint = lastCheckpoint(f)
  await f.store.update(f.row.id, { phase: 'failed', worktree: null })
  const redispatch = (priorId: string) => dispatchBoardBoundBuild({ task, board_item_id: 'retry-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board: { get: () => ({ id: 'retry-card', title: task, design_doc_ref: null, linked_run_id: priorId }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => mergeMode,
  })
  const advanceBranch = async () => {
  const committed = await spawnCapture(['git', '-C', f.repo, 'commit-tree', `${checkpoint.head}^{tree}`,
    '-p', String(checkpoint.head), '-m', 'test: advance before launch'], f.repo)
  expect(committed.ok).toBe(true)
  const branch = `refs/heads/${f.store.get(f.row.id)!.branch}`
  expect((await spawnCapture(['git', '-C', f.repo, ...(mergeMode === 'pr'
    ? ['push', 'origin', `${committed.stdout.trim()}:${branch}`] : ['update-ref', branch, committed.stdout.trim()])], f.repo)).ok).toBe(true)
  }
  if (scenario === 'before-dispatch') await advanceBranch()
  const dispatched = await redispatch(f.row.id)
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  expect(dispatched.run.inner_checkpoint_head).toBe(scenario === 'before-dispatch' ? null : String(checkpoint.head))
  if (scenario !== 'unmoved' && scenario !== 'before-dispatch') await advanceBranch()
  if (scenario === 'branch-and-base' || scenario === 'pre-fire') {
    const base = await spawnCapture(['git', '-C', f.repo, 'commit-tree', `${f.baseSha}^{tree}`,
      '-p', f.baseSha, '-m', 'test: advance base before launch'], f.repo)
    expect(base.ok).toBe(true)
    expect((await spawnCapture(['git', '-C', f.repo, ...(mergeMode === 'pr'
      ? ['push', 'origin', `${base.stdout.trim()}:refs/heads/main`] : ['update-ref', 'refs/heads/main', base.stdout.trim()])], f.repo)).ok).toBe(true)
  }
  f.world.dispatches.length = 0
  f.github.refuse.delete('create')
  let fired = 0
  let settled!: () => void
  const completion = new Promise<void>(resolve => { settled = resolve })
  const record = f.store.recordStageEvent.bind(f.store)
  const recording = spyOn(f.store, 'recordStageEvent').mockImplementation(async (...args) => {
    await record(...args)
    if (args[1] === 'build-driver-settled') settled()
  })
  cleanups.push(() => recording.mockRestore())
  const launcher = createProjectLauncher({ store: f.store, onError: () => {}, prepare: async input => {
    fired++
    f.input.run = input.run
    const options = await f.prepare()
    if (scenario !== 'unmoved') throw Error('Simulated failure after preparation')
    return options
  } })
  const runHost = Object.assign(async (...args: Parameters<typeof f.context.runHost>) =>
    scenario === 'pre-fire' && args[0].includes('fetch') && args[0].some(arg => arg.includes('refs/heads/main:'))
      ? { ok: false, stdout: '', stderr: 'Simulated base fetch failure', exit_code: 1, timed_out: false }
      : f.context.runHost(...args), { writesDiffOutput: true as const })
  const orch = buildTridentOrchestrator({ fire_workflow: launcher, db_path: f.input.db_path,
    with_salvage_reservation: (run, body) => f.store.withSalvageReservation(run, body),
    base_branch: 'main', run_host: runHost, read_run: id => f.store.get(id), sleep: async () => {} })
  const advanced = await orch.step(dispatched.run)
  expect(await f.store.saveIfActive(advanced.run)).toBe(true)
  if (scenario === 'unmoved') {
    await completion
    const terminal = await orch.step(f.store.get(dispatched.run.id)!)
    expect(await f.store.saveIfActive(terminal.run)).toBe(true)
    expect(terminal.run.phase, JSON.stringify(terminal)).toBe('done')
    expect(f.world.dispatches.some(d => d.role === 'plan' || d.role === 'build' || d.role === 'fix')).toBe(false)
    expect(dispatchStep(standaloneReview(f.world))).toBe(`${dispatched.run.id}:review:1`)
    expect(standaloneReview(f.world).measuredHead).toBe(String(checkpoint.head))
    return
  }
  const failed = f.store.get(dispatched.run.id)!
  expect(fired).toBe(scenario === 'pre-fire' || mergeMode === 'local' ? 0 : 1)
  expect(failed.phase, JSON.stringify(advanced)).toBe('failed')
  expect(advanced.run.inner_checkpoint_head).toBeNull()
  expect(f.world.dispatches).toHaveLength(0)
  const invalidations = f.store.stageEvents(failed.id).filter(event => event.stage === 'build-retry-source-invalidated')
  expect(invalidations).toHaveLength(scenario === 'before-dispatch' ? 0 : 1)
  await f.store.invalidateRetrySource(advanced.run)
  expect(f.store.stageEvents(failed.id).filter(event => event.stage === 'build-retry-source-invalidated')).toHaveLength(invalidations.length)
  const next = await redispatch(failed.id)
  expect(next.ok, JSON.stringify({ failed: failed.failure_reason, next })).toBe(true)
  if (!next.ok) return
  expect(next.run.inner_checkpoint).toBeNull()
  expect(next.run.task_iteration).toBe(dispatched.run.task_iteration)
  expect(next.run.max_task_iterations).toBe(dispatched.run.max_task_iterations)
}, 300_000)

for (const { mergeMode, fixed, moved, preparationFailure, legacyTerminal = false } of [
  { mergeMode: 'pr', fixed: false, moved: false, preparationFailure: false },
  { mergeMode: 'local', fixed: false, moved: false, preparationFailure: false },
  { mergeMode: 'pr', fixed: true, moved: false, preparationFailure: false },
  { mergeMode: 'pr', fixed: false, moved: true, preparationFailure: false },
  { mergeMode: 'pr', fixed: true, moved: false, preparationFailure: true },
  { mergeMode: 'local', fixed: false, moved: false, preparationFailure: true },
  { mergeMode: 'pr', fixed: false, moved: false, preparationFailure: false, legacyTerminal: true },
  { mergeMode: 'local', fixed: false, moved: false, preparationFailure: false, legacyTerminal: true },
] as const)
test(`a cross-run ${mergeMode} retry ${moved ? 'refuses remote movement after dispatch' : `reviews the prior ${fixed ? 'fix' : 'build'} and reaches merged without rebuilding`}${preparationFailure ? ' after a preparation failure' : ''}${legacyTerminal ? ' from a migrated terminal task checkpoint' : ''}`, async () => {
  const task = 'Record a note in NOTES.md and verify the resulting change with the complete regression suite'
  const f = await fixture({ dispatchTask: task, mergeMode, taskSequence: fixed || legacyTerminal,
    ...(fixed ? { blockersByRound: [0, 1, 0] } : {}) })
  const firstHost = await createProjectBuildHost(await f.prepare())
  if (fixed) {
    const readiness = firstHost.deps.reviewReadiness!
    let calls = 0
    firstHost.deps.reviewReadiness = async (...args) => ++calls === 2
      ? { kind: 'unknown', detail: 'Simulated process death after publishing the fix' } : readiness(...args)
  } else if (mergeMode === 'pr') f.github.refuse.add('create')
  else firstHost.deps.reviewReadiness = async () => ({ kind: 'unknown', detail: 'Simulated process death before review' })
  const first = await firstHost.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(first.kind, why(f, first)).toBe('unknown')
  expect(f.world.dispatches.filter(dispatch => ['plan', 'build', 'fix'].includes(dispatch.role)).map(dispatch => dispatch.role))
    .toEqual(fixed ? ['plan', 'build', 'fix'] : ['plan', 'build'])
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint).toMatchObject({ stage: fixed ? 'fixed' : 'built', round: fixed ? 2 : 1 })
  if (legacyTerminal) {
    expect(checkpoint.remainingTasks).toBe(0)
    // A migrated pre-selection run has its authenticated terminal checkpoint,
    // but no strategy_plan: that column did not exist when the builder finished.
    f.db.raw().query("UPDATE code_trident_runs SET strategy_source = 'legacy', strategy_plan = NULL WHERE id = ?")
      .run(f.row.id)
  }
  const prior = f.store.get(f.row.id)!
  expect(prior.worktree).not.toBeNull()
  // Exercise the actual host cleanup: a pushed PR branch is disposable locally;
  // local mode retains its only copy. The retry must recover both shapes.
  const branchAfterCleanup = await spawnCapture(['git', '-C', f.repo, 'show-ref', '--verify', '--quiet', `refs/heads/${prior.branch}`], f.repo)
  expect(branchAfterCleanup.ok).toBe(mergeMode === 'local')
  await f.store.update(prior.id, { phase: 'failed', worktree: null })

  const redispatch = (priorId: string) => dispatchBoardBoundBuild({ task, board_item_id: 'retry-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board: { get: () => ({ id: 'retry-card', title: task, design_doc_ref: null, linked_run_id: priorId }),
      attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => mergeMode,
  })
  let dispatched = await redispatch(prior.id)
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  expect(dispatched.run.id).not.toBe(prior.id)
  expect(checkpoint.head).toBe(dispatched.run.inner_checkpoint_head)
  f.input.run = dispatched.run
  f.github.refuse.delete('create')
  f.world.dispatches.length = 0
  if (preparationFailure) {
    const runHost = f.context.runHost
    f.context.runHost = async (...args) => args[0].includes('worktree') && args[0].includes('add')
      ? { ok: false, stdout: '', stderr: 'Simulated worktree preparation failure', exit_code: 1, timed_out: false }
      : runHost(...args)
    try { await expect(f.prepare()).rejects.toThrow('Build worktree creation was not confirmed') }
    finally { f.context.runHost = runHost }
    const failed = f.store.get(dispatched.run.id)!
    expect(f.store.stageEvents(failed.id).filter(event => event.stage === 'build-mode-state')).toHaveLength(0)
    expect(f.store.stageEvents(failed.id).some(event => event.stage === 'build-retry-source')).toBe(true)
    expect(f.world.dispatches).toHaveLength(0)
    await f.store.update(failed.id, { phase: 'failed', worktree: null })
    dispatched = await redispatch(failed.id)
    expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
    if (!dispatched.ok) return
    expect(dispatched.run.task_iteration).toBe(failed.task_iteration)
    expect(dispatched.run.max_task_iterations).toBe(failed.max_task_iterations)
    f.input.run = dispatched.run
  }
  if (moved) {
    const committed = await spawnCapture(['git', '-C', f.repo, 'commit-tree', `${checkpoint.head}^{tree}`,
      '-p', String(checkpoint.head), '-m', 'test: remote advances after dispatch'], f.repo)
    expect(committed.ok).toBe(true)
    const pushed = await spawnCapture(['git', '-C', f.repo, 'push', 'origin', `${committed.stdout.trim()}:refs/heads/${prior.branch}`], f.repo)
    expect(pushed.ok).toBe(true)
    await expect(f.prepare()).rejects.toThrow('Retry branch moved after dispatch')
    expect(f.world.dispatches).toHaveLength(0)
    const local = await spawnCapture(['git', '-C', f.repo, 'show-ref', '--verify', '--quiet', `refs/heads/${prior.branch}`], f.repo)
    expect(local.exit_code).toBe(1)
    return
  }
  const host = await createProjectBuildHost(await f.prepare())
  const outcome = await host.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'plan' || dispatch.role === 'build' || dispatch.role === 'fix')).toBe(false)
  expect(dispatchStep(standaloneReview(f.world))).toBe(`${dispatched.run.id}:${fixed || legacyTerminal ? 'task:0:' : ''}review:${fixed ? 2 : 1}`)
  expect(standaloneReview(f.world).measuredHead).toBe(String(checkpoint.head))
  expect(f.world.dispatches.some(dispatch => dispatch.step_id.startsWith(`${prior.id}:`))).toBe(false)
  const saved = f.store.stageEvents(dispatched.run.id).filter(event => event.stage === 'build-mode-state')
  expect(JSON.parse(saved[0]!.meta!).checkpoint).toEqual(checkpoint)
  expect(JSON.parse(saved[0]!.meta!).runId).toBe(dispatched.run.id)
  const merged = await spawnCapture(['git', '-C', mergeMode === 'pr' ? f.origin : f.repo, 'show', 'refs/heads/main:NOTES.md'], f.repo)
  expect(merged.stdout).toBe(fixed ? `seed\n${prior.id}:task:0:build:0\n${prior.id}:task:0:fix:1` : `seed\n${prior.id}:${legacyTerminal ? 'task:0:' : ''}build:0`)
  if (mergeMode === 'local') expect(f.commands.some(argv => argv[0] === 'gh')).toBe(false)
}, 300_000)

for (const change of ['none', 'remote', 'fetch-moved', 'closed', 'unowned', 'unreadable', 'checkout'] as const)
test(`same-run pending review reconstructs its cleaned checkout: ${change}`, async () => {
  const f = await fixture()
  const first = await createProjectBuildHost(await f.prepare())
  const review = first.workers.review.runner
  first.workers.review.runner = { ...review, run: async (...args) => {
    await review.run(...args)
    return { kind: 'unknown', detail: 'Deferred review observation' }
  } }
  const deferred = await first.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(deferred.kind, why(f, deferred)).toBe('unknown')
  expect(deferred.cleanup.kind).toBe('cleaned')
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint.pending).toMatchObject({ phase: 'review' })
  const saved = f.store.get(f.row.id)!
  expect(saved.published_pr).toBe(1)
  expect((await spawnCapture(['git', '-C', f.repo, 'show-ref', '--verify', '--quiet', `refs/heads/${saved.branch}`], f.repo)).exit_code).toBe(1)
  expect(await lstat(saved.worktree!).then(() => true, () => false)).toBe(false)
  f.input.run = saved
  f.world.dispatches.length = 0
  if (change === 'remote') {
    const moved = await gitOut(f.world.run, f.repo, ['commit-tree', `${checkpoint.head}^{tree}`, '-p', String(checkpoint.head), '-m', 'advance remote'])
    await gitOut(f.world.run, f.repo, ['push', 'origin', `${moved}:refs/heads/${saved.branch}`])
  }
  if (change === 'closed') f.github.prs[0]!.state = 'CLOSED'
  if (change === 'unowned') await f.store.update(saved.id, { published_pr: null })
  if (change === 'unreadable') f.github.refuse.add('view')
  if (change === 'fetch-moved') {
    const runHost = f.context.runHost
    f.context.runHost = async (...args) => {
      if (args[0].includes('fetch')) {
        const moved = await gitOut(f.world.run, f.repo, ['commit-tree', `${checkpoint.head}^{tree}`, '-p', String(checkpoint.head), '-m', 'advance after PR observation'])
        await gitOut(f.world.run, f.repo, ['push', 'origin', `${moved}:refs/heads/${saved.branch}`])
      }
      return runHost(...args)
    }
  }
  if (!['none', 'checkout'].includes(change)) {
    await expect(f.prepare()).rejects.toThrow(change === 'fetch-moved' ? 'Retry branch moved after dispatch' : 'Pending review')
    expect(f.world.dispatches).toHaveLength(0)
    expect((await spawnCapture(['git', '-C', f.repo, 'show-ref', '--verify', '--quiet', `refs/heads/${saved.branch}`], f.repo)).exit_code).toBe(1)
    return
  }
  const prepared = await f.prepare()
  expect(await gitOut(f.world.run, saved.worktree!, ['rev-parse', 'HEAD'])).toBe(String(checkpoint.head))
  if (change === 'checkout') await gitOut(f.world.run, saved.worktree!, ['reset', '--hard', f.baseSha])
  const resumed = await createProjectBuildHost(prepared)
  // Recover the actual completed original worker; no replacement paid turn.
  let recovered = 0
  const reviewRecovery = resumed.workers.review.runner
  resumed.workers.review.runner = { ...reviewRecovery, recover: async (...args) => {
    recovered++; return reviewRecovery.recover!(...args)
  } }
  const outcome = await resumed.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  if (change === 'checkout') expect(outcome).toMatchObject({ kind: 'unknown', detail: 'Pending worker input revision changed before recovery' })
  else expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(recovered).toBe(change === 'checkout' ? 0 : 1)
  expect(f.world.dispatches).toHaveLength(0)
  if (change === 'checkout') expect(lastCheckpoint(f)).toEqual(checkpoint)
  else expect(lastCheckpoint(f)).toMatchObject({ round: checkpoint.round, head: checkpoint.head })
  expect(f.github.prs[0]!.state).toBe(change === 'checkout' ? 'OPEN' : 'MERGED')
  expect(outcome.cleanup.kind).toBe(change === 'checkout' ? 'preserved' : 'cleaned')
  if (change === 'none') expect(await lstat(saved.worktree!).then(() => true, () => false)).toBe(false)
}, 300_000)

test('a driver restarted between the build and review re-adopts the build instead of redoing it', async () => {
  // GATEWAY RESTARTS HAPPEN MID-RUN, and a build is the most expensive thing to
  // redo. What the next process has is the run row, the mode-state checkpoint and
  // the previous process's worker result files — nothing else.
  const f = await fixture()

  // ── PROCESS 1: plan, build, then the publication the restart interrupts.
  f.github.refuse.add('create')
  const first = await driveUntilTheProcessDies(f, 'fresh')
  expect(first.kind, why(f, first)).toBe('unknown')
  if (first.kind === 'unknown') expect(first.phase).toBe('publish')
  expect(f.world.dispatches.map(dispatch => dispatch.role)).toEqual(['plan', 'build'])

  // The exact state the restart will find. `pending` MUST be absent: a checkpoint
  // that still names a running turn is settled by its host, never re-dispatched
  // (`build-run.ts:239-243`), and that is the other resume case below.
  const built = await spawnCapture(['git', '-C', f.repo, 'rev-parse', 'refs/heads/trident/card'], f.repo)
  expect(lastCheckpoint(f)).toEqual({ head: built.stdout, stage: 'built', round: 1,
    replansUsed: 0, previousFindings: [], previousBlockingCount: 0, findings: [],
    reviewBaseline: 'none', previousReview: null, remainingTasks: 0 })
  expect(lastCheckpoint(f).pending).toBeUndefined()

  // …and the build worker's result file, which the next process reads back as the
  // suite checkpoint for this revision (`open/wiring/project-build.ts:243-247`).
  const buildResult = JSON.parse(await readFile(join(f.dir, 'state', f.row.id, 'build.result'), 'utf8'))
  expect(buildResult.step_id).toBe(`${f.row.id}:build:0`)
  expect(buildResult.result.head).toBe(built.stdout)

  // ── PROCESS 2: a brand-new prepare, host and driver over the same row and disk.
  f.github.refuse.delete('create')
  f.world.dispatches.length = 0
  const outcome = await restartThroughGateway(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')

  // RE-ADOPTED, NOT REDONE: no plan and no build in the second process, and the
  // review it did run is round 1 — the round the first process had reached.
  expect(dispatchRoles(f.world)).toEqual(['review', 'review', 'synthesis'])
  expect(dispatchStep(standaloneReview(f.world))).toBe(`${f.row.id}:review:1`)
  expect(standaloneReview(f.world).measuredHead).toBe(built.stdout)
  // The merged revision is the one process 1 built: one note, not two.
  const merged = await spawnCapture(['git', '-C', f.origin, 'show', 'refs/heads/main:NOTES.md'], f.origin)
  expect(merged.stdout).toBe(`seed\n${f.row.id}:build:0`)
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('MERGED')
}, 300_000)

test('a driver resumed after the branch head moved rebuilds instead of adopting the moved revision', async () => {
  const f = await fixture()

  // PROCESS 1 reaches a durable built checkpoint, then dies while publishing.
  f.github.refuse.add('create')
  const first = await driveUntilTheProcessDies(f, 'fresh')
  expect(first.kind, why(f, first)).toBe('unknown')
  if (first.kind === 'unknown') expect(first.phase).toBe('publish')
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint).toMatchObject({ stage: 'built', round: 1 })

  // While the driver is down, another writer advances the assigned branch. The
  // resume checkpoint still names process 1's build, not this new revision.
  const worktree = f.store.get(f.row.id)!.worktree!
  await writeFile(join(worktree, 'MOVED.md'), 'advanced while driver was down\n')
  await gitOut(f.world.run, worktree, ['add', 'MOVED.md'])
  await gitOut(f.world.run, worktree, ['commit', '-m', 'advance assigned branch'])
  const moved = await gitOut(f.world.run, f.repo, ['rev-parse', 'refs/heads/trident/card'])
  expect(moved).not.toBe(checkpoint.head)

  // PROCESS 2 must rebuild from the newly measured revision. Re-adopting it would
  // skip both these turns and send someone else's unbuilt commit straight to review.
  f.github.refuse.delete('create')
  f.world.dispatches.length = 0
  const outcome = await restartThroughGateway(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(dispatchRoles(f.world)).toEqual([
    'plan', 'build', 'review', 'review', 'synthesis',
  ])
  expect(f.world.dispatches[0]!.step_id).toBe(`${f.row.id}:plan:1`)
  expect(f.world.dispatches[1]!.step_id).toBe(`${f.row.id}:build:1`)

  const mergedMove = await spawnCapture(['git', '-C', f.origin, 'show', 'refs/heads/main:MOVED.md'], f.origin)
  expect(mergedMove.stdout).toBe('advanced while driver was down')
  const mergedNotes = await spawnCapture(['git', '-C', f.origin, 'show', 'refs/heads/main:NOTES.md'], f.origin)
  expect(mergedNotes.stdout).toBe(`seed\n${f.row.id}:build:0\n${f.row.id}:build:1`)
}, 300_000)

test('an ordinary retry cannot turn a blocked prepared review into fresh planning', async () => {
  const task = 'Preserve the implementation while a required review remains unresolved'
  const f = await fixture({ blockRoles: ['review'], dispatchTask: task })
  const outcome = await drive(f)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', phase: 'review' })
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint.pending).toMatchObject({ phase: 'review' })
  const prior = f.store.get(f.row.id)!
  await f.store.update(prior.id, { phase: 'failed', worktree: null })
  const events = f.store.stageEvents(prior.id)
  const attempts = f.context.attempts.list(prior.id)
  expect(attempts.some(row => row.role === 'review' && row.outcome === 'blocked')).toBe(true)
  f.world.dispatches.length = 0
  let attached = false
  const create = spyOn(f.store, 'create')
  try {
    const retry = await dispatchBoardBoundBuild({ task, board_item_id: 'retry-card' }, {
      store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
      board: { get: () => ({ id: 'retry-card', title: task, design_doc_ref: null, linked_run_id: prior.id }),
        attachRun: async () => { attached = true } },
      resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr',
    })
    expect(retry).toMatchObject({ ok: false, code: 'card_blocked', message: expect.stringContaining('unresolved review') })
    expect(create).not.toHaveBeenCalled()
    expect(attached).toBe(false)
    expect(f.world.dispatches).toEqual([])
    expect(f.store.stageEvents(prior.id)).toEqual(events)
    expect(f.context.attempts.list(prior.id)).toEqual(attempts)
    expect(lastCheckpoint(f)).toEqual(checkpoint)
    expect(f.github.prs).toHaveLength(1)
    expect(f.github.prs[0]!.state).toBe('OPEN')
  } finally { create.mockRestore() }
}, 300_000)

test('a driver restarted during a worker turn refuses to re-fire it', async () => {
  // The driver persists original-request recovery authority before dispatch.
  // Restart may inspect that exact native result, but cannot buy another turn.
  // PROCESS 1 stops INSIDE the review turn: the worker reports `blocked`, which is
  // what every role brief tells it to do when it cannot finish. The driver has
  // already written `pending` and nothing on that path clears it.
  const f = await fixture({ blockRoles: ['review'] })
  const first = await driveUntilTheProcessDies(f, 'fresh')
  expect(first.kind, why(f, first)).toBe('blocked')
  if (first.kind === 'blocked') expect(first.on).toBe('harness: the review worker was stopped mid-turn')
  // The blocked answer really went through the decoder as a blocked envelope.
  expect(f.world.dispatches.at(-1)!.wrote).toEqual(['kind', 'on', 'run_id', 'schema', 'step_id'])
  const reviewStep = `${f.row.id}:review:1:head:${lastCheckpoint(f).head}`
  const pending = lastCheckpoint(f).pending
  expect(pending).toMatchObject({ phase: 'review', step_id: reviewStep,
    recovery: { request: { run_id: f.row.id, step_id: reviewStep }, snapshot: { head: lastCheckpoint(f).head } } })

  f.world.dispatches.length = 0
  const outcome = await restartThroughGateway(f)
  expect(outcome).toMatchObject({ kind: 'blocked', phase: 'review', on: 'harness: the review worker was stopped mid-turn' })
  // The original blocked observation is recovered, not turned into approval or
  // an invented fresh attempt. Its unresolved checkpoint remains exact.
  expect(lastCheckpoint(f).pending).toEqual(pending)
  // Nothing was dispatched by the second process, and the PR process 1 opened for
  // review is untouched — no merge, no second PR.
  expect(f.world.dispatches).toEqual([])
  expect(f.github.prs).toHaveLength(1)
  expect(f.github.prs[0]!.state).toBe('OPEN')
}, 300_000)

test('accepted native result archives authority before lease release and enriches late ACK usage after restart', async () => {
  const f = await fixture({ nativeUsage: true })
  expect((await drive(f)).kind).toBe('merged')
  const attempt = f.context.attempts.list(f.row.id).find(row => row.role === 'build')!
  const binding = f.context.attempts.nativeUsageBinding(attempt)!
  expect(binding).not.toBeNull()
  expect(f.admission.listLeases('liveChild')).toEqual([])
  expect(f.context.attempts.receipt(attempt)).toMatchObject({ input_tokens: 7, output_tokens: 3, cost_usd: null })
  const beforeAttempts = f.context.attempts.list(f.row.id)
  const beforeRun = f.store.get(f.row.id)
  const { parent, nativeAgentId, request } = binding.receipt.body
  const late = { agentId: nativeAgentId, sessionId: parent!.sessionId, isSidechain: true, type: 'assistant',
    message: { id: 'late-ack', role: 'assistant', model: request.model_id,
      usage: { input_tokens: 11, output_tokens: 5, cache_read_input_tokens: 13, cache_creation_input_tokens: 0 } } }
  await appendFile(join(binding.directory, `agent-${nativeAgentId}.jsonl`), `${JSON.stringify(late)}\n${JSON.stringify(late)}\n`)
  // Neither the unsigned observer file nor metadata can redirect the archive.
  await writeFile(join(f.context.stateRoot, f.row.id,
    `claude-observer-${createHash('sha256').update(attempt.step_id).digest('hex')}.json`), '{}')
  await writeFile(join(binding.directory, `agent-${nativeAgentId}.meta.json`), '{}')
  pool.delete(f.key); supervisedBySessionKey.delete(f.key)
  f.world.dispatches.length = 0
  const reopened = ProjectDb.open(join(f.dir, 'project.db')); cleanups.push(() => reopened.close())
  const attempts = new TridentAttemptLedger(reopened), runs = new TridentRunStore(reopened)
  const reconcile = () => reconcileClaudeNativeUsage({ attempts, runs, ownerHandle: f.admission.ownerHandle,
    projectIdForRun: () => null, event: (id, stage, meta) => runs.recordStageEvent(id, stage, meta) })
  expect((await reconcile()).observed).toBeGreaterThan(0)
  expect(attempts.receipt(attempt)).toMatchObject({ input_tokens: 18, output_tokens: 8, cache_read_tokens: 15, cost_usd: null })
  await reconcile()
  expect(attempts.receipt(attempt)?.input_tokens).toBe(18)
  expect(attempts.list(f.row.id)).toEqual(beforeAttempts)
  expect(runs.get(f.row.id)).toEqual(beforeRun)
  expect(f.world.dispatches).toEqual([])
  expect(f.admission.listLeases('liveChild')).toEqual([])
}, 30_000)

test('native usage archive failure cannot veto an accepted result or retain its released admission', async () => {
  const f = await fixture({ nativeUsage: true })
  const archive = spyOn(f.context.attempts, 'archiveNativeUsage').mockRejectedValue(new Error('unavailable telemetry store'))
  try {
    expect((await drive(f)).kind).toBe('merged')
    expect(archive).toHaveBeenCalled()
    expect(f.admission.listLeases('liveChild')).toEqual([])
    expect(f.store.stageEvents(f.row.id).some(event => event.stage === 'attempt-usage-binding-unavailable')).toBe(true)
  } finally { archive.mockRestore() }
}, 30_000)

test('attempt accounting reconciles pre-crash provider spend through actual pending gateway recovery without dispatch or approval', async () => {
  const f = await fixture({ blockRoles: ['review'], nativeUsage: true })
  expect((await driveUntilTheProcessDies(f, 'fresh')).kind).toBe('blocked')
  const pending = lastCheckpoint(f).pending as { step_id: string }
  const attempt = f.context.attempts.list(f.row.id).find(row => row.step_id === pending.step_id)!
  expect(attempt).toBeDefined()
  const reviewAttempts = f.context.attempts.list(f.row.id).filter(row => row.phase === 'review_adversarial')
  expect(reviewAttempts).toHaveLength(2)
  expect(new Set(reviewAttempts.map(row => row.step_id)).size).toBe(2)
  expect(reviewAttempts.filter(row => row.review_seat === null)).toHaveLength(1)
  expect(reviewAttempts.filter(row => row.review_seat !== null)).toHaveLength(1)
  // Simulate the crash window: transport receipt reached disk, but ledger
  // completion/usage ingestion did not. The pending driver checkpoint is real.
  f.db.raw().query('UPDATE code_trident_attempts SET outcome = NULL, ended_at = NULL WHERE run_id = ? AND step_id = ?')
    .run(f.row.id, pending.step_id)
  f.db.raw().query('DELETE FROM code_trident_attempt_receipts WHERE run_id = ? AND step_id = ?').run(f.row.id, pending.step_id)
  expect(f.context.attempts.receipt(attempt)).toBeNull()
  // Lose the live session too. Recovery reads the original host-bound child
  // transcript and never acquires a new session to reconcile accounting.
  pool.delete(f.key)
  supervisedBySessionKey.delete(f.key)
  f.world.dispatches.length = 0
  const bindingPath = join(f.context.stateRoot, f.row.id,
    `claude-observer-${createHash('sha256').update(pending.step_id).digest('hex')}.json`)
  const bindingBytes = await readFile(bindingPath, 'utf8')
  const corrupted = JSON.parse(bindingBytes)
  corrupted.request.run_id = 'another-run'
  await writeFile(bindingPath, JSON.stringify(corrupted))
  await createProjectBuildHost(await f.prepare())
  expect(f.context.attempts.receipt(attempt)).toBeNull()
  expect(f.world.dispatches).toHaveLength(0)
  await writeFile(bindingPath, bindingBytes)
  await rename(bindingPath, `${bindingPath}.original`)
  await symlink(`${bindingPath}.original`, bindingPath)
  await createProjectBuildHost(await f.prepare())
  expect(f.context.attempts.receipt(attempt)).toBeNull()
  await rename(`${bindingPath}.original`, bindingPath)
  await createProjectBuildHost(await f.prepare())
  // Usage reconciliation alone cannot settle the result. The subsequent driver
  // recovery separately reads the original validated blocked trailer.
  expect(f.context.attempts.receipt(attempt)).toMatchObject({ source: 'claude-repl-jsonl', input_tokens: 7, output_tokens: 3 })
  expect(f.context.attempts.get(attempt)).toMatchObject({ outcome: null, ended_at: null })
  const resumed = await restartThroughGateway(f)
  expect(resumed).toMatchObject({ kind: 'blocked', phase: 'review', on: 'harness: the review worker was stopped mid-turn' })
  expect(f.world.dispatches).toHaveLength(0)
  expect(f.context.attempts.receipt(attempt)).toMatchObject({ source: 'claude-repl-jsonl', input_tokens: 7, output_tokens: 3 })
  expect(f.context.attempts.get(attempt)).toMatchObject({ outcome: null, ended_at: null })
  await createProjectBuildHost(await f.prepare())
  expect(f.context.attempts.receipt(attempt)).toMatchObject({ input_tokens: 7, output_tokens: 3 })
  const reviewReceipts = reviewAttempts.map(row => f.context.attempts.receipt(row)!)
  for (const receipt of reviewReceipts) expect(receipt).toMatchObject({ input_tokens: 7, output_tokens: 3 })
  expect(new Set(reviewReceipts.map(row => row.receipt_id)).size).toBe(2)
  // Concurrent standalone and panel calls are two real attempts. Reconciliation
  // retains both, but cannot charge either a second time.
  expect(new TridentPhaseUsageStore(f.db).list(f.row.id)!.find(row => row.phase === 'review_adversarial')).toMatchObject({ input_tokens: 14, output_tokens: 6 })
  expect(f.world.dispatches).toHaveLength(0)
  expect(f.github.prs[0]!.state).toBe('OPEN')
}, 300_000)

test('a driver resumed from a rejected checkpoint dispatches the deferred fix', async () => {
  const f = await fixture({ blockersByRound: [0, 1], maxRounds: 1 })

  const first = await driveUntilTheProcessDies(f, 'fresh')
  expect(first.kind, why(f, first)).toBe('blocked')
  if (first.kind === 'blocked') expect(first.on).toBe('Review requires orchestrator arbitration: round ceiling')
  expect(lastCheckpoint(f)).toMatchObject({ stage: 'rejected', round: 1 })
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toEqual([])

  f.db.raw().query('UPDATE code_trident_runs SET max_rounds = ? WHERE id = ?').run(3, f.row.id)
  f.input.run = f.store.get(f.row.id)!
  f.world.dispatches.length = 0
  const resumed = await createProjectBuildHost(await f.prepare())
  const outcome = await resumed.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(dispatchRoles(f.world)).toEqual([
    'fix', 'review', 'review', 'synthesis',
  ])
  expect(f.world.dispatches[0]!.step_id).toBe(`${f.row.id}:fix:1`)
  const merged = await spawnCapture(['git', '-C', f.origin, 'show', 'refs/heads/main:NOTES.md'], f.origin)
  expect(merged.stdout).toBe(`seed\n${f.row.id}:build:0\n${f.row.id}:fix:1`)
}, 300_000)

// ── LOCAL MERGE MODE ─────────────────────────────────────────────────────────

test('local merge mode reaches merged with no PR, no push and no gh call', async () => {
  // `merge_mode` DEFAULTS TO 'local' (`trident/store.ts:867`), and nothing here had
  // ever driven it. It could not reach review at all: `reviewCi`'s project source
  // reads its rows off `snapshot.pr`, which is `null` by construction for a local
  // run, so G055 answered `unknown` — fail-closed — for every local build. That is
  // the fix this case guards; see `build-host.ts`'s `reviewCi`.
  const f = await fixture({ mergeMode: 'local' })
  await rm(join(f.dir, 'project-repos.json'))
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(dispatchRoles(f.world))
    .toEqual(['plan', 'build', 'review', 'review', 'synthesis'])

  // NOTHING WENT TO GITHUB. No PR record, and — the stronger claim — the driver
  // never invoked `gh` at all, so the mode is genuinely offline-by-construction
  // rather than merely tolerant of a fake that answered.
  expect(f.github.prs).toEqual([])
  expect(f.commands.filter(argv => argv[0] === 'gh')).toEqual([])
  // Nor did it push: `origin/main` and the branch on the origin are untouched.
  const originMain = await spawnCapture(['git', '-C', f.origin, 'rev-parse', 'refs/heads/main'], f.origin)
  expect(originMain.stdout).toBe(f.baseSha)
  const originBranch = await spawnCapture(['git', '-C', f.origin, 'rev-parse', '--verify', 'refs/heads/trident/card'], f.origin)
  expect(originBranch.ok).toBe(false)

  // THE LOCAL BASE MOVED, by a real merge commit with the reviewed head as a
  // parent, and the branch survives it (`mergeLocalReviewed` keeps the branch).
  const localMain = await spawnCapture(['git', '-C', f.repo, 'rev-parse', 'refs/heads/main'], f.repo)
  expect(localMain.stdout).not.toBe(f.baseSha)
  const parents = await spawnCapture(['git', '-C', f.repo, 'rev-list', '--parents', '-n', '1', 'refs/heads/main'], f.repo)
  const built = await spawnCapture(['git', '-C', f.repo, 'rev-parse', 'refs/heads/trident/card'], f.repo)
  expect(parents.stdout.split(' ').slice(1)).toEqual([f.baseSha, built.stdout])
  const notes = await spawnCapture(['git', '-C', f.repo, 'show', 'refs/heads/main:NOTES.md'], f.repo)
  expect(notes.stdout).toBe(`seed\n${f.row.id}:build:0`)
  // Local cleanup runs `keep-branch` (`production-host-effects.ts:427`), so the
  // branch itself survives — asserted on the ref, not on the script's prose.
  expect(built.ok).toBe(true)
  expect(outcome.cleanup.kind).toBe('cleaned')
  expect(outcome.cleanup.detail).not.toContain('DELETED branch')
}, 300_000)

/**
 * ── WHAT THIS HARNESS DOES NOT COVER ──────────────────────────────────
 *
 *  • REAL SESSION STARTUP AND RESTART. Acquisition shapes are injected; actual
 *    prewarm, process creation, and boot adoption are not executed.
 *  • THE MODEL. Whether a real model reads a brief the way `literalWorker`
 *    does. See `envelopeFieldsNamedBy` for the exact strength of the claim.
 *  • THE LEAK SCANNER. `scripts/ci/leak-gate.sh` itself is stubbed; only the
 *    preflight module around it runs. Findings, the fixer loop and the
 *    incomplete/skipped-rule verdicts are untested here.
 *  • THE MUTATION PROVER'S PROOF PATH. The harness's diff is prose-only, so
 *    `runMutationProofGate` takes its exemption. A real guard/control cycle
 *    spawns test processes and is not driven offline here.
 *  • REAL GITHUB. `gh` is faked. Rate limits, cross-repository PRs, branch
 *    protection variants and merge races are not exercised.
 *  • LIVE PROVIDER METERING. Accounting writes, explicit zero, unavailable
 *    metrics, partial failures and transport recovery are exercised above;
 *    a live provider's actual subscription spend still needs live evidence.
 *  • THE PANEL'S OTHER STOPS. `blockersByRound` drives `fix`, `re-plan` and the
 *    round ceiling and G070's repeated-finding stop; separate cases drive a
 *    `COMMENT` verdict and an `unavailable` seat. A seat that remains `deferred`,
 *    or a synthesis that disagrees with the review worker's trailer, is not driven.
 *    Every ordinary round here raises fresh identities. `resumeFix` (the fix
 *    dispatched from a RESUMED rejection, `build-run.ts:461-472`) is driven
 *    alongside the fresh fix path.
 *  • THE REST OF RESUME. The cases here resume `built`, `pending`, `rejected` and
 *    `task-built` checkpoints, plus an authenticated terminal merge stop whose
 *    `approved` checkpoint imports only its completed build for base refresh.
 *    A regenerated diff that disagrees with the measurement is not driven.
 *  • KIMI AND THE REST OF HEADLESS PLACEMENT. Codex review's successful first
 *    call and wrong-run envelope are driven above; resume and concurrency are
 *    owned by the runner suite. Kimi remains configured off here.
 *  • Fresh wave orchestration and `mode: 'bound_pr'`. Migrated wave pending
 *    planner recovery and its pinned builder are exercised above.
 *  • LOCAL MODE'S REFUSALS. The local case merges; `localMergeReadiness`'s dirty
 *    worktree, base-drift overlap, moved-branch and non-isolated-worktree stops
 *    are not driven, nor is `confirmLocalMerge` failing after a merge.
 */

// ─────────────────────────────────────────────────────────────────────────────
// A DISPATCH SEAM THAT NEVER RETURNS MUST STOP AT THE WORKER WALL
// ─────────────────────────────────────────────────────────────────────────────

/**
 * WHY THESE EXIST, AND WHAT THEY RULED OUT.
 *
 * Two live acceptance runs parked in `forge-init` immediately after
 * `build-work-prepared`, with no failure and no subagent, and the first reading
 * was that the plan step's 15-minute wall had not fired — `last_advanced_at` was
 * frozen 18 minutes deep and no stage event had followed.
 *
 * These three cases hang each seam between `build-work-prepared` and the worker's
 * result, one at a time, on a 1.5s wall:
 *
 *   • `submitLine`   — the herdr RPC never acknowledges the dispatch line;
 *   • `acquireTurn`  — the session's turn mutex is never granted;
 *   • silent worker  — the line lands and no result file is ever written.
 *
 * All three must stop within the test timeout. Hung acquisition can report a
 * pre-submission refusal or the outer runner's unknown, depending on which wall
 * wins. Once submission starts, only unknown is justified and the child lease
 * stays owned. These controls pin bounded waiting and the submission boundary;
 * they do not measure throughput or promise which deadline callback runs first.
 *
 * WHAT THEY DO NOT COVER: a seam that hangs the event loop itself, and the real
 * herdr transport. Both are faked here by construction.
 */
function registerSession(f: Awaited<ReturnType<typeof fixture>>, session: Record<string, unknown> | ReplSession) {
  supervisedBySessionKey.set(f.key, { substrate_instance_id: 'cc-agent-e2e',
    project_id: 'e2e-project', skip_permissions: true, extra_dirs: [f.dir] } as never)
  pool.set(f.key, Promise.resolve(session as never))
  cleanups.push(() => { pool.delete(f.key); supervisedBySessionKey.delete(f.key) })
}

const neverSettles = () => new Promise<never>(() => {})

test('terminal task-sequence task receives host-suite instructions after an intermediate task deferred proof', async () => {
  const { renderTestStrategy, FULL_SUITE_REQUIRED, INTERMEDIATE_SUITE_DEFERRED } = await import('@neutronai/trident/test-strategy.ts')
  const f = await fixture({ taskSequence: true, moreTasks: true })
  const strategy = { resolution: { command: 'bun test', source: 'package-json' as const }, jobs: 1, base_branch: 'main',
    knobs: { jobs_env: null, concurrency_env: null, probed_file: null, pinned_by_command: false } }
  f.input.test_strategy_intermediate = renderTestStrategy({ ...strategy, scope: 'subset' })
  f.input.test_strategy = renderTestStrategy({ ...strategy, scope: 'full-suite' })
  const firstHost = await createProjectBuildHost(await f.prepare())
  const first = await buildRun({ mode: 'implementation', start: 'fresh', taskIteration: 0,
    run_id: f.row.id, workers: firstHost.workers, repl_provider: 'anthropic', merge_mode: 'pr' },
  firstHost.deps, new AbortController().signal)
  expect(first.kind, why(f, first)).toBe('continued')
  const firstContext = JSON.parse(await readFile(workContextPath(firstHost.workers.build.request.brief.path), 'utf8'))
  expect(firstContext.suiteScope).toBe('subset')
  expect(firstContext.testStrategy).toContain(INTERMEDIATE_SUITE_DEFERRED)
  expect(firstContext.testStrategy).not.toContain(FULL_SUITE_REQUIRED)

  const resumed = await createProjectBuildHost(await f.prepare())
  const outcome = await resumed.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'blocked', phase: 'publish' })
  const request = resumed.workers.build.request
  const context = JSON.parse(await readFile(workContextPath(request.brief.path), 'utf8'))
  expect(context.previous.remainingTasks).toBe(0)
  expect(context.suiteScope).toBe('host-suite')
  expect(context.testStrategy).toContain('STAGE 2 — HOST OWNED')
  expect(context.testStrategy).not.toContain(INTERMEDIATE_SUITE_DEFERRED)
  const brief = await readFile(request.brief.path, 'utf8')
  expect(brief).toContain('host context `testStrategy`')
  expect(brief).not.toContain(INTERMEDIATE_SUITE_DEFERRED)
}, 300_000)

for (const seam of ['submitLine', 'acquireTurn', 'silent-worker'] as const) {
  test(`a hung ${seam} stops the plan step at its wall without an unobserved dispatch`, async () => {
    const f = await fixture()
    let released!: () => void
    const releaseObserved = new Promise<void>(resolve => { released = resolve })
    const admission = f.context.nativeChildAdmission
    f.context.nativeChildAdmission = { ...admission, admit: async (...args) => {
      const child = await admission.admit(...args)
      if (child.status !== 'admitted') return child
      return { ...child, release: async () => { const result = await child.release(); released(); return result } }
    } }
    const options = await f.prepare()
    expect(options.workers.plan.request.budget.wall_ms).toBe(1_800_000)
    // The real wall is 30 minutes (`PROJECT_BUILD_WALL_MS.plan`); only its LENGTH is
    // shortened here, not the mechanism that enforces it.
    options.workers.plan.request = { ...options.workers.plan.request, budget: { wall_ms: 1_500 } }
    let acquisitions = 0, submissions = 0
    registerSession(f, {
      // Preserve the admitted planner profile and credential identity; only the
      // selected transport seam differs from the functioning session fixture.
      ...f.session,
      child: { pid: process.pid, submitLine: async () => { submissions++; if (seam === 'submitLine') await neverSettles() } },
      acquireTurn: async () => { acquisitions++; if (seam === 'acquireTurn') await neverSettles(); return () => {} },
    })
    const host = await createProjectBuildHost(options)
    // IT STOPS is the load-bearing half, and the TEST TIMEOUT is what asserts it.
    // A wall-clock `expect(elapsed).toBeLessThan(...)` here would be a second, worse
    // instrument for the same contract: it reddens when the runner is loaded rather
    // than when the code is wrong, and it cannot fire at all in the case that matters
    // — a genuine park never reaches the assertion. The 60s timeout on this test does
    // fire, and was observed doing so: forcing both walls to an hour (the control for
    // this case) fails it with `timed out after 60000ms`.
    const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
    // Both walls share the original deadline. Before submission, the acting
    // turn can prove refusal while the outer runner can only report unknown.
    // After submission neither wall proves completion, so only unknown is valid.
    if (seam === 'acquireTurn' && outcome.kind === 'blocked') {
      expect(outcome, why(f, outcome)).toMatchObject({ phase: 'plan', on: 'Worker refused: capability-unsupported' })
    } else {
      expect(outcome, why(f, outcome)).toMatchObject({ kind: 'unknown', phase: 'plan' })
      expect((outcome as { detail: string }).detail, why(f, outcome)).toMatch(/unknown/)
    }
    expect(acquisitions).toBe(1)
    expect(submissions).toBe(seam === 'acquireTurn' ? 0 : 1)
    if (seam === 'acquireTurn') {
      await releaseObserved
      expect(f.admission.listLeases('liveChild')).toEqual([])
    } else expect(f.admission.listLeases('liveChild')).toHaveLength(1)
    expect(f.github.prs).toEqual([])
  }, 60_000)
}

test.each(['enqueue', 'other session', 'notification'] as const)('queued native build dispatch %s reaches merge only with exact current evidence', async scenario => {
  const f = await fixture()
  const transcript = join(f.dir, 'claude-projects', f.dir.replace(/\//g, '-'), 'e2e-session.jsonl')
  const submit = f.session.child.submitLine!
  let held: string | undefined
  let submissions = 0, completed = 0
  f.session.child.submitLine = async (line: string) => {
    const spec = JSON.parse(line.slice(line.indexOf('{')))
    const args = JSON.parse(String(spec.prompt).slice(String(spec.prompt).indexOf('{')))
    const requestLine = String(args.prompt).split('\n').find(row => row.startsWith('Request (data): '))!
    const request: BoundedWorkRequest = JSON.parse(requestLine.slice('Request (data): '.length))
    if (request.role !== 'build') return submit(line)
    submissions++
    held = line
    await mkdir(dirname(transcript), { recursive: true })
    const pasted = `<pasted_content id="fixture">\n${line}\n</pasted_content id="fixture">`
    await appendFile(transcript, JSON.stringify({ type: 'queue-operation', operation: 'enqueue',
      sessionId: scenario === 'other session' ? 'another-session' : f.session.sessionId,
      content: scenario === 'notification' ? `<task-notification>${pasted}</task-notification>` : pasted }) + '\n')
  }
  // Drive only the existing actor's observation clock. The launch threshold,
  // full host, signed dispatch, native lease and result decoder stay production.
  // The model emits its result after the probe, never from terminal acknowledgement.
  const create = claudeActingTurn.createClaudeActingTurn
  const actor = spyOn(claudeActingTurn, 'createClaudeActingTurn').mockImplementation(binding => {
    const started = Date.now()
    let elapsed = 0
    return create(binding, { now: () => started + elapsed, pause: async ms => {
      elapsed += ms
      if (held && elapsed >= 60_000) {
        expect(f.world.dispatches.filter(call => call.role === 'build')).toHaveLength(0)
        const line = held
        held = undefined
        completed++
        await submit(line)
      }
    } })
  })
  try {
    const outcome = await drive(f)
    expect(submissions).toBe(1)
    if (scenario === 'enqueue') {
      expect(outcome.kind, why(f, outcome)).toBe('merged')
      expect(completed).toBe(1)
      expect(f.world.dispatches.filter(call => call.role === 'build')).toHaveLength(1)
      expect(f.admission.listLeases('liveChild')).toEqual([])
    } else {
      expect(outcome, why(f, outcome)).toMatchObject({ kind: 'unknown', phase: 'build' })
      expect(completed).toBe(0)
      expect(f.world.dispatches.filter(call => call.role === 'build')).toEqual([])
      expect(f.admission.listLeases('liveChild')).toHaveLength(1)
      expect(f.github.prs).toEqual([])
    }
  } finally { actor.mockRestore() }
}, 30_000)

test('native queued writer execution expiry preserves exact child recovery without redispatch', async () => {
  let releaseChild!: () => void
  const hold = new Promise<void>(resolve => { releaseChild = resolve })
  let children = 0
  const f = await fixture({ nativeChild: async () => { children++; await hold } })
  const options = await f.prepare()
  const release = await f.session.acquireTurn()
  const request: BoundedWorkRequest = { ...options.workers.build.request, run_id: f.row.id,
    step_id: `${f.row.id}:queued-expiry`, role: 'build', needs_approval_decision: false, budget: { wall_ms: 2_000 } }
  const signal = new AbortController().signal
  const runner = options.substrate.inRepl!
  const startedAt = Date.now()
  const running = runner.run(request, 'in-repl', signal)
  try {
    for (let n = 0; n < 100 && (f.session as ReplSession).turnSlotHeld < 2; n++) await Bun.sleep(5)
    expect((f.session as ReplSession).turnSlotHeld).toBe(2)
    await Bun.sleep(1_500)
    release()
    expect((await running).kind).toBe('unknown')
    // The host may reimburse the measured writer wait once, not buy a second
    // execution budget. A doubled queue credit would keep this hung child
    // waiting beyond the bound while still eventually returning `unknown`.
    // WALL-CLOCK-BOUND-OK: this consuming test covers the real REPL writer queue
    // and host expiry timers, which have no shared injected timer clock. The same
    // unknown result, child count and retained lease also occur with doubled
    // queue credit, so those deterministic assertions cannot replace this bound.
    // A lawful 1.5s writer wait plus 2s execution leaves 1.3s scheduling margin
    // below 4.8s; another 1.5s credit crosses it. This checks budget enforcement,
    // not throughput; the original bound and real timer mechanism stay intact.
    expect(Date.now() - startedAt).toBeLessThan(4_800)
    expect(children).toBe(1)
    expect(f.admission.listLeases('liveChild')).toHaveLength(1)
    releaseChild()
    expect((await runner.recover!(request, 'in-repl', signal)).kind).toBe('blocked')
    expect(children).toBe(1)
    expect(f.admission.listLeases('liveChild')).toEqual([])
  } finally { release(); releaseChild(); await running }
}, 10_000)

test.each(['expired', 'cancelled'] as const)('native writer queue %s admission cannot buy a dispatch deadline', async mode => {
  let children = 0
  const f = await fixture({ nativeChild: async () => { children++ } })
  const options = await f.prepare(), controller = new AbortController()
  const release = await f.session.acquireTurn()
  const request: BoundedWorkRequest = { ...options.workers.build.request, run_id: f.row.id,
    step_id: `${f.row.id}:queued-admission`, role: 'build', needs_approval_decision: false, budget: { wall_ms: 500 } }
  const running = options.substrate.inRepl!.run(request, 'in-repl', controller.signal)
  try {
    for (let n = 0; n < 80 && (f.session as ReplSession).turnSlotHeld < 2; n++) await Bun.sleep(5)
    expect((f.session as ReplSession).turnSlotHeld).toBe(2)
    if (mode === 'cancelled') controller.abort()
    expect(['unknown', 'refused']).toContain((await running).kind)
    release()
    for (let n = 0; n < 100 && f.admission.listLeases('liveChild').length; n++) await Bun.sleep(5)
    expect(children).toBe(0)
    expect(f.admission.listLeases('liveChild')).toEqual([])
    const receipt = readClaudeNativeDispatchReceipt(join(f.context.stateRoot, f.row.id), request) as SignedNativeDispatchRecord
    expect(receipt.body.phase).toBe('not-submitted')
    expect((await options.substrate.inRepl!.recover!(request, 'in-repl', new AbortController().signal)).kind).toBe('unknown')
    expect(children).toBe(0)
  } finally { release(); await running }
}, 5_000)

test('native planner retains execution time after measured real REPL writer queue wait', async () => {
  const f = await fixture()
  const options = await f.prepare()
  options.workers.plan.request = { ...options.workers.plan.request, budget: { wall_ms: 2_000 } }
  const session = new ReplSession(f.key, 'e2e-generation', 'e2e-session', 'e2e-channel', f.dir)
  session.authFingerprint = f.session.authFingerprint
  session.toolSurface = f.session.toolSurface
  session.plannerRole = PLANNER_ROLE
  session.attachChild({ ...f.session.child, write() {}, kill() {}, hasExited: () => false, exited: new Promise(() => {}) })
  registerSession(f, session)
  const release = await session.acquireTurn()
  let plans = 0
  f.world.plannerOperation = async (request, capability, payload) => {
    plans++
    await Bun.sleep(1_200)
    // This uses the real closed planner grant after the original wall has
    // elapsed, exercising its deadline as well as the runner and actor timers.
    await dispatchPlannerWork(session, { run_id: request.run_id, step_id: request.step_id,
      capability, operation: 'publish', payload })
  }
  const host = await createProjectBuildHost(options)
  const running = host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  try {
    for (let n = 0; n < 200 && session.turnSlotHeld < 2; n++) await Bun.sleep(5)
    expect(session.turnSlotHeld).toBe(2)
    // Match the actor's Date.now queue accounting: a single sleep can wake
    // before 1,200 integer milliseconds have elapsed. Keep the writer held
    // until this observed queued interval reaches the asserted duration.
    const releaseAt = Date.now() + 1_200
    while (Date.now() < releaseAt) await Bun.sleep(Math.max(1, releaseAt - Date.now()))
    release()
    const outcome = await running
    expect(outcome, why(f, outcome)).toMatchObject({ kind: 'merged' })
    expect(plans).toBe(1)
    const intervals = f.store.stageEvents(f.row.id).filter(event => event.stage === 'build-stage-ended')
      .map(event => JSON.parse(event.meta ?? '{}')).filter(event => event.stage === 'repl-writer-queue' && event.step_id === `${f.row.id}:plan:0`)
    expect(intervals).toHaveLength(1)
    expect(intervals[0].ended_at - intervals[0].started_at).toBeGreaterThanOrEqual(1_200)
    expect(f.admission.listLeases('liveChild')).toEqual([])
    expect(session.turnSlotHeld).toBe(0)
  } finally { release(); await running }
}, 30_000)

test('a plan turn acquired within its wall dispatches once and validates its native result', async () => {
  const f = await fixture()
  const options = await f.prepare()
  options.workers.plan.request = { ...options.workers.plan.request, budget: { wall_ms: 10_000 } }
  const host = await createProjectBuildHost(options)
  const outcome = await host.run({ mode: 'implementation', start: 'fresh' }, new AbortController().signal)
  expect(outcome, why(f, outcome)).toMatchObject({ kind: 'merged' })
  expect(f.world.dispatches.filter(call => call.role === 'plan').map(call => call.step_id)).toEqual([`${f.row.id}:plan:0`])
  expect(f.admission.listLeases('liveChild')).toEqual([])
}, 20_000)

for (const mergeMode of ['pr', 'local'] as const)
for (const reviewFix of [false, true])
test(`terminal task-sequence ${mergeMode} publication retry re-proves the built head without new planning or building${reviewFix ? ' and assigns its review-requested fix to host suite proof' : ''}`, async () => {
  const { renderTestStrategy, FULL_SUITE_REQUIRED, INTERMEDIATE_SUITE_DEFERRED } = await import('@neutronai/trident/test-strategy.ts')
  const task = 'Record a note in NOTES.md and verify the resulting change with the complete regression suite\nMORE TASKS'
  const f = await fixture({ dispatchTask: task, mergeMode, taskSequence: true, moreTasks: true, seedLedger: false, hostLedger: true,
    ...(reviewFix ? { blockersByRound: [0, 1, 0] } : {}) })
  // The host alone commits the branch ledger. Include executable code and a real
  // nominated guard/control pair so the retry must repeat mutation proof.
  f.world.mutationArgv = 'valid'
  const strategy = { resolution: { command: 'bash scripts/ci/suite.sh', source: 'package-json' as const }, jobs: 1, base_branch: 'main',
    knobs: { jobs_env: null, concurrency_env: null, probed_file: null, pinned_by_command: false } }
  f.input.test_strategy_intermediate = renderTestStrategy({ ...strategy, scope: 'subset' })
  f.input.test_strategy = renderTestStrategy({ ...strategy, scope: 'full-suite' })
  const intermediateHost = await createProjectBuildHost(await f.prepare())
  const intermediate = await buildRun({ mode: 'implementation', start: 'fresh', taskIteration: 0,
    run_id: f.row.id, workers: intermediateHost.workers, repl_provider: 'anthropic', merge_mode: mergeMode },
  intermediateHost.deps, new AbortController().signal)
  expect(intermediate.kind, why(f, intermediate)).toBe('continued')
  const intermediateContext = JSON.parse(await readFile(workContextPath(intermediateHost.workers.build.request.brief.path), 'utf8'))
  expect(intermediateContext.previous.remainingTasks).toBe(1)
  expect(intermediateContext.suiteScope).toBe('subset')
  expect(intermediateContext.testStrategy).toContain(INTERMEDIATE_SUITE_DEFERRED)
  expect(intermediateContext.testStrategy).not.toContain(FULL_SUITE_REQUIRED)
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'review')).toBe(false)
  await f.store.update(f.row.id, { task_iteration: 1 })
  f.input.run = f.store.get(f.row.id)!
  const firstHost = await createProjectBuildHost(await f.prepare())
  // In PR mode publication pushes the measured object, then PR creation fails.
  // Local mode never needs a remote ref or GitHub to establish continuity.
  if (mergeMode === 'pr') f.github.refuse.add('create')
  else firstHost.deps.reviewReadiness = async () => ({ kind: 'unknown', detail: 'proof temporarily unavailable before review' })
  const first = await firstHost.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(first.kind, why(f, first)).toBe('unknown')
  const terminalContext = JSON.parse(await readFile(workContextPath(firstHost.workers.build.request.brief.path), 'utf8'))
  expect(terminalContext.previous.remainingTasks).toBe(0)
  expect(terminalContext.suiteScope).toBe('host-suite')
  expect(terminalContext.testStrategy).toContain('STAGE 2 — HOST OWNED')
  expect(terminalContext.testStrategy).not.toContain(INTERMEDIATE_SUITE_DEFERRED)
  const checkpoint = lastCheckpoint(f)
  expect(checkpoint).toMatchObject({ stage: 'built', remainingTasks: 0, round: 1 })
  const prior = f.store.get(f.row.id)!
  await f.store.update(prior.id, { phase: 'failed', worktree: null })
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'retry-card' }, {
    store: f.store, projectAdmission: fixtureDispatchAdmission(f.db), project_slug: 'project', repo_path: f.repo,
    board: { get: () => ({ id: 'retry-card', title: task, design_doc_ref: null, linked_run_id: prior.id }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => mergeMode,
  })
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  expect(dispatched.run.inner_checkpoint_head).toBe(String(checkpoint.head))
  expect(dispatched.run.task_iteration).toBe(1)
  f.input.run = dispatched.run
  f.github.refuse.delete('create')
  f.world.dispatches.length = 0
  const host = await createProjectBuildHost(await f.prepare())
  expect(await host.deps.measure()).toMatchObject({ kind: 'known', value: { head: checkpoint.head } })
  const proofHeads: string[] = []
  const publication = host.deps.publishGate
  host.deps.publishGate = async (...args) => { proofHeads.push(args[0].head); return publication(...args) }
  const outcome = await host.run({ mode: 'implementation', start: 'resume' }, new AbortController().signal)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(proofHeads.length).toBeGreaterThan(0)
  if (mergeMode === 'pr' || !reviewFix) expect(proofHeads).toContain(String(checkpoint.head))
  expect(f.world.dispatches.some(dispatch => ['plan', 'build'].includes(dispatch.role))).toBe(false)
  expect(f.world.dispatches.some(dispatch => dispatch.role === 'review')).toBe(true)
  expect(dispatchStep(standaloneReview(f.world))).toBe(`${dispatched.run.id}:task:1:review:1`)
  expect(standaloneReview(f.world).measuredHead).toBe(String(checkpoint.head))
  expect(f.world.dispatches.some(dispatch => dispatch.step_id.startsWith(`${prior.id}:`))).toBe(false)
  expect(f.world.dispatches.filter(dispatch => dispatch.role === 'fix')).toHaveLength(reviewFix ? 1 : 0)
  if (reviewFix) {
    const fixContext = JSON.parse(await readFile(workContextPath(host.workers.fix.request.brief.path), 'utf8'))
    // A resumed build skips planAndBuild; the in-memory plan is null. The review
    // payload in previous is not a replacement ExecutionPlan.
    expect(fixContext.previous.remainingTasks).toBeUndefined()
    expect(fixContext.suiteScope).toBe('host-suite')
    expect(fixContext.testStrategy).toContain('STAGE 2 — HOST OWNED')
    expect(fixContext.testStrategy).not.toContain(INTERMEDIATE_SUITE_DEFERRED)
    expect(f.world.dispatches.filter(dispatch => dispatch.schema === 'project-review')).toHaveLength(2)
  }
  const publicationLog = await readFile(join(f.context.stateRoot, dispatched.run.id, `suite-round-${reviewFix ? 2 : 1}.log`), 'utf8')
  expect(publicationLog).toContain('HARNESS SUITE ran in')
  const merged = await spawnCapture(['git', '-C', mergeMode === 'pr' ? f.origin : f.repo, 'show', 'refs/heads/main:NOTES.md'], f.repo)
  expect(merged.stdout).toBe(`seed\n${prior.id}:task:0:build:0\n${prior.id}:task:1:build:0${reviewFix ? `\n${dispatched.run.id}:task:1:fix:1` : ''}`)
  if (mergeMode === 'local') expect(f.commands.some(argv => argv[0] === 'gh')).toBe(false)
}, 300_000)

// --- Cross-provider bounded workers placed in their project Herdr workspace. ---
// The production composition path (`prepareProjectBuild`) with a real strict
// project-workspace host over a scripted Herdr server: tabs are asserted on the
// ACTUAL RPC requests, and the build's outcome is the same as without a terminal.

/** Every placement receipt written anywhere under the run's build state. */
async function placementReceipts(root: string): Promise<Array<{ state: string; pane?: string; reason?: string }>> {
  const found: Array<{ state: string; pane?: string; reason?: string }> = []
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.name.endsWith('.placement.json')) found.push(JSON.parse(await readFile(path, 'utf8')))
    }
  }
  await walk(root)
  return found
}

async function placedTerminal(f: Awaited<ReturnType<typeof fixture>>, scope: { projectId: string | null; projectLabel: string }) {
  const directory = await mkdtemp(join(tmpdir(), 'project-build-terminal-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const rig = workerPlacementRig(directory, scope)
  f.context.workerTerminal = { host: rig.host, scope: rig.scope }
  return rig
}

test('Codex owner: every cross-provider Claude worker gets a labelled tab in its project workspace; the build still merges', async () => {
  const f = await codexOwnerWithClaude()
  const rig = await placedTerminal(f, { projectId: 'e2e-project', projectLabel: 'E2E Project' })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  // One provider process per dispatch, exactly as without a terminal.
  const calls = (await readFile(f.calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(calls.map(call => call.request.role)).toEqual(['plan', 'review', 'review', 'synthesis'])
  // The native same-provider (Codex) build is not placed.
  expect(f.children.map(request => request.role)).toEqual(['build'])
  const slug = f.row.slug
  expect(slug.length).toBeLessThanOrEqual(48)
  expect(rig.server.workerLayouts().map(call => call.params['tab_label']))
    .toEqual([`Plan · ${slug}`, `Review · ${slug}`, `Review · ${slug}`, `Synthesis · ${slug}`])
  expect(rig.server.callsTo('workspace.create').map(call => call.params['label'])).toEqual(['E2E Project'])
  const [workspace] = [...rig.server.workspaces.keys()]
  for (const call of rig.server.callsTo('layout.apply')) expect(call.params['workspace_id']).toBe(workspace)
  expect(rig.server.callsTo('pane.read')).toHaveLength(0)
  // View cleanup is detached from every worker's result, so it may still be landing
  // when the build merges; each pane is closed through the verified-identity path.
  const receipts = await until(async () => {
    const found = await placementReceipts(f.context.stateRoot)
    return found.length === 4 && found.every(receipt => receipt.state === 'closed') ? found : undefined
  })
  expect(receipts).toHaveLength(4)
  for (const receipt of receipts) expect(rig.server.closed).toContain(receipt.pane!)
}, 300_000)

test('General-scoped Codex review seat is placed in Neutron General and its verdict merges', async () => {
  const f = await fixture({ codexReview: 'valid' })
  const rig = await placedTerminal(f, { projectId: null, projectLabel: 'general' })
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect((await codexReviewEvidence(f)).calls).toHaveLength(1)
  expect(rig.server.callsTo('workspace.create').map(call => call.params['label'])).toEqual(['Neutron General'])
  expect(rig.server.workerLayouts().map(call => call.params['tab_label'])).toEqual([`Review · ${f.row.slug}`])
  const rows = Object.values(JSON.parse(await readFile(rig.journal, 'utf8'))) as Array<{ scope: unknown }>
  expect(rows.map(row => row.scope)).toEqual([['instance', null]])
}, 300_000)

for (const fault of ['typed', 'ambiguous'] as const) {
  test(`a refused placement (${fault} workspace.create failure) never blocks or alters the build: each receipt names its real cause`, async () => {
    const f = await codexOwnerWithClaude()
    const rig = await placedTerminal(f, { projectId: 'e2e-project', projectLabel: 'E2E Project' })
    rig.server.failMethod('workspace.create', fault === 'typed'
      ? new HerdrError('workspace_create_refused', 'server refused workspace.create')
      : new Error('fake-herdr: workspace.create transport lost'))
    const outcome = await drive(f)
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    expect(rig.server.callsTo('layout.apply')).toHaveLength(0)
    const receipts = await placementReceipts(f.context.stateRoot)
    expect(receipts).toHaveLength(4)
    for (const receipt of receipts) expect(receipt.state).toBe('unplaced')
    const reasons = receipts.map(receipt => receipt.reason!).sort()
    // A typed error alone does not prove pre-allocation rejection. Both failures
    // retain creation authority; subsequent workers disclose the pending claim.
    expect(rig.server.callsTo('workspace.create')).toHaveLength(1)
    expect(reasons).toEqual([
      fault === 'typed' ? 'placement-refused: server refused workspace.create'
        : 'placement-refused: fake-herdr: workspace.create transport lost',
      ...Array(3).fill('placement-refused: project-workspaces: existing ownership is invalid or pending; reconcile before retry'),
    ].sort())
  }, 300_000)
}

test('per-dispatch scope routing (#1226): two projects and General sharing one display name each build in their OWN workspace of ONE manager', async () => {
  // One strict manager, as production composes it; each run's placement scope comes
  // from the composer's own resolver over the run's scope key. The two projects share
  // a display name, and one of them is the literal id `general`.
  const directory = await mkdtemp(join(tmpdir(), 'project-build-routing-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const rig = workerPlacementRig(directory)
  const OWNER_SLUG = 'owner-slug'
  const scopeFor = (runScopeKey: string) => workerPlacementScope({
    instanceId: 'instance', ownerSlug: OWNER_SLUG, runScopeKey, projectName: () => 'Same Name',
  })
  const workspaceFor = new Map<string, string>()
  for (const [key, label] of [['alpha', 'Same Name'], ['general', 'Same Name'], [OWNER_SLUG, 'Neutron General']] as const) {
    const f = await codexOwnerWithClaude()
    f.context.workerTerminal = { host: rig.host, scope: scopeFor(key) }
    const before = new Set(rig.server.workspaces.keys())
    const layoutsBefore = rig.server.callsTo('layout.apply').length
    const workersBefore = rig.server.workerLayouts().length
    const outcome = await drive(f)
    expect(outcome.kind, why(f, outcome)).toBe('merged')
    const created = [...rig.server.workspaces.keys()].filter(id => !before.has(id))
    expect(created).toHaveLength(1)
    expect(rig.server.workspaces.get(created[0]!)!.label).toBe(label)
    workspaceFor.set(key, created[0]!)
    // Every worker of THIS dispatch landed in THIS scope's workspace.
    expect(rig.server.workerLayouts().slice(workersBefore).map(call => call.params['tab_label']))
      .toEqual(['Plan', 'Review', 'Review', 'Synthesis'].map(role => `${role} · ${f.row.slug}`))
    for (const call of rig.server.callsTo('layout.apply').slice(layoutsBefore)) expect(call.params['workspace_id']).toBe(created[0])
  }
  expect(new Set(workspaceFor.values()).size).toBe(3)
  const rows = Object.values(JSON.parse(await readFile(rig.journal, 'utf8'))) as Array<{ scope: unknown }>
  expect(rows.map(row => row.scope).sort()).toEqual([['instance', 'alpha'], ['instance', 'general'], ['instance', null]].sort())
}, 300_000)

test('an invalid placement identity refuses: no workspace is created or inherited, the build still merges', async () => {
  const f = await codexOwnerWithClaude()
  const directory = await mkdtemp(join(tmpdir(), 'project-build-routing-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const rig = workerPlacementRig(directory)
  f.context.workerTerminal = { host: rig.host, scope: workerPlacementScope({ instanceId: '', ownerSlug: 'owner-slug', runScopeKey: 'alpha' }) }
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  expect(rig.server.callsTo('workspace.create')).toHaveLength(0)
  expect(rig.server.callsTo('layout.apply')).toHaveLength(0)
  const receipts = await placementReceipts(f.context.stateRoot)
  expect(receipts).toHaveLength(4)
  for (const receipt of receipts) {
    expect(receipt.state).toBe('unplaced')
    expect(receipt.reason).toContain('invalid explicit scope')
  }
}, 300_000)

test('no terminal host: cross-provider workers run unplaced with the reason on record', async () => {
  const f = await codexOwnerWithClaude()
  expect(f.context.workerTerminal).toBeUndefined()
  const outcome = await drive(f)
  expect(outcome.kind, why(f, outcome)).toBe('merged')
  const receipts = await placementReceipts(f.context.stateRoot)
  expect(receipts).toHaveLength(4)
  for (const receipt of receipts) expect(receipt).toEqual({ state: 'unplaced', reason: 'herdr-unconfigured' })
}, 300_000)

test('Claude MCP handler drain does not release a delegated build or native child (#1416)', async () => {
  const f = await fixture({})
  const { ClaudeMcpHandlerDrain } = await import('@neutronai/gateway/claude-mcp-handler-drain.ts')
  const { ReplSink, replToolBridgeRef } = await import('@neutronai/runtime/adapters/claude-code/persistent/pool-state.ts')
  const { ReplSession } = await import('@neutronai/runtime/adapters/claude-code/persistent/repl-session.ts')
  const admission = new ProjectAdmission({ db: f.db, ownerHandle: 'handler-owner', bootId: 'handler-boot' })
  await admission.maintenance.register(admission.scopeFor(null))
  const ledger = new ClaudeMcpHandlerDrain(f.db, 'handler-owner')
  const identity = { sessionId: 'handler-parent', childGeneration: 'handler-birth', projectId: null,
    admissionGeneration: admission.inspect(null)!.generation, adopted: false }
  const session = new ReplSession('handler-key', identity.childGeneration, identity.sessionId, 'channel', f.dir)
  session.projectId = 'general'
  session.bindToolProjectScope({ project_id: 'general', conversationProjectId: null })
  session.toolBridgeActive = true; session.admissionGeneration = identity.admissionGeneration
  const sink = new ReplSink()
  // Exercise the production request handler without opening a network listener.
  // Explicit isolated token avoids any ambient sink/token file.
  Reflect.set(sink, 'tokenValue', 'isolated-handler-test-token')
  const previous = replToolBridgeRef.current
  let invocations = 0
  replToolBridgeRef.current = {
    listToolSchemas: () => [], claudeHandlerAdmission: ledger,
    dispatch: async () => {
      invocations++
      return await dispatchBoardBoundBuild({ task: 'Verify the handler boundary without releasing retained work.', board_item_id: 'handler-card' }, {
        store: f.store, projectAdmission: admission.forDispatch(null, 'work-board'), project_slug: 'project', repo_path: f.repo,
        board: { get: () => ({ id: 'handler-card', title: 'Verify the handler boundary without releasing retained work, preserving original child ownership and all existing review gates.', design_doc_ref: null, linked_run_id: null }), attachRun: async () => {} },
        resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr', hostRunner: f.context.runHost,
      })
    },
  }
  cleanups.push(() => { sink.unregister(identity.sessionId); replToolBridgeRef.current = previous })
  sink.register(identity.sessionId, session)
  const handle = (request: Request): Promise<Response> => Reflect.get(sink, 'handle').call(sink, request)
  const request = () => new Request('http://localhost/tool-call', { method: 'POST',
    headers: { 'X-Sink-Token': sink.credentialFor(session) },
    body: JSON.stringify({ tool_name: 'work_board_start', call_id: '14160000-0000-4000-8000-000000000001', args: {} }) })
  const response = await (await handle(request())).json() as { ok: boolean; result: { ok: boolean; run: { id: string } } }
  expect(response.ok, JSON.stringify(response)).toBe(true); expect(response.result.ok, JSON.stringify(response.result)).toBe(true)
  const runId = response.result.run.id
  expect((await admission.forNativeChild(null).admit(runId, 'retained-step')).status).toBe('admitted')
  const leases = admission.listLeases()
  // Authentication occurs before JSON parsing; revoke while the body is pending.
  const delayedRequest = request()
  let provideBody!: (value: unknown) => void
  Reflect.set(delayedRequest, 'json', () => new Promise(resolve => { provideBody = resolve }))
  const delayed = handle(delayedRequest)
  sink.unregister(identity.sessionId)
  provideBody({ tool_name: 'work_board_start', call_id: '14160000-0000-4000-8000-000000000002', args: {} })
  expect((await delayed).status).toBe(401)
  // Local eviction is NOT durable generation closure; the surviving parent can
  // re-register and the existing covered ledger remains usable after adoption.
  session.adopted = true
  sink.register(identity.sessionId, session)
  expect((await ledger.proof(identity)).status).toBe('unknown')
  await ledger.close(identity)
  expect(await ledger.proof(identity)).toEqual({ status: 'mcp-handlers-drained', downstreamEffects: 'unknown' })
  expect((await (await handle(request())).json() as { ok: boolean }).ok).toBe(false)
  expect(invocations).toBe(1)
  expect(admission.listLeases()).toEqual(leases)
  expect(f.store.get(runId)?.phase).not.toBe('stopped')
}, 300_000)

test('project admission end to end: fenced dispatch queues, reopened dispatch leases run.id, terminal chain releases, restart re-leases (#1237)', async () => {
  const f = await fixture({})
  // The composer's wiring, over the fixture's own database: the board scope key
  // `'project'` is the owner slug, so every run here is in the General scope.
  const OWNER_SLUG = 'project'
  const projectIdForRun = (run: { project_slug: string }) => workBoardProjectIdForKey(OWNER_SLUG, run.project_slug) ?? null
  const admission = new ProjectAdmission({ db: f.db, ownerHandle: 'e2e-owner', bootId: 'e2e-boot-a' })
  const holds = new DispatchHoldStore(f.db)
  const task = 'Record and verify the requested note with the complete regression suite.'
  const deps = (): BoardBoundBuildDeps => ({
    store: f.store, projectAdmission: admission.forDispatch(null, 'work-board'), holds, project_slug: OWNER_SLUG, repo_path: f.repo,
    board: { get: () => ({ id: 'fence-card', title: task, design_doc_ref: null, linked_run_id: null }), attachRun: async () => {} },
    resolveBuildRepo: async () => f.repo, resolveMergeMode: async () => 'pr', hostRunner: f.context.runHost,
  })
  const runRows = (): number => f.db.raw().query<{ n: number }, []>('SELECT COUNT(*) AS n FROM code_trident_runs').get()!.n
  const buildLeases = (a: ProjectAdmission) => a.listLeases('build').map((l) => l.workRef)
  const rowsBefore = runRows()

  // 1. FENCED: refused and queued; nothing git- or row-shaped happened.
  await admission.maintenance.register(admission.scopeFor(null))
  const fence = (await admission.maintenance.beginMaintenance(admission.scopeFor(null)))!
  expect(fence).not.toBeNull()
  const fenced = await dispatchBoardBoundBuild({ task, board_item_id: 'fence-card' }, deps())
  expect(fenced).toMatchObject({ ok: false, code: 'project_fenced', hold: { kind: 'fence' } })
  expect(holds.getByItem(OWNER_SLUG, 'fence-card')).not.toBeNull()
  expect(runRows()).toBe(rowsBefore)
  expect(buildLeases(admission)).toEqual([])

  // 2. REOPENED: the same dispatch is admitted and the run owns the lease.
  expect(await admission.maintenance.abandon(fence)).toBe(true)
  const dispatched = await dispatchBoardBoundBuild({ task, board_item_id: 'fence-card' }, deps())
  expect(dispatched.ok, JSON.stringify(dispatched)).toBe(true)
  if (!dispatched.ok) return
  expect(buildLeases(admission)).toEqual([dispatched.run.id])
  expect(holds.getByItem(OWNER_SLUG, 'fence-card')).toBeNull()
  // A step's native child joins the run with its exact request identity.
  const childLeases = (a: ProjectAdmission) => a.listLeases('liveChild').map((l) => l.workRef)
  expect((await admission.forNativeChild(null).admit(dispatched.run.id, 'plan:0')).status).toBe('admitted')
  expect(childLeases(admission)).toEqual([JSON.stringify([dispatched.run.id, 'plan:0'])])

  // 3. TERMINAL: the observer releases the build, preserving unresolved children.
  await f.store.update(dispatched.run.id, { phase: 'failed' })
  const chain = buildTridentTerminalObserver({
    nexus: null,
    observers: [buildAdmissionReleaseObserver({ releaseBuild: (run) => admission.releaseBuild(projectIdForRun(run), run.id) })],
  })
  await chain(f.store.get(dispatched.run.id)!)
  expect(buildLeases(admission)).toEqual([])
  expect(childLeases(admission)).toEqual([JSON.stringify([dispatched.run.id, 'plan:0'])])

  // 4. RESTART: a second connection on the same file. The fixture's own run is
  // still non-terminal; its lease was lost (deleted), so reconciliation re-leases it.
  const reopened = ProjectDb.open(join(f.dir, 'project.db'))
  cleanups.push(() => reopened.close())
  const restarted = new ProjectAdmission({ db: reopened, ownerHandle: 'e2e-owner', bootId: 'e2e-boot-b' })
  const live = await restarted.admit(null, 'build', 'work-board', f.row.id)
  expect(live.status).toBe('admitted')
  reopened.runSync('DELETE FROM project_admission_leases WHERE work_ref = ?', [f.row.id])
  expect(buildLeases(restarted)).toEqual([])
  const reconciled = await reconcileBuildLeases({ admission: restarted, runs: new TridentRunStore(reopened), projectIdForRun })
  expect(reconciled).toMatchObject({ released: 0, leased: 1 })
  expect(buildLeases(restarted)).toEqual([f.row.id])

  // 5. RESTART with a live run's child lease: kept, counted, never re-leased.
  expect((await restarted.forNativeChild(null).admit(f.row.id, 'build:0')).status).toBe('admitted')
  const again = await reconcileBuildLeases({ admission: restarted, runs: new TridentRunStore(reopened), projectIdForRun })
  expect(again).toMatchObject({ released: 0, kept: 1, children_kept: 2, leased: 0 })
  const unresolved = [JSON.stringify([dispatched.run.id, 'plan:0']), JSON.stringify([f.row.id, 'build:0'])]
  expect(childLeases(restarted)).toEqual(unresolved)

  // 6. MAINTENANCE over the same scope. The fixture has no pool, so the parent is
  // injected; everything else — leases, fence, phases, dispatch — is real.
  const generationBefore = restarted.inspect(null)!.generation
  const parent = (admissionGeneration: number | undefined) => ({
    sessionKey: 'cc-agent-e2e', childGeneration: 'gen-e2e-old', sessionId: 'conversation-e2e', pid: 4242, admissionGeneration,
    activeTurn: false, turnSlotHeld: 0, poisoned: false, retiring: false, subagentsDirectory: null as string | null,
  })
  const probes = (admissionGeneration: number | undefined): ProjectLivenessProbes => ({
    sessions: async () => ({ kind: 'answered', live: [{ ...parent(admissionGeneration), subagentsDirectory: join(f.dir, 'no-subagents') }], unresolved: 0 }),
    turnInFlight: () => false,
    subagentActivity: async () => ({ verdict: 'idle', reasons: [] }),
    descendants: async () => ({ verdict: 'idle', reasons: [] }),
  })
  const replacedWith: string[] = []
  const { PLANNER_PROFILE_ID } = await import('@neutronai/runtime/workers/planner-work.ts')
  const ports = (admissionGeneration: number | undefined): ProjectMaintenancePorts => ({
    census: (projectId) => runProjectLivenessCensus({ admission: restarted, probes: probes(admissionGeneration) }, projectId),
    replace: async (expected) => { replacedWith.push(expected.childGeneration); return { status: 'replaced', session: {} as never } },
    observe: () => {
      const g = restarted.inspect(null)!.generation
      return { sessionId: 'conversation-e2e', childGeneration: 'gen-e2e-new', pid: 5151, exited: false, identified: true,
        admissionGeneration: g, toolSurface: 'Read,Agent', toolBridgeActive: true, plannerRole: PLANNER_ROLE, adopted: false,
        registry: { sessionId: 'conversation-e2e', admission_generation: g, tool_surface: 'Read,Agent', tool_bridge: true, planner_profile: PLANNER_PROFILE_ID } }
    },
    identity: () => ({ start_ticks: 1, boot_id: 'e2e' }),
    expectedProfile: () => ({ toolSurface: 'Read,Agent', toolBridge: true }),
    drainPollMs: 1, drainBudgetMs: 5,
  })
  // BUSY (guard): the live run's kept child lease holds the generation; nothing is
  // replaced, the run's leases are intact, and the fence is released.
  const busy = await replaceProjectGeneration({ admission: restarted, ports: ports(generationBefore) }, null)
  expect(busy.status).toBe('busy')
  expect(replacedWith).toEqual([])
  expect(buildLeases(restarted)).toEqual([f.row.id])
  expect(childLeases(restarted)).toEqual(unresolved)
  expect(restarted.inspect(null)?.phase).toBe('open')

  // Run failure releases only the build. Both unknown children still prevent replacement.
  await f.store.update(f.row.id, { phase: 'failed' })
  const restartChain = buildTridentTerminalObserver({
    nexus: null,
    observers: [buildAdmissionReleaseObserver({ releaseBuild: (run) => restarted.releaseBuild(projectIdForRun(run), run.id) })],
  })
  await restartChain(f.store.get(f.row.id)!)
  expect(buildLeases(restarted)).toEqual([])
  expect(childLeases(restarted)).toEqual(unresolved)
  expect((await replaceProjectGeneration({ admission: restarted, ports: ports(generationBefore) }, null)).status).toBe('busy')
  expect(replacedWith).toEqual([])
  expect(await restarted.forNativeChild(null).complete(f.row.id, 'build:0')).toBe(1)
  expect(childLeases(restarted)).toEqual([unresolved[0]!])
  expect((await replaceProjectGeneration({ admission: restarted, ports: ports(generationBefore) }, null)).status).toBe('busy')
  expect(replacedWith).toEqual([])
  expect(await restarted.forNativeChild(null).complete(dispatched.run.id, 'plan:0')).toBe(1)
  expect(childLeases(restarted)).toEqual([])

  // REPLACED (control): the exact parent is replaced and admission reopens under the
  // NEW generation — the next dispatch is admitted and its lease carries it.
  const fenceGeneration = restarted.inspect(null)!.generation + 1
  const replaced = await replaceProjectGeneration({ admission: restarted, ports: ports(generationBefore) }, null)
  expect(replaced).toEqual({ status: 'replaced', generation: fenceGeneration, parent: { sessionId: 'conversation-e2e', from: 'gen-e2e-old', to: 'gen-e2e-new' } })
  expect(replacedWith).toEqual(['gen-e2e-old'])
  expect(restarted.inspect(null)).toMatchObject({ phase: 'open', generation: fenceGeneration })
  const next = await dispatchBoardBoundBuild({ task, board_item_id: 'after-replace' }, {
    ...deps(),
    board: { get: () => ({ id: 'after-replace', title: task, design_doc_ref: null, linked_run_id: null }), attachRun: async () => {} },
  })
  expect(next.ok, JSON.stringify(next)).toBe(true)
  if (!next.ok) return
  expect(restarted.listLeases('build').filter((l) => l.workRef === next.run.id).map((l) => l.generation)).toEqual([fenceGeneration])

  // PROTECTED (guard): an unstamped (legacy) parent is never replaced.
  await f.store.update(next.run.id, { phase: 'failed' })
  await restartChain(f.store.get(next.run.id)!)
  const legacy = await replaceProjectGeneration({ admission: restarted, ports: ports(undefined) }, null)
  expect(legacy.status).toBe('protected')
  expect(replacedWith).toEqual(['gen-e2e-old'])
  expect(restarted.inspect(null)?.phase).toBe('open')

  // A completed swap cannot reopen admission with an old planner profile. Boot
  // may reopen the same fence only after observing both current attestations.
  const { resumeProjectMaintenance } = await import('@neutronai/gateway/project-generation-replacement.ts')
  for (const defect of ['role', 'profile'] as const) {
    const stale = ports(restarted.inspect(null)!.generation)
    const currentObserve = stale.observe
    stale.observe = (key) => {
      const observation = currentObserve(key)!
      return defect === 'role'
        ? { ...observation, plannerRole: undefined }
        : { ...observation, registry: { ...observation.registry!, planner_profile: 'old-profile' } }
    }
    expect((await replaceProjectGeneration({ admission: restarted, ports: stale }, null)).status).toBe('attestation-failed')
    expect(restarted.inspect(null)?.phase).toBe('attesting')
    const refused = await restarted.forNativeChild(null).admit(f.row.id, `fenced-${defect}`)
    expect(refused.status).not.toBe('admitted')
    const generation = restarted.inspect(null)!.generation
    expect(await resumeProjectMaintenance({ admission: restarted, ports: ports(generation) }, null)).toEqual({ status: 'reopened', generation })
    expect(restarted.inspect(null)?.phase).toBe('open')
  }
}, 120_000)
