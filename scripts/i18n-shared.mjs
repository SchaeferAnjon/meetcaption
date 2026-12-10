#!/usr/bin/env node
// 问 AI 的对话框用的是共用的 @cn/ai-chat（还有 @cn/ai-engines/shared 里的几句）：它们的字也要进 MeetCaption 的八张界面语言表。
// 这几句 ParaRead 的表（同样八种语言）早就翻好了：缺的从 apps/pararead/src/i18n/<语言>.json 拷过来，拷不到的列出来（自己补，test/i18n.test.js 会红）。
//   node scripts/i18n-shared.mjs           补上缺的
//   node scripts/i18n-shared.mjs --check   只列出缺几条
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = fileURLToPath(new URL('..', import.meta.url))
const PR = path.join(APP, '../pararead/src/i18n')
const LANGS = ['zh-Hant', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'it']

/** 共用包里 t('…') / tNow('…') 的中文原句（和 test/i18n.test.js 同一个认法） */
export function sharedKeys() {
  // 私有仓库里共用包在 ../../packages，公开仓库里在 ./packages（导出时照路径带上）
  const pk = [path.join(APP, 'packages'), path.join(APP, '../../packages')].find((d) => fs.existsSync(path.join(d, 'ai-chat')))
  const dirs = [path.join(pk, 'ai-chat/src'), path.join(pk, 'ai-engines/src/shared')]
  const keys = new Set()
  for (const dir of dirs)
    for (const f of fs.readdirSync(dir, { recursive: true })) {
      if (!/\.(ts|tsx)$/.test(f)) continue
      const s = fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
      for (const m of s.matchAll(/\b(?:t|tNow)\((['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
        if (m[1] === '`' && m[2].includes('${')) continue
        const k = Function(`return ${m[1]}${m[2]}${m[1]}`)().trim()
        if (/[一-鿿]/.test(k)) keys.add(k)
      }
    }
  return keys
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const check = process.argv.includes('--check')
  const keys = [...sharedKeys()]
  let left = 0
  for (const lang of LANGS) {
    const file = path.join(APP, 'src/i18n', `${lang}.json`)
    const dict = JSON.parse(fs.readFileSync(file, 'utf8'))
    const pr = JSON.parse(fs.readFileSync(path.join(PR, `${lang}.json`), 'utf8'))
    const missing = keys.filter((k) => typeof dict[k] !== 'string')
    const can = missing.filter((k) => typeof pr[k] === 'string')
    const cant = missing.filter((k) => typeof pr[k] !== 'string')
    left += cant.length
    console.log(`${lang}：缺 ${missing.length} 条，ParaRead 有 ${can.length} 条${cant.length ? `，没有：${cant.join(' | ')}` : ''}`)
    if (check || !can.length) continue
    for (const k of can) dict[k] = pr[k]
    fs.writeFileSync(file, JSON.stringify(dict, null, 1) + '\n')
  }
  process.exit(check && left ? 1 : 0)
}
