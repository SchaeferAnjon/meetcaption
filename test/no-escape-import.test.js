// 公开仓库（SchaeferAnjon/meetcaption）里 MeetCaption 在根上、共用包在 ./packages，私有仓库里在 apps/meetcaption、共用包在 ../../packages：
// 用相对路径跳出软件目录去拿共用包的东西，只在私有仓库能打包（0.6.17 公开仓库的工作流就挂在 chat/index.jsx 拿画布笔记图标那一行）。
// 共用包一律按包名引（@cn/family/icons/…），在 package.json 里写上。src/agent 例外：它借画布笔记的 agent，公开仓库里本来就不打。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = fileURLToPath(new URL('..', import.meta.url))

test('src 里（src/agent 除外）没有跳出软件目录的相对引用', () => {
  const bad = []
  const src = path.join(APP, 'src')
  for (const f of fs.readdirSync(src, { recursive: true })) {
    if (!/\.(js|jsx|mjs|ts|tsx|css)$/.test(f) || f.startsWith('agent' + path.sep) || f.split(path.sep).includes('dist')) continue
    const code = fs.readFileSync(path.join(src, f), 'utf8')
    for (const m of code.matchAll(/(?:from\s+|import\s*\(\s*|require\(\s*|@import\s+|url\()['"]?(\.\.?\/[^'")\s]+)/g)) {
      const to = path.relative(APP, path.resolve(path.dirname(path.join(src, f)), m[1]))
      if (to.startsWith('..')) bad.push(`${f}: ${m[1]}`)
    }
  }
  assert.deepEqual(bad, [])
})
