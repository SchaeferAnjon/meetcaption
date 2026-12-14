// 假的 claude（stream-json 进、出）：照 2.1.346 真跑看到的立即发送顺序吐（调研 41mi，task-irkps）。
// 第一问「改 f1..fN」：一步一个 Bash（tool_use → 隔 FAKE_STEP_MS → tool_result）；每一步做完、下一步之前读进这期间写进来的 user 消息，
// 带 --replay-user-messages 时回显（isReplay、原 uuid）；话里有「fK 别动」就跳过 fK。最后一步做完写总结、出 result（带这一轮读过的全部 uuid）。
// 总结写着时（result 之前）来的话：这一轮先结束，再自己另起一轮答它（回显、做一步、另一个 result 只带它的 uuid）。
// 话里有「中途退出」：读到就退（测停下）。参数一行写进 FAKE_CLAUDE_ARGV。
import { appendFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const has = (n) => argv.includes(n)
const flag = (n) => {
  const i = argv.indexOf(n)
  return i === -1 ? undefined : argv[i + 1]
}
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n')
if (process.env.FAKE_CLAUDE_ARGV) appendFileSync(process.env.FAKE_CLAUDE_ARGV, JSON.stringify(argv) + '\n')
const STEP = Number(process.env.FAKE_STEP_MS ?? 150)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const session = flag('--resume') ?? 's-steer'
const replay = has('--replay-user-messages')

/** 读进来还没处理的用户消息 */
const inbox = []
let wake = null
let ended = false
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  buf += d
  let nl
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (!line) continue
    const m = JSON.parse(line)
    if (m.type !== 'user') continue
    inbox.push({ uuid: m.uuid, text: typeof m.message.content === 'string' ? m.message.content : m.message.content.map((b) => b.text ?? '').join('') })
    wake?.()
  }
})
process.stdin.on('end', () => {
  ended = true
  wake?.()
})

const text = (t) => {
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
  out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } })
}
const step = async (id, cmd) => {
  out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: cmd } }] } })
  await sleep(STEP)
  out({ type: 'user', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'done', is_error: false }] } })
}
/** 下一次问模型之前：把排着的读进来（回显） */
const read = (seen) => {
  const got = inbox.splice(0)
  for (const m of got) {
    if (replay) out({ type: 'user', isReplay: true, uuid: m.uuid, session_id: session, parent_tool_use_id: null, message: { role: 'user', content: m.text } })
    seen.push(m)
  }
  return got
}

async function turn(first) {
  const seen = [first]
  if (replay) out({ type: 'user', isReplay: true, uuid: first.uuid, session_id: session, parent_tool_use_id: null, message: { role: 'user', content: first.text } })
  if (first.text.includes('中途退出')) process.exit(5)
  const n = Number(/改 f1\.\.f(\d)/.exec(first.text)?.[1] ?? 0)
  const skip = new Set()
  const note = (got) => {
    for (const m of got) {
      for (const k of m.text.matchAll(/f(\d) 别动/g)) skip.add(Number(k[1]))
      text(`收到：${m.text}`)
    }
  }
  if (n) {
    for (let i = 1; i <= n; i++) {
      if (skip.has(i)) continue
      await step(`b${i}`, `echo done >> f${i}.txt`)
      note(read(seen))
    }
  } else {
    // 不是改文件的：做一步就答（插话那一轮）
    await step(`x${Date.now()}`, 'echo extra >> f1.txt')
  }
  text(`做完了，跳过 ${[...skip].join(',') || '无'}。`)
  // 写总结的这一会儿（FAKE_SUMMARY_MS）来的话赶不上这一轮
  await sleep(Number(process.env.FAKE_SUMMARY_MS ?? 0))
  out({ type: 'result', subtype: 'success', is_error: false, result: 'x', session_id: session, user_message_uuids: seen.map((m) => m.uuid) })
}

out({ type: 'system', subtype: 'init', session_id: session, tools: [] })
for (;;) {
  if (!inbox.length) {
    if (ended) process.exit(0)
    await new Promise((r) => (wake = r))
    wake = null
    continue
  }
  await turn(inbox.shift())
}
