import test from 'node:test'
import assert from 'node:assert/strict'
import { askerByContent, askerOf, answerPages, answerTranscript, pickQuestion, speakersSplit, unclearAsk } from '../src/main/assist/feed.js'
import { answerMessages, parseAnswer } from '../src/main/assist/answerPrompt.js'
import { Assistant, endAtSentence } from '../src/main/assist/assistant.js'

// AI 回答的喂料（assist/feed.js）。认谁问的这几句特意不用测试集样本课里的原话，免得规则只认得那一节课。

test('asker by content: students ask about logistics, ask the teacher to repeat, follow up in one short line; teachers ask the class', () => {
  const student = [
    'Professor, will the final be cumulative?',
    'Sorry, could you repeat the last formula?',
    'Do we need to cite the lecture slides as well?',
    'So the enzyme just stops working?',
    'How long does the reaction take?',
    '老师，这个会考吗？',
  ]
  const teacher = [
    'Who can tell me what a hash collision is?',
    'What do you all think happens if we double the load?',
    'Okay, now the second question. Why would the market react that way, given what we said about expectations a few minutes ago?',
    "Right, that's the classic version of the argument, and it shows up in every textbook. But is it really true for small firms, or only for the big ones?",
    '大家觉得为什么会这样？',
  ]
  for (const s of student) assert.equal(askerByContent(s).asker, 'student', s)
  for (const s of teacher) assert.equal(askerByContent(s).asker, 'teacher', s)
  // 紧跟在老师的提问后面、自己说了一句再反问的：同学在接话
  assert.equal(askerByContent('I think it depends on the cost of capital. Does that matter here?', { question: true, asker: 'teacher' }).asker, 'student')
})

test('asker: when diarization split people, the speaker decides; when it did not, the content decides; not a class, nobody', () => {
  const segs = [
    { who: 'other', speaker: '老师', text: 'a' },
    { who: 'other', speaker: '说话人 2', text: 'b' },
  ]
  assert.equal(speakersSplit(segs), true)
  assert.equal(speakersSplit([{ who: 'other', speaker: '老师' }, { who: 'me', speaker: '我' }]), false)
  assert.deepEqual(askerOf({ who: 'other', speaker: '说话人 2', text: 'Who can tell me why?' }, { mode: 'class', split: true }), { asker: 'student', by: 'speaker' })
  assert.deepEqual(askerOf({ who: 'other', speaker: '老师', text: 'Sorry, is this on the exam?' }, { mode: 'class', split: false }), { asker: 'student', by: 'content' })
  assert.equal(askerOf({ who: 'other', speaker: '对方', text: 'Why?' }, { mode: 'meeting' }), null)
})

const T0 = Date.parse('2026-11-20T10:00:00')
const at = (s) => T0 + s * 1000
const seg = (id, s, who, text, extra = {}) => ({ id, startedAt: at(s), who, speaker: who === 'me' ? '我' : '老师', text, final: true, ...extra })

test('hotkey pick: in class the teacher question wins over a later student one; with only student questions it still answers', () => {
  const segs = [
    seg('t1', 0, 'other', 'Good. So, thinking about what we just read, why would the colonial office care about the price of quinine at all?'),
    seg('s1', 20, 'other', 'Was it because of the soldiers?'),
  ]
  const q = pickQuestion(segs, { now: at(30), mode: 'class' })
  assert.equal(q.segId, 't1')
  assert.equal(q.asker, 'teacher')
  const only = pickQuestion([seg('s2', 0, 'other', 'Sorry, is the essay due on Friday?')], { now: at(10), mode: 'class' })
  assert.equal(only.segId, 's2')
  assert.equal(only.asker, 'student')
  assert.equal(only.matched, true)
})

