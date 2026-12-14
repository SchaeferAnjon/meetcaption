// latestWriter（task-m73jf：插件设置改成后台写）：只要最新那一份；连改几次合成少几次写；退出时同步写掉没落盘的，
// 之后还在后台写的那次不再换上去（不会拿旧的盖新的）；写不成时留着，退出时再写
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { latestWriter } from '../src'

const root = mkdtempSync(join(tmpdir(), 'cn-latest-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('latestWriter', () => {
  it('连写 50 次：主线程不等，落盘的是最后一次，中间合成了几次写，不留临时文件', async () => {
    const p = join(root, 'a', 'state.json')
    const w = latestWriter(p, { mkdir: true })
    for (let i = 0; i < 50; i++) w.write(`第 ${i} 次`)
    // write 是同步回的：这时还没落盘
    await w.idle()
    expect(readFileSync(p, 'utf8')).toBe('第 49 次')
    expect(readdirSync(join(root, 'a'))).toEqual(['state.json'])
    // 再写一次：照样后台写
    w.write('又改了')
    await w.idle()
    expect(readFileSync(p, 'utf8')).toBe('又改了')
  })

  it('退出：同步写掉最新的；后台正在写的那次（旧的）写完也不换上去；之后的 write 同步写', async () => {
    const p = join(root, 'b.json')
    const w = latestWriter(p)
    w.write('旧')
    w.write('新') // 后台第一圈还在写「旧」以前就又改了
    w.flushSync()
    expect(readFileSync(p, 'utf8')).toBe('新')
    await w.idle()
    expect(readFileSync(p, 'utf8')).toBe('新')
    w.write('退出以后又改')
    expect(readFileSync(p, 'utf8')).toBe('退出以后又改')
    expect(readdirSync(root).filter((n) => n.includes('.tmp'))).toEqual([])
  })

  it('后台写的那次刚好是最新的、退出时它还没换上去：退出时照样同步写下这一份', () => {
    const p = join(root, 'c.json')
    const w = latestWriter(p)
    w.write('只改了一次')
    w.flushSync()
    expect(readFileSync(p, 'utf8')).toBe('只改了一次')
  })

  it('写不成（文件夹只读）：报给 onError，留着没落盘；能写了以后退出时写下最新的', async () => {
    const d = join(root, 'ro')
    mkdirSync(d)
    chmodSync(d, 0o500)
    const errs: unknown[] = []
    const w = latestWriter(join(d, 's.json'), { onError: (e) => errs.push(e) })
    w.write('第一次')
    await w.idle()
    expect(errs).toHaveLength(1)
    chmodSync(d, 0o700)
    w.flushSync()
    expect(readFileSync(join(d, 's.json'), 'utf8')).toBe('第一次')
  })
})
