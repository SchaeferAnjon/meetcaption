/**
 * MeetCaption 的问 AI 借画布笔记的 agent 跑（2026-11-25 方案 B，照画布今日 today-omni 的接法：相对路径引 apps/notes/src/main/agent 的 hostAgent + runAgentTurn，
 * 不搬成共用包）。MeetCaption 主进程是纯 JS、没有打包器：这一块单独用 Vite 打成 dist/agent.mjs（agent.vite.config.mjs），主进程 import 它。
 *
 * - 谁来答：本机命令行四家（Claude Code 默认、Codex、Gemini、OpenCode，模型、想多久照画布笔记），加一家「MeetCaption 自己那家」（MEET_ENGINE）：
 *   会员时是会员服务器的 DeepSeek，自带 Key 时是设置 › 账号与 AI 里那家。这一家走 @cn/ai-engines 的内置工具循环（loopEngine），
 *   工具、系统提示、每条消息开头的话和命令行那条路是同一份（课堂工具和课堂那段话在 ../main/class/askTools.js）。
 * - 能做什么：课堂工具（字幕、实时笔记、课件、待办、写进上课记录、联网搜）一直有；连了画布笔记的库时加上画布笔记库里的那几样（列笔记、读、新建、改写……）；
 *   全能模式（同一个开关、同一套要点头的规则）只有命令行那条路有。
 * - 对话存哪：连了库、这一场写进了库时，和画布笔记的 AI 对话放在一起（画布笔记设置目录 ai/chats/<库>/，地方是那篇上课记录 file:<路径>），
 *   画布笔记打开那一篇时对话菜单里就是它、能接着问；没连库时放在 MeetCaption 自己的设置目录（地方 meetcaption:<场>）。
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWrite } from '@cn/atomic'
// @cn/git、@cn/format 按路径引（不写进 MeetCaption 的 package.json：公开仓库不带画布笔记的代码，也就用不着这两个包）
import * as git from '../../../../packages/git/src'
import { aiWroteHead, chatLink, hasAsk, mcTimeLink, renderAsk } from '../../../../packages/format/src'
import { type AiPick, isCli, pickLabel } from '@cn/ai-engines/shared'
import { type EngineImage, findCli, loadShellPath, type LoopChat, loopEngine } from '@cn/ai-engines'
import { engineInfo, hostAgent, hostWrite, runAgentTurn, vaultNotes } from '../../../notes/src/main/agent'
import { aiBlockLine } from '../../../notes/src/main/agent/modes'
import { modeLine, systemFor } from './prompt'
import { initSources } from '../../../notes/src/main/agent/sources'
import { AgentStore } from '../../../notes/src/main/agent/store'
import { Vault } from '../../../notes/src/main/vault'
import type { EngineId, StoredMsg, ToolStep } from '../../../notes/src/shared/agent'
import { aiCmdOf, instructionOf } from '../../../notes/src/shared/ai-cmds'
import { COMMANDS_FILE, normalizeCommands } from '../../../notes/src/shared/commands'
import { type ReplyOwn, repliesAt } from '../../../notes/src/shared/replies'
import { appendTail, askToolSpecs, classLead, RECORD_TAIL, runAskTool, type AskCtx, type AskSpec } from '../main/class/askTools.js'

/** MeetCaption 自己那一家（会员 / 设置里那家 Key）在引擎菜单里的 id */
export const MEET_ENGINE = 'meetcaption'

/** 系统提示改过就加一（Claude Code 接着聊时一直用会话第一次的系统提示；对不上的会话不接着聊，开新的、补最近几轮） */
const MEET_AGENT_VERSION = 1

/** 画布笔记库里的工具留哪几样（白板、文档、网页要画布笔记的窗口；和画布今日留的一样） */
const KEEP = new Set(['notes_list', 'note_read', 'note_create', 'note_write', 'note_rename', 'note_move', 'note_delete', 'folder_create'])

/** 没点头时交给 AI 的话（不翻：给 AI 的工具结果） */
const NO = '用户在对话里没同意（点了「不要」，或者停下了），这一步没做。别再试这一步，也别换个办法做同一件事；照实告诉他没做。'

export interface MeetAgentDeps {
  /** 画布笔记的设置目录（对话、命令行装在哪都用它那份）；没装画布笔记、测试不给时用 MeetCaption 自己的 */
  notesDir: string | null
  /** MeetCaption 的设置目录 */
  ownDir: string
  /** 内置工具循环问模型：MeetCaption 的 complete()（会员通道在里面） */
  chat: LoopChat
  /** MeetCaption 自己那一家现在的样子：叫什么、能不能用、用的模型 */
  own(): { label: string; ready: boolean; reason?: string; model: string; note?: string }
  /** 本机命令行那几家在菜单里接在「装在哪」后面的一句（界面语言的「不经会员服务器、不扣场次」） */
  cliNote?: string
}