test('hotkey pick: a question I already answered is skipped; a half-said question after it is the one to answer, marked unclear', () => {
  const segs = [
    seg('q1', 0, 'other', 'Tell me about your last project.'),
    seg('m1', 5, 'me', 'Sure, I built the billing service in Go for two years.'),
    seg('q2', 40, 'other', 'Okay, and why did you, um, the'),
  ]
  const q = pickQuestion(segs, { now: at(45), mode: 'interview' })
  assert.equal(q.segId, 'q2')
  assert.equal(q.matched, false)
  assert.equal(q.unclear, true)
  // 一句提问都没认出来：拿我上次说话以后对方的话，不把我答过的那段拼进来
  const none = pickQuestion([...segs.slice(0, 2), seg('x', 40, 'other', 'And then the cash in validation with the right through.')], { now: at(45), mode: 'interview' })
  assert.equal(none.text, 'And then the cash in validation with the right through.')
  assert.equal(none.unclear, true)
  assert.equal(unclearAsk('the deadline for the Friday one, is that'), true)
  assert.equal(unclearAsk('Let me know by Friday.'), false)
})

test('answer transcript: the recent minutes in full, plus older lines that share words with the question, with times and gaps', () => {
  const segs = [
    seg('a', 30, 'me', 'My plan is a staged rollout behind a feature flag: five percent on Monday, then twenty five percent.'),
    seg('b', 60, 'other', 'Okay, the on call rotation changes next month.'),
    ...Array.from({ length: 40 }, (_, i) => seg(`f${i}`, 120 + i * 25, 'other', `Unrelated update number ${i} about hiring, travel and the offsite agenda.`)),
    seg('z', 1150, 'other', 'Back to the migration for a second.'),
  ]
  const tr = answerTranscript(segs, { question: 'Can you walk us through the rollout plan again?', now: at(1160), startedAt: T0 })
  assert.match(tr.text, /\[00:30\] 我：My plan is a staged rollout/)
  assert.match(tr.text, /……/)
  assert.match(tr.text, /Back to the migration for a second\.$/)
  assert.ok(tr.older >= 1)
  // 和问题没有共同词的老话不给
  assert.doesNotMatch(answerTranscript(segs, { question: 'What about the weather?', now: at(1160) }).text, /staged rollout/)
})

test('answer pages: the pages that share words with the question, none when nothing matches', () => {
  const pages = [
    { matName: 'Reading.pdf', n: 3, text: 'Mission hospitals in Tamsui and Changhua received serum irregularly.' },
    { matName: 'Slides.pdf', n: 1, text: 'Course overview and grading.' },
  ]
  assert.match(answerPages(pages, { question: 'Which hospitals got the serum first, the mission hospitals or the state ones?' }), /《Reading\.pdf》第 3 页：Mission hospitals in Tamsui/)
  assert.equal(answerPages(pages, { question: 'What is your name?' }), '')
})

test('answer prompt: a student question is explained for me, not answered as if I were asked, and the feed goes in', () => {
  const p = answerMessages({
    question: 'Sorry, is the essay due on Friday?',
    segments: [seg('a', 0, 'other', 'The essay prompt is on the course page.')],
    now: at(60),
    startedAt: T0,
    pages: [{ matName: 'Syllabus.pdf', n: 2, text: 'Essay due Friday at noon, uploaded to the course page.' }],
    history: { asks: [{ q: '作业要多少字', gist: '五百字', askedAt: at(10) }], answers: [] },
    mode: 'class',
    asker: 'student',
    askerBy: 'content',
  })
  assert.match(p.system, /一位同学刚问了老师一个问题（不是问我）/)
  assert.match(p.system, /不要写成我要回答老师的话/)
  assert.doesNotMatch(p.system, /要点：可以问/)
  const c = p.messages[0].content
  assert.match(c, /同学问老师的问题：Sorry, is the essay due on Friday\?（教室里没分出是谁在说/)
  assert.match(c, /课件和读物里和这个问题有关的几页：\n《Syllabus\.pdf》第 2 页：Essay due Friday/)
  assert.match(c, /这一场之前问过、答过的：\n- 我问 AI：作业要多少字 → 五百字/)
  assert.match(c, /\[00:00\] 老师：The essay prompt is on the course page\./)
})

