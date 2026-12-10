// 端到端：隐藏窗口的网页加载得出来（Electron 45 起没显示过的窗口默认降成后台优先级，机器一忙就一直停在加载中，2026-11-25）。
// 跑 --selftest=answer：它只开一个从没显示过的答题框窗口，真点按钮（Mac 走 sendInputEvent），要页面加载完才过；
// 主进程没加 disable-renderer-backgrounding 时这里 90 秒等不到结果。测试模式 E2E=1：窗口不上屏、不抢焦点，数据在临时目录。
// 用法（apps/meetcaption 下）：node scripts/e2e/hidden-window.mjs；退出码 0 = 过。
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-hidden-'))
const out = path.join(dir, 'answer.json')
const t0 = Date.now()
// MEETCAPTION_E2E_APP=<装好的打包版的可执行文件>：测打包版；不给就从源码起
const packaged = process.env.MEETCAPTION_E2E_APP
const p = spawn(packaged || require('electron'), packaged ? ['--selftest=answer'] : ['.', '--selftest=answer'], { cwd: ROOT, env: { ...process.env, E2E: '1', MEETCAPTION_USERDATA: dir, MEETCAPTION_SELFTEST_OUT: out }, stdio: 'ignore' })
let r = null
for (let i = 0; i < 180 && !r; i++) {
  await new Promise((ok) => setTimeout(ok, 500))
  if (fs.existsSync(out)) r = JSON.parse(fs.readFileSync(out, 'utf8'))
}
// 结果写好就够了：自测退出要等窗口一个个关，这里不等
p.kill('SIGKILL')
const ms = Date.now() - t0
if (!r) {
  console.error(`✖ 90 秒没等到 --selftest=answer 的结果：答题框（隐藏窗口）的页面没加载出来`)
  process.exit(1)
}
console.log(`${r.ok ? '✔' : '✖'} 隐藏的答题框加载出来、按钮点得动（${ms} 毫秒）${r.ok ? '' : `：${JSON.stringify(r.failed ?? r.error)}`}`)
process.exit(r.ok ? 0 : 1)
