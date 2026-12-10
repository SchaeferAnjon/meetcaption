'use strict'
// 问 AI：实时页右栏的第三页和结束后详情页的「问 AI」标签共用这一个面板；课堂、会议、面试都有，文案按模式说（这节课 / 这场会 / 这场面试）。
// 2026-11-25 起对话框换成共用的 @cn/ai-chat（和画布笔记、ParaRead 同一套：气泡、回答、回答下面那排、输入框），代码在 src/renderer/chat/（打包成 ../chat/dist/chat.js）；
// 这个文件留着各模式的文案（askWords）、交给对话框的工具（chatEnv），和字幕那一侧的「问」（wireAskTranscript、flashLine）。
// 回答由主进程一点点发来（ask:update）；问答存在这节课的 session.asks 里。

/**
 * host：{
 *   mode: 'live' | 'after'，
 *   kind()（这一场的模式：'class' | 'meeting' | 'interview'）、sessionId()、base()（开课时间）、seg(id)（字幕段，找不到返回 null）、
 *   jump(segId, sen)、openNote(n)、openSlide(file, at)、openPage(matId, n, label)、
 *   elapsed()（课上：已经讲了多久，毫秒）、terms()（课堂笔记里的术语，起手问法用）、onSeen()（回答完了但用户不在这一页）
 * }
 */
