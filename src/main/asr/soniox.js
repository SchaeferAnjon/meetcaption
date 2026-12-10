import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { t } from '../i18n.js'

// Soniox 实时识别（stt-rt-v5）：wss://stt-rt.soniox.com/transcribe-websocket，60 种语言，按连接时长计费。
// 音频一直送（含静音，和豆包一样），Soniox 自己断句：<end> 之前的字是一句。每条回复里 is_final 的字是新定稿的，
// 不是 final 的是这一刻还没定的尾巴（每次整段替换）。字的 start_ms / end_ms 相对这条连接收到的第一个样本。
//
// Key 两种来法：自带 Key（key）；会员（getKey）每条连接向我们的服务器换一把临时 Key：只能用一次，
// 连上以后最长连 maxMs，到点 Soniox 断开（403）。快到点时在下一个句末换一条新连接，旧的收尾关掉。
// getKey 抛出带 code 的错（exhausted / idle / ended）时不再重连，发 'member' 交给上层换本地识别或暂停；
// 服务器说连接太多、太频繁（too-many / too-fast）照常退避重连，等前面的 Key 过期腾出来。
//
// 断线不丢字：留最近 60 秒送出的音频；新连接从最后一个定稿的字的终点补发。这一句里已经定稿的字当这一句的定稿发出去，
// 没定稿的尾巴新连接重新认；一个字都没定稿的这一句作废（'drop'）。
// 断线要发现得快：每 2 秒 ping 一次，6 秒既没回消息也没回 pong 就当断了（送着音频时 Soniox 大约每秒回一条，静音也回）。
//
// 握手成功不等于连好了：服务器有时接受连接又马上断开（限流、故障）。连上不到 STABLE_MS 就断的算失败：重连的间隔照样 0、1、2、4…秒
// 往上退（最多 15 秒，本地识别接手时 5 秒），也不发「重新连上」，让上面的换本地识别照常数 4 秒；连上够久了才清零。
//
// 断线期间本地识别接手（fallback.js）：hold() 之后连上的连接先不送音频，只发 keepalive，发 'online'；
// 本地识别交回时 resumeFrom(样本序号) 从那里补发，接着正常送。
//
// 分说话人（diarize）：开 enable_speaker_diarization，每个字带 Soniox 的说话人编号（"1"、"2"…，每条连接从 1 重来）。
// 定稿的字换了人就在那里断成两句；partial / final 多带 speaker（这一句定稿的字的编号，还没有定稿的字时取尾巴里第一个字的）
// 和 conn（第几条连接），引擎靠 conn 知道编号重新开始了（diarize.js 把新连接的编号对回之前的人）。
// Soniox 说端点检测会降低分人的准度，但它给的句末是断句的主要依据（翻译、笔记都等定稿），所以照开。
// 2026-11-17 实测（say 的三种声音、98 秒课堂对话）：开着端点检测 13 句里 2 句短句标错了人；关掉时全对，但一个句末都没有。

