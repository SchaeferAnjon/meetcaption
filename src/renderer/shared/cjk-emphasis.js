/*
 * 中文标点挨着 ** 也能加粗、挨着 ~~ 也出删除线（画布笔记 task-87ztb）：「**下一步：**读」「**一半。**基础」「~~删掉。~~后面」画出来，不再露出记号。
 * 普通脚本，挂在 window.cjkEmphasis（Node 里 import 后在 globalThis.cjkEmphasis）。主窗口（control/core.js）和图文版课堂笔记
 * （main/class/notesHtml.js）的 marked 都 use 它的 marked 扩展。
 *
 * marked 照 CommonMark 判断一串 * / _ 能不能开、能不能关：结束的 ** 前面是标点、后面紧跟汉字就关不上。
 * emphasisFlags 是画布笔记 packages/format/src/emphasis.ts 的 JS 抄本（markdown-cjk-friendly 修订，规则只那一份；
 * 公开仓库没有那个包，所以抄一份），两边逐项对照的测试在 packages/format/test/emphasis-mc.test.ts。
 * marked 扩展只接「一样长的一对」（* 对 *、** 对 **、*** 对 ***）：开得了、往后找到关得了的那一串就画；别的（长短不一、找不到）交回 marked 自己认。
 */
;(function (root) {
  'use strict'

  const CJK =
    /^[ᄀ-ᇿ₩〈-〉☰-☷⚊-⚏⺀-⺙⺛-⻳⼀-⿕⿰-〾ぁ-ゖ゙-ヿㄅ-ㄯㄱ-ㆎ㆐-㇥㇯-㈞㈠-㉇㉐-ꒌ꒐-꓆ꥠ-ꥼ가-힣ힰ-ퟆퟋ-ퟻ豈-﫿︐-︙︰-﹒﹔-﹦﹨-﹫！-ﾾￂ-ￇￊ-ￏￒ-ￗￚ-ￜ￠-￦￨-￮\u{16fe0}-\u{16fe4}\u{16ff0}-\u{16ff6}\u{17000}-\u{18cda}\u{18cff}-\u{18d20}\u{18d80}-\u{18df2}\u{18e00}-\u{19191}\u{191a0}-\u{191d2}\u{1aff0}-\u{1aff3}\u{1aff5}-\u{1affb}\u{1affd}-\u{1affe}\u{1b000}-\u{1b128}\u{1b132}\u{1b150}-\u{1b152}\u{1b155}\u{1b164}-\u{1b168}\u{1b170}-\u{1b2fb}\u{1d300}-\u{1d356}\u{1d360}-\u{1d376}\u{1f1ae}\u{1f200}\u{1f202}\u{1f210}-\u{1f219}\u{1f21b}-\u{1f22e}\u{1f230}-\u{1f231}\u{1f237}\u{1f23b}\u{1f240}-\u{1f248}\u{1f260}-\u{1f265}\u{1f7da}\u{20000}-\u{3fffd}]/u
  const PUNCT = /^[\p{P}\p{S}]/u
  const SPACE = /^[\t\n\f\r\p{Zs}]/u

  const sideOf = (ch) => (ch ? { space: SPACE.test(ch), punct: PUNCT.test(ch), cjk: CJK.test(ch), ivs: false } : { space: true, punct: false, cjk: false, ivs: false })

  function before(text) {
    const cps = Array.from(text.slice(-4))
    const last = cps[cps.length - 1] ?? ''
    const cp = last.codePointAt(0) ?? 0
    if (cp >= 0xe0100 && cp <= 0xe01ef) return { space: false, punct: false, cjk: false, ivs: true }
    if (cp >= 0xfe00 && cp <= 0xfe0e) {
      const base = cps[cps.length - 2] ?? ''
      if (cp === 0xfe01 && /^[‘’“”]$/.test(base)) return { space: false, punct: true, cjk: true, ivs: false }
      return sideOf(base)
    }
    return sideOf(last)
  }

  /** 一串 *、_ 或 ~ 能不能开、能不能关（~ 是 GFM 删除线，照 * 算）：pre 是记号前面的字，post 是后面的字；空串是行首、行尾 */
  function emphasisFlags(pre, post, marker) {
    const b = before(pre)
    const a = sideOf(Array.from(post.slice(0, 2))[0] ?? '')
    const bNonCjkPunct = b.punct && !b.cjk
    const aNonCjkPunct = a.punct && !a.cjk
    const left = !a.space && (!aNonCjkPunct || b.space || bNonCjkPunct || b.cjk || b.ivs)
    const right = !b.space && (!bNonCjkPunct || a.space || aNonCjkPunct || a.cjk)
    if (marker !== '_') return { open: left, close: right }
    return { open: left && (!right || b.punct), close: right && (!left || a.punct) }
  }

  /**
   * marked 的 emStrong 换成这一个：认不了的返回 false，交回 marked 自己的。
   * maskedSrc 是整段（代码、链接里的字盖掉了），src 是从这串记号起到段尾；prevChar 是前一截字的最后一个字，前面不是字时是空串，这时看整段里记号前面那几个
   */
  function emStrong(src, maskedSrc, prevChar = '') {
    const m = src[0]
    if (m !== '*' && m !== '_') return false
    const off = maskedSrc.length - src.length
    const masked = maskedSrc.slice(off)
    let n = 0
    while (src[n] === m) n++
    if (n > 3 || (off > 0 && maskedSrc[off - 1] === m)) return false
    if (!emphasisFlags(prevChar || maskedSrc.slice(Math.max(0, off - 4), off), src.slice(n, n + 2), m).open) return false
    for (let i = n; i < masked.length; i++) {
      if (masked[i] !== m || masked[i - 1] === m) continue
      let r = 0
      while (masked[i + r] === m) r++
      const f = emphasisFlags(src.slice(Math.max(0, i - 4), i), src.slice(i + r, i + r + 2), m)
      // 中间又有一串只能开的同样长的记号：CommonMark 让后面的关跟它配对，交回 marked
      if (r === n && f.open && !f.close) return false
      if (r === n && f.close) {
        const text = src.slice(n, i)
        if (!text.trim()) return false
        const raw = src.slice(0, i + n)
        // ***粗斜*** 画成斜体套加粗（同 CommonMark 的 <em><strong>）
        if (n === 3) return { type: 'em', raw, text: raw.slice(1, -1), tokens: [{ type: 'strong', raw: raw.slice(1, -1), text, tokens: this.lexer.inlineTokens(text) }] }
        return { type: n === 2 ? 'strong' : 'em', raw, text, tokens: this.lexer.inlineTokens(text) }
      }
      i += r - 1
    }
    return false
  }

  /** marked 的 del（GFM 删除线，~ 或 ~~）换成这一个：同 emStrong，认不了的交回 marked */
  function del(src, maskedSrc, prevChar = '') {
    if (src[0] !== '~') return false
    const off = maskedSrc.length - src.length
    const masked = maskedSrc.slice(off)
    let n = 0
    while (src[n] === '~') n++
    if (n > 2 || (off > 0 && maskedSrc[off - 1] === '~')) return false
    if (!emphasisFlags(prevChar || maskedSrc.slice(Math.max(0, off - 4), off), src.slice(n, n + 2), '~').open) return false
    for (let i = n; i < masked.length; i++) {
      if (masked[i] !== '~' || masked[i - 1] === '~') continue
      let r = 0
      while (masked[i + r] === '~') r++
      const f = emphasisFlags(src.slice(Math.max(0, i - 4), i), src.slice(i + r, i + r + 2), '~')
      if (r === n && f.open && !f.close) return false
      if (r === n && f.close) {
        const text = src.slice(n, i)
        if (!text.trim()) return false
        return { type: 'del', raw: src.slice(0, i + n), text, tokens: this.lexer.inlineTokens(text) }
      }
      i += r - 1
    }
    return false
  }

  root.cjkEmphasis = { emphasisFlags, marked: { tokenizer: { emStrong, del } } }
})(typeof window !== 'undefined' ? window : globalThis)
