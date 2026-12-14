// 立即发送的那一句（task-irkps）：发出时排在正在做的那一步后面，读到时按那时做完的步数写「第 N 步后」，答完没回报的算读到
import { describe, expect, it } from 'vitest'
import { midSeen, midsDone, newMid } from '../src/mid'

describe('立即发送的那一句', () => {
  it('发出：排在现在的步数后面、发送中；读到：泡变实、按那时的步数；只改这一句，读到过的不再改', () => {
    const a = newMid('停，第 3 篇别挪', 2)
    const b = newMid('再加一篇', 2)
    expect(a).toMatchObject({ text: '停，第 3 篇别挪', after: 2, seen: false })
    expect(a.id).not.toBe(b.id)
    const seen = midSeen([a, b], a.id, 3)!
    expect(seen[0]).toMatchObject({ seen: true, after: 3 })
    expect(seen[1]).toMatchObject({ seen: false, after: 2 })
    expect(midSeen(seen, a.id, 5)![0]!.after).toBe(3)
  })
  it('这一问答完：还没回报读到的（OpenCode 最后一步）算读到了，步数不往回退', () => {
    const m = newMid('x', 4)
    expect(midsDone([m], 2)![0]).toMatchObject({ seen: true, after: 4 })
    expect(midsDone([m], 6)![0]).toMatchObject({ seen: true, after: 6 })
    expect(midsDone(undefined, 1)).toBeUndefined()
  })
})