// 各模式的文案：课堂说老师、这节课，会议说对方、这场会，面试说面试官、这场面试
function askWords(kind) {
  if (kind === 'class')
    return {
      placeholder: t('问这节课，比如：H(σ) 到底是什么？'),
      what: { live: t('用这节课的字幕、笔记和截图回答'), after: t('用整节课的字幕、笔记和课件回答') },
      after: t('下课后'),
      why: t('老师为什么这么说？'),
      relate: t('和前面讲的有什么关系？'),
      none: { live: t('课上尚未讲到，以下按通用知识回答'), after: t('这节课没讲到，下面按通用知识回答') },
      aside: (when) => (when ? t(`老师 {0} 只把它当例子提了一句，没展开；下面按通用知识补充`, when) : t('老师只把它当例子提了一句，没展开；下面按通用知识补充')),
      // 联网查过以后：查到了说按查到的资料补；没查成（失败、没结果）并进同一行，不另起一行
      webNone: { live: t('课上尚未讲到，以下按联网搜索的资料回答'), after: t('这节课没讲到，下面按联网查到的资料回答') },
      webAside: (when) => (when ? t(`老师 {0} 只把它当例子提了一句，没展开；下面按联网查到的资料补充`, when) : t('老师只把它当例子提了一句，没展开；下面按联网查到的资料补充')),
      missNone: { live: t('课上尚未讲到，联网搜索也失败，以下按通用知识回答'), after: t('这节课没有讲到，联网搜索也失败，以下按通用知识回答') },
      missAside: (when) => (when ? t(`老师 {0} 只把它当例子提了一句，没有展开；联网搜索失败，以下按通用知识补充`, when) : t('老师只把它当例子提了一句，没有展开；联网搜索失败，以下按通用知识补充')),
      webMiss: t('联网搜索失败，以下按课上内容和通用知识回答'),
      srcTitle: (when) => t(`老师 {0}`, when),
      wait: t('正在看课上讲过的…'),
      emptyTitle: t('没听懂就问'),
      early: t('老师才讲了几分钟，课上的内容还少。现在问，AI 会多用通用知识，并在回答里标出来。'),
      desc: { live: t('AI 会结合老师刚才讲的、实时笔记和截图来答。回答里的时间点一下，左边就回到那句字幕。'), after: t('AI 会结合整节课的字幕、实时笔记、课堂笔记和课件来答。回答里的时间点一下，就打开字幕记录里那一句。') },
      starters: { live: [t('刚才这段讲了什么？'), t('到现在讲了哪些要点？')], after: [t('这节课讲了哪些要点？'), t('老师强调了什么？')] },
      term: (term) => t(`老师说的 {0} 是什么？`, term),
    }
  const iv = kind === 'interview'
  return {
    placeholder: iv ? t('问这场面试，比如：面试官最在意什么？') : t('问这场会，比如：最后定了哪个方案？'),
    what: iv ? { live: t('用这场面试的字幕、笔记和截图回答'), after: t('用整场面试的字幕、笔记和截图回答') } : { live: t('用这场会的字幕、笔记和截图回答'), after: t('用整场会的字幕、笔记和截图回答') },
    after: iv ? t('面试后') : t('会后'),
    why: iv ? t('面试官为什么这么问？') : t('对方为什么这么说？'),
    relate: t('和前面说的有什么关系？'),
    none: iv ? { live: t('面试中尚未提到，以下按通用知识回答'), after: t('这场面试没说到，下面按通用知识回答') } : { live: t('会上尚未提到，以下按通用知识回答'), after: t('这场会没说到，下面按通用知识回答') },
    aside: (when) =>
      iv
        ? when
          ? t(`面试官 {0} 只顺带提了一句，没展开；下面按通用知识补充`, when)
          : t('面试官只顺带提了一句，没展开；下面按通用知识补充')
        : when
          ? t(`会上 {0} 只顺带提了一句，没展开；下面按通用知识补充`, when)
          : t('会上只顺带提了一句，没展开；下面按通用知识补充'),
    webNone: iv ? { live: t('面试中尚未提到，以下按联网搜索的资料回答'), after: t('这场面试没说到，下面按联网查到的资料回答') } : { live: t('会上尚未提到，以下按联网搜索的资料回答'), after: t('这场会没说到，下面按联网查到的资料回答') },
    webAside: (when) =>
      iv
        ? when
          ? t(`面试官 {0} 只顺带提了一句，没展开；下面按联网查到的资料补充`, when)
          : t('面试官只顺带提了一句，没展开；下面按联网查到的资料补充')
        : when
          ? t(`会上 {0} 只顺带提了一句，没展开；下面按联网查到的资料补充`, when)
          : t('会上只顺带提了一句，没展开；下面按联网查到的资料补充'),
    missNone: iv ? { live: t('面试中尚未提到，联网搜索也失败，以下按通用知识回答'), after: t('这场面试没有提到，联网搜索也失败，以下按通用知识回答') } : { live: t('会上尚未提到，联网搜索也失败，以下按通用知识回答'), after: t('这场会没有提到，联网搜索也失败，以下按通用知识回答') },
    missAside: (when) =>
      iv
        ? when
          ? t(`面试官 {0} 只顺带提了一句，没有展开；联网搜索失败，以下按通用知识补充`, when)
          : t('面试官只顺带提了一句，没有展开；联网搜索失败，以下按通用知识补充')
        : when
          ? t(`会上 {0} 只顺带提了一句，没有展开；联网搜索失败，以下按通用知识补充`, when)
          : t('会上只顺带提了一句，没有展开；联网搜索失败，以下按通用知识补充'),
    webMiss: iv ? t('联网搜索失败，以下按面试内容和通用知识回答') : t('联网搜索失败，以下按会上内容和通用知识回答'),
    srcTitle: (when) => (iv ? t(`面试 {0}`, when) : t(`会上 {0}`, when)),
    wait: iv ? t('正在看面试里说过的…') : t('正在看会上说过的…'),
    emptyTitle: iv ? t('拿不准就问') : t('没跟上就问'),
    early: iv ? t('面试才开始几分钟，说过的内容还少。现在问，AI 会多用通用知识，并在回答里标出来。') : t('会议才开了几分钟，说过的内容还少。现在问，AI 会多用通用知识，并在回答里标出来。'),
    desc: iv
      ? { live: t('AI 会结合面试里刚才说的、实时笔记和截图来答。回答里的时间点一下，左边就回到那句字幕。'), after: t('AI 会结合整场面试的字幕、实时笔记和截图来答。回答里的时间点一下，就打开字幕记录里那一句。') }
      : { live: t('AI 会结合会上刚才说的、实时笔记和截图来答。回答里的时间点一下，左边就回到那句字幕。'), after: t('AI 会结合整场会的字幕、实时笔记和截图来答。回答里的时间点一下，就打开字幕记录里那一句。') },
    starters: iv
      ? { live: [t('面试官刚才问的是什么？'), t('到现在问了哪些问题？')], after: [t('面试官问了哪些问题？'), t('哪些地方我没答好？')] }
      : { live: [t('刚才这段在聊什么？'), t('到现在定下了哪些事？')], after: [t('这场会定下了哪些事？'), t('对方提了哪些要求？')] },
    term: (term) => (iv ? t(`面试官说的 {0} 是什么？`, term) : t(`对方说的 {0} 是什么？`, term)),
  }
}

/** 交给对话框（src/renderer/chat，打包好的 window.mcChat）的工具：文案、图标、时间、谁说的、Markdown 和公式、调主进程、提示、收费页 */
function chatEnv() {
  return {
    t: (s, ...a) => t(s, ...a),
    iconSvg: (name, size) => ui.iconSvg(name, size),
    iconEl: (name, size) => icon(name, size),
    call,
    failed,
    fmtTime,
    fmtOffset,
    whoLabel,
    segWho,
    renderMarkdown,
    texRepair: (tex) => (window.texfix ? window.texfix.repair(tex, { formula: true }) : tex),
    copy: (text) => copyText(text, t('回答已拷贝')),
    toast: (o) => ui.toast(o),
    member: () => state.settings?.plan === 'member',
    openPricing: () => openPricing(),
    aiSettings: () => aiSettings(),
    words: askWords,
    // 问 AI 借画布笔记的 agent 那一套（主进程 class/askAgent.js）在不在；在时对话框用 chat/AgentPanel.jsx
    agent: () => Boolean(state.askAgent),
    subscribe,
    openSession: (id) => go('meeting', { id, tab: 'ask' }),
  }
}

