import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AudioRing } from '../src/main/audio/ring.js'
import { SpeechGate } from '../src/main/audio/gate.js'
import { applyPatch, DEFAULTS, keywordList, merge } from '../src/main/defaults.js'
import { isCrosstalk, overlap, questionRun, tokenize } from '../src/main/speaker.js'

/* ---------------- 设置合并 ---------------- */

test('settings: a patch to one nested field keeps the other nested fields', () => {
  let s = merge(DEFAULTS, {})
  s = applyPatch(s, { assist: { profile: 'PhD student, FPGA speech recognition' } })
  s = applyPatch(s, { assist: { auto: false } })
  assert.equal(s.assist.profile, 'PhD student, FPGA speech recognition')
  assert.equal(s.assist.auto, false)
  assert.equal(s.assist.hotkeyAsk, 'CommandOrControl+Alt+A')
  s = applyPatch(s, { terms: { enabled: false }, voiceprint: { threshold: 0.6 } })
  s = applyPatch(s, { overlay: { answerBounds: { x: 1, y: 2, width: 400, height: 500 } } })
  s = applyPatch(s, { overlay: { fontSize: 30 } })
  assert.deepEqual(s.overlay.answerBounds, { x: 1, y: 2, width: 400, height: 500 })
  assert.equal(s.overlay.fontSize, 30)
  assert.equal(s.overlay.lines, 4)
  assert.equal(s.terms.enabled, false)
  assert.equal(s.voiceprint.threshold, 0.6)
  s = applyPatch(s, { overlay: { bounds: null }, bogus: 1 })
  assert.equal(s.overlay.bounds, null)
  assert.ok(!('bogus' in s))
})

test('settings: v2 defaults and files from v1 fill in the new nested fields', () => {
  const v1 = { engine: 'volc', captureMic: false, overlay: { fontSize: 20, bounds: { x: 0, y: 0, width: 800, height: 150 } } }
  const s = merge(DEFAULTS, v1)
  assert.equal(s.captureMic, false) // 用户存过的值不动
  assert.equal(s.overlay.answerBounds, null)
  assert.deepEqual(s.assist, DEFAULTS.assist)
  assert.equal(s.terms.enabled, true)
  assert.equal(merge(DEFAULTS, {}).captureMic, true)
  assert.equal(DEFAULTS.llmAnswerModel, '')
  assert.deepEqual(keywordList({ keywords: 'LoRA, GLUE\nKL divergence；ELBO' }), ['LoRA', 'GLUE', 'KL divergence', 'ELBO'])
})

/* ---------------- 环形缓冲 ---------------- */

test('ring: reads back by milliseconds and keeps only the last N seconds', () => {
  const ring = new AudioRing(1000, 2) // 1 kHz，存 2 秒，方便算
  const chunk = (from, n) => Buffer.from(Int16Array.from({ length: n }, (_, i) => from + i).buffer)
  ring.write(chunk(0, 1500))
  assert.deepEqual(Array.from(ring.read(100, 105)), [100, 101, 102, 103, 104])
  ring.write(chunk(1500, 1500)) // 一共 3 秒，前 1 秒被覆盖
  assert.equal(ring.ms, 3000)
  assert.equal(ring.read(0, 900), null)
  const r = ring.read(900, 1100) // 只剩 1000 以后
  assert.equal(r.length, 100)
  assert.equal(r[0], 1000)
  const wrap = ring.read(1990, 2010) // 跨过缓冲区结尾
  assert.deepEqual(Array.from(wrap.slice(0, 3)), [1990, 1991, 1992])
  assert.equal(wrap.at(-1), 2009)
  assert.equal(ring.read(2990, 4000).length, 10)
  const odd = Buffer.concat([Buffer.alloc(1), chunk(7, 4)]).subarray(1)
  assert.doesNotThrow(() => ring.write(odd))
})

/* ---------------- 门限的位置 ---------------- */

