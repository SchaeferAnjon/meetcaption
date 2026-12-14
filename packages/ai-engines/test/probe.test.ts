// 查一下就走的命令行（--version 这类）软件退出时连它起的子进程一起杀：gemini 会再起一个 node 子进程，
// 只杀外面那个，里面那个跑完照样往家目录里写（e2e/r5-writing 收尾删临时家目录时 ENOTEMPTY）
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { checkCli } from '../src/cli'
import { stopProbes } from '../src/probe'

const base = mkdtempSync(join(tmpdir(), 'cn-probe-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

it.skipIf(process.platform === 'win32')('stopProbes：还在跑的 --version 和它起的子进程一起没了，之后不再写文件', async () => {
  const mark = join(base, 'wrote')
  const exe = join(base, 'slow-cli')
  // 像 gemini：外面那个再起一个子进程，子进程过 0.6 秒写文件，外面那个等它
  writeFileSync(exe, `#!/bin/sh\n(sleep 0.6; echo hi > "${mark}") &\nwait\necho 1.0.0\n`)
  chmodSync(exe, 0o755)
  const done = checkCli(exe)
  await wait(150)
  stopProbes()
  const r = await done
  expect(r.ok).toBe(false)
  await wait(1000)
  expect(existsSync(mark)).toBe(false)
})
