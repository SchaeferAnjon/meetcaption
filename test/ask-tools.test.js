import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendTail, askToolSpecs, classLead, classRules, parseWhen, RECORD_TAIL, runAskTool } from '../src/main/class/askTools.js'
import { splitAskTail } from '../src/main/canvas/link.js'
import { oldAsks } from '../src/main/class/askAgent.js'

// 问 AI 的课堂工具和课堂那段提示词（2026-11-25 方案 B，两条路共用）：取字幕按问的时间段、长课均匀挑；课件、实时笔记；
// 待办、写进上课记录写在末尾「问 AI」那一节；MeetCaption 重写上课记录时那一节原样留着。

// 14:00 开始、到 18:30 的长课，每分钟一句；18:12 讲 TCP 三次握手
const START = new Date(2026, 10, 25, 14, 0, 0).getTime()
const MIN = 60_000
function longClass() {
  const segs = []
  for (let i = 0; i <= 270; i++) {
    const text = i === 252 ? 'The TCP three way handshake has three steps: SYN, SYN-ACK and ACK.' : `Filler sentence number ${i} about something else in the lecture.`
    segs.push({ id: `s${i}`, startedAt: START + i * MIN, text, speaker: '老师', sentences: [{ text }] })
  }
  return segs
}
const ctx = (over = {}) => ({ session: { startedAt: START, title: '网络课', mode: 'class' }, segments: longClass(), live: true, now: START + 270 * MIN, mode: 'class', dir: '/tmp', pages: [], notes: null, project: null, linked: false, ...over })

test('字幕里的时间：课上是钟点，课后是开始后多久，第 N 分钟', () => {
  const c = ctx()
  assert.equal(parseWhen('18:12', c), START + 252 * MIN)
  assert.equal(parseWhen('第30分钟', c), START + 30 * MIN)
  assert.equal(parseWhen('05:12', ctx({ live: false })), START + (5 * 60 + 12) * 1000)
  assert.equal(parseWhen('1:05:12', ctx({ live: false })), START + (3600 + 5 * 60 + 12) * 1000)
  assert.equal(parseWhen('昨天', c), null)
})