/** 引擎菜单里的一家（@cn/ai-chat 的 ChatEngine） */
export interface MeetEngineInfo {
  id: string
  label: string
  route?: string
  path: string | null
  where: string
  models: { id: string; label: string; efforts: { id: string; label: string }[]; defaultEffort?: string }[]
  efforts: { id: string; label: string }[]
  hint?: string
  broken?: string
}

export interface MeetAsk {
  /** 这一场 */
  sessionId: string
  /** 课堂工具要的上下文（主进程这一问取好的） */
  ctx: AskCtx
  /** 用户这一问 */
  question: string
  /** 引用的那句字幕 */
  quote: { segId: string; at: number; text: string; sel?: string } | null
  /** 附图（引用那句附近截的屏幕） */
  images: EngineImage[]
  /** 截图清单（【这节课】里写一行） */
  slides: { list: string; attach: unknown[] } | null
  pick: AiPick | { engine: typeof MEET_ENGINE; model?: string; effort?: string }
  omni: boolean
  /** 记笔记开关：答完把这一问写进上课记录末尾那一节（连了库才行） */
  note: boolean
  lang: string
  signal: AbortSignal
  onEvent(e: MeetEvent): void
}

export type MeetEvent =
  | { type: 'user'; msg: StoredMsg }
  | { type: 'text'; delta: string }
  | { type: 'step'; step: ToolStep }
  | { type: 'ask'; ask: { id: string; label: string; code?: string; kind: string } }
  | { type: 'asked'; id: string }
  | { type: 'done'; msg: StoredMsg }

/** 这一场的对话在哪：库（连了库是画布笔记的库，没连是 MeetCaption 的空文件夹）、地方、名字、写没写进库 */
export interface MeetPlace {
  root: string
  place: string
  label: string
  /** 上课记录在库里的路径（连了库、写进了库才有） */
  record: string | null
}

let seq = 0

export class MeetAgent {
  readonly store: AgentStore
  private vaults = new Map<string, Vault>()
  /** 这一轮用的库（hostAgent 的 vault() 读它） */
  private cur: { vault: Vault; linked: boolean; ctx: AskCtx; record: string | null; search: boolean } | null = null
  private waits = new Map<string, (ok: boolean) => void>()
  private space: string
  private spaceGit: Promise<boolean>

  constructor(private deps: MeetAgentDeps) {
    this.store = new AgentStore(join(deps.notesDir ?? deps.ownDir, 'ai'))
    // 画布笔记引擎表里 API Key、本机模型那几家的状态（这里不列那几家，表照样要先有）：放在 MeetCaption 自己的设置目录，不碰画布笔记的钥匙串
    initSources(join(deps.ownDir, 'ask-ai'))
    this.space = join(deps.ownDir, 'ask-space')
    mkdirSync(this.space, { recursive: true })
    // 没连库时 AI 的工作目录：全能模式下命令行在这里跑；一轮一提交要它是个 Git 库（没有 git 时全能模式开不了，只用课堂工具）
    this.spaceGit = git
      .status(this.space)
      .then(() => true)
      .catch(() => git.init(this.space).then(() => true, () => false))
    const self = this
    hostAgent({
      vault: () => this.cur?.vault ?? null,
      store: this.store,
      keep: (n) => !!this.cur?.linked && KEEP.has(n),
      no: NO,
      engine: (id) => (id === MEET_ENGINE ? this.loop : null),
      extra: {
        get specs() {
          const c = self.cur
          return askToolSpecs({ mode: c?.ctx.mode ?? 'class', linked: !!c?.record, search: !!c?.search }).map((s: AskSpec) => ({ ...s, label: (a: Record<string, unknown>) => s.label(a) }))
        },
        call: (name, args, turn) => {
          const c = this.cur
          if (!c) return Promise.resolve({ text: '这一轮已经结束了', isError: true })
          const write = c.record ? (fn: (md: string | null) => string) => hostWrite(turn, c.record!, fn) : undefined
          return runAskTool(name, args, c.ctx, { ...(write ? { write } : {}) })
        },
      },
    })
    void loadShellPath()
  }

  private loop = loopEngine({ id: MEET_ENGINE, label: 'MeetCaption', chat: (o) => this.deps.chat(o) })

