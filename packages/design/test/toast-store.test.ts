import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACTION_MS, createToastStore, DEFAULT_MS, LEAVE_MS, TOAST_GAP, toastBox } from '../src/toast-store'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const live = (s: ReturnType<typeof createToastStore>) => s.list().filter((x) => !x.leaving)

describe('提示的先后和收起（task-ga8e5）', () => {
  it('几条一起来往上叠：新的 seq 大（画在最下面），旧的留着', () => {
    const s = createToastStore()
    s.show({ text: '已保存' })
    s.show({ text: '已关闭「周记」', actions: [{ label: '撤销', run() {} }] })
    s.show({ text: '保存失败：磁盘已满', tone: 'error' })
    const l = live(s)
    expect(l.map((x) => x.text)).toEqual(['已保存', '已关闭「周记」', '保存失败：磁盘已满'])
    expect(l[2]!.seq).toBeGreaterThan(l[1]!.seq)
  })

  it('没按钮 5 秒收起，有按钮 8 秒；收起先淡出再拿走', () => {
    const s = createToastStore()
    s.show({ text: '已保存' })
    s.show({ text: '已关闭「周记」', actions: [{ label: '撤销', run() {} }] })
    vi.advanceTimersByTime(DEFAULT_MS)
    expect(live(s).map((x) => x.text)).toEqual(['已关闭「周记」'])
    expect(s.list().find((x) => x.text === '已保存')!.leaving).toBe(true)
    vi.advanceTimersByTime(LEAVE_MS)
    expect(s.list()).toHaveLength(1)
    vi.advanceTimersByTime(ACTION_MS - DEFAULT_MS - LEAVE_MS)
    expect(live(s)).toHaveLength(0)
  })

  it('同一个 key 只留一条：换了字挪到最下面、重新计时；同样的字只更新不挪', () => {
    const s = createToastStore()
    const a = s.show({ key: 'notice', text: '已保存' })
    s.show({ key: 'video', text: '记进了《周记》 · 04:07' })
    vi.advanceTimersByTime(4000)
    const b = s.show({ key: 'notice', text: '已关闭「周记」' })
    expect(b).toBe(a)
    expect(live(s)).toHaveLength(2)
    expect(live(s).sort((x, y) => y.seq - x.seq)[0]!.text).toBe('已关闭「周记」')
    vi.advanceTimersByTime(4000)
    // 「记进了」到时间收起了，换过字的那条从换的时候起算，还在
    expect(live(s).map((x) => x.text)).toEqual(['已关闭「周记」'])
    const seq = live(s)[0]!.seq
    s.show({ key: 'notice', text: '已关闭「周记」', sub: '第二行' })
    expect(live(s)[0]!.seq).toBe(seq)
    expect(live(s)[0]!.sub).toBe('第二行')
  })

  it('盖掉同一个 key 时上一句的按钮不留下', () => {
    const s = createToastStore()
    s.show({ key: 'n', text: '已关闭「周记」', actions: [{ label: '撤销', run() {} }] })
    s.show({ key: 'n', text: '已保存' })
    expect(live(s)[0]!.actions).toBeUndefined()
  })

  it('鼠标停在上面不计时，移开从头再计', () => {
    const s = createToastStore()
    const id = s.show({ text: '已保存' })
    vi.advanceTimersByTime(4000)
    s.hover(id, true)
    vi.advanceTimersByTime(20_000)
    expect(live(s)).toHaveLength(1)
    s.hover(id, false)
    vi.advanceTimersByTime(DEFAULT_MS - 1)
    expect(live(s)).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(live(s)).toHaveLength(0)
  })

  it('ms 为 0 不自己收起；点 × 报 close，点按钮报 action，owner 拿走不报', () => {
    const s = createToastStore()
    const how: string[] = []
    const a = s.show({ text: '大文件', ms: 0, onClose: (h) => how.push(h) })
    vi.advanceTimersByTime(60_000)
    expect(live(s)).toHaveLength(1)
    s.close(a, 'close')
    const b = s.show({ text: '转换？', onClose: (h) => how.push(h) })
    s.close(b, 'action')
    const c = s.show({ key: 'k', text: '跟着组件', onClose: (h) => how.push(h) })
    s.close('k', 'owner')
    expect(c).toBeTruthy()
    expect(how).toEqual(['close', 'action'])
  })
})

describe('摆在哪', () => {
  const side = { left: 48, top: 40, width: 260, bottom: 700 }
  it('展开：左右让 8、宽跟左栏，下沿在底下那一行上面 8，最高到左栏顶', () => {
    const b = toastBox({ side, floorTop: 660, railRight: 48, barTop: 724, titleBottom: 40, lastSideW: 260 }, 1400)
    expect(b).toEqual({ left: 48 + TOAST_GAP, width: 260 - 2 * TOAST_GAP, bottom: 660 - TOAST_GAP, top: 40 + TOAST_GAP, folded: false })
  })
  it('没有底下那一行：在左栏底上面 8', () => {
    expect(toastBox({ side, floorTop: null, railRight: 48, barTop: 724, titleBottom: 40, lastSideW: 260 }, 1400).bottom).toBe(700 - TOAST_GAP)
  })
  it('收起：贴图标栏右边、底栏上面 8，宽同上次展开的左栏', () => {
    const b = toastBox({ side: null, floorTop: null, railRight: 48, barTop: 724, titleBottom: 40, lastSideW: 300 }, 1400)
    expect(b).toEqual({ left: 48 + TOAST_GAP, width: 300 - 2 * TOAST_GAP, bottom: 724 - TOAST_GAP, top: 40 + TOAST_GAP, folded: true })
  })
  it('收起、没量到过左栏：照默认 248；窗口窄时不超过一半', () => {
    expect(toastBox({ side: null, floorTop: null, railRight: 0, barTop: 800, titleBottom: 0, lastSideW: 0 }, 1400).width).toBe(248 - 2 * TOAST_GAP)
    expect(toastBox({ side: null, floorTop: null, railRight: 0, barTop: 800, titleBottom: 0, lastSideW: 600 }, 700).width).toBe(350 - 2 * TOAST_GAP)
  })
})

describe('同一句话只显示一条', () => {
  it('白板和软件都报了同一句冲突：留带「打开」的那条；别的句子不动', async () => {
    const { dedupe } = await import('../src/toast-store')
    const s = createToastStore()
    s.show({ key: 'board', text: '同一段在外部被修改', actions: [{ label: '打开', run() {} }] })
    s.show({ key: 'notice', text: '同一段在外部被修改' })
    s.show({ key: 'other', text: '已保存' })
    expect(dedupe(s.list()).map((x) => x.key)).toEqual(['board', 'other'])
  })
})
