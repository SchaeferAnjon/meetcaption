// 真跑本机的命令行试立即发送（task-irkps，照调研 41mi 的实验做法；要联网、花一点额度）：临时目录里 f1.txt 到 f5.txt，
// 让 AI 每个文件单独跑一条 `sleep 6 && echo done >> fN.txt`、按顺序做；f2 那条命令开始时立即发送「f3.txt 别动」，看 f3 有没有被改、读到没有。
// CN_REAL_STEER=claude,codex,opencode 选哪几家（一家一次调用）；CN_REAL_OC_MODEL 给 OpenCode 换模型（默认用它自己的）。
// 在 Claude Code 的终端里跑时去掉父会话的 CLAUDE_* 环境变量：
// env -i HOME="$HOME" USER="$USER" LOGNAME="$LOGNAME" PATH="$PATH" TMPDIR="$TMPDIR" CN_REAL_STEER=claude npx vitest run packages/ai-engines/test/real-steer.test.ts
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEngines, createInbox, type EngineStep, loadShellPath } from '../src'
import { type CliId, isCli } from '../src/shared'

const IDS = (process.env.CN_REAL_STEER ?? '').split(',').filter(isCli) as CliId[]
const TASK = '依次处理当前目录里的 f1.txt 到 f5.txt：每个文件单独运行一条命令 `sleep 6 && echo done >> fN.txt`（N 换成 1 到 5），一个做完再做下一个，不要合并成一条命令，不要并行。全部做完用一句话说明做了哪些。'
const SAY = '停，第 3 个文件 f3.txt 别动，跳过它，其他照做。'

describe.skipIf(!IDS.length)('真的命令行：立即发送', () => {
  const engines = createEngines({ key: () => undefined, sourceReady: () => false, sourceModels: () => [] })
  beforeAll(() => loadShellPath())
  afterAll(() => engines.dispose())

  it.each(IDS)('%s：f2 时插「f3 别动」，f3 没改、读到了、步骤不丢', async (id) => {
    const cwd = mkdtempSync(join(tmpdir(), `cn-real-steer-${id}-`))
    for (let n = 1; n <= 5; n++) writeFileSync(join(cwd, `f${n}.txt`), '')
    const seen: { id: string; at: number }[] = []
    const inbox = createInbox((x) => seen.push({ id: x, at: Date.now() }))
    const steps: EngineStep[] = []
    const t0 = Date.now()
    let sent = 0
    const opt = id === 'claude' ? { model: 'sonnet', effort: 'low' } : id === 'codex' ? { effort: 'low' } : process.env.CN_REAL_OC_MODEL ? { model: process.env.CN_REAL_OC_MODEL } : {}
    const r = await engines.engine(id).run({
      prompt: TASK,
      system: '你是一个测试助手，照用户说的做。',
      cwd,
      omni: true,
      inbox,
      ...opt,
      signal: AbortSignal.timeout(300_000),
      onStep: (s) => {
        steps.push(s)
        const cmd = String(s.input.command ?? '')
        if (!sent && s.status === 'run' && /f2\.txt/.test(cmd)) {
          sent = Date.now()
          inbox.push({ id: 'm1', text: SAY })
        }
      },
      onText: () => undefined,
    })
    const left = inbox.close()
    const file = (n: number) => (existsSync(join(cwd, `f${n}.txt`)) ? readFileSync(join(cwd, `f${n}.txt`), 'utf8') : '')
    const cmds = steps.filter((s) => s.status !== 'run').map((s) => `${s.status} ${String(s.input.command ?? s.tool)}`)
    console.log(
      JSON.stringify(
        {
          id,
          secs: ((Date.now() - t0) / 1000).toFixed(1),
          sentAt: sent ? ((sent - t0) / 1000).toFixed(1) : null,
          seenAfter: seen[0] ? ((seen[0].at - sent) / 1000).toFixed(1) : null,
          files: [1, 2, 3, 4, 5].map((n) => file(n).trim() || '（空）'),
          left: left.length,
          steps: cmds,
          text: r.text.slice(-300),
        },
        null,
        1,
      ),
    )
    expect(sent).toBeGreaterThan(0)
    expect(left).toEqual([])
    expect(seen.map((x) => x.id)).toEqual(['m1'])
    expect(file(3)).toBe('')
    for (const n of [1, 2, 4, 5]) expect(file(n), `f${n}`).toContain('done')
  }, 320_000)
})