const RATE = 16000
const KEEP_SAMPLES = RATE * 60
// Soniox 有时整条连接都不给句尾（<end>）：重连、会员换 Key 后接着补发的那条连接，一开头就是一串补发的话，之后再也不断句，
// 一句话越拉越长、一直不定稿，翻译和笔记都等着（2026-11-17 实测：重连后 60 秒没断过一次句；不掐断时每 13 秒断一次）。
// 后备：一句已经超过 SPLIT_AFTER_MS，定稿的字刚好写到句号问号叹号，就在这里自己断开：前面这句定稿，后面的字算下一句。
// 不靠「后面没有还在认的字」判断停顿：Soniox 定稿比说话慢一两秒，句号定下来时下一句的开头早就在尾巴里了
const SPLIT_AFTER_MS = 8000
// 数字后面的点不算：「0.001」Soniox 常分成「0.」「001」两个字，在「0.」处断会把一个数切成两句（2026-11-17 实测）
const SENTENCE_END = /(?:[?!。？！]|(?<!\d)\.)["'”’)）]?$/
const WORDY = /[\p{L}\p{N}]/u // 只在有字的 token 上按换人断句：单独的标点、空格跟着前一句
const ROTATE_BEFORE_MS = 90_000 // 离 Key 到点不到这么久，就在下一个句末换连接
const FORCE_BEFORE_MS = 20_000 // 到这时还没等到句末（一直有人在说）：让 Soniox 把手上的字都定稿（finalize），定完就换
const DEAD_AFTER_MS = 20_000 // 送着音频、这么久一条回复都没有，当连接死了
const SILENT_AFTER_MS = 6_000 // 这么久既没回消息也没回 pong：网断了
const STABLE_MS = 3_000 // 连上这么久没断，才算真的连好了：重连间隔清零、才发「重新连上」。比换本地识别的 4 秒（fallback.js）短，闪断后接上的不会被换走
const KEEPALIVE_MS = 5_000 // 挂着不送音频时隔多久发一次 keepalive（Soniox 20 秒收不到就断开）
// 会员服务器不再给 Key 的几种情况（错误码 → 交给上层的类型）
const MEMBER_STOPS = { exhausted: 'exhausted', idle: 'idle', ended: 'ended', 'bad-session': 'ended' }

class FatalError extends Error {}

/** 项目语言 → Soniox 的 language_hints。中英混说给两个；其他语言给一个（不设 strict，夹的英文照样认）。 */
export function sonioxHints(language) {
  if (!language || language === 'auto' || language === 'zh') return ['zh', 'en']
  return [language === 'zh-Hant' ? 'zh' : language]
}

function describe(code, message) {
  if (code === 401) return `Soniox 的 Key 无效（401）：${message}`
  if (code === 402) return `Soniox 账户余额不足（402）：${message}`
  if (code === 400) return `Soniox 拒绝了识别参数（400）：${message}`
  return `Soniox 出错（${code}）：${message}`
}

export class SonioxStreamASR extends EventEmitter {
  sampleRate = RATE
  gated = false

  /**
   * key：自带的 Soniox Key；getKey：async () => { key, maxMs, model? }（会员）。两个给一个。
   * language：项目「对方说的语言」；context：项目背景（≤ 2000 字）；hotwords：术语。
   */
  constructor({ key = '', getKey = null, language = 'auto', context = '', hotwords = [], model = 'stt-rt-v5', url = 'wss://stt-rt.soniox.com/transcribe-websocket', diarize = false, timing = {} }) {
    super()
    this.opts = { key, getKey, language, context, hotwords, model, url, diarize }
    this.tm = { rotateBeforeMs: ROTATE_BEFORE_MS, forceBeforeMs: FORCE_BEFORE_MS, deadAfterMs: DEAD_AFTER_MS, silentAfterMs: SILENT_AFTER_MS, keepaliveMs: KEEPALIVE_MS, stableMs: STABLE_MS, watchMs: 2000, ...timing }
    this.conn = null
    this.closing = false
    this.history = [] // [{ at: 这一路的样本序号, buf }]，最近 60 秒
    this.sent = 0 // 这一路一共送了多少样本
    this.finalEnd = 0 // 上一句定稿在这一路音频里的终点（样本序号）
    this.retries = 0
    this.flaps = 0 // 连着几条连接是连上不久就断的；连够久的一条清零
    this.retryTimer = null
    this.seq = 0
    this.standby = false // 本地识别接手中：新连接连上后先挂着
  }

  connect() {
    return this.#open(0).ready
  }

  sendAudio(buf) {
    this.history.push({ at: this.sent, buf })
    this.sent += buf.length / 2
    while (this.history.length > 1 && this.sent - this.history[1].at > KEEP_SAMPLES) this.history.shift()
    const c = this.conn
    if (c?.open && !c.held && c.ws.readyState === WebSocket.OPEN) c.ws.send(buf)
  }

  /** 连着、在正常送音频 */
  get online() {
    return Boolean(this.conn?.open && !this.conn.held && !this.conn.retired)
  }

  /** 连着，而且不是接上又断、断了又接上的那种 */
  get steady() {
    return this.online && this.flaps === 0
  }

  /** 本地识别接手：之后连上的连接先挂着不送音频，发 'online' 等 resumeFrom。 */
  hold() {
    this.standby = true
  }

  /** 还没认的音频：从最后一个定稿的字的终点（最多往回 60 秒）到现在。{ from: 样本序号, bufs } */
  pendingAudio() {
    const from = Math.max(this.finalEnd, this.history[0]?.at ?? this.sent)
    return { from, bufs: this.#since(from) }
  }

  /** 本地识别交回：从样本序号 pos 起补发（之前的本地已经认了），之后照常送。连接还没连上的，连上后从这里补发。 */
  resumeFrom(pos) {
    this.standby = false
    this.finalEnd = Math.min(this.sent, Math.max(this.finalEnd, pos, this.history[0]?.at ?? this.sent))
    const c = this.conn
    if (!c || c.retired) return
    if (c.held) {
      c.held = false
      c.base = this.finalEnd
      c.lastMsgAt = Date.now()
      this.#replay(c)
    } else if (!c.open) c.base = this.finalEnd
  }

  async close() {
    this.closing = true
    clearTimeout(this.retryTimer)
    const c = this.conn
    this.conn = null
    if (c) clearTimeout(c.stableTimer)
    if (!c) return
    await this.#retire(c, 3000)
  }

  // ---------- 连接 ----------

  // from：新连接从这一路音频的哪个样本开始补发
  #open(from) {
    const conn = { id: ++this.seq, ws: null, open: false, held: false, base: from, seg: this.#newSeg(), lastMsgAt: Date.now(), aliveAt: Date.now(), keptAt: 0, rotateAt: Infinity, forceAt: Infinity, finalizing: false, retired: false }
    this.conn = conn
    conn.ready = (async () => {
      let key = this.opts.key
      if (this.opts.getKey) {
        const k = await this.opts.getKey()
        key = k.key
        // Key 短（这一场快到点时只给剩下的时间）也至少用到四分之三再换，免得一连上就换
        conn.rotateAt = Date.now() + Math.max(k.maxMs - this.tm.rotateBeforeMs, k.maxMs * 0.75)
        conn.forceAt = Math.max(Date.now() + k.maxMs - this.tm.forceBeforeMs, conn.rotateAt)
      }
      if (!key) throw new FatalError(t('未填写 Soniox 的 API Key，请在「设置 → 语音识别」中填写'))
      await new Promise((resolve, reject) => {
        const ws = new WebSocket(this.opts.url, { headers: { Authorization: `Bearer ${key}` }, handshakeTimeout: 15_000 })
        conn.ws = ws
        ws.on('unexpected-response', (_req, res) => reject(new Error(t(`连接 Soniox 失败（HTTP {0}）`, res.statusCode))))
        ws.on('error', (e) => (conn.open ? this.#lost(conn, e) : reject(e)))
        ws.on('open', () => {
          ws.send(JSON.stringify(this.#config(conn)))
          conn.open = true
          conn.lastMsgAt = conn.aliveAt = conn.keptAt = conn.openAt = Date.now()
          if (this.standby) conn.held = true
          else this.#replay(conn)
          resolve()
        })
        ws.on('message', (m) => this.#onMessage(conn, m))
        ws.on('pong', () => (conn.aliveAt = Date.now()))
        ws.on('close', (code) => {
          if (!conn.open) reject(new Error(t(`Soniox 断开了连接（{0}）`, code)))
          else this.#lost(conn, new Error(t(`连接断开（{0}）`, code)))
        })
      })
      conn.watch = setInterval(() => {
        if (conn.retired || !conn.open || conn.ws.readyState !== WebSocket.OPEN) return
        const now = Date.now()
        if (now - conn.aliveAt > this.tm.silentAfterMs) return this.#lost(conn, new Error(t('网络断了，Soniox 没有回应')))
        if (!conn.held && now - conn.lastMsgAt > this.tm.deadAfterMs) return this.#lost(conn, new Error(t('Soniox 长时间无响应')))
        conn.ws.ping()
        if (conn.held && now - conn.keptAt >= this.tm.keepaliveMs) {
          conn.keptAt = now
          conn.ws.send(JSON.stringify({ type: 'keepalive' }))
        }
      }, this.tm.watchMs)
    })()
    return conn
  }

  #config(conn) {
    const { model, language, context, hotwords } = this.opts
    const cfg = {
      model,
      audio_format: 'pcm_s16le',
      sample_rate: RATE,
      num_channels: 1,
      language_hints: sonioxHints(language),
      enable_endpoint_detection: true,
      max_endpoint_delay_ms: 1000,
      client_reference_id: `meetcaption-${conn.id}`,
    }
    if (this.opts.diarize) cfg.enable_speaker_diarization = true
    const terms = hotwords.filter(Boolean).slice(0, 100)
    const text = String(context ?? '').trim().slice(0, 2000)
    if (terms.length || text) cfg.context = { ...(text ? { text } : {}), ...(terms.length ? { terms } : {}) }
    return cfg
  }

  // 还留着的音频里从样本序号 pos 起的部分
  #since(pos) {
    const bufs = []
    for (const h of this.history) {
      const end = h.at + h.buf.length / 2
      if (end <= pos) continue
      const skip = Math.max(0, pos - h.at)
      bufs.push(skip ? h.buf.subarray(skip * 2) : h.buf)
    }
    return bufs
  }

  // 从 conn.base 起补发还留着的音频（新连接接着上一条没认完的地方）
  #replay(conn) {
    for (const b of this.#since(conn.base)) conn.ws.send(b)
  }

  // 这条连接没了（断网、Key 到点、服务端出错）：定稿的字先发出去，从最后一个定稿的字的终点开新连接
  #lost(conn, err) {
    if (conn.retired || conn !== this.conn || this.closing) return
    this.#drop(conn)
    if (err instanceof FatalError) return this.emit('fatal', err)
    if (conn.open) {
      if (Date.now() - conn.openAt >= this.tm.stableMs) this.flaps = this.retries = 0
      else this.flaps++
    }
    this.emit('status', 'reconnecting')
    // 本地识别接手时最多 5 秒试一次：网络一好就能尽快换回云端
    const delay = this.retries === 0 ? 0 : Math.min(this.standby ? 5000 : 15_000, 1000 * 2 ** (this.retries - 1))
    this.retries++
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => this.#reconnect(), delay)
  }

  #reconnect() {
    if (this.closing) return
    const oldest = this.history[0]?.at ?? this.sent
    const next = this.#open(Math.max(this.finalEnd, oldest))
    next.ready.then(
      () => {
        const announce = () => this.emit('status', next.held ? 'online' : 'ready')
        if (!this.flaps) return announce()
        // 前面几条连上不久就断了：这一条也要连够 stableMs 才算数
        next.stableTimer = setTimeout(() => {
          if (next !== this.conn || next.retired || !next.open) return
          this.flaps = this.retries = 0
          announce()
        }, Math.max(0, this.tm.stableMs - (Date.now() - next.openAt)))
      },
      (e) => {
        if (MEMBER_STOPS[e.code]) return this.#memberStop(next, MEMBER_STOPS[e.code])
        if (e instanceof FatalError) return this.emit('fatal', e)
        this.#lost(next, e)
      },
    )
  }

  // 会员 Key 快到点：刚好一句说完、下一句还没开口时换新连接。旧连接直接关掉，不等它收尾：
  // 它手上没有没定稿的字，之后送来的音频新连接会从上一句定稿的终点补发（旧连接再认一遍会重复）
  #rotate(conn) {
    if (conn !== this.conn) return
    conn.retired = true
    clearInterval(conn.watch)
    clearTimeout(conn.stableTimer)
    conn.ws?.terminate()
    this.#reconnect()
  }

  async #retire(conn, waitMs) {
    conn.retired = true
    clearInterval(conn.watch)
    const ws = conn.ws
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send('')
      await new Promise((r) => {
        const t = setTimeout(r, waitMs)
        ws.once('close', () => (clearTimeout(t), r()))
      })
    }
    this.#finishSeg(conn)
    ws?.terminate()
  }

  #memberStop(conn, type) {
    this.#drop(conn)
    this.emit('member', type)
  }

  // ---------- 结果 ----------

  #newSeg() {
    return { key: `sx${this.seq}-${Math.random().toString(36).slice(2, 8)}`, text: '', tail: '', start: null, end: null, speaker: null, tailSpeaker: null }
  }

  // 分说话人时 partial / final 多带的两项：这一句是谁说的（Soniox 的编号）、编号是哪条连接给的
  #who(conn, seg) {
    if (!this.opts.diarize) return {}
    return { speaker: seg.speaker ?? seg.tailSpeaker ?? null, conn: conn.id }
  }

  #span(conn, seg) {
    if (seg.start == null) return null
    const baseMs = (conn.base * 1000) / RATE
    return { start: baseMs + seg.start, end: baseMs + seg.end }
  }

  #onMessage(conn, raw) {
    conn.lastMsgAt = conn.aliveAt = Date.now()
    let m
    try {
      m = JSON.parse(raw)
    } catch {
      return
    }
    if (m.error_code) {
      const msg = describe(m.error_code, m.error_message ?? '')
      // 403：临时 Key 的时长到了；408/413/429/5xx：换连接再来。400/401/402 自带 Key 时没法自己好
      const fatal = !this.opts.getKey && [400, 401, 402].includes(m.error_code)
      return this.#lost(conn, fatal ? new FatalError(msg) : new Error(msg))
    }
    const seg = conn.seg
    // 每条回复带着这一刻全部没定稿的字：上一条的尾巴作废（其中定下来的这条里会作为 final 再来）
    seg.tail = ''
    let tail = ''
    let tailSpeaker = null
    for (const t of m.tokens ?? []) {
      if (t.text === '<end>' || t.text === '<fin>') {
        this.#finishSeg(conn)
        continue
      }
      // 定稿的字换了人：前面这句到此为止，这个字起是下一句
      if (this.opts.diarize && t.is_final && t.speaker != null && WORDY.test(t.text)) {
        const cur = conn.seg
        if (cur.speaker != null && cur.speaker !== t.speaker && cur.text.trim()) this.#finishSeg(conn)
        conn.seg.speaker ??= t.speaker
      }
      const s = conn.seg
      if (t.start_ms != null) {
        s.start ??= t.start_ms
        s.end = Math.max(s.end ?? 0, t.end_ms ?? t.start_ms)
      }
      if (t.is_final) {
        s.text += t.text
        if (t.end_ms != null) s.fend = t.end_ms
        if (t.end_ms != null) this.finalEnd = Math.max(this.finalEnd, conn.base + Math.round((t.end_ms * RATE) / 1000))
        if (s.fend != null && s.fend - s.start >= SPLIT_AFTER_MS && SENTENCE_END.test(s.text.trimEnd())) this.#finishSeg(conn)
      } else {
        tail += t.text
        if (t.speaker != null && WORDY.test(t.text)) tailSpeaker ??= t.speaker
      }
    }
    const cur = conn.seg
    cur.tail = tail
    cur.tailSpeaker = tailSpeaker
    const shown = (cur.text + cur.tail).trim()
    // stable：已经定稿（is_final）的那一截，是 shown 的开头，之后只会往后接、不会再改。引擎拿它判断一句话是不是已经说完。
    // 字没变、只是尾巴里的字变成了定稿，也要再发一次（stable 变长了）
    const stable = cur.text.trim()
    const who = this.#who(conn, cur)
    if (shown && (cur !== seg || shown !== seg.shown || stable !== seg.stable || who.speaker !== seg.shownSpeaker)) {
      cur.shown = shown
      cur.stable = stable
      cur.shownSpeaker = who.speaker
      this.emit('partial', { key: cur.key, text: shown, stable, span: this.#span(conn, cur), ...who })
    }
    if (m.finished) this.#finishSeg(conn)
    const idle = conn.seg.text === '' && conn.seg.tail === ''
    if (conn.retired || Date.now() < conn.rotateAt) return
    if (idle) this.#rotate(conn)
    else if (Date.now() > conn.forceAt && !conn.finalizing) {
      conn.finalizing = true
      conn.ws.send(JSON.stringify({ type: 'finalize' }))
    }
  }

  // 一句说完（<end>）：定稿的字发 final；只剩没定稿的尾巴（连接收尾时）也当定稿
  #finishSeg(conn) {
    const seg = conn.seg
    const text = (seg.text + seg.tail).trim()
    if (text) this.emit('final', { key: seg.key, text, span: this.#span(conn, seg), ...this.#who(conn, seg) })
    conn.seg = this.#newSeg()
  }

  // 连接不要了：这一句定稿的部分发 final，没定稿的尾巴不要（新连接从 finalEnd 重新认）；一个字都没定稿就作废
  #drop(conn) {
    conn.retired = true
    clearInterval(conn.watch)
    clearTimeout(conn.stableTimer)
    const seg = conn.seg
    const text = seg.text.trim()
    if (text) this.emit('final', { key: seg.key, text, span: this.#span(conn, { start: seg.start, end: seg.fend ?? seg.end }), ...this.#who(conn, seg) })
    else if (seg.shown) this.emit('drop', { key: seg.key })
    conn.seg = this.#newSeg()
    conn.ws?.terminate()
  }
}