test('gate: turns carry their position in the stream, including pre-roll', () => {
  const RATE = 16000
  const tone = (ms) => {
    const b = Buffer.alloc((RATE * ms) / 1000 * 2)
    for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / RATE)), i * 2)
    return b
  }
  const silence = (ms) => Buffer.alloc((RATE * ms) / 1000 * 2)
  const gate = new SpeechGate({ sampleRate: RATE })
  const ops = []
  let open = null
  for (const b of [silence(1000), tone(1500), silence(1200)]) {
    for (let o = 0; o < b.length; o += 3200) {
      ops.push(...gate.push(b.subarray(o, o + 3200)).ops)
      if (gate.speaking && !open) open = gate.openTurn()
    }
  }
  const end = ops.find((o) => o.endTurn)
  const frame = RATE * 0.02
  assert.ok(Math.abs(end.start - RATE * 0.6) <= frame, `start ${end.start}`) // 1 秒处开口，带 0.4 秒预录
  assert.ok(Math.abs(end.end - RATE * 3.3) <= frame, `end ${end.end}`) // 2.5 秒说完 + 0.8 秒停顿
  assert.equal(open.start, end.start)
  assert.equal(gate.openTurn(), null)
})

/* ---------------- 串音 ---------------- */

test('crosstalk: the leaked copy of the other side matches, my answer does not', () => {
  const sys = ['So we looked at your results on the second dataset.', 'Could you walk me through why the ablation drops so much there?']
  assert.ok(isCrosstalk('we looked at your results on the second data set', sys))
  assert.ok(isCrosstalk('Could you walk me through why the ablation drops so much?', sys))
  assert.ok(isCrosstalk('dataset', sys))
  const mine = 'Sure. On the second dataset the labels are much noisier, so once we remove the denoising module the ablation drops.'
  assert.ok(!isCrosstalk(mine, sys), JSON.stringify(overlap(mine, sys)))
  assert.ok(!isCrosstalk('Yes, exactly.', sys))
  assert.ok(!isCrosstalk('anything', []))
})

test('crosstalk: Chinese is compared character by character', () => {
  assert.deepEqual(tokenize('我们用 GPU跑了三天'), ['我', '们', '用', 'gpu', '跑', '了', '三', '天'])
  const sys = ['我们看了你在第二个数据集上的结果，为什么消融以后掉了这么多？']
  assert.ok(isCrosstalk('你在第二个数据集上的结果为什么消融以后掉了这么多', sys))
  assert.ok(!isCrosstalk('主要是第二个数据集的标签噪声比较大，去掉去噪模块以后模型开始拟合噪声。', sys))
})

/* ---------------- 提问合并 ---------------- */

test('提问合并只带同一个人说的铺垫：同学问的那句不带前面老师的话，老师的提问不带同学的，分了说话人时不同的人也不带', () => {
  const at = (id, text, startedAt, endedAt, x = {}) => ({ id, who: 'other', text, final: true, startedAt, endedAt, ...x })
  const teacherQ = at('t', 'Okay, so why does the learning rate have to shrink over time?', 1000, 5000, { question: true, asker: 'teacher' })
  const student = at('s', 'Sorry, is this going to be on the midterm?', 5500, 8000, { question: true, asker: 'student' })
  assert.deepEqual(questionRun([teacherQ, student], student).map((x) => x.id), ['s'], '点同学那句：只答同学那句')
  const lead = at('l', 'So we derived the update rule on the board.', 0, 900)
  const teacherQ2 = at('t2', 'Why does it have to shrink?', 9000, 11000, { question: true, asker: 'teacher' })
  assert.deepEqual(questionRun([student, teacherQ2], teacherQ2).map((x) => x.id), ['t2'], '老师的提问不带前面同学的')
  assert.deepEqual(questionRun([lead, teacherQ], teacherQ).map((x) => x.id), ['l', 't'], '老师自己的铺垫照带')
  const p1 = at('p1', 'We looked at your results.', 0, 900, { sp: 1 })
  const p2 = at('p2', 'Can you explain the drop?', 1000, 3000, { sp: 2 })
  assert.deepEqual(questionRun([p1, p2], p2).map((x) => x.id), ['p2'], '分出了两个人：不带别人的话')
  assert.deepEqual(questionRun([p1, { ...p2, sp: 1 }], { ...p2, sp: 1 }).map((x) => x.id), ['p1', 'p2'], '同一个人：照带')
})