  /** 引擎菜单：MeetCaption 自己那一家在最前，后面是本机命令行四家（API Key、本机模型那几家是画布笔记自己的，这里不列） */
  engines(): { list: MeetEngineInfo[]; none: boolean } {
    const o = this.deps.own()
    // 不分进「API Key · 按用量」那一组（会员不用 Key）：不写 route，右边小字写它用的是什么（这一场的场次 / 设置里那家）
    const own: MeetEngineInfo = { id: MEET_ENGINE, label: o.label, path: o.ready ? `api:${MEET_ENGINE}` : null, where: o.ready ? (o.note ?? '') : (o.reason ?? ''), models: [{ id: o.model, label: o.model, efforts: [] }], efforts: [] }
    const note = this.deps.cliNote
    const cli = (engineInfo().filter((e) => isCli(e.id)) as unknown as MeetEngineInfo[]).map((e) => (note && e.path ? { ...e, where: e.where ? `${e.where} · ${note}` : note } : e))
    const list = [own, ...cli]
    return { list, none: !list.some((e) => e.path) }
  }

  /** 默认谁来答：本机 Claude Code（用户 2026-11-25：「可以使用我们的本地的 claude code」），没装时 MeetCaption 自己那一家 */
  defaultEngine(): string {
    return process.env.CN_AI_FAKE === '1' || findCli('claude') ? 'claude' : MEET_ENGINE
  }

  /** 这一场的对话放在哪 */
  placeOf(o: { sessionId: string; title: string; vault: string | null; record: string | null }): MeetPlace {
    if (o.vault && o.record) return { root: o.vault, place: `file:${o.record}`, label: o.record.split('/').pop()!.replace(/\.md$/i, ''), record: o.record }
    return { root: this.space, place: `meetcaption:${o.sessionId}`, label: o.title || o.sessionId, record: null }
  }

  private vaultAt(root: string): Vault {
    let v = this.vaults.get(root)
    if (!v) this.vaults.set(root, (v = new Vault(root)))
    return v
  }

  /** 两颗按钮点了哪颗 */
  answer(id: string, ok: boolean) {
    this.waits.get(id)?.(ok)
  }

  /** 撤回这一轮的提交 */
  revert(root: string, hash: string): Promise<string> {
    return git.revert(root, hash)
  }

  /**
   * 回答下面那排的快捷回复（还是不懂、换个方式讲、自己的 AI 命令里勾了「回答下面那排」、在 AI 对话能用的）：和画布笔记同一张表（库里的 .canvas-notes/命令.json）；
   * 没连库时只有自带的两颗
   */
  replies(root: string | null): { on: { id: string; name: string; say: string; mine: boolean }[]; more: { id: string; name: string; say: string; mine: boolean }[] } {
    let raw: unknown = null
    if (root)
      try {
        raw = JSON.parse(readFileSync(join(root, COMMANDS_FILE), 'utf8'))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
      }
    const cfg = normalizeCommands(raw)
    const owns: ReplyOwn[] = cfg.own.flatMap((x) => {
      const c = aiCmdOf(x, 'vault')
      return c?.reply ? [{ id: c.id, name: c.name, where: c.reply.where, say: c.prompt ?? instructionOf(c.rules), out: c.reply.out }] : []
    })
    const v = repliesAt(cfg.replies, owns, 'chat')
    const view = (x: { id: string; name: string; say: string; mine: boolean }) => ({ id: x.id, name: x.name, say: x.say, mine: x.mine })
    return { on: v.on.map(view), more: v.more.map(view) }
  }

  /** 插进文档：把一条回答写进上课记录末尾「问 AI」那一节（照记笔记的写法），单独提交一次 */
  async insert(p: MeetPlace, msgId: number, o: { sessionId: string; ctx: AskCtx }): Promise<void> {
    if (!p.record) throw new Error('没连画布笔记的库，插不进上课记录')
    const msgs = this.store.chat(p.root, p.place).msgs
    const i = msgs.findIndex((m) => m.id === msgId && m.role === 'ai')
    if (i < 0) throw new Error('找不到这条回答')
    const ai = msgs[i]!
    const user = [...msgs.slice(0, i)].reverse().find((m) => m.role === 'user')
    const q = (user as (StoredMsg & { quote?: MeetAsk['quote'] }) | undefined)?.quote ?? null
    await this.noteAsk(p, { sessionId: o.sessionId, ctx: o.ctx, quote: q } as MeetAsk, user ?? { id: 0, role: 'user', text: '' }, ai)
  }

  /** 没连库时全能模式开不开得了（那个空文件夹是不是 Git 库） */
  spaceReady(): Promise<boolean> {
    return this.spaceGit
  }

