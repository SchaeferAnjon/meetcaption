import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

// 守着 task-8dula：两个软件的主进程和 packages 里写文件一律走 @cn/atomic（原子写）。
// 新加的 writeFile / appendFile / copyFile / createWriteStream 这个测试会挂：换成 atomicWrite / atomicAppend / atomicCopy，
// 真不是库里、设置里的数据（日志、系统临时文件夹里用一次的），加进下面的 ALLOWED 并写明为什么

const ROOT = join(import.meta.dirname, '..', '..', '..')
const DIRS = ['apps/notes/src/main', 'apps/today/src/main', 'packages/format/src', 'packages/tasks/src', 'packages/git/src', 'packages/family/src', 'packages/calendar/src']

/** 文件 → 允许的写法和为什么 */
const ALLOWED: Record<string, { calls: string[]; why: string }> = {
  'apps/notes/src/main/plugins/spec/watchdog.ts': { calls: ['writeFileSync'], why: '受信任插件卡住主进程时，看门线程记一笔是哪个插件（hang.json，几十个字）：这时主进程卡着，@cn/atomic 用不了；读的时候坏了当没有' },
  'apps/notes/src/main/chrome-ext.ts': { calls: ['cpSync'], why: '把安装包里的 Chrome 扩展程序文件夹拷到设置目录（只读的程序文件，不是库里、设置里的数据；拷坏了下次再拷一遍）' },
  'apps/notes/src/main/crash-log.ts': { calls: ['appendFileSync'], why: '崩溃日志一行行追加（设置目录）' },
  'apps/notes/src/main/test-mode.ts': { calls: ['appendFileSync'], why: '测试模式的 quit.log' },
  'apps/notes/src/main/ai.ts': { calls: ['appendFileSync'], why: '测试用的 CN_FAKE_PICK_LOG' },
  'apps/notes/src/main/feynman.ts': { calls: ['appendFileSync'], why: '测试用的 CN_FAKE_FEYNMAN_LOG' },
  'apps/notes/src/main/when-ai.ts': { calls: ['appendFileSync'], why: '测试用的 CN_FAKE_WHEN_LOG' },
  'apps/notes/src/main/plugins/cli.ts': { calls: ['appendFileSync'], why: '测试用的 CN_TR_FAKE_PICK_LOG' },
  'apps/today/src/main/ai-chat.ts': { calls: ['appendFileSync'], why: '测试用的 CT_AI_FAKE_LOG（假 AI 收到几张图、多大）' },
  'apps/notes/src/main/video/log.ts': { calls: ['appendFileSync'], why: '排查日志 CN_VIDEO_LOG' },
  'apps/notes/src/main/activity.ts': { calls: ['appendFile'], why: '动态记录一行行追加（设置目录的 jsonl）' },
  'apps/notes/src/main/dream-main.ts': { calls: ['appendFile'], why: '梦游评测集一行行追加（设置目录 dream-eval 的 jsonl，只存这台 Mac）' },
  'apps/notes/src/main/related-main.ts': { calls: ['appendFile'], why: '相关栏点的评测集一行行追加（设置目录 dream-eval 的 jsonl）' },
  'apps/notes/src/main/search/model-fetch.ts': { calls: ['createWriteStream'], why: '向量模型下载接着下的 .part（核对 sha256 后才换上）' },
  'apps/notes/src/main/agent/fake-engine.ts': { calls: ['writeFileSync', 'appendFileSync'], why: '假 AI 引擎扮演外面的程序改库；测试用的 CN_FAKE_TURN_LOG' },
  'apps/notes/src/main/agent/engines.ts': { calls: ['writeFileSync'], why: '系统临时文件夹里给 AI 引擎的配置，进程退出就删' },
  'apps/notes/src/main/agent/engine-check.ts': { calls: ['writeFileSync'], why: '自查时系统临时文件夹里的空配置' },
  'apps/notes/src/main/agent/cc-setup.ts': { calls: ['writeFileSync'], why: '系统临时文件夹里给 claude auth login 的 BROWSER 小脚本，登完删' },
  'apps/notes/src/main/mobile-ai/index.ts': { calls: ['writeFileSync'], why: '系统临时文件夹里这一问的截图，答完删' },
  'apps/notes/src/main/mindmap/export.ts': { calls: ['writeFile'], why: '导出 PDF 时系统临时文件夹里的中间网页' },
  'apps/notes/src/main/import/write.ts': { calls: ['writeFile'], why: '系统临时文件夹里交给 git 的路径表' },
  'apps/notes/src/main/import/apple-notes.ts': { calls: ['copyFileSync'], why: '把备忘录数据库拷到临时文件夹再读' },
  'apps/notes/src/main/chrome-import.ts': { calls: ['copyFile'], why: '把 Chrome 数据库拷到临时文件夹再读' },
  'apps/notes/src/main/web/chrome-data.ts': { calls: ['copyFile', 'cp'], why: '拷 Chrome 数据库来读；插件文件夹整个拷到旁边再改名' },
  'apps/notes/src/main/web/chrome-store.ts': { calls: ['writeFileSync'], why: '商店装的插件包解到旁边的临时文件夹，解完整个改名换上' },
  'apps/notes/src/main/web/favicon-source.ts': { calls: ['copyFile'], why: '把 Chrome 数据库拷到临时文件夹再读' },
  'apps/notes/src/main/video/stt.ts': { calls: ['writeFile'], why: '系统临时文件夹里给 yt-dlp 的 cookies.txt，用完删' },
  'packages/git/src/index.ts': { calls: ['copyFile'], why: '修卡住的同步时把 .git/index 抄一份当临时暂存区（.git 里，用完删或整份换上），不是库里的文件' },
}

const CALL = /(?<![\w.])(writeFile|writeFileSync|appendFile|appendFileSync|copyFile|copyFileSync|createWriteStream|cp|cpSync)\(/g

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

it('写文件都走 @cn/atomic：没有新冒出来的 writeFile / appendFile / copyFile', () => {
  const found: string[] = []
  // 公开仓库只带各自软件要的（画布订阅的公开仓库里没有 apps/today、packages/calendar）：没有的跳过
  for (const d of DIRS.filter((d) => existsSync(join(ROOT, d)))) {
    for (const f of walk(join(ROOT, d))) {
      const rel = relative(ROOT, f).split('\\').join('/')
      const text = readFileSync(f, 'utf8')
      for (const [i, line] of text.split('\n').entries()) {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue
        for (const m of line.matchAll(CALL)) {
          if (ALLOWED[rel]?.calls.includes(m[1]!)) continue
          found.push(`${rel}:${i + 1} ${m[1]}`)
        }
      }
    }
  }
  expect(found).toEqual([])
})
