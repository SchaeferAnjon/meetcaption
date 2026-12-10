// 回答里 MeetCaption 自己的那几样，都照画布笔记的样子交给 @cn/ai-chat 的组件画：主进程按行解析好的回答（class/askPrompt.js 的 parseAsk：
// 覆盖、要点、几条、依据、接着问）拼成 Markdown 交给 AnswerTurn 画；「这一问会上讲没讲、联网查没查成」写在回答头那一行（AnswerTurn 的 head）；
// 依据（字幕时间、笔记、截图、课件页、网页）和接着问交给回答下面那排（AnswerBar 的 acts、menu、replies，见 sources.jsx）。

/** 联网没查成（失败或没结果） */
export const missed = (r) => r.web?.status === 'failed' || r.web?.status === 'empty'

/** 「课上讲没讲」那一句：讲过不写；没讲到、只提了一句时按查没查网说 */
export function coverText(r, { words, timeOfSeg }) {
  const c = r.cover
  if (!c || c.kind === 'full') return ''
  const kind = r.web?.status === 'ok' ? 'web' : missed(r) ? 'miss' : ''
  if (c.kind === 'none') return (kind === 'web' ? words.webNone : kind === 'miss' ? words.missNone : words.none)[r.after ? 'after' : 'live']
  return (kind === 'web' ? words.webAside : kind === 'miss' ? words.missAside : words.aside)(c.segId ? timeOfSeg(c.segId, c.at) : '')
}

/** 联网没查成那一句：只在没有「覆盖」那一句可以并进去时出 */
export const webText = (r, o) => (missed(r) && !coverText(r, o) ? o.words.webMiss : '')

/** 还没出字时那一行（AnswerTurn 的 thinking）：在联网查、查到了在整理、没查成、在看会上说过的 */
export function waitText(r, o) {
  if (r.status !== 'streaming' || r.gist || r.points?.length) return null
  if (r.web?.status === 'searching') return o.env.t('正在联网查「{0}」…', r.web.query)
  if (r.web?.status === 'ok') return o.env.t('已找到资料，正在整理回答…')
  return webText(r, o) || o.words.wait
}

/**
 * 回答头那一行（AnswerTurn 的 head，照画布笔记「✓ 读了第4页 · Claude Code」的样子）：会上还没说到 / 只提了一句 / 联网没查成；
 * 讲过的、还在出字的不写。图标：没说到画书、只提了一句画 i、联网没查成画地球
 */
export function answerHead(r, o) {
  if (r.status === 'streaming' && !r.gist && !r.points?.length) return null
  const ct = coverText(r, o)
  if (ct) return { read: ct, icon: r.cover.kind === 'none' ? 'book-open' : 'info' }
  const wt = webText(r, o)
  return wt ? { read: wt, icon: 'globe' } : null
}

/** 要点、几条拼成 Markdown：要点一段，几条是列表，独占一行的公式是 $$…$$（先过 texfix 修模型写坏的转义） */
export function answerMarkdown(r, env) {
  const points = (r.points ?? []).map((p) => (p.tex != null ? `\n$$${env.texRepair(p.tex)}$$\n` : `- ${p.text}`))
  return [r.gist ?? '', points.join('\n')].filter(Boolean).join('\n\n')
}

/** 拷贝的字：要点一行，几条一行一条，公式照 $$…$$ */
export const answerText = (r) =>
  [r.gist ? (r.points?.length ? `${r.gist}\n` : r.gist) : '', ...(r.points ?? []).map((p) => (p.tex ? `$$${p.tex}$$` : `- ${p.text}`))].filter(Boolean).join('\n')
