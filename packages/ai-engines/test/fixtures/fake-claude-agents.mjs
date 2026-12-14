// 假 claude 的后台子 Agent（task-wejy8），照 2.1.340 真跑看到的顺序吐事件（编的内容，不联网）：
// 话里有「派子 Agent」：主 Agent 用 Agent 工具（run_in_background）派一个 → system/task_started → 工具结果「已在后台」→ 说一句「派出去了」→ result；
// 子 Agent 在后台：自己的几步（parent_tool_use_id 是 Agent 那一步的 id）、写一个文件 → system/task_notification completed → 命令行自己再起一轮报结果。
// control_request stop_task 停掉它（报 stopped，再起一轮说停了）；interrupt 停下正在答的这一问（result error_during_execution）。
// 有子 Agent 在跑时标准输入关了也不退，等它做完、报完结果再退（和真的一样）。
// 话里的写法：「派子 Agent：名字｜文件名｜几毫秒｜工具」，文件名、毫秒、工具可省（默认 页面.html、600）；重新运行的那段话也认（FAKE_AGENT_RERUN_MS，默认 600）。
// 文件在跑到一小会儿时就写（子 Agent 还在跑时库里已经有它的文件）；带「工具」的跑到一半调一次我们 MCP 的 note_create（两问之间，mcpConfig 是 --mcp-config 那个文件）。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function fakeAgents(out, session, mcpConfig) {
  /** 调一次我们 MCP 的工具（和真的一样带着配置文件里的令牌），返回结果的字 */
  const callTool = async (name, args) => {
    try {
      const server = JSON.parse(readFileSync(mcpConfig, 'utf8')).mcpServers.canvas
      const r = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }) })
      const j = await r.json().catch(() => ({}))
      return `${r.status} ${j.result?.isError || j.error ? '出错' : '好了'}：${j.result?.content?.[0]?.text ?? j.error?.message ?? ''}`
    } catch (e) {
      return `出错：${e.message}`
    }
  }
  const agents = new Map()
  let seq = 0
  /** 一直不答的那一问的 uuid */
  let hanging = null
  /** 主 Agent 自己接着说的几轮排着（一次只说一轮，和真的一样） */
  let talk = Promise.resolve()
  const say = (text, uuid) => {
    out({ type: 'system', subtype: 'init', session_id: session() })
    out({ type: 'stream_event', session_id: session(), parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
    for (const part of text.match(/.{1,8}/gsu) ?? []) out({ type: 'stream_event', session_id: session(), parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } } })
    out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session(), ...(uuid ? { user_message_uuids: [uuid] } : {}) })
  }
  const finish = (a, status, summary) => {
    if (a.done) return
    a.done = true
    clearTimeout(a.timer)
    out({ type: 'system', subtype: 'task_updated', task_id: a.id, patch: { status: status === 'completed' ? 'completed' : 'killed' }, session_id: session() })
    out({ type: 'system', subtype: 'task_notification', task_id: a.id, tool_use_id: a.tool, status, summary, output_file: '', session_id: session() })
    talk = talk.then(() => new Promise((ok) => setTimeout(() => {
      say(status === 'completed' ? `「${a.name}」做好了，在《${a.file.replace(/\.[^.]+$/, '')}》。` : `「${a.name}」已停止。`)
      ok()
    }, 80)))
    a.resolve()
  }
  return {
    /** 这一问是不是要派子 Agent；是就派、答「派出去了」，返回 true */
    spawn(prompt, uuid, cwd) {
      // 重新运行（@cn/ai-engines/shared 的 rerunPrompt）：照原来交给它的话（「做「名字」，写进 文件」）再派一个
      const again = /上次派的子 Agent「([^」]+)」[\s\S]*?写进 (\S+)/.exec(prompt)
      const m = again ? [again[0], again[1], again[2], process.env.FAKE_AGENT_RERUN_MS ?? '600'] : /派子 Agent[：:]\s*([^｜|\n]+)(?:[｜|]([^｜|\n]+))?(?:[｜|](\d+))?(?:[｜|](工具))?/.exec(prompt)
      if (!m) return false
      // 读 PDF 的话里会带上这一处前面问过的（「派子 Agent：…」又出现一次）：同一个进程里派过的这个名字不再派
      if (!again && [...agents.values()].some((a) => a.name === m[1].trim())) return false
      const id = `task-${++seq}`
      const tool = `ag-${seq}`
      const name = m[1].trim()
      const file = (m[2] ?? '页面.html').trim()
      const ms = Number(m[3] ?? 600)
      const useTool = !again && m[4] === '工具' && mcpConfig
      const a = { id, tool, name, file, done: false, timer: null, resolve: () => {}, said: '' }
      a.finished = new Promise((ok) => (a.resolve = ok))
      agents.set(id, a)
      out({ type: 'assistant', session_id: session(), parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: tool, name: 'Agent', input: { description: name, prompt: `做「${name}」，写进 ${file}`, run_in_background: true } }] } })
      out({ type: 'system', subtype: 'task_started', task_id: id, tool_use_id: tool, description: name, prompt: `做「${name}」，写进 ${file}`, task_type: 'local_agent', is_backgrounded: true, session_id: session() })
      out({ type: 'user', session_id: session(), parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: tool, content: [{ type: 'text', text: 'Async agent launched successfully.' }] }] } })
      say('派出去了，做好告诉你。', uuid)
      // 子 Agent 在后台：先跑一条命令，再写文件，最后报完成
      setTimeout(() => {
        if (a.done) return
        out({ type: 'assistant', session_id: session(), parent_tool_use_id: tool, message: { content: [{ type: 'tool_use', id: `${tool}-b`, name: 'Bash', input: { command: 'ls -la' } }] } })
      }, Math.min(150, ms / 3))
      // 跑到一小会儿就写文件（还在跑时库里已经有它的文件）
      setTimeout(() => {
        if (a.done) return
        const abs = join(cwd, file)
        out({ type: 'assistant', session_id: session(), parent_tool_use_id: tool, message: { content: [{ type: 'tool_use', id: `${tool}-w`, name: 'Write', input: { file_path: abs, content: '…' } }] } })
        mkdirSync(dirname(abs), { recursive: true })
        writeFileSync(abs, file.endsWith('.md') ? `# ${name}\n\n子 Agent 写的。\n` : `<!doctype html><title>${name}</title><h1>${name}</h1>\n`)
      }, Math.min(400, ms / 2))
      // 跑到一半（这一问早答完了）调一次我们的工具
      if (useTool)
        setTimeout(() => {
          if (a.done) return
          out({ type: 'assistant', session_id: session(), parent_tool_use_id: tool, message: { content: [{ type: 'tool_use', id: `${tool}-m`, name: 'mcp__canvas__note_create', input: { title: `${name} 笔记` } }] } })
          void callTool('note_create', { folder: '学习笔记', title: `${name} 笔记`, text: '子 Agent 用工具写的。' }).then((r) => (a.said = r))
        }, ms / 2)
      a.timer = setTimeout(() => finish(a, 'completed', `写好了 ${file}${a.said ? `；工具 ${a.said}` : ''}`), ms)
      return true
    },
    /** 话里有「等着」：这一问一直不答，等 interrupt（停下）才报 error_during_execution（演主 Agent 正在答） */
    hang(prompt, uuid) {
      if (!/(^|用户说：\n)等着(\n|$)/.test(prompt)) return false
      hanging = uuid ?? 'x'
      out({ type: 'system', subtype: 'init', session_id: session() })
      return true
    },
    control(m, reply) {
      const req = m.request ?? {}
      if (req.subtype === 'interrupt' && hanging) {
        out({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: session(), user_message_uuids: [hanging] })
        hanging = null
      }
      if (req.subtype === 'stop_task') {
        const a = agents.get(req.task_id)
        if (a) finish(a, 'stopped', '')
      }
      reply({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
    },
    /** 标准输入关了：等在跑的子 Agent 做完、主 Agent 报完再退 */
    async drain() {
      await Promise.all([...agents.values()].map((a) => a.finished))
      await talk
    },
  }
}
