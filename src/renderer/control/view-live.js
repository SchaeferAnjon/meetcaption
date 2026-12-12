'use strict'
// 会议进行中：顶部项目、计时、停止；下面一条音量和字幕窗控制；左边实时记录。
// 右栏：实时笔记（课堂是大纲、强调、作业；会议是议题、结论、待办；面试是问过的问题和要点）、AI 回答（和悬浮答题框同步，最新在上）和「问 AI」（自己问，三种模式都有，见 ask.js）。
// 面试先看 AI 回答，会议和课堂先看实时笔记。
// 开会时收到的字幕、回答、笔记、截图存在 state.live 里，切到别的视图再回来还在。

const ANSWERS_SHOWN = 12

// 点的这一句自己的回答：segIds 最后一段是被问的那句，前面是带进去的铺垫。
// 按快捷键答的那次可能把前一个问题也带上（Bob 那句 + 最大风险那句），不能当成 Bob 那句的回答。多条取最新的
function answerOfSeg(answers, segId) {
  return answers.filter((a) => a.segIds?.at(-1) === segId).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null
}

VIEWS.live = {
  mount(ctx) {
    const header = () => renderLiveHeader(ctx)
    const mode = () => liveMode()
    const isClass = () => mode() === 'class'

    // 音量和字幕窗控制
    const meterOther = el('div.meter.meter-other', {}, el('i'))
    const meterMe = el('div.meter.meter-me', {}, el('i'))
    const otherLabel = el('span')
    const meLabel = el('span')
    const otherIcon = el('span.live-meter-icon')
    const meIcon = el('span.live-meter-icon')
    const otherMeter = el('div.live-meter', {}, otherIcon, otherLabel, meterOther)
    const meMeter = el('div.live-meter', {}, meIcon, meLabel, meterMe)
    // 会上换麦克风：显示正在用的那个，点开列出电脑上的麦克风
    const micBtn = el('button.btn.btn-sm.btn-ghost.live-mic', { type: 'button', title: t('换麦克风'), onClick: () => pickMic(micBtn) })
    const meters = el('div.live-meters', {}, otherMeter, meMeter, micBtn)
    const captureBtn = el('button.btn.btn-sm.live-capture', { type: 'button', onClick: () => capture() })
    // 录屏开关：开着时红底、红点闪、显示这一段录了多久；暂停记录时录屏也停着
    const recTime = el('span.live-rec-time.num')
    const recBtn = el('button.btn.btn-sm.live-rec', { type: 'button', 'aria-pressed': 'false', dataset: { part: '录屏开关' }, onClick: () => toggleRec() })
    const toggleBtn = el('button.btn.btn-sm', { type: 'button', onClick: () => call('toggleOverlay') })
    const editBtn = el('button.btn.btn-sm.btn-ghost', { type: 'button', onClick: () => call('editOverlay', !state.overlay.editMode) })
    const moreBtn = iconButton('ellipsis', t('字幕窗的更多操作'), () =>
      ui.menu(
        moreBtn,
        [
          { label: t('恢复字幕和答题框的默认位置'), icon: 'refresh-cw', onSelect: () => call('resetOverlayPosition').then(() => ui.toast({ title: t('已回到默认位置'), type: 'success' })) },
          { label: t('字幕与答题框设置…'), icon: 'captions', onSelect: () => openSettings('overlay') },
          { label: t('AI 答题设置…'), icon: 'sparkles', onSelect: () => openSettings('assist') },
          isClass() && { label: t('课堂设置…'), icon: 'graduation-cap', onSelect: () => openSettings('class') },
        ].filter(Boolean),
        { align: 'end' },
      ),
    )
    moreBtn.classList.add('btn-sm')
    const askBtn = el('button.btn.btn-sm', { type: 'button', onClick: () => ask(askBtn) })
    const askVr = el('span.vr.live-vr')
    const bar = el('div.live-bar', {}, meters, el('span.header-spacer'), captureBtn, recBtn, toggleBtn, editBtn, moreBtn, askVr, askBtn)
    const summaryLine = el('div.live-summary.text-2')
    const framesLine = el('div.live-frames.text-2', { hidden: true, role: 'status' })

    // 实时记录（字幕和课堂截图按时间排在一起）
    const list = el('div.transcript.live-transcript', { role: 'log', 'aria-live': 'off', 'aria-label': t('实时记录') })
    speakerTips(list)
    const empty = el('div.live-empty')
    const scroller = el('div.pane-body.live-scroll', { tabindex: '0' }, empty, list)
    const jump = el('button.btn.btn-sm.jump-latest', { type: 'button', hidden: true, onClick: () => ((scroller.scrollTop = scroller.scrollHeight), (jump.hidden = true)) }, icon('chevron-down', 14), t('回到最新'))
    const left = el('div.live-left', {}, scroller, jump)

    // 右栏：AI 回答
    const answerList = el('div.answer-list')
    const answerEmpty = el('div.answer-empty')
    const answerNote = el('div.answer-note-line', { hidden: true })
    const answerCount = el('span.count.num')
    // 会开完了顶上那条就收起来，「让 AI 回答」挪到这里（会后按快捷键也能答刚才那场会的问题）
    const askAfter = el('button.btn.btn-sm.btn-ghost', { type: 'button', hidden: true, onClick: () => ask(askAfter) }, icon('sparkles', 14), t('让 AI 回答'))
    // 自动回答开关：开会和面试各记各的（assist.auto / assist.autoInterview），开会途中拨了马上生效；课堂不自动回答，不显示
    const autoKeyOf = () => (mode() === 'interview' ? 'autoInterview' : 'auto')
    const autoOn = () => state.settings?.assist?.[autoKeyOf()] !== false
    const autoToggle = ui.toggle({
      size: 'sm',
      label: t('自动回答'),
      description: t('对方问完立即回答；关闭后点「让 AI 回答」或按快捷键才回答'),
      onChange: async (on, input) => {
        const r = await call('updateSettings', { assist: { [autoKeyOf()]: on } })
        if (failed(r)) input.checked = !on
      },
    })
    const autoRow = el('div.answer-auto', {}, autoToggle)
    const answersBody = el('div.pane-body.answer-scroll', {}, autoRow, answerNote, answerEmpty, answerList)

    // 右栏：实时笔记
    const every = () => state.settings?.class?.notesEveryMin ?? 2
    const notesWhat = { class: t('老师讲大约 {n} 分钟后，AI 把要点、公式、老师强调的考点和作业整理在这里'), meeting: t('开会大约 {n} 分钟后，AI 把议题、结论和待办整理在这里'), interview: t('面试大约 {n} 分钟后，AI 把问过的问题、你答的要点和面试官在意的地方整理在这里') }
    const notes = notesView({ mode, collapseOld: true, emptyText: () => t(`{0}，之后每 {1} 分钟更新一次。`, (notesWhat[mode()] ?? notesWhat.meeting).replace('{n}', every()), every()) })
    const notesLine = el('div.notes-line', { hidden: true })
    const notesBody = el('div.pane-body.notes-scroll', {}, notesLine, notes.root)
    ctx.dispose(notes.destroy)

    // 右栏：问 AI（课堂、会议、面试都有）。问答由主进程流式发来，存在 state.live.asks 里，切到别的页再回来还在
    const live = () => state.live
    const askAt = (id) => live()?.segs.get(id) ?? null
    const askPanelView = askPanel({
      mode: 'live',
      kind: mode,
      sessionId: () => live()?.sessionId ?? null,
      base: () => live()?.startedAt ?? 0,
      seg: askAt,
      segs: () => [...(live()?.segs.values() ?? [])],
      jump: (segId, sen) => jumpToLine(segId, sen),
      openNote: (n) => openNoteSection(n),
      openSlide: (file, at) => openSlide(slideSrc(live()?.slides.find((x) => x.file === file) ?? { file }, live()?.dir), t(`截图 {0}`, fmtTime(at))),
      openPage: (matId, n, label) => live()?.dir && openSlide(fileUrl(`${String(live().dir).replace(/[\\/]+$/, '')}/materials/${matId}/p${String(n).padStart(3, '0')}.jpg`), label),
      elapsed: () => (live()?.ended ? (live().endedAt ?? Date.now()) : Date.now()) - (live()?.startedAt ?? Date.now()),
      terms: () => live()?.notes?.terms ?? [],
      notes: () => live()?.notes ?? null,
      forget: (id) => live()?.asks.delete(id),
      onSeen: () => (unseenAsk = true) && renderSide(),
    })
    ctx.dispose(askPanelView.destroy)
    const askBody = askPanelView.root

    // 右栏的头：「实时笔记 | AI 回答 | 问 AI」；答题关着时没有 AI 回答
    const firstTab = () => (mode() === 'interview' ? 'answers' : 'notes')
    let sideTab = firstTab()
    const tabNotes = el('button.side-tab', { type: 'button', role: 'tab', onClick: () => setSide('notes') }, icon('notebook-pen', 14), t('实时笔记'))
    const tabAnswers = el('button.side-tab', { type: 'button', role: 'tab', onClick: () => setSide('answers') }, icon('sparkles', 14), t('AI 回答'), answerCount)
    const tabAsk = el('button.side-tab.ask-tab', { type: 'button', role: 'tab', dataset: { part: '问 AI 标签' }, onClick: () => setSide('ask') }, icon('message-circle-question', 14), t('问 AI'))
    const notesStamp = el('span.side-stamp.num')
    const sideHead = el('div.pane-subheader.side-head', { role: 'tablist' }, tabNotes, tabAnswers, tabAsk, el('span.header-spacer'), notesStamp, askAfter)
    const side = el('aside.live-answers', { 'aria-label': t('右栏') }, sideHead, notesBody, answersBody, askBody)
    const split = el('div.live-split', {}, left, side)
    ctx.body.append(bar, summaryLine, framesLine, split)
    // 开会时横幅（快捷键被占用、最后一场、场次用完了…）放在工具行下面：工具行离窗口顶边的距离就固定了，
    // 答题框默认位置照这个距离躲开它右端的「让 AI 回答」（answerBounds.js 的 CONTROL_HEADER）。以前横幅在工具行上面，把它挤到答题框底下点不着
    const noticeBox = document.getElementById('notices')
    bar.after(noticeBox)
    ctx.dispose(() => document.getElementById('header').after(noticeBox))

    const nodes = new Map() // 段落 id → 行
    const slideNodes = new Set()
    const cards = new Map()
    let hoveringTerm = false
    let unseenAnswers = 0
    let unseenAsk = false
    ctx.dispose(wireTerms(list))
    list.addEventListener('mouseover', (e) => (hoveringTerm = Boolean(e.target.closest?.(window.bilingual.TIP_SELECTOR))))
    list.addEventListener('mouseleave', () => (hoveringTerm = false))
    scroller.addEventListener('scroll', () => {
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 60) jump.hidden = true
    })

    function setSide(tv) {
      sideTab = tv
      if (tv === 'answers') unseenAnswers = 0
      if (tv === 'ask') {
        unseenAsk = false
        askPanelView.refreshStatus()
      }
      renderSide()
      if (tv === 'ask') askPanelView.focus()
    }

    function renderSide() {
      const assistOn = state.settings?.assist?.enabled !== false
      const tab = sideTab === 'answers' && !assistOn ? 'notes' : sideTab
      tabAnswers.hidden = !assistOn
      tabNotes.setAttribute('aria-selected', String(tab === 'notes'))
      tabAnswers.setAttribute('aria-selected', String(tab === 'answers'))
      tabAsk.setAttribute('aria-selected', String(tab === 'ask'))
      tabAnswers.classList.toggle('has-unseen', unseenAnswers > 0 && tab !== 'answers')
      tabAsk.classList.toggle('has-unseen', unseenAsk && tab !== 'ask')
      notesBody.hidden = tab !== 'notes'
      answersBody.hidden = tab !== 'answers'
      askBody.hidden = tab !== 'ask'
      notesStamp.hidden = tab !== 'notes' || !state.live?.notesAt
      if (!notesStamp.hidden) notesStamp.textContent = t(`{0} 更新`, fmtTime(state.live.notesAt))
    }

    function renderMeters() {
      const live = state.live
      const cls = isClass()
      const src = live?.classSource ?? 'mic'
      const s = state.settings ?? {}
      // 课堂教室现场：麦克风是主声源（老师）；网课：电脑声音是老师
      fill(otherIcon, icon(cls && src === 'system' ? 'monitor' : 'volume-2', 14))
      fill(meIcon, icon('mic', 14))
      otherLabel.textContent = cls ? (src === 'system' ? t('网课') : t('电脑')) : t('对方')
      meLabel.textContent = cls && src === 'mic' ? t('教室') : t('我')
      otherMeter.title = t(`{0}的音量`, otherLabel.textContent)
      meMeter.title = t(`{0}的音量`, meLabel.textContent)
      otherMeter.hidden = cls && src === 'mic'
      meMeter.hidden = !(cls && src === 'mic') && s.captureMic === false
      const mic = state.devices?.mic
      micBtn.hidden = meMeter.hidden || !mic || state.engine.paused
      if (!micBtn.hidden) {
        const name = mic.label || t('系统默认麦克风')
        micBtn.title = `${name}\n${t('换麦克风')}` // 名字被截断时悬停看全名
        fill(micBtn, el('span.truncate', { text: name }), icon('chevron-down', 12))
      }
    }

    function renderBar() {
      const s = state.settings ?? {}
      const live = state.live
      const on = running() || state.engine.state === 'starting'
      bar.hidden = !on
      askAfter.hidden = on || !live?.ended || s.assist?.enabled === false
      meters.hidden = !on
      renderMeters()
      const ov = state.overlay
      toggleBtn.hidden = !on
      editBtn.hidden = !on && !ov.editMode
      moreBtn.hidden = !on
      captureBtn.hidden = !on
      const slideKey = s.class?.hotkeySlide
      fill(captureBtn, icon('camera', 14), t('截取画面'), slideKey ? kbd(slideKey, { size: 'sm' }) : null)
      renderRec()
      fill(toggleBtn, icon(ov.visible ? 'eye-off' : 'eye', 14), ov.visible ? t('隐藏字幕') : t('显示字幕'), state.hotkey.accel ? kbd(state.hotkey.accel, { size: 'sm' }) : null)
      fill(editBtn, icon(ov.editMode ? 'check' : 'monitor', 14), ov.editMode ? t('完成调整') : t('调整位置'))
      editBtn.classList.toggle('btn-ghost', !ov.editMode)
      const assistOn = s.assist?.enabled !== false
      askBtn.hidden = !assistOn
      askVr.hidden = !assistOn || !on
      fill(askBtn, icon('sparkles', 14), t('让 AI 回答'), s.assist?.hotkeyAsk && state.hotkey.ask?.accel ? kbd(s.assist.hotkeyAsk, { size: 'sm' }) : null)
      if (!on) for (const m of [meterOther, meterMe]) m.style.setProperty('--value', '0%')
      renderSide()
    }

    function renderRec() {
      const on = running()
      const rec = state.screenRec ?? {}
      const mine = rec.sessionId && rec.sessionId === state.live?.sessionId
      const wanted = Boolean(mine && rec.on)
      const recording = Boolean(mine && rec.recording)
      const paused = wanted && !recording && state.engine.paused
      recBtn.hidden = !on
      recBtn.disabled = Boolean(rec.starting)
      recBtn.classList.toggle('is-loading', Boolean(rec.starting))
      recBtn.classList.toggle('is-rec', recording)
      recBtn.classList.toggle('is-held', paused)
      recBtn.setAttribute('aria-pressed', String(wanted))
      const hk = state.settings?.hotkeyScreen
      const key = hk && state.hotkey.screen?.accel && !state.hotkey.screen?.error ? kbd(hk, { size: 'sm' }) : null
      if (recording) {
        recTime.textContent = fmtOffset(Date.now() - (rec.startAt ?? Date.now()))
        fill(recBtn, el('span.live-rec-dot'), t('录屏'), recTime, key)
        recBtn.title = t('点击停止录屏，这一段保存到这场的文件夹')
      } else if (paused) {
        fill(recBtn, icon('pause', 14), t('录屏已暂停'), key)
        recBtn.title = t('记录暂停时录屏也停着，继续记录后接着录（另存一段）')
      } else {
        fill(recBtn, icon('video', 14), t('录屏'), key)
        recBtn.title = rec.count && mine ? t(`这一场已经录了 {0} 段，共 {1}，点一下再录一段`, rec.count, recLen(rec.totalMs)) : t('录下鼠标所在的那块屏幕和双方的声音，视频和这场的记录放在一起')
      }
    }
    // 录了多久：不到 1 分钟写秒，满 1 分钟写「12 分钟」
    const recLen = (ms = 0) => (ms < 60_000 ? t(`{0} 秒`, Math.max(1, Math.round(ms / 1000))) : fmtDuration(ms))

    async function toggleRec() {
      recBtn.classList.add('is-loading')
      await toggleScreenRec()
      recBtn.classList.remove('is-loading')
      renderRec()
    }

    // 停止以后：从录屏里截画面的进度
    function renderFrames() {
      const live = state.live
      const p = live?.ended ? state.recFrames.get(live.sessionId) : null
      framesLine.hidden = !p
      if (!p) return
      fill(framesLine, ui.spinner(12), el('span', { text: p.total > 1 ? t(`正在从录屏里截画面（第 {0} 段，共 {1} 段）… {2}%`, Math.min(p.total, (p.index ?? 0) + 1), p.total, Math.round((p.fraction ?? 0) * 100)) : t(`正在从录屏里截画面… {0}%`, Math.round((p.fraction ?? 0) * 100)) }))
    }

    function renderSummary() {
      const live = state.live
      summaryLine.hidden = !live?.ended
      renderFrames()
      if (!live?.ended) return
      const segs = [...live.segs.values()].filter((x) => x.text)
      const rec = state.screenRec ?? {}
      const recs = rec.sessionId === live.sessionId && rec.count ? t(`{0} 段录屏，共 {1}`, rec.count, recLen(rec.totalMs)) : null
      const bits = [live.endedAt && live.startedAt ? fmtDuration(live.endedAt - live.startedAt) : null, t(`{0} 段字幕`, segs.length), live.slides?.length ? t(`{0} 张截图`, live.slides.length) : null, recs, live.answers.size ? t(`{0} 条 AI 回答`, live.answers.size) : null]
      const after = isClass() ? t('生成课堂笔记时 AI 会整理出大纲、公式、考点和作业。') : t('生成纪要时 AI 会整理出要点、待办和 DDL。')
      fill(summaryLine, icon('circle-check', 14), t(`已保存到「{0}」：{1}。{2}`, projectName(live.projectId), bits.filter(Boolean).join(t('，')), after))
    }

    function renderEmpty() {
      ui.clear(empty)
      const cls = isClass()
      empty.append(
        ui.emptyState({
          icon: cls ? 'graduation-cap' : 'captions',
          title: cls ? t('等老师开讲') : t('等对方开口'),
          description: cls
            ? t('识别出的字幕会显示在这里，每句原文下方紧跟译文，同一种颜色表示对应的意思。网课的课件可点「截取画面」保存。')
            : t('识别出来的字幕会出现在这里。每句原文下面紧跟译文，同一种颜色是对应的意思；提问句标黄，专业术语悬停看解释。'),
        }),
      )
      empty.hidden = nodes.size + slideNodes.size > 0
    }

    // 分了说话人的标签点一下改名：正在记录时引擎会把这个人的每一行按新名字重发一遍；已经停了的这里自己改
    const renamed = (speakers, sp, name) => {
      for (const seg of state.live?.segs.values() ?? []) {
        if (seg.sp !== sp || seg.who === 'me' || seg.speaker === name) continue
        seg.speaker = speakers?.[sp] ?? name
        if (nodes.has(seg.id)) onSegment(seg)
      }
    }
    const segOpts = () => ({ mode: mode(), rename: { sessionId: state.live?.sessionId, onDone: renamed } })
    const slideOpts = () => ({ dir: state.live?.dir, startedAt: state.live?.startedAt })

    // 按时间把节点插到对的位置（截图可能比正在说的那句早一点）
    function insertByTime(n) {
      const t = Number(n.dataset.t)
      let after = list.lastElementChild
      while (after && Number(after.dataset.t) > t) after = after.previousElementSibling
      if (!after) list.prepend(n)
      else after.after(n)
    }

    // 点提问句：句子下面展开一个小框显示这句的 AI 回答，没答过（或上次失败）就现在答；再点一次收起。
    // 框挂在句子节点里，字幕滚动不受影响；句子节点被换掉（译文到了、重画）时挪到新节点上。
    const qBoxes = new Map() // segId → { root, body, card }

    const answerFor = (segId) => answerOfSeg(state.live ? [...state.live.answers.values()] : [], segId)

    function attachQBox(segId) {
      const b = qBoxes.get(segId)
      const main = nodes.get(segId)?.querySelector('.tline-main')
      if (b && main && b.root.parentNode !== main) main.append(b.root)
    }

    function fillQBox(b, a) {
      if (!b.card) {
        b.card = answerCard(a, { live: true })
        b.body.replaceChildren(b.card.root)
      } else b.card.update(a)
    }

    async function toggleQuestion(segId) {
      const open = qBoxes.get(segId)
      if (open) {
        open.root.remove()
        qBoxes.delete(segId)
        return
      }
      const body = el('div.qbox-body', {}, el('div.qbox-wait', {}, el('span.spinner'), el('span', { text: t('正在回答这句…') })))
      const close = iconButton('x', t('收起回答'), () => toggleQuestion(segId))
      close.classList.add('btn-sm')
      const b = { root: el('div.qbox', {}, el('div.qbox-head', {}, icon('sparkles', 13), el('span', { text: t('AI 回答') }), el('span.header-spacer'), close), body), body, card: null }
      qBoxes.set(segId, b)
      attachQBox(segId)
      const have = answerFor(segId)
      if (have && !have.error && !have.cancelled) return fillQBox(b, have)
      const r = await call('askSegment', segId)
      if (!ctx.alive() || qBoxes.get(segId) !== b) return
      if (failed(r)) body.replaceChildren(el('div.answer-note.is-error', { text: r?.error || t('没能开始回答') }))
    }

    list.addEventListener('click', (e) => {
      const line = e.target.closest('.tline.is-question')
      if (!line || e.target.closest('.qbox, button, a, .term, .fix')) return
      if (String(window.getSelection?.() ?? '').trim()) return // 在选文字，不算点
      toggleQuestion(line.dataset.id)
    })

    // 回答里点时间：左边字幕滚到那一句，亮一下再淡掉；不再跟着最新走，右下角出「回到最新」
    function jumpToLine(segId, sen) {
      const line = list.querySelector(`.tline[data-id="${CSS.escape(String(segId))}"]`)
      if (!line) return ui.toast({ title: t('这一句已经不在实时记录里了'), message: t('下课后在「字幕记录」里能找到'), type: 'info' })
      line.scrollIntoView({ block: 'center', behavior: 'smooth' })
      flashLine(line, sen)
      // 平滑滚动一开始还在底部，字幕区自己会把「回到最新」藏起来，等滚完再露出来
      setTimeout(() => (jump.hidden = false), 700)
    }

    function openNoteSection(n) {
      setSide('notes')
      requestAnimationFrame(() => {
        const sec = notesBody.querySelectorAll('.notes-sec')[n]
        if (!sec) return
        if (sec.classList.contains('is-collapsed')) sec.querySelector('.notes-sec-head')?.click()
        sec.scrollIntoView({ block: 'start', behavior: 'smooth' })
        flashLine(sec)
      })
    }

    // 字幕里选几个词、或者移到一句上点「问」：引用进输入框，切到「问 AI」
    ctx.dispose(
      wireAskTranscript(list, (q) => {
        setSide('ask')
        askPanelView.quote(q)
      }),
    )

    function renderAll() {
      ui.clear(list)
      nodes.clear()
      slideNodes.clear()
      const segs = state.live ? [...state.live.segs.values()] : []
      list.classList.toggle('has-spk', segs.some((x) => x.sp != null))
      const items = segs.map((seg) => ({ t: seg.startedAt ?? 0, seg }))
      for (const sl of state.live?.slides ?? []) items.push({ t: slideTime(sl, state.live.startedAt), slide: sl })
      items.sort((a, b) => a.t - b.t)
      for (const it of items) {
        if (it.seg) {
          const n = lineNode(it.seg, null, segOpts())
          nodes.set(it.seg.id, n)
          list.append(n)
        } else {
          const n = slideNode(it.slide, slideOpts())
          slideNodes.add(n)
          list.append(n)
        }
      }
      for (const id of qBoxes.keys()) attachQBox(id)
      renderEmpty()
      requestAnimationFrame(() => (scroller.scrollTop = scroller.scrollHeight))
    }

    function onSegment(seg) {
      const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80
      const old = nodes.get(seg.id)
      if (!seg.text) {
        old?.remove()
        nodes.delete(seg.id)
        empty.hidden = nodes.size + slideNodes.size > 0
        return
      }
      if (seg.sp != null) list.classList.add('has-spk')
      let n = lineNode(seg, null, segOpts())
      // 还在出字的那一行每来几个字更新一次：留着原来的节点只换里面的字，不然鼠标停在上面时悬停底色和「问」按钮每次都重新淡入，看着像在闪
      if (old) {
        // 正在改这一行的说话人名字：留着输入框，别被新来的译文冲掉
        const editing = old.querySelector('.tline-spk-input')?.closest('.tline-who')
        if (editing) n.querySelector('.tline-who')?.replaceWith(editing)
        old.className = n.className
        Object.assign(old.dataset, n.dataset)
        const btn = old.querySelector(':scope > .ask-line-btn')
        old.replaceChildren(...n.childNodes, ...(btn ? [btn] : []))
        n = old
      } else list.append(n)
      nodes.set(seg.id, n)
      attachQBox(seg.id)
      while (nodes.size > 600) {
        const [id, first] = nodes.entries().next().value
        first.remove()
        nodes.delete(id)
      }
      empty.hidden = true
      if (nearBottom && !hoveringTerm) scroller.scrollTop = scroller.scrollHeight
      else if (!old && !nearBottom) jump.hidden = false
    }

    function onSlide(slide) {
      const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80
      const n = slideNode(slide, slideOpts())
      slideNodes.add(n)
      insertByTime(n)
      empty.hidden = true
      if (nearBottom) requestAnimationFrame(() => (scroller.scrollTop = scroller.scrollHeight))
      renderSummary()
    }

    function renderNotes() {
      const live = state.live
      notes.update(live?.notes ?? null)
      const err = live?.notesError
      notesLine.hidden = !err
      notesLine.className = 'notes-line is-warn'
      // 主进程的 error 已经是完整的一句（实时笔记这次没更新：原因 / 实时笔记暂停了：原因），这里只补后半句
      const msg = err ? `${String(err).replace(/[。.，,\s]+$/, '')}。${live.notes ? t('先保留上一版。') : ''}` : ''
      fill(notesLine, err ? [icon('triangle-alert', 13), el('span', { text: msg })] : [])
      renderSide()
    }

    function renderAnswerEmpty() {
      const s = state.settings ?? {}
      autoRow.hidden = isClass()
      autoToggle.input.checked = autoOn()
      const llm = state.llm
      ui.clear(answerEmpty)
      answerEmpty.hidden = cards.size > 0
      if (llm && !llm.ready) {
        answerEmpty.append(
          el('div.callout.callout-warn', {}, icon('triangle-alert', 16), el('div.callout-body', {}, el('div.callout-title', { text: t('AI 答题不可用') }), el('div.callout-desc', { text: llm.reason || t('AI 服务尚未设置') })), el('button.btn.btn-sm', { type: 'button', onClick: aiSettings }, t('打开设置'))),
        )
        return
      }
      const auto = !isClass() && autoOn()
      const text = isClass()
        ? t('上课时不自动回答。老师点名提问时按快捷键或点「让 AI 回答」，AI 就回答刚才的问题。')
        : auto
          ? t('对方一问完，这里马上给出你可以照着说的回答，屏幕上的答题框也会同步出现。')
          : t('自动回答关着。点「让 AI 回答」或按快捷键，AI 就回答对方刚才的问题。')
      answerEmpty.append(el('div.answer-hint', {}, el('div', { text }), s.assist?.hotkeyAsk ? el('div.answer-hint-kbd', {}, kbd(s.assist.hotkeyAsk, { size: 'sm' }), el('span', { text: t('回答刚才的问题') })) : null))
    }

    function renderAnswers() {
      const all = state.live ? [...state.live.answers.values()].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).slice(0, ANSWERS_SHOWN) : []
      const ids = new Set(all.map((a) => a.id))
      for (const [id, c] of cards) if (!ids.has(id)) (c.root.remove(), cards.delete(id))
      all.forEach((a, i) => {
        let c = cards.get(a.id)
        if (!c) {
          c = answerCard(a, { live: true })
          cards.set(a.id, c)
        } else c.update(a)
        if (answerList.children[i] !== c.root) answerList.insertBefore(c.root, answerList.children[i] ?? null)
        c.root.classList.toggle('is-latest', i === 0)
      })
      answerCount.textContent = state.live?.answers.size ? String(state.live.answers.size) : ''
      renderAnswerEmpty()
    }

    function showNote(text, level = 'error') {
      answerNote.textContent = text
      answerNote.className = `answer-note-line is-${level}`
      answerNote.hidden = !text
    }

    async function ask(btn = askBtn) {
      btn.classList.add('is-loading')
      showNote('')
      const r = await askAI()
      btn.classList.remove('is-loading')
      if (!ctx.alive()) return
      setSide('answers')
      if (failed(r)) showNote(r?.error || t('没能开始回答'))
      else if (r?.question && !cards.size) showNote(t(`正在回答：{0}`, r.question), 'info')
    }

    async function capture() {
      captureBtn.classList.add('is-loading')
      await captureSlide()
      captureBtn.classList.remove('is-loading')
    }

    // 录屏的时长每秒走一下
    ctx.every(() => {
      if (recBtn.classList.contains('is-rec')) recTime.textContent = fmtOffset(Date.now() - (state.screenRec.startAt ?? Date.now()))
    }, 1000)

    // 等待中的回答每 200ms 刷新一下耗时
    ctx.every(() => {
      for (const c of cards.values()) {
        const a = c.get()
        if (!a.done && !a.cancelled) c.update({})
      }
    }, 200)

    const renderAllSoon = debounce(renderAll, 120)

    header()
    renderBar()
    renderSummary()
    renderAll()
    renderAnswers()
    renderNotes()
    askPanelView.load([...(state.live?.asks.values() ?? [])])
    ctx.on('segment', onSegment)
    ctx.on('slide', onSlide)
    ctx.on('notes', renderNotes)
    ctx.on('answer', (a) => {
      const box = qBoxes.get(a?.segIds?.at(-1))
      if (box) fillQBox(box, a)
      const fresh = a?.id && !cards.has(a.id) && a.reason !== 'click'
      renderAnswers()
      if (fresh && sideTab !== 'answers') {
        unseenAnswers++
        renderSide()
      }
      if (a?.done || a?.error) showNote('')
    })
    ctx.on('ask', (a) => askPanelView.update(a))
    ctx.on('live-reset', () => {
      qBoxes.clear()
      sideTab = firstTab()
      unseenAnswers = 0
      unseenAsk = false
      askPanelView.load([...(state.live?.asks.values() ?? [])])
      renderAll()
      renderAnswers()
      renderSummary()
      renderNotes()
      renderBar()
      showNote('')
    })
    ctx.on('engine', () => (header(), renderBar(), renderSummary(), askPanelView.refreshStatus()))
    ctx.on('devices', renderBar)
    ctx.on('screenrec', () => (renderRec(), renderSummary()))
    ctx.on('rec-frames', renderFrames)
    ctx.on('overlay', renderBar)
    ctx.on('hotkey', () => (header(), renderBar()))
    // 意群颜色开关、样式改了要重画字幕
    let lastPrefs = chunkPrefs().className
    ctx.on('settings', () => {
      header()
      renderBar()
      renderAnswerEmpty()
      const now = chunkPrefs().className
      if (now !== lastPrefs) {
        lastPrefs = now
        renderAllSoon()
      }
    })
    ctx.on('status', () => (renderAnswerEmpty(), askPanelView.refreshStatus()))
    ctx.on('projects', header)
    ctx.on('level', ({ source, db }) => {
      const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100))
      ;(source === 'mic' ? meterMe : meterOther).style.setProperty('--value', `${pct}%`)
    })
    return { focus: () => scroller.focus({ preventScroll: true }), ask, capture, openAsk: () => state.live && setSide('ask') }
  },
}

