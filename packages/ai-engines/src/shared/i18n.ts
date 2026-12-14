/**
 * 共用包里的界面字：中文原句当键，{name} 放变量，由宿主交翻译（画布笔记、画布今日中英两种，ParaRead 九种）。
 * 宿主启动时 setI18n 一次；没交的时候（单元测试）照中文原句填变量。
 */
/** 和画布笔记的 Params 一样：null、undefined 的占位原样留着；ctx 是「用在哪」，不填进句子 */
export type Params = { ctx?: string } & Record<string, string | number | boolean | null | undefined>

export interface I18n {
  t(key: string, p?: Params): string
  /** 列举：中文「A、B、C」，英文「A, B, and C」 */
  list(items: readonly string[]): string
}

/**
 * 填变量：{name} 换成值，{name|单数|复数} 按那个数选一个词（只出词，数字照旧写 {name}）。lang 是 'fr' 时 0 和 1 都算单数，别的语言只有 1。
 * ParaRead、MeetCaption 的表照这个写复数，它们的宿主查到译文后交给这里填；画布笔记的英文表用函数算复数，不经这里。
 */
export function fillParams(text: string, p?: Params, lang?: string): string {
  if (!p) return text
  const skip = (k: string) => p[k] === undefined || p[k] === null || k === 'ctx'
  const one = (n: number) => (lang === 'fr' ? Math.abs(n) < 2 : n === 1)
  return text
    .replace(/\{(\w+)\|([^|}]*)\|([^}]*)\}/g, (m, k: string, a: string, b: string) => (skip(k) ? m : one(Number(p[k])) ? a : b))
    .replace(/\{(\w+)\}/g, (m, k: string) => (skip(k) ? m : String(p[k])))
}

let impl: I18n = { t: fillParams, list: (items) => items.join('、') }

export function setI18n(i: I18n) {
  impl = i
}

export const t = (key: string, p?: Params): string => impl.t(key, p)
export const list = (items: readonly string[]): string => impl.list(items)