test('class_captions：给了时间段只给那一段；最近几分钟；按词找；时间写不对报错', async () => {
  const c = ctx()
  const r = await runAskTool('class_captions', { from: '18:10', to: '18:14' }, c)
  assert.match(r.text, /\[18:12\] 老师：The TCP three way handshake/)
  assert.doesNotMatch(r.text, /\[17:/)
  assert.doesNotMatch(r.text, /^#\d+ /m, '不给每次都变的编号')
  const recent = await runAskTool('class_captions', { minutes: 3 }, c)
  assert.match(recent.text, /\[18:30\]/)
  assert.doesNotMatch(recent.text, /\[18:12\]/)
  const hit = await runAskTool('class_captions', { query: 'handshake' }, c)
  assert.match(hit.text, /three way handshake/)
  const bad = await runAskTool('class_captions', { from: '下午' }, c)
  assert.equal(bad.isError, true)
})

test('【这节课】：18:17 问「刚才讲了什么」给的是最近那段，不是开头', () => {
  const c = ctx({ now: START + 257 * MIN, segments: longClass().slice(0, 258) })
  const lead = classLead(c, { question: '刚才讲了什么', lang: 'zh' })
  assert.match(lead.text, /现在是 18:17/)
  assert.match(lead.text, /\[18:12\] 老师：The TCP/)
  assert.doesNotMatch(lead.text, /\[14:0\d\]/)
  assert.ok(lead.range.from >= START + 252 * MIN, '给到的起点在最近 5 分钟里')
})

test('class_slides、class_notes', async () => {
  const pages = [
    { mat: 1, matId: 'm1', matName: 'L5', n: 1, text: 'Introduction to networks' },
    { mat: 1, matId: 'm1', matName: 'L5', n: 2, text: 'TCP handshake SYN ACK' },
  ]
  const c = ctx({ pages, notes: { sections: [{ title: '传输层', points: ['三次握手'] }] } })
  assert.match((await runAskTool('class_slides', {}, c)).text, /《L5》共 2 页/)
  assert.match((await runAskTool('class_slides', { page: '2' }, c)).text, /TCP handshake/)
  assert.match((await runAskTool('class_slides', { query: 'handshake' }, c)).text, /课件p2/)
  assert.match((await runAskTool('class_notes', {}, c)).text, /传输层：三次握手/)
  assert.match((await runAskTool('class_slides', {}, ctx())).text, /没有课件/)
})

test('class_todo：连了库写进上课记录末尾「问 AI」那一节；没连库记进 MeetCaption 的待办', async () => {
  let md = '# 2026-11-25 网络课\n\n## 传输层\n'
  const write = async (fn) => void (md = fn(md))
  const r = await runAskTool('class_todo', { text: '复习三次握手', due: '2026-11-28' }, ctx({ linked: true }), { write })
  assert.match(r.text, /记好了/)
  assert.equal(md, `# 2026-11-25 网络课\n\n## 传输层\n\n## ${RECORD_TAIL}\n\n- [ ] 复习三次握手 📅 2026-11-28\n`)
  await runAskTool('class_todo', { text: '交作业', due: '2026-11-30', time: '23:59' }, ctx({ linked: true }), { write })
  assert.match(md, /- \[ \] 复习三次握手 📅 2026-11-28\n- \[ \] 交作业 📅 2026-11-30 23:59 🔔 准时\n$/, '接着上一条待办写，同一个列表；有钟点默认准时提醒')
  await runAskTool('class_todo', { text: '看题目', due: '2026-11-27', time: '14:00', remind: '提前1小时' }, ctx({ linked: true }), { write })
  assert.match(md, /- \[ \] 看题目 📅 2026-11-27 14:00 🔔 提前1小时\n$/)
  await runAskTool('class_note_add', { title: '握手', text: 'SYN → SYN-ACK → ACK' }, ctx({ linked: true }), { write })
  assert.equal(md.match(/## 问 AI/g).length, 1, '同一节，不另起')
  assert.match(md, /### 握手\n\nSYN → SYN-ACK → ACK\n$/)
  const got = []
  const off = await runAskTool('class_todo', { text: '交作业' }, ctx({ todo: async (t, d) => (got.push([t, d]), '记好了') }))
  assert.equal(off.text, '记好了')
  assert.deepEqual(got, [['交作业', null]])
  assert.equal((await runAskTool('class_note_add', { text: 'x' }, ctx())).isError, true, '没连库写不进笔记')
})

test('MeetCaption 重写上课记录：末尾「问 AI」那一节原样留着，前面那部分照旧比对', () => {
  const head = '---\n类型: 上课记录\n---\n# 课\n\n## 第一节\n'
  const withTail = appendTail(head, '- [ ] 复习')
  const [had, tail] = splitAskTail(withTail)
  assert.equal(had, head)
  assert.equal(tail, '## 问 AI\n\n- [ ] 复习\n')
  assert.deepEqual(splitAskTail(head), [head, ''])
})

test('工具表：连了库才有写进上课记录，能联网才有 web_search；提示词写清时间点的写法', () => {
  const names = (o) => askToolSpecs(o).map((x) => x.name)
  assert.deepEqual(names({}), ['class_captions', 'class_notes', 'class_slides', 'class_todo'])
  assert.deepEqual(names({ linked: true, search: true }), ['class_captions', 'class_notes', 'class_slides', 'class_todo', 'class_note_add', 'web_search'])
  assert.match(classRules('class'), /〔14:32〕/)
  assert.match(classRules('meeting'), /这场会/)
})

test('以前一问一答的老记录读成对话消息', () => {
  const msgs = oldAsks([{ id: 'a1', q: '这是什么', askedAt: START, gist: '一句话', points: [{ text: '第一条' }, { tex: 'E=mc^2' }], quote: { segId: 's1', text: 'x' } }])
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].role, 'user')
  assert.deepEqual(msgs[0].quote, { segId: 's1', text: 'x' })
  assert.equal(msgs[1].text, '一句话\n\n- 第一条\n$$E=mc^2$$')
})
