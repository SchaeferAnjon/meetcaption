// 中文标点挨着 ** 也能加粗、挨着 ~~ 也出删除线（画布笔记 task-87ztb）：主窗口的 marked 和图文版课堂笔记都 use shared/cjk-emphasis.js。
// 规则是画布笔记 packages/format/src/emphasis.ts 的 JS 抄本，逐项对照在那边的 test/emphasis-mc.test.ts（公开仓库没有那个包）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { Marked } from 'marked'
import { renderNotesHtml } from '../src/main/class/notesHtml.js'
await import('../src/renderer/shared/cjk-emphasis.js')

const md = new Marked({ gfm: true })
md.use(globalThis.cjkEmphasis.marked)

const CJK = [
  ['**离跑出第一组结果大概走了一半。**基础够了', '离跑出第一组结果大概走了一半。'],
  ['**下一步：**读 14 ASCERTAIN', '下一步：'],
  ['看**（全角括号）**里', '（全角括号）'],
  ['这是**「直角引号」**里', '「直角引号」'],
  ['这是**“弯引号”**里', '“弯引号”'],
  ['**为什么？**因为', '为什么？'],
  ['**注意！**这里', '注意！'],
  ['**说到这里……**后面', '说到这里……'],
  ['**第一，**然后', '第一，'],
  ['**甲、**乙', '甲、'],
  ['**Note：**中文', 'Note：'],
]

test('中文标点挨着 ** 也加粗、斜体，不露 *', () => {
  for (const [s, inner] of CJK) {
    assert.equal(md.parseInline(s).includes(`<strong>${inner}</strong>`), true, s)
    assert.doesNotMatch(md.parseInline(s), /\*/, s)
    const it = s.replace(/\*\*/g, '*')
    assert.equal(md.parseInline(it).includes(`<em>${inner}</em>`), true, it)
  }
  assert.equal(md.parseInline('***粗斜。***后'), '<em><strong>粗斜。</strong></em>后')
  assert.equal(md.parseInline('**自主神经系统（ANS）**启动 → 其中的**交感神经**兴奋'), '<strong>自主神经系统（ANS）</strong>启动 → 其中的<strong>交感神经</strong>兴奋')
  assert.equal(md.parseInline('`**a。**b` 和 **下一步：**读'), '<code>**a。**b</code> 和 <strong>下一步：</strong>读')
})

test('中文标点挨着 ~~ 也出删除线，GFM 原来的照旧', () => {
  for (const [s, inner] of CJK) {
    const st = s.replace(/\*\*/g, '~~')
    assert.equal(md.parseInline(st).includes(`<del>${inner}</del>`), true, st)
    assert.doesNotMatch(md.parseInline(st), /~/, st)
  }
  assert.equal(md.parseInline('~~foo~~bar'), '<del>foo</del>bar')
  assert.equal(md.parseInline('a~~"foo"~~'), 'a~~&quot;foo&quot;~~')
  assert.equal(md.parseInline('~~ foo ~~'), '~~ foo ~~')
  assert.equal(md.parseInline('**粗。**和~~删。~~后'), '<strong>粗。</strong>和<del>删。</del>后')
})

test('CommonMark 原来的结果不变', () => {
  assert.equal(md.parseInline('**foo**bar'), '<strong>foo</strong>bar')
  assert.equal(md.parseInline('__foo__bar'), '__foo__bar')
  assert.equal(md.parseInline('a**"foo"**'), 'a**&quot;foo&quot;**')
  assert.equal(md.parseInline('2 ** 3 ** 2'), '2 ** 3 ** 2')
  assert.equal(md.parseInline('**Next:**read'), '**Next:**read')
  assert.equal(md.parseInline('**a *b* c**'), '<strong>a <em>b</em> c</strong>')
})

test('图文版课堂笔记里也加粗', () => {
  const session = { title: 'T', startedAt: Date.UTC(2026, 9, 29, 2), endedAt: Date.UTC(2026, 9, 29, 3), segments: [], materials: [], slides: [] }
  const html = renderNotesHtml({ session, markdown: '## 本节概览\n**下一步：**读两篇综述。\n', sessionDir: os.tmpdir() })
  assert.match(html, /<strong>下一步：<\/strong>读两篇综述。/)
})
