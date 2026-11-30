## 2026-11-30 — Telegram: typing while busy, a note for waiting messages, and background-job wake-ups

Follows [telegram-group-chats](telegram-group-chats.md). Code: `open/wiring/telegram-chat.ts`, wired in `open/composer.ts`. Tests: `open/__tests__/telegram-chat-busy-turn.test.ts`.

### Why

On tenant `primer-junee` the family session ran a set build for more than ten minutes inside one turn, blocking on `until grep …; do sleep 10; done`. A parent's message sent during that build waited in the chat's queue with no "typing…" and no reply. To the parent, the bot looked dead.

### Typing for as long as anything runs

Every message takes a slot in its chat's activity when it joins the chat's queue, not when its turn starts. While any slot is open (a turn running, or a message waiting behind one), the bridge sends `sendChatAction typing` every `TYPING_KEEPALIVE_MS` (4 s; Telegram shows it for about 5 s). The renewal stops when the last slot closes. Slots close on reply, failure, a dropped message, or an exception, and closing one twice does nothing. There is also a hard stop at `TYPING_MAX_MS` (30 min). That cap starts when typing starts and restarts each time a turn finishes. A new message does not restart it, so a wedged turn with messages piling up behind it still stops at the cap and logs `telegram_typing_capped`.

### One note for waiting messages

Suppose a message joins the queue while another slot in the same chat is open, and no reply reaches the chat within `QUEUED_ACK_MS` (20 s). The bridge then posts `QUEUED_ACK_TEXT` once and logs `telegram_queued_ack`. Any reply ends the batch, so the next message that waits can be acknowledged again. A slow turn with nothing queued behind it gets no note. The note only counts turns started from the same chat and forum topic. A web-chat turn holding the shared session is not visible to the bridge.

### Turns stay one at a time per chat

A follow-up still waits for the running turn instead of being injected into it. The persistent REPL settles a turn on its first `reply()`. Any later `reply()` from the same Claude turn has no turn to attach to and is dropped, even though the tool still reports success (`repl-session.ts` `onReply`). Injection would therefore lose the build's final result whenever the session answered the follow-up first. The fix for long turns is not to have them: the session starts long jobs detached and ends its turn (see below).

### Background-job wake-ups

A turn that Claude Code starts on its own (a `run_in_background` task notification) has no gateway turn, so its `reply()` goes nowhere. To let a session post a result after a detached job ends, the bridge now watches `<NEUTRON_HOME>/telegram/wake/`, checking it every `WAKE_POLL_MS` (3 s).

- **The file.** A job drops `<name>.json` containing `{ "chat_id": "<id>", "thread_id"?: <n>, "text": "<notice>" }`. Writers create a dot-named temp file and rename it into place. Dot files and non-`.json` files are ignored.
- **Handling.** The file is deleted before it is acted on, so a file that breaks a turn never runs twice. A file that is unreadable, malformed, larger than 64 KB, or names a chat that isn't connected starts nothing and is logged.
- **The turn.** A valid file starts a turn for that chat through the same per-chat queue as a message, so it gets typing and ordering, and its reply goes to `telegram:<chat>`. The turn text is `composeTelegramWakeText`: a `[telegram chat=<id> background-job-finished]` header, the reply note, and the notice (cut at 4000 characters). A wake never triggers the queued-message note and is not sent to the scribe.

The bridge also exposes this as `wake()`, and as `scanWake()` for a single pass.
