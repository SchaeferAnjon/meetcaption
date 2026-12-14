import { describe, expect, it } from 'vitest'
import { tightNext } from '../src/composer'

// task-h0ybb：ParaRead 右栏从 0 展开时底行有一帧 153 宽，tight 和不 tight 量出来的不一样，来回翻到 React #185、整窗变空
describe('输入框底行收不收（tightNext）', () => {
  it('放不下就收，放得下不收', () => {
    expect(tightNext(false, 236, 153)).toBe(true)
    expect(tightNext(false, 150, 153)).toBe(false)
  })
  it('已经收了：要宽出 2 像素才放开，差 1 像素（宽度取整）不来回翻', () => {
    expect(tightNext(true, 153, 153)).toBe(true)
    expect(tightNext(true, 152, 153)).toBe(true)
    expect(tightNext(true, 151, 153)).toBe(false)
  })
  it('同一个宽度反复量，结果停在一处', () => {
    for (const [need, w] of [[153, 153], [154, 153], [152, 153], [236, 153]] as const) {
      let cur = false
      const seen = new Set<boolean>()
      for (let i = 0; i < 10; i++) {
        cur = tightNext(cur, need, w)
        if (i >= 2) seen.add(cur)
      }
      expect(seen.size).toBe(1)
    }
  })
})