  /** 跑一问：存你问的那句、跑一轮（字、步骤、要点头的一路发出去）、存回答；记笔记开着时写进上课记录 */
  async ask(p: MeetPlace, o: MeetAsk): Promise<StoredMsg> {
    if (this.cur) throw new Error('上一个问题还在回答，等它答完或者先停止')
    const linked = p.record !== null
    const vault = this.vaultAt(p.root)
    const omni = o.omni && (linked || (await this.spaceGit))
    const chat = this.store.chat(p.root, p.place)
    const msgs = [...chat.msgs]
    const nextId = () => msgs.reduce((m, x) => Math.max(m, x.id), 0) + 1
    const quoteSrc = o.quote ? `字幕 ${clockSaid(o.ctx, o.quote.at)}` : ''
    const user: StoredMsg = { id: nextId(), role: 'user', time: Date.now(), text: o.question, ...(o.quote ? { mats: [{ kind: 'quote', text: o.quote.sel && o.quote.sel !== o.quote.text ? o.quote.sel : o.quote.text, src: quoteSrc }] } : {}) }
    // 带着引用的那句（MeetCaption 自己画：点了回到那句）
    const userView = { ...user, ...(o.quote ? { quote: o.quote } : {}) } as StoredMsg
    msgs.push(userView)
    this.store.saveMsgs(p.root, p.place, p.label, msgs)
    o.onEvent({ type: 'user', msg: userView })
    const aiId = nextId()
    const engine = o.pick.engine
    const by = engine === MEET_ENGINE ? this.deps.own().label : pickLabel(o.pick as AiPick, engineInfo().find((e) => e.id === engine)?.models)
    const steps: ToolStep[] = []
    const put = (st: ToolStep) => {
      const i = steps.findIndex((x) => x.id === st.id)
      if (i < 0) steps.push(st)
      else steps[i] = st
      o.onEvent({ type: 'step', step: st })
    }
    const session = engine === MEET_ENGINE ? undefined : this.store.session(p.root, p.place, engine as EngineId, MEET_AGENT_VERSION)
    const history = session ? '' : historyText(chat.msgs)
    const lead = classLead(o.ctx, { question: o.question, quote: o.quote, lang: o.lang, slides: o.slides })
    console.log(`[ask] ${o.sessionId} 「${o.question.slice(0, 40)}」${by} · 全能${omni ? '开' : '关'} · 字幕 ${lead.shown}/${lead.total} 句，${lead.scope}`)
    const wrote = { by, link: chatLink(p.place, aiId) }
    const prompt = [
      modeLine(omni, engine, p.root, linked),
      aiBlockLine(aiWroteHead(wrote)),
      lead.text,
      linked ? await vaultNotes(p.root, null, o.question) : '',
      '',
      `用户说：\n${o.question}`,
    ]
      .filter((x, i) => x !== '' || i === 4)
      .join('\n')
    const id = 1_700_000_000 + ++seq
    const ac = new AbortController()
    const stop = () => ac.abort()
    if (o.signal.aborted) ac.abort()
    else o.signal.addEventListener('abort', stop)
    this.cur = { vault, linked, ctx: o.ctx, record: p.record, search: !!o.ctx.search }
    let text = ''
    let ai: StoredMsg
    try {
      const r = await runAgentTurn({
        id,
        engine: engine as EngineId,
        omni,
        ac,
        subject: o.question,
        emit: (e) => {
          if (e.type !== 'tool') return
          put({ id: e.id, label: e.label, ...(e.code ? { code: e.code } : {}), status: e.status, ...(e.detail ? { detail: e.detail } : {}), ...(e.paths ? { paths: e.paths } : {}) })
        },
        ...(omni ? { confirm: (s: { id: string; label: string; code?: string; kind: string }) => this.confirm(o, put, s) } : {}),
        run: {
          prompt,
          system: systemFor(o.ctx.mode),
          ...(session ? { session } : {}),
          ...(history ? { history } : {}),
          ...(o.pick.model ? { model: o.pick.model } : {}),
          ...(o.pick.effort ? { effort: o.pick.effort } : {}),
          ...(o.images.length ? { images: o.images } : {}),
          onText: (delta) => {
            text += delta
            o.onEvent({ type: 'text', delta })
          },
        },
      })
      const s = r.outcome?.session ?? r.session
      if (s && engine !== MEET_ENGINE) this.store.setSession(p.root, p.place, engine as EngineId, s, MEET_AGENT_VERSION)
      text = (r.outcome?.text || text).replace(/\n{3,}/g, '\n\n').trim()
      const stopped = r.error === '停下了'
      const error = r.error && !stopped ? r.error : !text && !stopped ? '没答出来，再试一次' : undefined
      ai = {
        id: aiId,
        role: 'ai',
        time: Date.now(),
        text,
        // MeetCaption 自己那一家不记 engine（画布笔记会按它画标志），记 by 就够了
        ...(engine === MEET_ENGINE ? {} : { engine: engine as EngineId }),
        by,
        ...(steps.length ? { steps } : {}),
        ...(error ? { error } : {}),
        ...(stopped ? { done: '停下了' } : {}),
        ...(r.commit ? { change: { commit: r.commit, kinds: r.kinds } } : {}),
      }
    } catch (e) {
      ai = { id: aiId, role: 'ai', time: Date.now(), text, by, ...(steps.length ? { steps } : {}), error: String((e as Error).message ?? e) }
    } finally {
      o.signal.removeEventListener('abort', stop)
      this.cur = null
    }
    msgs.push(ai)
    this.store.saveMsgs(p.root, p.place, p.label, msgs)
    if (o.note && p.record && ai.text && !ai.error) {
      try {
        await this.noteAsk(p, o, user, ai)
      } catch (e) {
        ai.warn = `已回答，无法写入上课记录：${(e as Error).message}`
        this.store.saveMsgs(p.root, p.place, p.label, msgs)
      }
    }
    o.onEvent({ type: 'done', msg: ai })
    return ai
  }