test('parseAnswer: the "may be asking" line goes to guess, not into the text, also while it is still being written', () => {
  assert.deepEqual(parseAnswer('对方可能在问：为什么离开上家公司\n要点：想做更大规模\nI want to work at a bigger scale.'), {
    text: '要点：想做更大规模\nI want to work at a bigger scale.',
    gist: '想做更大规模',
    body: 'I want to work at a bigger scale.',
    hints: [],
    guess: '为什么离开上家公司',
  })
  assert.equal(parseAnswer('对方可能').text, '')
  const half = parseAnswer('老师可能在问：哪些医院')
  assert.equal(half.guess, '哪些医院')
  assert.equal(half.text, '')
})

// 两段出：第一段 fast 模型、短上下文；第二段 answer 模型接着写，接在后面，不替换
function twoStage(replies) {
  const calls = []
  const complete = async (o) => {
    calls.push(o)
    const r = replies[o.model]
    if (r instanceof Error) throw r
    o.onDelta?.(r)
    return r
  }
  return { calls, assistant: new Assistant({ complete, quick: true }) }
}

test('assistant two-stage: the small model writes the gist and first line, the answer model continues after it', async () => {
  const { calls, assistant } = twoStage({ fast: '要点：先讲开关\n【先灰度】We start with five percent behind a flag.', answer: '要点：重复的\n【再放量】Then twenty five percent on Wednesday.' })
  const seen = []
  assistant.on('answer', (a) => seen.push(a.text))
  const a = await assistant.ask({ question: 'Walk us through the rollout plan?', segments: [], now: Date.now(), mode: 'meeting', noteLang: 'zh' })
  assert.deepEqual(calls.map((c) => c.model), ['fast', 'answer'])
  assert.equal(calls[0].maxOutputTokens, 140)
  assert.match(calls[1].messages[0].content, /开头已经写好了[\s\S]*We start with five percent behind a flag\./)
  assert.match(calls[1].system, /你只写接着往下说的/)
  assert.equal(a.text, '要点：先讲开关\nWe start with five percent behind a flag. Then twenty five percent on Wednesday.')
  assert.deepEqual(a.hints.map((h) => h.text), ['先灰度', '再放量'])
  assert.ok(a.timing.quick != null && a.timing.firstToken <= a.timing.quick)
  // 第一段出来时就已经发给界面了
  assert.ok(seen.some((t) => t === '要点：先讲开关\nWe start with five percent behind a flag.'))
})

test('assistant two-stage: if the first part fails it answers in one go; if the rest fails the first part stays with a note', async () => {
  const one = twoStage({ fast: new Error('boom'), answer: '要点：一次答完\nOne go.' })
  const a = await one.assistant.ask({ question: 'Why?', segments: [], mode: 'meeting' })
  assert.deepEqual(one.calls.map((c) => c.model), ['fast', 'answer'])
  assert.doesNotMatch(one.calls[1].system, /你只写接着往下说的/)
  assert.equal(a.text, '要点：一次答完\nOne go.')
  const rest = twoStage({ fast: '要点：先说\nFirst line.', answer: new Error('fetch failed') })
  const b = await rest.assistant.ask({ question: 'Why?', segments: [], mode: 'meeting' })
  assert.equal(b.text, '要点：先说\nFirst line.')
  assert.match(b.warning, /补全没出来/)
  assert.equal(b.error, null)
  // 第二段说开头已经够了（只写「无」）：就是第一段
  const enough = twoStage({ fast: '要点：先说\nFirst line.', answer: '【补充】无' })
  assert.equal((await enough.assistant.ask({ question: 'Why?', segments: [], mode: 'meeting' })).text, '要点：先说\nFirst line.')
})

test('assistant two-stage: a first part cut off by the length limit ends at its last full sentence', () => {
  assert.equal(endAtSentence('要点：先说\nWe stop at one percent. Then we flip the flag for more'), '要点：先说\nWe stop at one percent.')
  assert.equal(endAtSentence('要点：先说\nWe stop at one percent.'), '要点：先说\nWe stop at one percent.')
  assert.equal(endAtSentence('要点：先说\nNo full sentence yet'), '要点：先说\nNo full sentence yet')
  assert.equal(endAtSentence('对方可能在问：是不是周五。\n要点：确认\nYes it is'), '对方可能在问：是不是周五。\n要点：确认\nYes it is')
})