// 全局「开始 / 停止记录」快捷键注册上了才在停止按钮上显示
function recordKbd() {
  const r = state.hotkey?.record
  return r?.accel && !r.error ? kbd(r.accel, { size: 'sm' }) : null
}

function renderLiveHeader(ctx) {
  const live = state.live
  const st = state.engine.state
  const m = modeInfo(live?.mode)
  const cls = live?.mode === 'class'
  const p = projectOf(live?.projectId ?? state.engine.projectId)
  const projectCrumb = el('button.crumb-button', { type: 'button', onClick: () => p && go('project', { id: p.id }) }, projectBox(p, 'sm'), el('span.truncate', { text: p?.name ?? t('未归类') }))
  const modeTag = live && live.mode !== 'meeting' ? el('span.tag.mode-tag.header-mode', { dataset: { tint: m.tint } }, icon(m.icon, 12), cls && live.classSource ? `${m.label} · ${CLASS_SOURCES[sourceOf(live.classSource)].label}` : m.label) : null
  // 模式标签跟在项目名后面，不当一级面包屑
  const projectWithMode = modeTag ? el('span.crumb-group', {}, projectCrumb, modeTag) : projectCrumb
  if (!live || (live.ended && st === 'idle')) {
    const sid = live?.sessionId
    ctx.header({
      crumbs: [el('span.crumb.crumb-title', {}, icon('circle-check', 16), m.ended), live ? projectWithMode : null],
      actions: live
        ? [
            el('button.btn', { type: 'button', onClick: () => sid && go('meeting', { id: sid, tab: 'summary', summarize: true }) }, icon(cls ? 'notebook-pen' : 'sparkles', 14), cls ? t('生成课堂笔记') : t('生成纪要')),
            el('button.btn.btn-primary', { type: 'button', onClick: () => sid && go('meeting', { id: sid }) }, cls ? t('查看课堂记录') : t('查看会议记录'), icon('arrow-right', 14)),
          ]
        : [el('button.btn.btn-primary', { type: 'button', onClick: () => startMeeting() }, icon('mic', 14), t('开始会议'))],
    })
    return
  }
  const paused = st === 'running' && state.engine.paused
  const label = st === 'starting' ? t('正在连接') : st === 'stopping' ? t('正在保存') : paused ? t('已暂停') : m.live
  ctx.header({
    crumbs: [el('span.crumb.crumb-title', {}, paused ? icon('pause', 14) : st === 'running' ? el('span.dot.dot-live') : ui.spinner(12), label), projectWithMode],
    actions: [
      live.startedAt ? el('span.live-elapsed.num', { dataset: { elapsed: '' }, text: fmtOffset(Date.now() - live.startedAt) }) : null,
      el('button.btn', { type: 'button', disabled: st !== 'running', title: paused ? t('接着记录，还在这一场里') : t('暂停：关闭麦克风和识别，会议不结束'), onClick: togglePause }, icon(paused ? 'play' : 'pause', 14), paused ? t('继续') : t('暂停')),
      el('button.btn.btn-danger', { type: 'button', disabled: st !== 'running', class: st === 'stopping' ? 'is-loading' : '', onClick: stopMeeting }, icon('square', 14), t('停止'), recordKbd()),
    ],
  })
}
