/**
 * Telegram chat bridge while the agent is busy.
 *
 * Pins:
 *   - "typing…" is renewed for as long as a turn runs, and stops when it settles
 *     (also when it fails), with a hard cap for a turn that never settles
 *   - a follow-up waits for the running turn (one reply per turn), showing
 *     "typing…" meanwhile, and then runs in arrival order
 *   - a finished background job's wake file starts a turn for its chat
 *   - a message waiting behind a running turn gets ONE short acknowledgement when
 *     no reply reaches the chat within the window; a reply ends the batch
 *   - a slow turn that nothing is waiting behind gets no acknowledgement
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { TelegramAccess, telegramAccessPath } from '@neutronai/channels/adapters/telegram/access.ts'
import type { IncomingEvent } from '@neutronai/channels/types.ts'
import type { LiveAgentTurnRequest } from '@neutronai/gateway/http/chat-sender-registry.ts'

import { QUEUED_ACK_TEXT, buildTelegramChatBridge, type TelegramChatBridge, type TelegramChatBridgeOptions } from '../wiring/telegram-chat.ts'

const PARENT = '111'
const GROUP = '-100500'
const KEEPALIVE = 30
const ACK = 200

interface Sent { method: string; text?: string }

let home: string
let sent: Sent[]
let warns: string[]
let turns: Array<{ req: LiveAgentTurnRequest; finish: (reply?: string) => void; fail: (err: Error) => void }>
let bridge: TelegramChatBridge
let n = 0

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const typings = (): number => sent.filter((s) => s.method === 'sendChatAction').length
const texts = (): string[] => sent.filter((s) => s.method === 'sendMessage').map((s) => s.text ?? '')

function options(over: Partial<TelegramChatBridgeOptions> = {}): TelegramChatBridgeOptions {
  const client = {
    sendMessage: async (p: { text: string }) => {
      sent.push({ method: 'sendMessage', text: p.text })
      return { message_id: 1, chat: { id: 1 }, date: 1 }
    },
    sendChatAction: async () => {
      sent.push({ method: 'sendChatAction' })
      return true
    },
  } as unknown as TelegramChatBridgeOptions['client']
  return {
    project_slug: 'inst',
    owner_user_id: 'owner',
    project_topic_id: (p) => `app:owner:${p}`,
    access: new TelegramAccess(telegramAccessPath(home)),
    client,
    inbox_dir: join(home, 'inbox'),
    seen_path: join(home, 'seen.json'),
    reply_file_roots: [home],
    // Each turn stays open until the test settles it.
    chat_turn: (req) =>
      new Promise((resolve, reject) => {
        turns.push({
          req,
          finish: (reply) => {
            if (reply !== undefined) req.send({ type: 'agent_message', body: reply })
            resolve({ ok: true })
          },
          fail: reject,
        })
      }),
    transcribe: async () => null,
    log: { info: () => undefined, warn: (event) => warns.push(event) },
    typing_keepalive_ms: KEEPALIVE,
    queued_ack_ms: ACK,
    ...over,
  }
}

function message(text: string): IncomingEvent {
  n++
  return {
    channel_kind: 'telegram',
    channel_topic_id: GROUP,
    user: { channel_user_id: PARENT, display_name: 'Parent' },
    body: { text },
    event_id: `busy:${n}`,
    received_at: n,
    adapter_metadata: { chat_id: GROUP, chat_type: 'group', message_id: n },
  }
}

/** Resolves once the bridge has handed `count` turns to the agent. */
async function turnsReach(count: number): Promise<void> {
  for (let i = 0; i < 200 && turns.length < count; i++) await wait(5)
  expect(turns.length).toBe(count)
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tg-busy-'))
  sent = []
  warns = []
  turns = []
  const p = telegramAccessPath(home)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(
    p,
    JSON.stringify({ version: 1, default_project_id: 'family', users: { [PARENT]: { name: 'Parent' } }, chats: { [GROUP]: { project_id: 'family', type: 'group' } }, pending: {} }),
  )
  bridge = buildTelegramChatBridge(options())
})
afterEach(async () => {
  // Settling a turn can start the next queued one: settle until nothing new starts.
  for (let seen = -1; seen !== turns.length; ) {
    seen = turns.length
    for (const t of turns) t.finish()
    await wait(20)
  }
  await bridge.close(500)
  rmSync(home, { recursive: true, force: true })
})

