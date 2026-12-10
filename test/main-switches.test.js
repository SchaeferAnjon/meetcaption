import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

// Electron 45 起没显示过的窗口，渲染进程一开始就降成后台优先级，机器一忙就一直停在加载中（采集、录音编码、视频解码、课件 PDF、答题框都在隐藏窗口里）。
// 主进程在 app ready 之前加 disable-renderer-backgrounding；真开窗口的检查是 scripts/e2e/hidden-window.mjs。
const main = fs.readFileSync(fileURLToPath(new URL('../src/main/main.js', import.meta.url)), 'utf8')

test('主进程在 app ready 之前关掉渲染进程降优先级（disable-renderer-backgrounding），隐藏窗口的网页才加载得出来', () => {
  // 顶格的一行（不在 if 里、没被注释掉）
  const at = main.search(/^app\.commandLine\.appendSwitch\('disable-renderer-backgrounding'\)/m)
  assert.ok(at > 0, 'main.js 里没有顶格的 disable-renderer-backgrounding')
  assert.ok(at < main.indexOf('app.whenReady('), '要在 app.whenReady 之前加（之后加不生效）')
})