  /** 记笔记：这一问照画布笔记 AI 对话记笔记的写法（@cn/format 的 renderAsk）加在上课记录末尾「问 AI」那一节，单独提交一次 */
  private async noteAsk(p: MeetPlace, o: MeetAsk, user: StoredMsg, ai: StoredMsg) {
    const record = p.record!
    const abs = join(p.root, record)
    const md = readFileSync(abs, 'utf8')
    if (hasAsk(md, p.place, ai.id)) return
    const t = o.quote ? Math.max(0, Math.round((o.quote.at - o.ctx.session.startedAt) / 1000)) : null
    const src = o.quote && t !== null ? (() => {
      const link = mcTimeLink(o.sessionId, t)
      const m = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(link)
      return m ? { label: m[1]!, href: m[2]! } : undefined
    })() : undefined
    const block = renderAsk({ key: p.place, msg: ai.id, q: user.text ?? '', a: ai.text ?? '', ...(ai.by ? { by: ai.by } : {}), ...(o.quote ? { quote: o.quote.text } : {}), ...(src ? { src } : {}) }, record)
    await atomicWrite(abs, appendTail(md, block))
    await git.commitPaths(p.root, [record], `AI：问答记进上课记录（${(user.text ?? '').slice(0, 30)}）`).catch((e: unknown) => {
      if (!(e instanceof git.GitError)) throw e
    })
  }

  private confirm(o: MeetAsk, put: (s: ToolStep) => void, raw: { id: string; label: string; code?: string; kind: string }): Promise<boolean> {
    const s = raw.code && raw.label.includes(raw.code) ? { id: raw.id, label: raw.label, kind: raw.kind } : raw
    put({ id: s.id, label: s.label, ...(s.code ? { code: s.code } : {}), status: 'ask' })
    o.onEvent({ type: 'ask', ask: { id: s.id, label: s.label, ...(s.code ? { code: s.code } : {}), kind: s.kind } })
    return new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        this.waits.delete(s.id)
        o.signal.removeEventListener('abort', no)
        o.onEvent({ type: 'asked', id: s.id })
        resolve(ok)
      }
      const no = () => done(false)
      if (o.signal.aborted) return no()
      this.waits.set(s.id, done)
      o.signal.addEventListener('abort', no)
    })
  }
}

/** 引用那句的时间照字幕的写法（课上钟点，课后开始后多久） */
function clockSaid(ctx: AskCtx, at: number): string {
  if (ctx.live) {
    const d = new Date(at)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  const s = Math.max(0, Math.floor((at - ctx.session.startedAt) / 1000))
  const h = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

/** 会话接不上时补在前面的最近几轮（不翻：给 AI 的话） */
function historyText(msgs: readonly StoredMsg[], keep = 8): string {
  const out: string[] = []
  for (const m of msgs.slice(-keep)) {
    if (m.role === 'user') out.push(`用户：${m.text ?? ''}${m.mats?.length ? `（引用：${m.mats.map((x) => (x.kind === 'quote' ? x.text : '图')).join('；').slice(0, 200)}）` : ''}`)
    else out.push(m.error ? '你：（这一问没答上）' : `你：${(m.text ?? '').slice(0, 1500)}`)
  }
  return out.length ? `之前聊过的（这一段对话最近几轮）：\n${out.join('\n')}` : ''
}

export { RECORD_TAIL }
