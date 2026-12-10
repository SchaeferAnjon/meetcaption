import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './ai-eval/engines.mjs'
import { gates, loadSuite, runSuite } from './ai-eval/eval.mjs'

// AI 测试集的跑分脚本：离线用假引擎和关键词判分跑，查每题都走到了软件的代码、关和判分都按规矩算。真跑见 test/ai-eval/run.mjs。

test('ai eval: the suite has 30 cases with unique ids, and every case says what counts', () => {
  const s = loadSuite()
  assert.equal(s.cases.length, 30)
  assert.equal(new Set(s.cases.map((c) => c.id)).size, 30)
  for (const c of s.cases) {
    assert.ok(s.fixtures[c.fixture], `${c.id} 的样本 ${c.fixture} 不在`)
    assert.ok(['ask', 'answer', 'asker'].includes(c.kind), c.id)
    if (c.kind !== 'asker') assert.ok(c.expect.core.length, `${c.id} 没写核心要点`)
    for (const p of c.expect.core ?? []) assert.ok(p.text && p.keys?.length, `${c.id} 的要点要有说明和离线判分的 keys`)
  }
})

test('ai eval: the fake engine runs all 30 through the real ask and answer code and reports every case', async () => {
  const r = await runSuite({ eng: engine('fake'), engineName: 'fake', jobs: 6 })
  assert.equal(r.n, 30)
  assert.equal(r.cases.length, 30)
  for (const c of r.cases) {
    assert.ok(c.score >= 0 && c.score <= 1, c.id)
    if (c.kind !== 'asker') assert.ok(c.calls.length >= 1 || c.gates.some((g) => g.startsWith('没答')), `${c.id} 没调到 AI`)
  }
  const a1 = r.cases.find((c) => c.id === 'A1')
  assert.deepEqual(a1.feed.missing, [], '总结整场的提示词里有开头和结尾')
  assert.match(r.cases.find((c) => c.id === 'B7').detail, /\d+\/\d+ 句认对/)
})

test('ai eval: gates catch must / mustNot / the wrong question / the guess line, and an answer with the points passes', async () => {
  const s = loadSuite()
  const b9 = s.cases.find((c) => c.id === 'B9')
  assert.deepEqual(gates(b9, { question: 'Did you check the gateway logs?', text: '要点：说明有没有查\nI checked the gateway logs, it was the pool.' }), ['缺「[」', '不该有「I checked the gateway logs」'])
  assert.deepEqual(gates(b9, { question: 'Did you check the gateway logs?', text: '要点：说明有没有查\nI [have / haven\'t] checked the staging logs yet.' }), [])
  const c3 = s.cases.find((c) => c.id === 'C3')
  assert.deepEqual(gates(c3, { question: 'x', text: '要点：缓存' }), ['没先写「可能在问」'])
  assert.deepEqual(gates(c3, { question: 'x', text: '对方可能在问：缓存失效\n要点：缓存' }), [])

  const good = engine('fake', { reply: () => '覆盖：讲过\n要点：交叉中和是血清能不能中和别种蛇的毒\n- 用欧洲蝰蛇做的，对台湾的蛇没用\n依据：无\n接着问：无' })
  const r = await runSuite({ eng: good, only: ['A9'] })
  assert.equal(r.cases[0].pass, true)
  assert.equal(r.cases[0].score, 1)
})