/** 问 AI 的面板：对话框本身是共用的 @cn/ai-chat（React，打包在 ../chat/dist/chat.js），MeetCaption 自己的部分在 src/renderer/chat/ 下面 */
function askPanel(host) {
  return window.mcChat.askPanel(host, chatEnv())
}

/**
 * 字幕里的「问」：鼠标移到一句上，右上角出现「问」；选中几个词，上方浮出「问 AI」。
 * container 是装着 .tline[data-id] 的那一块；onAsk({ segId, sel }) 引用这一句（sel 是选中的词，整句时为空）。
 * → 取消的函数
 */
function wireAskTranscript(container, onAsk) {
  let pop = null
  const hide = () => (pop?.remove(), (pop = null))
  const lineOf = (n) => n?.parentElement?.closest?.('.tline[data-id]') ?? null
  // 一段字幕里有好几句：问的是鼠标停着的那一句，「问」挪到这一句的右边（往右平移过去就点到，路上不经过别的句子）
  const onOver = (e) => {
    const pair = e.target.closest?.('.tline-pair')
    const line = pair?.closest('.tline[data-id]')
    if (!line) return
    line.dataset.askSen = String([...line.querySelectorAll('.tline-pair')].indexOf(pair))
    const btn = line.querySelector('.ask-line-btn')
    if (btn) btn.style.top = `${Math.max(5, pair.offsetTop - 2)}px`
  }
  container.addEventListener('mouseover', onOver)
  const add = () => {
    for (const line of container.querySelectorAll('.tline[data-id]:not(.tline-slide)')) {
      if (line.querySelector('.ask-line-btn')) continue
      line.append(
        el('button.ask-line-btn', { type: 'button', title: t('问 AI 这一句'), 'aria-label': t('问 AI 这一句'), dataset: { part: '字幕行上的问' }, onClick: (e) => (e.stopPropagation(), onAsk({ segId: line.dataset.id, sel: '', sen: Number(line.dataset.askSen ?? 0) })) }, icon('message-circle-question', 14), el('span', { text: t('问') })),
      )
    }
  }
  const onUp = () =>
    setTimeout(() => {
      const sel = window.getSelection()
      const text = String(sel ?? '').replace(/\s+/g, ' ').trim()
      hide()
      if (!text || text.length > 300 || !sel.rangeCount) return
      const range = sel.getRangeAt(0)
      const line = lineOf(range.startContainer) ?? lineOf(range.commonAncestorContainer)
      if (!line || !container.contains(line)) return
      pop = el('button.ask-sel', { type: 'button', dataset: { part: '选中后问 AI' }, onMousedown: (e) => e.preventDefault(), onClick: () => (hide(), onAsk({ segId: line.dataset.id, sel: text })) }, icon('message-circle-question', 14), t('问 AI'))
      document.body.append(pop)
      place()
    }, 0)
  // 选中的词上方：实时记录一直在往下滚（新字幕来了），按动了的位置跟着挪；选的词滚出了视野或选区没了才收起
  const place = () => {
    if (!pop) return
    const sel = window.getSelection()
    if (!sel?.rangeCount || !String(sel).trim()) return hide()
    const r = sel.getRangeAt(0).getBoundingClientRect()
    const box = (container.closest('.pane-body') ?? container).getBoundingClientRect()
    if (r.bottom < box.top + 4 || r.top > box.bottom - 4) return hide()
    pop.style.left = `${Math.max(8, Math.round(r.left + r.width / 2 - pop.offsetWidth / 2))}px`
    pop.style.top = `${Math.max(8, Math.round(r.top - pop.offsetHeight - 10))}px`
  }
  const onDown = (e) => {
    if (!e.target.closest?.('.ask-sel')) hide()
  }
  container.addEventListener('mouseup', onUp)
  document.addEventListener('mousedown', onDown)
  const scrollParent = container.closest('.pane-body')
  scrollParent?.addEventListener('scroll', place)
  add()
  const mo = new MutationObserver(add)
  mo.observe(container, { childList: true })
  return () => {
    mo.disconnect()
    hide()
    container.removeEventListener('mouseup', onUp)
    container.removeEventListener('mouseover', onOver)
    document.removeEventListener('mousedown', onDown)
    scrollParent?.removeEventListener('scroll', place)
  }
}

/** 点时间回到的那句：亮一下再淡掉 */
function flashLine(line, sen) {
  line.classList.remove('ask-flash')
  void line.offsetWidth
  line.classList.add('ask-flash')
  setTimeout(() => line.classList.remove('ask-flash'), 2700)
  const pair = Number.isInteger(sen) ? line.querySelectorAll('.tline-pair')[sen] : null
  if (pair) {
    pair.classList.add('ask-flash-pair')
    setTimeout(() => pair.classList.remove('ask-flash-pair'), 2700)
  }
}
