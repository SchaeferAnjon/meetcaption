import { describe, expect, it } from 'vitest'
import { fillParams } from '../src/shared'

describe('fillParams：宿主查到译文后填变量', () => {
  it('{name} 换成值，没给的、ctx 原样留着', () => {
    expect(fillParams('已记住：{text}', { text: '先说结论' })).toBe('已记住：先说结论')
    expect(fillParams('{a} · {b}', { a: 1, ctx: 'x' })).toBe('1 · {b}')
    expect(fillParams('{ctx}', { ctx: 'x' })).toBe('{ctx}')
  })
  it('{n|单数|复数} 按 n 选词：英语只有 1 是单数，法语 0 和 1 都是', () => {
    expect(fillParams('{n} {n|memory|memories}', { n: 1 }, 'en')).toBe('1 memory')
    expect(fillParams('{n} {n|memory|memories}', { n: 3 }, 'en')).toBe('3 memories')
    expect(fillParams('{n} {n|memory|memories}', { n: 0 }, 'en')).toBe('0 memories')
    expect(fillParams('{n} {n|souvenir|souvenirs}', { n: 0 }, 'fr')).toBe('0 souvenir')
    expect(fillParams('{n} {n|souvenir|souvenirs}', { n: 2 }, 'fr')).toBe('2 souvenirs')
  })
  it('没给 p 时原样返回', () => {
    expect(fillParams('{n} {n|a|b}')).toBe('{n} {n|a|b}')
  })
})
