/**
 * Claude Code（claude -p --output-format stream-json --include-partial-messages）吐的一行行里，一问的正文怎么拼。
 * 跑 claude -p 的两处共用这一份：claude-proc.ts（画布笔记的 AI 对话、读 PDF，ParaRead 的 AI 问答）和 ParaRead 的
 * main/claudeCode.ts（解释、翻译、讲解……）。两件事（task-615my，2.1.346 + Opus 5.5 真跑核过）：
 *
 * 1. 漏出来的开头：偶尔一条回答先出一小段字、再出想的块，然后才是正文，或者想完就结束、一个正文字都没有。
 *    那一小段是模型把自己的档位标记写成了字（录到的原样：「ել<reasoning_effort>5</reasoning_effort>」「ad<thinking_mode> </thinking_mode>」），
 *    ParaRead 里同样的「解释」十几次有 3 次。一问的第一条消息第一块是字、这条消息还没出过想的块时先扣着（最多 HOLD 个字），
 *    后面跟着出了想的块就扔掉，没跟（这一问没想、直接答）就照常给出去。扣着的那一会儿界面上晚一点出字。
 * 2. 中途断了：流断了、到了输出上限，Claude Code 自己往对话里补一条 isSynthetic 的用户消息
 *    （「Your response above was cut off mid-stream. Resume directly…」「Output token limit hit. Resume directly…」），模型再答一轮。
 *    补的那句不给；两轮照顺序接上，中间不加空行（接着写的是从断的地方往下写）；接着写的那一轮又从头写起
 *    （开头和断掉那一轮的开头一样）时 final() 只留新的那一轮。断掉的那一轮已经给出去了：界面在一问答完时换成 final() 的字。
 */

/** stream-json 里这里用得到的几样 */
export interface ClaudeTextLine {
  type?: string
  isSynthetic?: boolean
  isReplay?: boolean
  event?: { type?: string; delta?: { type?: string; text?: string }; content_block?: { type?: string } }
}

/** 一问第一条消息开头先扣着的字最多这么多：漏出来的那一小段都在 50 字以内，正经的开头超过它就照常往外给 */
export const HOLD = 200
/** 接着写的那一轮和断掉那一轮开头这么多个字一样：算从头又写了一遍 */
const SAME_START = 6

export class ClaudeText {
  /** 给出去的字（界面上显示的） */
  shown = ''
  /** Claude Code 补过几次「接着写」 */
  cuts = 0
  /** 扔掉过几段漏出来的开头 */
  dropped = 0
  /** 扣着的字；null 是没在扣 */
  private held: string | null = null
  /** 扣着的那一块前面要接的空行 */
  private heldSep = ''
  /** 这一问的第几条消息 */
  private messages = 0
  /** 这条消息出过块 / 出过想的块 */
  private started = false
  private thought = false
  /** 下一块字是接着断掉的那一轮写的：前面不加空行 */
  private joinNext = false
  /** 这条消息的字从 shown 的哪里开始；断掉那一轮、接着写那一轮从哪里开始 */
  private msgStart = 0
  private cutStart = -1
  private contStart = -1

  constructor(private emit: (delta: string) => void = () => undefined) {}

  line(m: ClaudeTextLine): void {
    if (m.type === 'user' && m.isSynthetic && !m.isReplay) return this.synthetic()
    if (m.type !== 'stream_event' || !m.event) return
    const ev = m.event
    if (ev.type === 'message_start') {
      this.flush()
      this.messages++
      this.started = this.thought = false
      this.msgStart = this.shown.length
      if (this.joinNext) this.contStart = this.shown.length
      return
    }
    if (ev.type === 'content_block_start') {
      const kind = ev.content_block?.type
      if (kind === 'thinking' || kind === 'redacted_thinking') {
        // 先出的那一小段字后面跟着想的块：是漏出来的标记，不是回答
        if (this.held !== null) {
          this.held = null
          this.dropped++
        }
        this.thought = true
      } else this.flush()
      if (kind === 'text') {
        const sep = this.shown && !this.joinNext ? '\n\n' : ''
        this.joinNext = false
        if (this.messages === 1 && !this.started && !this.thought) {
          this.held = ''
          this.heldSep = sep
        } else if (sep) this.put(sep)
      }
      this.started = true
      return
    }
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
      if (this.held === null) return this.put(ev.delta.text)
      this.held += ev.delta.text
      if (this.held.length > HOLD) this.flush()
      return
    }
    if (ev.type === 'message_stop') this.flush()
  }

  /** 一问答完：整段的字（接着写的那一轮从头又写了一遍时只留它） */
  final(): string {
    this.flush()
    if (this.cutStart < 0 || this.contStart < 0) return this.shown
    const cut = this.shown.slice(this.cutStart, this.contStart).trim()
    const cont = this.shown.slice(this.contStart).trimStart()
    const k = Math.min(SAME_START, cut.length)
    if (k >= 2 && cont.startsWith(cut.slice(0, k))) return this.shown.slice(0, this.cutStart) + cont
    return this.shown
  }

  private synthetic() {
    this.flush()
    this.cuts++
    this.cutStart = this.msgStart
    this.contStart = -1
    this.joinNext = true
  }

  private flush() {
    if (this.held === null) return
    const s = this.held ? this.heldSep + this.held : ''
    this.held = null
    if (s) this.put(s)
  }

  private put(d: string) {
    this.shown += d
    this.emit(d)
  }
}