test('question run: pulls in the lead-in, stops at my turn, long pauses and old questions', () => {
  const at = (id, who, text, startedAt, endedAt) => ({ id, who, text, final: true, startedAt, endedAt })
  const a = at('a', 'other', 'So we looked at your results on the second dataset.', 1000, 4000)
  const b = at('b', 'other', 'Could you walk me through why the ablation drops?', 5000, 8000)
  assert.deepEqual(questionRun([a, b], b).map((x) => x.id), ['a', 'b'])
  const me = at('m', 'me', 'Okay.', 4200, 4500)
  assert.deepEqual(questionRun([a, me, b], b).map((x) => x.id), ['b'])
  const late = { ...b, startedAt: 9000 }
  assert.deepEqual(questionRun([a, late], late).map((x) => x.id), ['b'])
  // 我还没定稿的临时段（多半是串音）不打断
  assert.deepEqual(questionRun([a, { ...me, final: false }, b], b).map((x) => x.id), ['a', 'b'])
  // 前一段是早就答过的问题：不再带上；刚问过（还在答）的：合并重问
  const now = 20_000
  assert.deepEqual(questionRun([a, b], b, { askedAt: new Map([['a', now - 30_000]]), now }).map((x) => x.id), ['b'])
  assert.deepEqual(questionRun([a, b], b, { askedAt: new Map([['a', now - 2000]]), now }).map((x) => x.id), ['a', 'b'])
  const long = at('l', 'other', 'x'.repeat(700), 0, 900)
  assert.deepEqual(questionRun([long, b], b).map((x) => x.id), ['b'])
})

test('question run: meeting chores before the question are not lead-ins, and leave the question itself too', () => {
  const at = (id, text, startedAt, endedAt) => ({ id, who: 'other', text, final: true, startedAt, endedAt })
  // 2026-10-26 实测：先说「共享屏幕」「能听到吗」，3 秒后问迁移进度，回答开头答成 Yes, I can hear you
  const share = at('s', 'Could you share your screen?', 0, 1500)
  const hear = at('h', 'Can you hear me now?', 2000, 3000)
  const q = at('q', 'How far along is the Postgres migration?', 6000, 8000)
  assert.deepEqual(questionRun([share, hear, q], q).map((x) => x.text), ['How far along is the Postgres migration?'])
  const zh = [at('a', '喂，能听到吗？', 0, 1000), at('b', '那我们先看一下迁移的进度。', 1500, 3000), at('c', '现在卡在哪一步了？', 3500, 5000)]
  assert.deepEqual(questionRun(zh, zh[2]).map((x) => x.text), ['那我们先看一下迁移的进度。', '现在卡在哪一步了？'])
  const one = at('o', 'Can you hear me? OK so why do you want to leave Northwind?', 0, 3000)
  const run = questionRun([one], one)
  assert.equal(run[0].id, 'o')
  assert.equal(run[0].text, 'OK so why do you want to leave Northwind?')
})

test('question run: an earlier question that was already answered is not merged in, even within the re-ask window', () => {
  const at = (id, text, startedAt, endedAt) => ({ id, who: 'other', text, final: true, startedAt, endedAt })
  // 识别给强调句加了问号、答过了；6 秒后真正的问题来了，以前会拼进去，答成上一题
  const a = at('a', "What's important is that you think out loud during that round?", 0, 4000)
  const b = at('b', 'Why do you want to leave your current company?', 6000, 9000)
  const now = 10_000
  const askedAt = new Map([['a', now - 5000]])
  assert.deepEqual(questionRun([a, b], b, { askedAt, now, answered: (x) => x.id === 'a' }).map((x) => x.id), ['b'])
  // 还在答（新问题会停掉它）：合并重问
  assert.deepEqual(questionRun([a, b], b, { askedAt, now, answered: () => false }).map((x) => x.id), ['a', 'b'])
})