describe('telegram chat bridge, busy agent', () => {
  test('typing is renewed while a turn runs and stops when it settles', async () => {
    await bridge.receive(message('build the next set'))
    await turnsReach(1)
    await wait(KEEPALIVE * 8)
    // One at the start plus renewals; loose, so a loaded machine cannot flake it.
    expect(typings()).toBeGreaterThanOrEqual(3)
    turns[0]?.finish('done')
    await bridge.idle()
    const after = typings()
    await wait(KEEPALIVE * 4)
    expect(typings()).toBe(after)
    expect(texts()).toEqual(['done'])
  })

  test('a failed turn also stops typing', async () => {
    await bridge.receive(message('hi'))
    await turnsReach(1)
    turns[0]?.fail(new Error('boom'))
    await bridge.idle()
    const after = typings()
    await wait(KEEPALIVE * 4)
    expect(typings()).toBe(after)
    expect(texts()[0]).toContain('Something went wrong')
  })

  test('typing stops at the hard cap for a turn that never settles', async () => {
    await bridge.close(10)
    bridge = buildTelegramChatBridge(options({ typing_max_ms: KEEPALIVE * 3 }))
    await bridge.receive(message('hi'))
    await turnsReach(1)
    await wait(KEEPALIVE * 6)
    const capped = typings()
    await wait(KEEPALIVE * 4)
    expect(typings()).toBe(capped)
    expect(warns).toContain('telegram_typing_capped')
  })

  test('a follow-up waits for the running turn, with typing, then runs in order', async () => {
    await bridge.receive(message('first'))
    await turnsReach(1)
    await bridge.receive(message('second'))
    await wait(KEEPALIVE * 3)
    expect(turns.length).toBe(1)
    turns[0]?.finish('one')
    await turnsReach(2)
    expect(turns[0]?.req.user_text).toContain('first')
    expect(turns[1]?.req.user_text).toContain('second')
    turns[1]?.finish('two')
    await bridge.idle()
    expect(texts()).toEqual(['one', 'two'])
  })

  test('a message waiting behind a running turn is acknowledged once per batch', async () => {
    await bridge.receive(message('build the set'))
    await turnsReach(1)
    await bridge.receive(message('are you there?'))
    await bridge.receive(message('hello??'))
    expect(texts()).toEqual([])
    await wait(ACK + 100)
    expect(texts()).toEqual([QUEUED_ACK_TEXT])
    // Still the same batch: no second acknowledgement.
    await bridge.receive(message('anyone?'))
    await wait(ACK + 100)
    expect(texts()).toEqual([QUEUED_ACK_TEXT])
    // A reply ends the batch; the next waiting message is acknowledged again.
    turns[0]?.req.send({ type: 'agent_message', body: 'still building' })
    await bridge.receive(message('one more'))
    await wait(ACK + 100)
    expect(texts()).toEqual([QUEUED_ACK_TEXT, 'still building', QUEUED_ACK_TEXT])
    expect(turns.length).toBe(1)
  })

  test('no acknowledgement when a reply arrives within the window', async () => {
    await bridge.receive(message('build the set'))
    await turnsReach(1)
    await bridge.receive(message('quick question'))
    await wait(ACK / 3)
    turns[0]?.req.send({ type: 'agent_message', body: 'answer' })
    await wait(ACK + 100)
    expect(texts()).toEqual(['answer'])
  })

  test('a slow turn with nothing waiting behind it gets no acknowledgement', async () => {
    await bridge.receive(message('think hard'))
    await turnsReach(1)
    await wait(ACK + 100)
    expect(texts()).toEqual([])
    turns[0]?.finish('thought')
    await bridge.idle()
    expect(texts()).toEqual(['thought'])
  })

  test('no acknowledgement once the running turn has settled', async () => {
    await bridge.receive(message('build'))
    await turnsReach(1)
    await bridge.receive(message('waiting'))
    turns[0]?.finish()
    await turnsReach(2)
    turns[1]?.finish()
    await bridge.idle()
    await wait(ACK + 100)
    expect(texts()).toEqual([])
  })
})

describe('telegram chat bridge, background-job wake', () => {
  const wakeDir = (): string => join(home, 'wake')
  const drop = (name: string, body: unknown): void => {
    mkdirSync(wakeDir(), { recursive: true })
    writeFileSync(join(wakeDir(), name), typeof body === 'string' ? body : JSON.stringify(body))
  }
  beforeEach(async () => {
    await bridge.close(10)
    bridge = buildTelegramChatBridge(options({ wake_dir: join(home, 'wake'), wake_poll_ms: 60_000 }))
  })

  test('a wake file starts a turn for its chat, and the file is removed', async () => {
    drop('build-a11.json', { chat_id: Number(GROUP), text: 'primer-build a11: exit 0. Log: /x/build.log' })
    expect(bridge.scanWake()).toBe(1)
    await turnsReach(1)
    const req = turns[0]?.req
    expect(req?.user_text).toContain(`[telegram chat=${GROUP} background-job-finished]`)
    expect(req?.user_text).toContain('primer-build a11: exit 0')
    expect(req?.reply_sink).toBe(`telegram:${GROUP}`)
    expect(req?.channel_kind).toBe('telegram')
    expect(readdirSync(wakeDir())).toEqual([])
    turns[0]?.finish('Set a11 is ready.')
    await bridge.idle()
    expect(texts()).toEqual(['Set a11 is ready.'])
  })

  test('an unknown chat, a malformed file and a temp file start nothing', async () => {
    drop('a.json', { chat_id: '-999', text: 'done' })
    drop('b.json', '{not json')
    drop('c.json', { chat_id: GROUP })
    drop('.d.json.tmp', { chat_id: GROUP, text: 'still being written' })
    expect(bridge.scanWake()).toBe(0)
    expect(turns.length).toBe(0)
    expect(readdirSync(wakeDir())).toEqual(['.d.json.tmp'])
  })

  test('a wake queues behind a running turn and is never acknowledged as a waiting message', async () => {
    await bridge.receive(message('build'))
    await turnsReach(1)
    drop('done.json', { chat_id: GROUP, text: 'job finished' })
    expect(bridge.scanWake()).toBe(1)
    await wait(ACK + 100)
    expect(texts()).toEqual([])
    expect(turns.length).toBe(1)
    turns[0]?.finish('heads-up')
    await turnsReach(2)
    expect(turns[1]?.req.user_text).toContain('job finished')
  })

  test('the poller picks a file up on its own', async () => {
    await bridge.close(10)
    bridge = buildTelegramChatBridge(options({ wake_dir: wakeDir(), wake_poll_ms: 20 }))
    expect(existsSync(wakeDir())).toBe(true)
    drop('x.json', { chat_id: GROUP, text: 'clips done' })
    await turnsReach(1)
  })
})
