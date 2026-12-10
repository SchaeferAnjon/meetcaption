import { app, autoUpdater as nativeUpdater, BrowserWindow, Notification, desktopCapturer, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, safeStorage, screen, shell, systemPreferences, Tray, dialog } from 'electron'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { externalUrl } from './externalUrl.js'
import { E2E, guardScreen } from './testMode.js'
import { SettingsStore, keywordList } from './settings.js'
import { accelLabel, menuItemWithKey, patchFor, registerHotkey } from './hotkeys.js'
import { upgradePatch } from './defaults.js'
import { SessionStore } from './sessions.js'
import { INBOX_ID, ProjectStore, migrateSettingsToInbox, projectRow } from './projects.js'
import { NOTES_HTML, Summarizer } from './summary.js'
import { aggregateTodos, openTodoCounts, patchTodo } from './todos.js'
import { searchLibrary } from './search.js'
import { MeetingEngine } from './engine.js'
import { Member, memberSettings, withMemberAuth, PACKS as MEMBER_PACKS } from './member/client.js'
import { MemberLive } from './member/live.js'
import { RendererCapture } from './rendererCapture.js'
import { ChatGPTAuth, complete, listModels, llmStatus, resolveModel, isAbort, PROVIDERS } from './llm/index.js'
import { searchConfig, webSearch } from './llm/search.js'
import { OpenAIRealtimeASR } from './asr/openai.js'
import { VolcStreamASR } from './asr/volc.js'
import { SonioxStreamASR } from './asr/soniox.js'
import { LocalStreamASR, localAsrAvailable, prewarmLocalAsr, stopLocalAsr } from './asr/local.js'
import { MODEL_ID, VoiceprintStore } from './audio/voiceprint.js'
import { loadVoiceprintScorer, prewarmVoiceprint, stopVoiceprintWorker } from './audio/voiceprintWorker.js'
import { WavCapture } from './audio/wav.js'
import { MacSystemAudio, macTapSupported, probeSystemAudioOnce } from './audio/macTap.js'
import { dbfs } from './audio/gate.js'
import { recordVoiceprint } from './enroll.js'
import { DragHelper } from './dragHelper.js'
import { Updater } from './updater.js'
import { Assistant } from './assist/assistant.js'
import { captureScreen, screenPermission } from './assist/screen.js'
import { createAnswerWindow, keepFrontApp, resetAnswerBounds, setAnswerEditMode, showAnswerWindow } from './assist/answerWindow.js'
import { centeredIn } from './assist/answerBounds.js'
import { dragBounds, getBoundsKept, gesture, keepSize, resizeBounds, setBoundsKept } from './windowBounds.js'
import { applyTheme, chromeInfo, chromeOptions } from './windows.js'
import { runSelfTest } from './selftest.js'
import { resolveMode } from './modes.js'
import { exportNotesTo, notesBaseName, saveSlide } from './class/files.js'
import { notesPdf } from './class/notesPdf.js'
import { MATERIAL_TYPES, importMaterial, materialKind, removeMaterial } from './class/materials.js'
import { renderPdf } from './class/pdfRender.js'
import { ClassAsk } from './class/ask.js'
import { AskAgent, loadAgentModule } from './class/askAgent.js'
import { VideoService } from './video/service.js'
import { VideoWorker } from './video/worker.js'
import { ScreenRecorder } from './recording/recorder.js'
import { ScreenRecording } from './recording/controller.js'
import { DROP_EXTS } from './video/demux.js'
import { toSrt, writeSrtBesideVideo, SRT_VARIANTS } from './video/srt.js'
import { setUiLang, systemUiLang, t, uiDict, uiLang } from './i18n.js'
import { CanvasLink } from './canvas/link.js'
import { AudioRecording } from './canvas/audioRec.js'
import { OpusEncoder } from './canvas/opusEncoder.js'
import { parseMcUrl } from './canvas/format.js'
import { TARGET_CODES } from './languages.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const isMac = process.platform === 'darwin'
const isWin = process.platform === 'win32'

if (process.env.MEETCAPTION_USERDATA) app.setPath('userData', process.env.MEETCAPTION_USERDATA)
// E2E=1：窗口不上屏、不抢焦点，给 Playwright 在后台驱动（testMode.js）
guardScreen()
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
// 隐藏窗口的网页不降优先级。Electron 45 起没显示过的窗口，渲染进程一开始就按「在后台」降优先级（44 不降），
// 机器一忙它就排不上：新开的隐藏窗口一直停在加载中（空 Electron 45 + show:false 就能复现，44 照常；backgroundThrottling 管不到这个）。
// MeetCaption 好几样活在隐藏窗口里跑，开会时主窗口也常藏着：采集（Windows 系统声音、两边的麦克风）、录音编码、视频解码、课件 PDF、答题框。
// test/main-switches.test.js 守着这一行；端到端 scripts/e2e/hidden-window.mjs 真开一个隐藏窗口看加载得出来
app.commandLine.appendSwitch('disable-renderer-backgrounding')
// 从源码跑（electron .）时名字是包名，换成「会议字幕」；打好的包用打包时的名字（开发版叫「MeetCaption 开发版」，数据目录、单实例锁都和正式版分开）
if (isMac && !app.isPackaged) app.setName('会议字幕')

const selfTest = process.argv.find((a) => a.startsWith('--selftest'))
// --selftest=ui:N 正常打开界面，字幕窗和答题框进入调整模式（显示示例），N 秒后退出；给 CI 截图看 Windows 上的显示。
const uiSelfTest = selfTest?.startsWith('--selftest=ui') ? Number(selfTest.split(':')[1]) || 8 : 0
if (!selfTest && !app.requestSingleInstanceLock()) app.quit()

let askAgent = null // 问 AI 借画布笔记的 agent（class/askAgent.js）；打包好的 agent 不在时是 null，照旧用 classAsk
let settings, projects, store, summarizer, classAsk, engine, capture, chatgptAuth, assistant, vpStore, member, memberLive, videoService, screenRec, audioRec, canvas

// meetcaption:// 深链（画布笔记的文件夹首页、画布今日的「开字幕」、笔记里的 ▶ 时间）：Mac 上走 open-url，
// Windows 和「再开一个进程」走 second-instance 的 argv；应用还没准备好时先排着
const mcUrls = []
let mcReady = false
const takeMcUrl = (url) => (mcReady ? handleMcUrl(url).catch((e) => console.error('[meetcaption://]', e)) : mcUrls.push(url))
app.on('open-url', (e, url) => {
  e.preventDefault()
  takeMcUrl(url)
})
for (const a of process.argv) if (a.startsWith('meetcaption://')) mcUrls.push(a)
let controlWin = null
let settingsWin = null
let onboardingWin = null
let overlayWin = null
let answerWin = null
let tray = null
let overlayWanted = true
let editMode = false
let hotkeyError = null
let askHotkeyError = null
let slideHotkeyError = null
let screenHotkeyError = null
let recordHotkeyError = null
let hotkeyNotice = null // 默认快捷键换成了备选：启动时主窗口还没建好，等它加载完再提示
let classAnswered = false // 课堂上默认不出答题框，按快捷键答过一次才出
let quitting = false
let enrolling = false
let audioTest = null
let listening = null // 引导里的试听：{ stop }
let onboardingResumed = false // 这次启动是引导被系统授权的「退出并重新打开」打断后接着出的
let dragHelper = null
let updater = null
let pointerLast = null
let overlayHit = null // 字幕框在字幕窗里的位置（页面报），鼠标在上面时接管点击，可以拖
let overlayGrab = false
let overlayFront = null // Mac：拖完把前台还给会议软件
let lastOnboarding = ''

function send(win, channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}
// 主窗口、设置窗口、引导窗口共用 preload/control.cjs，事件三个都发
const toUi = (ch, p) => {
  for (const w of [controlWin, settingsWin, onboardingWin]) send(w, ch, p)
}
const toOverlay = (ch, p) => send(overlayWin, ch, p)
const toAnswer = (ch, p) => send(answerWin, ch, p)
const senderWin = (e) => BrowserWindow.fromWebContents(e.sender) ?? controlWin

// 实际用的设置：会员模式下识别和 AI 换成经我们服务器的通道（设置窗口看到的还是用户自己存的）
// at：这次 AI 请求是给哪次记录的（本地会话的开始时间）；会员的会后凭据只给那一场自己用
const effective = (s = settings.get(), at = null) => (member ? memberSettings(s, member, at) : s)

// 翻译、纪要、答题统一走 A 模块的 complete；每次取最新设置，切换 AI 服务不用重建什么。会员通道回 401 换凭据再试一次
const llm = ({ sessionStartedAt = null, ...o }) =>
  withMemberAuth(member, () => effective(settings.get(), sessionStartedAt), (s) => complete(s, chatgptAuth, o))
// 问 AI 的联网搜索：自带 DeepSeek Key 直接调 DeepSeek，会员走我们服务器的 /v1/search（凭据同 AI，回 401 一样换凭据再试一次）；别的 AI 服务不搜
const canSearch = (at = null) => Boolean(searchConfig(effective(settings.get(), at)))
const search = ({ query, askId, signal, sessionStartedAt = null }) =>
  withMemberAuth(member, () => effective(settings.get(), sessionStartedAt), (s) => {
    const cfg = searchConfig(s)
    if (!cfg) throw new Error('search unavailable for this AI service')
    return webSearch(cfg, query, { askId, signal })
  })
const aiStatus = (s = effective(), at = null) => {
  const st = llmStatus(s, chatgptAuth)
  // 会员没有 Key 可填：AI 用不了时说是场次的事（paused：侧栏写「AI 已暂停」，不是没配好）
  return s.llmProvider === 'member' && (at == null ? member?.noAi : member?.noAiFor(at)) ? { ...st, ready: false, paused: true, reason: member.noAiReason(at) } : st
}

function vpProfile() {
  const p = vpStore.load()
  return p && p.modelId === MODEL_ID ? p : null // 换过模型的旧声纹当没录，界面提示重录
}

function vpStatus() {
  const p = vpProfile()
  return { enrolled: Boolean(p), seconds: p?.seconds ?? 0, createdAt: p?.createdAt ?? null }
}

/* ---------------- 项目、会议、待办 ---------------- */

const defaultRoot = () => path.join(app.getPath('documents'), '会议字幕')
let libraryRoot = null // 这次加载的库在哪：启动和换保存位置时定一次，中途插上移动硬盘也不会一半写到另一个库里
let rootFallback = false

// 根目录：设置里的 saveDir，建不了（比如移动硬盘没插）就用默认的
function resolveRoot() {
  const dir = settings.get().saveDir
  rootFallback = false
  if (dir) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      return dir
    } catch {
      rootFallback = true
    }
  }
  return defaultRoot()
}

const rootDir = () => (libraryRoot ??= resolveRoot())

const trash = (dir) => shell.trashItem(dir)

// 课堂笔记带给模型的截图：缩到 1280 宽再编码，请求小一点
function slideDataUrl(file) {
  let img = nativeImage.createFromPath(file)
  if (img.isEmpty()) throw new Error(t('无法读取截图'))
  if (img.getSize().width > 1280) img = img.resize({ width: 1280, quality: 'good' })
  return `data:image/jpeg;base64,${img.toJPEG(80).toString('base64')}`
}

// 扫描根目录、把根目录下的旧会议挪进「未归类」、把 v2 全局的会议背景等迁成「未归类」的默认值（只迁一次）
function initLibrary() {
  libraryRoot = resolveRoot()
  projects.load()
  store.reindex()
  const moved = store.migrateLegacy()
  const settingsMigrated = migrateSettingsToInbox(settings, projects)
  // 升级时的一次性修改（defaults.js 的 upgradePatch）：老设置里关掉的翻译打开一次，豆包资源 ID 还是旧默认 1.0 的换成 2.0；之后用户自己改回去不再动
  const upgrade = upgradePatch(settings.get())
  if (upgrade) settings.update(upgrade)
  if (moved.length) console.log(`把 ${moved.length} 场旧会议挪进了「未归类」`)
  return { root: projects.root(), moved, settingsMigrated, fallback: rootFallback }
}

// 保存位置暂时用不了（移动硬盘没插）、这次用的是默认位置：告诉用户一声
function rootNotice() {
  if (!rootFallback) return
  toUi('engine:notice', {
    level: 'warn',
    text: t(`保存位置「{0}」当前不可用（移动硬盘未连接？），本次先保存到「{1}」。连接后在设置中重新选择保存位置。`, settings.get().saveDir, libraryRoot),
    code: 'save-dir',
  })
}

function currentProjectId() {
  const id = settings.get().currentProjectId
  const p = id && projects.get(id)
  return p && !p.archived ? id : INBOX_ID
}

function projectStats() {
  const records = store.records()
  const known = new Set(projects.list().map((p) => p.id))
  const open = openTodoCounts(records, known)
  const meetings = new Map()
  const last = new Map()
  for (const r of records) {
    meetings.set(r.projectId, (meetings.get(r.projectId) ?? 0) + 1)
    last.set(r.projectId, Math.max(last.get(r.projectId) ?? 0, r.startedAt))
  }
  return (id) => ({ meetings: meetings.get(id) ?? 0, openTodos: open.get(id) ?? 0, lastMeetingAt: last.get(id) ?? null })
}

function listProjects() {
  const stats = projectStats()
  return projects.list().map((p) => ({ ...projectRow(p), ...stats(p.id) }))
}

function getProject(id) {
  const p = projects.get(id)
  if (!p) return null
  return { ...p, inbox: id === INBOX_ID, path: projects.dir(id), ...projectStats()(id) }
}

function emitProjects() {
  toUi('projects:changed', { projects: listProjects(), currentProjectId: currentProjectId() })
  try {
    canvas?.writeMap()
  } catch (e) {
    console.error('[canvas] meetcaption.json', e.message)
  }
  updateTrayMenu()
  emitOnboarding()
}
const emitSessions = (p = {}) => toUi('sessions:changed', p)
const emitTodos = (p = {}) => toUi('todos:changed', p)

function setCurrentProject(id) {
  if (!projects.has(id)) throw new Error(t('找不到这个项目'))
  if (settings.get().currentProjectId !== id) settings.update({ currentProjectId: id })
  emitProjects()
  return id
}

async function deleteProject(id) {
  if (id === INBOX_ID) return { ok: false, error: t('「未归类」不能删除') }
  if (!projects.has(id)) return { ok: false, error: t('找不到这个项目') }
  if (engine.state !== 'idle' && engine.session?.projectId === id) return { ok: false, error: t('这个项目里正在开会，先停止记录') }
  try {
    const moved = store.moveAll(id, INBOX_ID)
    await projects.remove(id).finally(() => {
      if (settings.get().currentProjectId === id) settings.update({ currentProjectId: INBOX_ID })
      emitProjects()
      emitSessions({ projectId: INBOX_ID })
      emitTodos({})
    })
    return { ok: true, moved }
  } catch (e) {
    return { ok: false, error: e.message }
  }
}

function todoView(session, item) {
  return { ...item, sessionId: session.id, sessionTitle: session.title, sessionStartedAt: session.startedAt, sessionProjectId: session.projectId }
}

function updateTodo(sessionId, itemId, patch) {
  const list = projects.list()
  const item = store.mutate(sessionId, (s) => {
    const items = s.summary?.items ?? []
    const i = items.findIndex((x) => x.id === itemId)
    if (i < 0) throw new Error(t('找不到这条待办'))
    items[i] = patchTodo(items[i], patch, { projects: list })
    return todoView(s, items[i])
  })
  emitTodos({ sessionId, itemId })
  emitProjects()
  return item
}

function removeTodo(sessionId, itemId) {
  store.mutate(sessionId, (s) => {
    const items = s.summary?.items ?? []
    const i = items.findIndex((x) => x.id === itemId)
    if (i < 0) throw new Error(t('找不到这条待办（课上实时笔记中的作业不能单独删除）'))
    items.splice(i, 1)
  })
  emitTodos({ sessionId, itemId })
  emitProjects()
  return true
}

function onboardingStatus() {
  const s = settings.get()
  return {
    done: Boolean(s.onboarding?.done),
    voiceprint: vpStatus().enrolled,
    ai: aiStatus(effective(s)).ready,
    // 会员的云识别不用 Key；选本地识别的照样看模型在不在
    asr: s.plan === 'member' && s.memberAsr !== 'local' ? true : s.engine === 'local' || s.plan === 'member' ? localAsrAvailable() : s.engine === 'volc' ? Boolean(s.volcAppId && s.volcAccessToken) : s.engine === 'soniox' ? Boolean(s.sonioxKey) : Boolean(s.openaiKey),
    project: projects.list().some((p) => p.id !== INBOX_ID && !p.archived),
  }
}

function emitOnboarding() {
  const st = onboardingStatus()
  const key = JSON.stringify(st)
  if (key === lastOnboarding) return
  lastOnboarding = key
  toUi('onboarding:changed', st)
}

/* ---------------- 模式 ---------------- */

// 这场会的模式（没在开会时是 null）
const liveMode = () => (engine && engine.state !== 'idle' ? engine.mode : null)

// AI 答题开没开：面试时强制开（modes.modeSettings），其他看设置
function assistOn(s = settings.get()) {
  return liveMode() === 'interview' || Boolean(s.assist.enabled)
}

// 上课记录中（截取画面的快捷键只在这时注册）
const classRunning = () => engine?.state === 'running' && engine.mode === 'class'
// 截取画面：会议、面试、课堂记录时都能用
const slideRunning = () => engine?.state === 'running'

/* ---------------- 字幕悬浮窗 ---------------- */

// 字幕框本身的高度
function captionHeight(o) {
  return Math.round(o.lines * o.fontSize * 1.42 + 28)
}

// 字幕框上方留给术语解释的透明区域
function tipSpace(s = settings.get()) {
  return s.terms?.enabled === false ? 0 : Math.round(60 + s.overlay.fontSize * 3.5)
}

function overlayHeight(o) {
  return captionHeight(o) + tipSpace()
}

function defaultOverlayBounds(o) {
  const area = screen.getPrimaryDisplay().workArea
  const width = Math.min(Math.round(area.width * 0.7), 1100)
  const height = overlayHeight(o)
  return { x: area.x + Math.round((area.width - width) / 2), y: area.y + area.height - height - Math.round(area.height * 0.06), width, height }
}

// 默认位置在屏幕下方，往上长
function resetOverlayBounds() {
  setBoundsKept(overlayWin, defaultOverlayBounds(settings.get().overlay))
  if (overlayAnchor() !== 'bottom') {
    settings.update({ overlay: { anchor: 'bottom' } })
    toOverlay('overlay:config', overlayConfig())
  }
}

function visibleOnSomeDisplay(b) {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea
    return b.x < a.x + a.width - 40 && b.x + b.width > a.x + 40 && b.y < a.y + a.height - 20 && b.y + b.height > a.y + 20
  })
}

const OVERLAY_EDGE = 6 // 字幕条四周给阴影留的边，和 overlay.css 的 --edge 一样
const OVERLAY_MIN_WIDTH = 320

// 字幕条的朝向：top 贴着窗口顶边往下长、术语解释在下面；bottom 贴着底边往上长、术语解释在上面
const overlayAnchor = () => settings.get().overlay.anchor

// 换高度（字号、行数、术语开关变了）时贴着的那条边不动
function resized(b, height, anchor = overlayAnchor()) {
  return anchor === 'top' ? { ...b, height } : { ...b, y: b.y + b.height - height, height }
}

/**
 * 松手后定朝向：字幕区在屏幕上半部就往下长，下半部往上长。换朝向时挪窗口，让字幕区（窗口里除去术语区的部分）留在原地。
 * 拖动中不换，不然字幕条会从鼠标底下跳走。
 */
function settleOverlayAnchor() {
  const b = getBoundsKept(overlayWin)
  const cur = overlayAnchor()
  const tip = tipSpace()
  const areaTop = b.y + (cur === 'top' ? OVERLAY_EDGE : tip)
  const areaMid = areaTop + (b.height - tip - OVERLAY_EDGE) / 2
  const d = screen.getDisplayMatching(b).bounds
  const next = areaMid < d.y + d.height / 2 ? 'top' : 'bottom'
  if (next === cur) return
  const shift = tip - OVERLAY_EDGE
  setBoundsKept(overlayWin, { ...b, y: Math.round(next === 'top' ? b.y + shift : b.y - shift) })
  settings.update({ overlay: { anchor: next, bounds: getBoundsKept(overlayWin) } })
  toOverlay('overlay:config', overlayConfig())
}

// 拖动时字幕条能一直拖到屏幕最顶（窗口上半截的术语区伸出屏幕外），但整个字幕区不能拖出屏幕
function clampOverlayY(x, y, width, height) {
  const d = screen.getDisplayNearestPoint({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) }).bounds
  const tip = tipSpace()
  const [areaTop, areaBottom] = overlayAnchor() === 'top' ? [OVERLAY_EDGE, height - tip] : [tip, height - OVERLAY_EDGE]
  return Math.min(Math.max(y, d.y - areaTop), d.y + d.height - areaBottom)
}

// 窗口不出屏幕：宽度不超过所在屏幕的可用区域，左右两边都在里面，字幕区上下不出屏（见 clampOverlayY）
function keepOverlayOnScreen() {
  const b = getBoundsKept(overlayWin)
  const a = screen.getDisplayMatching(b).workArea
  const width = Math.min(b.width, a.width)
  const x = Math.min(Math.max(b.x, a.x), a.x + a.width - width)
  const y = Math.round(clampOverlayY(x, b.y, width, b.height))
  if (x !== b.x || y !== b.y || width !== b.width) setBoundsKept(overlayWin, { ...b, x, y, width })
}

function createOverlay() {
  const o = settings.get().overlay
  const height = overlayHeight(o)
  // 贴着朝向的那条边换高度：v1 存的位置没有上方的透明区，直接用会让字幕往下掉一截
  const saved = o.bounds && visibleOnSomeDisplay(o.bounds)
  if (!saved && o.anchor !== 'bottom') settings.update({ overlay: { anchor: 'bottom' } })
  const bounds = saved ? resized(o.bounds, height, o.anchor) : defaultOverlayBounds(o)
  overlayWin = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    acceptFirstMouse: true, // 随时拖动：不是焦点窗口时第一下按住就能拖
    enableLargerThanScreen: true, // Mac：无边框窗口才能拖到菜单栏那一条（屏幕最顶部）
    ...(isMac ? { type: 'panel' } : {}),
    webPreferences: { preload: path.join(root, 'preload/overlay.cjs'), backgroundThrottling: false },
  })
  keepSize(overlayWin, bounds)
  keepOverlayOnScreen()
  overlayFront = isMac ? keepFrontApp(overlayWin) : null
  overlayWin.setAlwaysOnTop(true, 'screen-saver')
  overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  overlayWin.setIgnoreMouseEvents(true)
  overlayWin.setContentProtection(settings.get().hideFromScreenShare || shotHolds > 0 || recHolds > 0)
  lockNavigation(overlayWin)
  overlayWin.loadFile(path.join(root, 'renderer/overlay/index.html'))
  let saveTimer
  overlayWin.on('moved', () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      // 调整位置模式里拖完（系统拖动，没有 released）也定一次朝向
      if (editMode) settleOverlayAnchor()
      saveOverlayBounds()
    }, 400)
  })
}

function saveOverlayBounds() {
  if (!overlayWin || overlayWin.isDestroyed()) return
  settings.update({ overlay: { bounds: getBoundsKept(overlayWin) } })
}

function overlayConfig() {
  const s = settings.get()
  return {
    ...s.overlay,
    editMode,
    running: engine.state !== 'idle',
    anchor: overlayAnchor(),
    terms: { enabled: s.terms?.enabled !== false },
    tipSpace: tipSpace(s),
    hotkeyToggle: s.hotkeyToggle,
    display: { ...s.display },
    mode: liveMode() ?? 'meeting',
    classSource: liveMode() === 'class' ? engine.classSource : null,
  }
}

// 字幕窗点击穿透，收不到鼠标事件（Mac 上 forward 也收不到）：主进程 50ms 读一次鼠标位置，
// 在字幕窗里就发窗口内坐标，出了窗口发 null；位置没变不发，字幕滚动时解释框才不会乱收。
// 术语解释和 AI 纠错（悬停纠正过的词看识别原文）都关着时不发坐标。
// 随时拖动：鼠标在字幕框（页面报的 overlayHit）上时接管点击，可以按住拖；离开恢复穿透。调整位置模式由 setEditMode 管。
function pollPointer() {
  let next = null
  let grab = false
  const t = settings.get().terms
  if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible() && !editMode) {
    const p = screen.getCursorScreenPoint()
    const b = overlayWin.getBounds()
    const x = p.x - b.x
    const y = p.y - b.y
    if (x >= 0 && x < b.width && y >= 0 && y < b.height && (t?.enabled !== false || t?.correct !== false)) next = { x, y }
    const r = overlayHit
    grab = Boolean(r) && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height
  }
  if (grab !== overlayGrab && !editMode && overlayWin && !overlayWin.isDestroyed()) {
    overlayGrab = grab
    overlayWin.setIgnoreMouseEvents(!grab)
    if (grab) overlayFront?.enter()
  }
  if (next?.x === pointerLast?.x && next?.y === pointerLast?.y) return
  pointerLast = next
  toOverlay('overlay:pointer', next)
}

/* ---------------- 答题框 ---------------- */

function createAnswer() {
  const s = settings.get()
  answerWin = createAnswerWindow({
    preload: path.join(root, 'preload/answer.cjs'),
    page: path.join(root, 'renderer/answer/index.html'),
    bounds: s.overlay.answerBounds,
    contentProtection: s.hideFromScreenShare || shotHolds > 0 || recHolds > 0,
    onBoundsChange: (b) => settings.update({ overlay: { answerBounds: b } }),
    // 默认位置避开主窗口右上角的「停止」和窗口按钮；启动时主窗口还没建，按它默认居中的位置算
    avoid: () => (controlWin && !controlWin.isDestroyed() && controlWin.isVisible() ? controlWin.getBounds() : centeredIn(screen.getPrimaryDisplay().workArea, CONTROL_SIZE)),
  })
  lockNavigation(answerWin)
}

function answerConfig() {
  const s = settings.get()
  return { editMode, fontSize: 16, bgOpacity: 0.9, hotkeyAsk: s.assist.hotkeyAsk, mode: liveMode() ?? 'meeting', display: { ...s.display } }
}

// 答题框出不出：答题开着才出；课堂默认不出，按快捷键答过才出
function answerWanted() {
  if (!assistOn()) return false
  return liveMode() !== 'class' || classAnswered || editMode
}

function showWin(win, show) {
  if (!win || win.isDestroyed()) return
  if (show && !win.isVisible()) win.showInactive() // 不抢会议软件的焦点
  else if (!show && win.isVisible()) win.hide()
}

// 字幕窗和答题框一起显示、一起隐藏
function refreshOverlay() {
  if (!overlayWin || overlayWin.isDestroyed()) return
  const on = editMode || (overlayWanted && engine.state !== 'idle')
  showWin(overlayWin, on)
  showAnswerWindow(answerWin, on && answerWanted())
  toOverlay('overlay:config', overlayConfig())
  toAnswer('answer:config', answerConfig())
  toUi('overlay:state', { visible: overlayWanted, editMode })
  updateTrayMenu()
}

function toggleOverlay() {
  overlayWanted = !overlayWanted
  refreshOverlay()
}

function setEditMode(on) {
  editMode = on
  overlayGrab = false
  overlayWin.setIgnoreMouseEvents(!on)
  overlayWin.setFocusable(on)
  setAnswerEditMode(answerWin, on)
  if (!on) {
    keepOverlayOnScreen()
    saveOverlayBounds()
  }
  refreshOverlay()
}

function applyOverlayAppearance() {
  const s = settings.get()
  const b = getBoundsKept(overlayWin)
  const height = overlayHeight(s.overlay)
  if (b.height !== height) setBoundsKept(overlayWin, resized(b, height))
  applyContentProtection()
  refreshOverlay()
}

/* ---------------- 快捷键、托盘 ---------------- */

function register(accel, fn) {
  if (!accel) return null
  try {
    return globalShortcut.register(accel, fn) ? null : `快捷键 ${accel} 被别的程序占用了，换一个试试`
  } catch (e) {
    return `快捷键格式不对：${e.message}`
  }
}

function hotkeyStatus() {
  const s = settings.get()
  return {
    accel: s.hotkeyToggle,
    error: hotkeyError,
    record: { accel: s.hotkeyRecord, error: recordHotkeyError },
    ask: { accel: assistOn(s) ? s.assist.hotkeyAsk : '', error: askHotkeyError },
    // 截取画面：只在上课记录时注册；active 表示现在注册上了
    slide: { accel: s.class.hotkeySlide, error: slideHotkeyError, active: slideRunning() && Boolean(s.class.hotkeySlide) && !slideHotkeyError },
    // 录屏开关：也只在记录时注册
    screen: { accel: s.hotkeyScreen, error: screenHotkeyError, active: slideRunning() && Boolean(s.hotkeyScreen) && !screenHotkeyError },
  }
}

const HOTKEY_NAMES = { hotkeyToggle: '显示 / 隐藏字幕', hotkeyRecord: '开始 / 停止记录', 'assist.hotkeyAsk': '回答刚才的问题', 'class.hotkeySlide': '截取画面', hotkeyScreen: '开始 / 停止录屏' }

function registerHotkeys() {
  if (E2E) return // 测试模式不占全局快捷键（会和正在用的正式版抢）
  globalShortcut.unregisterAll()
  const s = settings.get()
  const moved = []
  const reg = (key, accel, fn) => {
    const r = registerHotkey(key, accel, fn, register)
    if (r.moved) moved.push({ key, from: accel, to: r.moved })
    return r.error
  }
  hotkeyError = reg('hotkeyToggle', s.hotkeyToggle, toggleOverlay)
  recordHotkeyError = reg('hotkeyRecord', s.hotkeyRecord, () => toggleRecording())
  askHotkeyError = assistOn(s) ? reg('assist.hotkeyAsk', s.assist.hotkeyAsk, () => askLast()) : null
  slideHotkeyError = slideRunning() ? reg('class.hotkeySlide', s.class.hotkeySlide, () => slideFromHotkey()) : null
  screenHotkeyError = slideRunning() ? reg('hotkeyScreen', s.hotkeyScreen, () => screenRecFromOutside()) : null
  if (moved.length) {
    // 默认组合被别的程序占了：换成的备选存回设置（设置一变会再注册一遍、发状态），提示一次
    settings.update(Object.assign({}, ...moved.map((m) => patchFor(m.key, m.to))))
    const text = moved.map((m) => `${accelLabel(m.from)} 被别的程序占用了，「${HOTKEY_NAMES[m.key]}」改用 ${accelLabel(m.to)}`).join('；')
    hotkeyNotice = { level: 'info', text: t(`{0}。想换别的，在「设置 → 快捷键」里改。`, text), code: 'hotkey-moved' }
    toUi('engine:notice', hotkeyNotice)
    return
  }
  toUi('hotkey:status', hotkeyStatus())
}

/**
 * 全局快捷键「开始 / 停止记录」：没在记录就在当前项目里开始，正在记录就停止；还在连接（比如等系统授权麦克风）时再按一下是取消。
 * 开不起来时把主窗口叫出来说原因。
 */
async function toggleRecording() {
  if (engine.state === 'running' || engine.state === 'starting') return engine.stop()
  if (engine.state !== 'idle') return
  const r = await startEngine()
  if (r.ok || r.cancelled) return
  showControl()
  toUi('engine:notice', { level: 'error', text: t(`没能开始记录：{0}`, r.error), code: 'hotkey-start' })
}

/** 暂停 / 继续记录（同一场会议）。pause 不给就是切换。会员被服务器自动暂停过的，继续前先告诉服务器放行。 */
async function togglePause(pause = !engine.paused) {
  if (engine.state !== 'running') return { ok: false, error: t('没在记录') }
  if (!pause && member?.session?.idle) {
    try {
      await member.resumeIdle()
    } catch (e) {
      return { ok: false, error: e.message }
    }
  }
  await (pause ? engine.pause() : engine.resume())
  return { ok: true, paused: engine.paused }
}

/**
 * 托盘图标。Mac 用模板图（文件名以 Template 结尾，系统按菜单栏深浅反色）；
 * Windows / Linux 不认模板图，按任务栏深浅（shouldUseDarkColorsForSystemIntegratedUI）各一套，16 / 24 / 32 对应缩放 100% / 150% / 200%。
 * 录音中（在记录且没暂停）换成实心版。
 */
function trayImage(rec) {
  const dir = path.join(root, 'assets/tray')
  if (isMac) return nativeImage.createFromPath(path.join(dir, rec ? 'trayRecTemplate.png' : 'trayTemplate.png'))
  const theme = nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? 'dark' : 'light'
  const file = (n) => path.join(dir, `win-tray-${theme}-${rec ? 'rec' : 'idle'}-${n}.png`)
  const img = nativeImage.createFromPath(file(16))
  img.addRepresentation({ scaleFactor: 1.5, buffer: fs.readFileSync(file(24)) })
  img.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(file(32)) })
  return img
}

let trayIconKey = ''
function updateTrayIcon() {
  if (!tray) return
  const rec = engine.state === 'running' && !engine.paused
  const key = `${rec}|${nativeTheme.shouldUseDarkColorsForSystemIntegratedUI}`
  if (key === trayIconKey) return
  trayIconKey = key
  tray.setImage(trayImage(rec))
}

function updateTrayMenu() {
  if (!tray || !projects) return
  updateTrayIcon()
  const running = engine.state === 'running'
  const s = settings.get()
  const cur = currentProjectId()
  const curName = projects.get(cur)?.name ?? '未归类'
  const liveName = running ? projects.get(engine.session?.projectId)?.name : null
  const paused = running && engine.paused
  tray.setToolTip(running ? `会议字幕：${paused ? '已暂停' : '正在记录'}${liveName ? `（${liveName}）` : ''}` : '会议字幕')
  const projectItems = projects
    .list()
    .filter((p) => !p.archived)
    .map((p) => ({ label: p.name, type: 'radio', checked: p.id === cur, click: () => setCurrentProject(p.id) }))
  const unfinished = !s.onboarding?.done && !(onboardingWin && !onboardingWin.isDestroyed())
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...(unfinished ? [{ label: t('继续设置…'), click: () => openOnboarding() }, { type: 'separator' }] : []),
      ...(updater?.status().phase === 'ready' ? [{ label: t('重启并更新到 {0}', updater.status().version), click: () => trayInstallUpdate() }, { type: 'separator' }] : []),
      { ...menuItemWithKey(running ? t(`停止记录{0}`, liveName ? t(`（{0}）`, liveName) : '') : t(`在「{0}」里开始记录`, curName), s.hotkeyRecord), click: () => (running ? engine.stop() : startEngine()) },
      ...(running ? [{ label: paused ? t('继续记录') : t('暂停记录'), click: () => togglePause() }] : []),
      { label: t('当前项目'), submenu: projectItems },
      { type: 'separator' },
      { ...menuItemWithKey(overlayWanted ? t('隐藏字幕') : t('显示字幕'), s.hotkeyToggle), click: toggleOverlay },
      ...(assistOn(s) ? [{ ...menuItemWithKey(t('回答刚才的问题'), s.assist.hotkeyAsk), click: () => askLast() }] : []),
      ...(slideRunning() ? [{ ...menuItemWithKey(t('截取画面'), s.class.hotkeySlide), click: () => slideFromHotkey() }] : []),
      ...(slideRunning() ? [{ ...menuItemWithKey(screenRec?.wanted ? t('停止录屏') : t('开始录屏'), s.hotkeyScreen), click: () => screenRecFromOutside() }] : []),
      { label: assistOn(s) ? t('调整字幕和答题框位置') : t('调整字幕位置'), click: () => setEditMode(true) },
      { type: 'separator' },
      { label: t('打开主窗口'), click: showControl },
      { label: t('设置…'), click: () => openSettings() },
      { label: t('退出'), click: () => app.quit() },
    ]),
  )
}

function createTray() {
  tray = new Tray(trayImage(false))
  trayIconKey = `false|${nativeTheme.shouldUseDarkColorsForSystemIntegratedUI}`
  if (!isMac) tray.on('click', showControl) // Mac 上点托盘图标自动弹菜单
  updateTrayMenu()
}

/* ---------------- 主窗口、设置窗口、引导窗口 ---------------- */

const dark = () => nativeTheme.shouldUseDarkColors

// Windows 上菜单栏藏起来了：Ctrl+, 在页面里拦下来打开设置（Mac 走应用菜单的 ⌘,）
function wireWindowKeys(win) {
  if (isMac) return
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.control && !input.alt && !input.shift && input.key === ',') {
      e.preventDefault()
      openSettings()
    }
  })
}

// 界面里的按钮想打开网页或写邮件：只放行 externalUrl 认的；MEETCAPTION_NO_EXTERNAL 时不真打开，只打印收到的地址（自测用）
function openExternalChecked(url) {
  const target = externalUrl(url)
  if (!target) return false
  if (process.env.MEETCAPTION_NO_EXTERNAL) {
    console.log('[openExternal]', target)
    return true
  }
  return shell.openExternal(target)
}

function wireLinks(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  lockNavigation(win)
}

// 窗口只显示自己的页面：拖进来的 .html、页面里漏网的链接都不许把窗口带走（新页面也会被注入 preload，拿到全部接口）
function lockNavigation(win) {
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  })
}

// 窗口大小不超过当前屏幕可用区域的 92%（Windows 笔记本 1366x768 开 125% 缩放时只有约 1093x580）
function fitToScreen({ width, height, minWidth, minHeight }) {
  let area = { width, height }
  try {
    area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  } catch {}
  const w = Math.min(width, Math.floor(area.width * 0.92))
  const h = Math.min(height, Math.floor(area.height * 0.92))
  return { width: w, height: h, minWidth: Math.min(minWidth ?? w, w), minHeight: Math.min(minHeight ?? h, h) }
}

function uiWindow({ width, height, minWidth, minHeight, title, ...rest }) {
  const win = new BrowserWindow({
    ...fitToScreen({ width, height, minWidth, minHeight }),
    title,
    show: false,
    icon: path.join(root, isWin ? 'assets/icon.ico' : 'assets/icon.png'),
    ...chromeOptions({ dark: dark() }),
    ...rest,
    webPreferences: { preload: path.join(root, 'preload/control.cjs') },
  })
  win.setMenuBarVisibility(false)
  wireLinks(win)
  wireWindowKeys(win)
  return win
}

// 把窗口拿到最前面。Windows 的防抢焦点：应用从后台开窗口（比如引导完成后开主窗口、登录回调）时，
// show() 加 focus() 只让任务栏图标闪一下，窗口留在别的窗口后面；临时置顶再取消，它就排到普通窗口的最前面。
function bringToFront(win) {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!isWin) {
    win.show()
    win.focus()
    return
  }
  win.setAlwaysOnTop(true)
  win.show()
  win.moveTop()
  win.focus()
  win.setAlwaysOnTop(false)
}

// 点 Dock 图标、再次打开应用：引导还开着就把引导拿到前面，否则出主窗口
function focusApp() {
  if (onboardingWin && !onboardingWin.isDestroyed() && onboardingWin.isVisible()) {
    bringToFront(onboardingWin)
    return
  }
  showControl()
}

function showControl() {
  if (!controlWin || controlWin.isDestroyed()) createControl()
  bringToFront(controlWin)
}

const CONTROL_SIZE = { width: 1100, height: 720 }

function createControl() {
  controlWin = uiWindow({ ...CONTROL_SIZE, minWidth: 820, minHeight: 560, title: t('会议字幕') })
  controlWin.loadFile(path.join(root, 'renderer/control/index.html'))
  controlWin.once('ready-to-show', () => bringToFront(controlWin))
  controlWin.on('focus', () => syncMember())
  controlWin.webContents.once('did-finish-load', () =>
    setTimeout(() => {
      rootNotice()
      if (hotkeyNotice) toUi('engine:notice', hotkeyNotice)
      hotkeyNotice = null
      requestPermissionsAtLaunch()
    }, 800),
  )
  controlWin.on('close', (e) => {
    if (quitting) return
    // Windows 上没在识别时关窗口就是退出；识别进行中关窗口只是收到托盘里，字幕照常出。
    if (!isMac && engine.state === 'idle') {
      app.quit()
      return
    }
    e.preventDefault()
    controlWin.hide()
  })
}

/** 设置窗口：单实例，section 是要打开的分区（general、ai、asr、voiceprint、assist、overlay、hotkeys、mic、about）。 */
function openSettings(section) {
  const sec = typeof section === 'string' ? section : ''
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (sec) send(settingsWin, 'settings:section', sec)
    bringToFront(settingsWin)
    return
  }
  settingsWin = uiWindow({ width: 820, height: 600, minWidth: 700, minHeight: 480, title: t('设置'), fullscreenable: false })
  settingsWin.loadFile(path.join(root, 'renderer/settings/index.html'), sec ? { query: { section: sec } } : {})
  settingsWin.once('ready-to-show', () => bringToFront(settingsWin))
  settingsWin.on('closed', () => (settingsWin = null))
}

function openOnboarding() {
  if (onboardingWin && !onboardingWin.isDestroyed()) {
    bringToFront(onboardingWin)
    return
  }
  // design/onboarding-v2 方向 A：900×640 的引导窗口，左边步骤栏；走完在主窗口上导览四处（control/guide.js）
  onboardingWin = uiWindow({ width: 900, height: 640, minWidth: 900, minHeight: 640, title: t('欢迎使用 MeetCaption'), resizable: false, maximizable: false, fullscreenable: false })
  onboardingWin.loadFile(path.join(root, 'renderer/onboarding/index.html'))
  onboardingWin.once('ready-to-show', () => bringToFront(onboardingWin))
  // 引导开着时应用退出（macOS 给录屏与系统录音权限要「退出并重新打开」）：下次启动接着出引导，从同一步开始
  if (!settings.get().onboarding.done) settings.update({ onboarding: { resume: true } })
  onboardingWin.on('closed', () => {
    onboardingWin = null
    onboardingResumed = false
    dragHelper?.hide()
    stopListen()
    // 用户自己关掉的：以后不再自动弹（设置里还能再打开）
    if (!quitting) settings.update({ onboarding: { resume: false } })
    // 没走完就关了：主窗口得出来，不然应用只剩托盘
    if (!quitting && (!controlWin || controlWin.isDestroyed() || !controlWin.isVisible())) showControl()
    updateTrayMenu()
  })
  updateTrayMenu()
}

/** 引导最后一步：tour 为真时进主窗口后导览四处（「带我看一遍主窗口」），否则直接开始。 */
function finishOnboarding({ tour = false } = {}) {
  settings.update({ onboarding: { done: true, resume: false, step: '', inList: [], ...(tour ? {} : { demo: true }) } })
  emitOnboarding()
  showControl()
  // 主窗口已经开着时它不会重新加载，直接让它导览（新开的主窗口自己看 onboarding.demo）
  if (tour) toUi('guide:show')
  if (onboardingWin && !onboardingWin.isDestroyed()) onboardingWin.close()
  return onboardingStatus()
}

function buildAppMenu() {
  if (!isMac) return
  const dev = !app.isPackaged
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: 'about', label: t('关于会议字幕') },
          { type: 'separator' },
          { label: t('设置…'), accelerator: settings.get().keys.settings || undefined, click: () => openSettings() },
          { type: 'separator' },
          { role: 'services', label: t('服务') },
          { type: 'separator' },
          { role: 'hide', label: t('隐藏会议字幕') },
          { role: 'hideOthers', label: t('隐藏其他') },
          { role: 'unhide', label: t('全部显示') },
          { type: 'separator' },
          { role: 'quit', label: t('退出会议字幕') },
        ],
      },
      {
        label: t('编辑'),
        submenu: [
          { role: 'undo', label: t('撤销') },
          { role: 'redo', label: t('重做') },
          { type: 'separator' },
          { role: 'cut', label: t('剪切') },
          { role: 'copy', label: t('拷贝') },
          { role: 'paste', label: t('粘贴') },
          { role: 'selectAll', label: t('全选') },
        ],
      },
      ...(dev
        ? [
            {
              label: t('开发'),
              submenu: [{ role: 'reload', label: t('重新载入') }, { role: 'toggleDevTools', label: t('开发者工具') }],
            },
          ]
        : []),
      {
        label: t('窗口'),
        submenu: [
          { role: 'minimize', label: t('最小化') },
          { role: 'zoom', label: t('缩放') },
          { role: 'close', label: t('关闭窗口') },
          { type: 'separator' },
          { label: t('主窗口'), click: showControl },
          { role: 'front', label: t('前置全部窗口') },
        ],
      },
    ]),
  )
}

function applyLaunchAtLogin(on) {
  if (!app.isPackaged) return // 开发版别把 Electron 本体加进登录项
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(on) })
  } catch (e) {
    toUi('engine:notice', { level: 'warn', text: t(`开机启动没设置成功：{0}`, e.message), code: 'login-item' })
  }
}

const themeSource = (t) => (['dark', 'light'].includes(t) ? t : 'system')

function themeInfo() {
  return { source: settings.get().theme, dark: dark() }
}

/* ---------------- 开会 ---------------- */

/**
 * start({ projectId, mode, classSource })：mode 不给用项目的默认模式；课堂的 classSource 不给用项目上记的，再不行用设置里的默认。
 * 开始时选了课堂的声音来源就记在项目上，下次同一门课直接用。
 */
async function startEngine({ projectId, mode, classSource } = {}) {
  // 录声纹、声音测试和开会共用麦克风采集：同时开会互相把对方的采集窗口关掉
  if (enrolling) return { ok: false, error: t('正在录制声纹，录完再开始记录'), code: 'busy' }
  // 视频在处理时它占着会员的场次和识别进程：等它做完（或取消）再开始记录
  if (videoService?.running) return { ok: false, error: t('正在处理视频，等它做完再开始记录'), code: 'busy' }
  stopListen()
  if (audioTest) return { ok: false, error: t('正在测试声音，测完再开始记录'), code: 'busy' }
  try {
    const id = projectId && projects.has(projectId) ? projectId : currentProjectId()
    if (id !== settings.get().currentProjectId) setCurrentProject(id)
    let project = projects.get(id)
    const m = resolveMode({ mode, classSource }, project, settings.get())
    if (m.mode === 'class' && classSource && project.classSource !== m.classSource) project = projects.update(id, { classSource: m.classSource })
    await memberLive?.begin()
    try {
      await engine.start({ project, mode: m.mode, classSource: m.classSource, extraKeywords: otherProjectWords(id) })
    } catch (e) {
      member?.endSession()
      throw e
    }
    memberLive?.started()
    return { ok: true, projectId: id, sessionId: engine.session?.id ?? null, mode: m.mode, classSource: m.classSource }
  } catch (e) {
    if (e.code === 'start-cancelled') return { ok: false, cancelled: true, error: e.message, code: e.code }
    return { ok: false, error: e.message }
  }
}

// 会员：15 分钟两路都没认出一个字就自动暂停，不再计时（Soniox 是应用直连的，服务器看不到字，由这里判断）
const MEMBER_IDLE_MS = 15 * 60_000
let heardAt = 0
function watchMemberIdle() {
  setInterval(() => {
    if (!member?.session || engine.state !== 'running' || engine.paused) return
    if (Date.now() - heardAt > MEMBER_IDLE_MS) memberLive.stop({ type: 'idle' }).catch((e) => console.error('[member]', e))
  }, 30_000).unref?.()
}

/**
 * 回到主窗口、打开会员页或收费页时跟服务器对一次场次（退款、别的电脑用掉了只有服务器知道）；
 * 60 秒内问过就不再问，自带 Key 时不问。
 */
const MEMBER_SYNC_MS = 60_000
function syncMember() {
  if (!member || settings.get().plan !== 'member') return member?.snapshot() ?? null
  return member.refresh({ maxAge: MEMBER_SYNC_MS })
}

/** 把主窗口叫出来、打开收费页（用户点了买场次、引导里看价格时）。记录中场次用完不自动弹，提示条上点「去买场次」才开。 */
function showPricing(opts) {
  // 主窗口还没建（首次引导里点「看场次价格」）或还在载入：事件发出去没人接，改成放在 pendingPricing 里，主窗口 init 时带走
  const loading = !controlWin || controlWin.isDestroyed() || controlWin.webContents.isLoading()
  showControl()
  if (loading) pendingPricing = opts ?? {}
  else toUi('member:showPricing', opts)
}
let pendingPricing = null

// 其他没归档项目的名字和术语：加进识别热词，会上顺带提到别的项目时少听错
function otherProjectWords(id) {
  const words = []
  for (const p of projects.list()) {
    if (p.archived || p.id === id) continue
    if (p.id !== INBOX_ID) words.push(p.name)
    words.push(...keywordList(p))
  }
  return words
}

/* ---------------- 课堂：截取画面、导出笔记 ---------------- */

function sessionDir(sessionId) {
  try {
    return sessionId ? store.dir(sessionId) : null
  } catch {
    return null
  }
}

function slideUrl(sessionId, file) {
  const dir = sessionDir(sessionId)
  return dir && file ? pathToFileURL(path.join(dir, file)).href : null
}

// 给界面的 slides 带上能直接放进 <img> 的 file:// 地址（只加在发给界面的副本上，不落盘）
function withSlideUrls(sessionId, slides) {
  return Array.isArray(slides) ? slides.map((x) => ({ ...x, url: slideUrl(sessionId, x.file) })) : slides
}

// 界面拿到的快照另带会议文件夹 dir 和截图的 url
function snapshotForUi() {
  const snap = engine.snapshot()
  return snap.session ? { ...snap, dir: sessionDir(snap.session.id), slides: withSlideUrls(snap.session.id, snap.slides) } : snap
}

/**
 * 给一节课加课件（PDF、图片）：files 不给就弹选文件框，拖进来的直接给路径。一份一份导入，进度发 materials:progress。
 * → { materials, errors }；取消选择返回 null。
 */
const importing = new Set()
async function addMaterials(e, id, files) {
  if (importing.has(id)) throw new Error(t('上一批课件还在读，读完再加'))
  if (!files?.length) {
    const r = await dialog.showOpenDialog(senderWin(e), {
      title: t('添加课件'),
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '课件（PDF、图片）', extensions: Object.keys(MATERIAL_TYPES) }],
    })
    if (r.canceled) return null
    files = r.filePaths
  }
  importing.add(id)
  const errors = []
  try {
    const dir = store.dir(id)
    for (const file of files.map(String)) {
      if (!materialKind(file)) {
        errors.push(`${path.basename(file)}：课件要 PDF 或图片`)
        continue
      }
      const name = path.basename(file)
      try {
        const m = await importMaterial({
          sessionDir: dir,
          file,
          renderPdf,
          toJpeg: (f) => {
            let img = nativeImage.createFromPath(f)
            if (img.isEmpty()) throw new Error(t('无法读取图片'))
            if (img.getSize().width > 1600) img = img.resize({ width: 1600, quality: 'good' })
            return img.toJPEG(85)
          },
          onProgress: (p) => toUi('materials:progress', { sessionId: id, name, ...p }),
        })
        changeMaterials(id, (list) => [...list, m])
      } catch (err) {
        errors.push(`${name}：${err.message}`)
      }
    }
  } finally {
    importing.delete(id)
    toUi('materials:progress', { sessionId: id, done: true })
  }
  return { materials: store.load(id).materials ?? [], errors }
}

// 改一节课的课件清单：正在记录的这节课也改内存里的那份，免得下一次自动保存把它盖掉
function changeMaterials(id, fn) {
  let list = []
  store.mutate(id, (s) => {
    list = s.materials = fn(s.materials ?? [])
  })
  if (engine.session?.id === id && engine.state !== 'idle') engine.session.materials = list
  emitSessions({ sessionId: id })
  return list
}

/**
 * 截当前屏幕（鼠标所在的显示器：网课课件、会上共享的屏幕）存进会议文件夹 slides/<时间>.jpg，记进 session.slides。
 * 截的时候我们自己的窗口（主窗口、设置、字幕窗、答题框）临时开内容保护，不进截图，截完恢复。→ { file, at, url } | { error, code }
 */
async function captureSlide() {
  if (engine.state !== 'running' || !engine.session) return { error: t('尚未开始记录，开始记录后才能截取画面'), code: 'not-running' }
  const release = holdContentProtection()
  try {
    const shot = await captureScreen({ maxWidth: 1920, quality: 0.85 })
    const at = Date.now()
    const id = engine.session.id
    const file = saveSlide(store.dir(id), Buffer.from(shot.dataUrl.slice(shot.dataUrl.indexOf(',') + 1), 'base64'), at)
    engine.addSlide({ file, at })
    return { file, at, url: slideUrl(id, file) }
  } catch (e) {
    return { error: e.message, code: e.code ?? null }
  } finally {
    release()
  }
}

// 把我们自己的窗口挡在截屏、录屏外面（系统级，别的截图软件也截不到）。按次数记，都放开了才恢复原来的设置
// （字幕条和答题框照「共享屏幕时隐藏」，别的窗口不挡）：
// - 'shot'：「截取画面」截课件那一下（不到一秒），所有窗口都挡；
// - 'rec'：录屏期间只挡字幕条和答题框。主窗口、设置不挡（2026-12-10 用户定：录屏时要能用 Snipaste 截主窗口）；
//   它们在最前面时占的那一块由录屏记下来，「画面一变就截一张」跳过那里（recording/controller.js 的 frontWindow）。
let shotHolds = 0
let recHolds = 0
function applyContentProtection() {
  const hide = settings.get().hideFromScreenShare
  for (const w of [controlWin, settingsWin, onboardingWin]) if (w && !w.isDestroyed()) w.setContentProtection(shotHolds > 0)
  for (const w of [overlayWin, answerWin]) if (w && !w.isDestroyed()) w.setContentProtection(shotHolds > 0 || recHolds > 0 || hide)
}
function holdContentProtection(kind = 'shot') {
  if (kind === 'rec') recHolds++
  else shotHolds++
  applyContentProtection()
  let released = false
  return () => {
    if (released) return
    released = true
    if (kind === 'rec') recHolds--
    else shotHolds--
    applyContentProtection()
  }
}
// 截课件那一下新开的窗口也挡上
app.on('browser-window-created', (_e, w) => {
  if (shotHolds > 0) w.setContentProtection(true)
})

// 录屏时我们自己在最前面、录得进去的窗口（主窗口、设置、引导……）的屏幕坐标；字幕条、答题框（挡着）、最小化的、没有回 null
function frontWindowBounds() {
  const w = BrowserWindow.getFocusedWindow()
  if (!w || w.isDestroyed() || w === overlayWin || w === answerWin || !w.isVisible() || w.isMinimized() || w.isContentProtected()) return null
  return w.getBounds()
}

// 快捷键、托盘菜单开关录屏：失败了把主窗口叫出来说原因（多半是没给屏幕录制权限）
async function screenRecFromOutside() {
  const r = await screenRec.toggle()
  if (r.ok) return
  showControl()
  toUi('engine:notice', { level: 'error', text: r.error, code: r.code === 'no-permission' ? 'screen-permission' : 'screen-record' })
}

// 快捷键截图：成功不打扰（界面收 slides:added），失败给一条提示
async function slideFromHotkey() {
  const r = await captureSlide()
  if (r.error) toUi('engine:notice', { level: 'warn', text: t(`截取画面失败：{0}`, r.error), code: 'slide' })
}

/** 导出笔记到笔记库：选文件夹（记住上次的），拷笔记和用到的截图。→ { dir, files } | null（取消）| { error } */
async function exportNotes(e, sessionId) {
  let session
  try {
    session = store.load(sessionId)
  } catch (err) {
    return { error: err.message }
  }
  if (!session.summary?.markdown) return { error: session.mode === 'class' ? t('尚未生成课堂笔记，请先点「生成课堂笔记」') : t('尚未生成纪要') }
  const last = settings.get().class.exportDir
  const r = await dialog.showOpenDialog(senderWin(e), {
    title: t('导出到笔记库'),
    buttonLabel: t('导出到这里'),
    defaultPath: last && fs.existsSync(last) ? last : app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
  })
  if (r.canceled || !r.filePaths[0]) return null
  const dir = r.filePaths[0]
  if (dir !== last) settings.update({ class: { exportDir: dir } })
  try {
    return exportNotesTo({ session, sessionDir: store.dir(sessionId), dir, projectName: projects.get(session.projectId)?.name ?? '' })
  } catch (err) {
    return { error: err.message }
  }
}

/* ---------------- 答题 ---------------- */

// 课上问过的又多了一条：图文笔记做过的话，停一会儿再按现成的课件对照重画一遍（连着问几个只画一次，不问 AI）
const htmlTimers = new Map()
function refreshNotesHtmlSoon(id) {
  clearTimeout(htmlTimers.get(id))
  htmlTimers.set(
    id,
    setTimeout(() => {
      htmlTimers.delete(id)
      try {
        summarizer.refreshHtml(id)
      } catch (e) {
        console.error('[ask] 图文笔记没能更新', e.message)
      }
    }, 2500),
  )
}

function askSegment(segId) {
  if (!assistOn()) return { ok: false, error: t('AI 答题未打开（设置 → AI 答题）') }
  return engine.askSegment(String(segId ?? ''))
}

function askLast() {
  if (!assistOn()) return { ok: false, error: t('AI 答题未打开（设置 → AI 答题）') }
  const r = engine.askLast()
  if (!r.ok) toUi('engine:notice', { level: 'warn', text: t(`没法回答：{0}`, r.error), code: 'assist-ask' })
  return r
}

// Mac 上答题要带截图但没有屏幕录制权限：开始记录时提示一次（没权限照样答，只是不带图）
function checkScreenPermission() {
  const s = settings.get()
  if (!isMac || screenPermission() === 'granted') return
  if (liveMode() === 'class') {
    toUi('engine:notice', {
      level: 'warn',
      text: t('截取画面需要屏幕录制权限，会议字幕尚无此权限。在「系统设置 → 隐私与安全性 → 录屏与系统录音」中打开「会议字幕」，下课后点「重启」生效。'),
      code: 'screen-permission',
    })
    return
  }
  if (!s.assist.enabled || !s.assist.withScreen) return
  toUi('engine:notice', {
    level: 'warn',
    text: t('AI 答题需附带屏幕截图，但会议字幕尚无屏幕录制权限，本次回答不带截图。在「系统设置 → 隐私与安全性 → 录屏与系统录音」中打开「会议字幕」，重启应用后生效。'),
    code: 'screen-permission',
  })
}

/* ---------------- 声纹、权限、声音测试 ---------------- */

// 开发时不接设备：MEETCAPTION_FAKE_SYSTEM / MEETCAPTION_FAKE_MIC 指向 16 位 WAV，开会、录声纹、声音测试都用文件代替
const fakeFiles = { system: process.env.MEETCAPTION_FAKE_SYSTEM, mic: process.env.MEETCAPTION_FAKE_MIC }
const useFakes = Boolean(fakeFiles.system || fakeFiles.mic)

async function enrollVoiceprint(seconds) {
  if (enrolling) return { ok: false, error: t('正在录制声纹') }
  if (engine.state !== 'idle') return { ok: false, error: t('正在记录会议，先停止记录再录声纹') }
  if (audioTest) return { ok: false, error: t('正在测试声音，等测试结束再录') }
  enrolling = true
  try {
    const r = await recordVoiceprint({
      capture: useFakes ? new WavCapture(fakeFiles) : capture,
      store: vpStore,
      seconds,
      micDeviceId: settings.get().micDeviceId,
      onProgress: (p) => toUi('voiceprint:progress', p),
    })
    emitOnboarding()
    return r.ok ? { ok: true, status: vpStatus() } : { ok: false, error: r.error, code: r.code }
  } finally {
    enrolling = false
  }
}

/**
 * 引导最后一步的「放点声音看音量条」：只采集不识别，seconds 秒（2 到 15），期间发 'audio:level' { source, db }。
 * Mac 第一次抓系统声音时系统会弹录音授权。→ { ok, system: { heard, maxDb }, mic: { heard, maxDb } | null }
 */
async function testAudio({ seconds = 5, mic } = {}) {
  if (engine.state !== 'idle') return { ok: false, error: t('正在记录会议') }
  if (enrolling) return { ok: false, error: t('正在录制声纹') }
  if (audioTest) return { ok: false, error: t('声音测试已经在进行') }
  const secs = Math.min(15, Math.max(2, Number(seconds) || 5))
  const withMic = mic ?? settings.get().captureMic
  const stats = { system: { maxDb: -100, bytes: 0 }, mic: { maxDb: -100, bytes: 0 } }
  const errors = []
  const onPcm = (source, buf) => {
    const st = stats[source]
    if (!st) return
    const b = Buffer.from(buf)
    const db = Math.round(dbfs(new Int16Array(b.buffer, b.byteOffset, b.byteLength >> 1)) * 10) / 10
    st.maxDb = Math.max(st.maxDb, db)
    st.bytes += b.length
    toUi('audio:level', { source, db })
  }
  const onError = (source, msg) => errors.push(`${source === 'mic' ? '麦克风' : '系统声音'}：${msg}`)
  const fake = useFakes ? new WavCapture(fakeFiles) : null
  let tap = null
  let token = null
  audioTest = { stop: () => {} }
  try {
    if (fake) await fake.start({ system: true, mic: withMic, sampleRate: 16000, onPcm })
    else {
      if (isMac) {
        if (!macTapSupported()) throw new Error(t('抓电脑声音需要 macOS 14.2 或更新的系统'))
        tap = new MacSystemAudio({ sampleRate: 16000 })
        tap.on('data', (buf) => onPcm('system', buf))
        tap.on('error', (e) => onError('system', e.message))
        tap.start()
      }
      if (!isMac || withMic) token = await capture.start({ system: !isMac, mic: withMic, sampleRate: 16000, micDeviceId: settings.get().micDeviceId, onPcm, onError })
    }
    await new Promise((r) => setTimeout(r, secs * 1000))
  } catch (e) {
    errors.push(e.message)
  } finally {
    fake?.stop()
    tap?.stop()
    if (!fake) capture.stop(token) // token 为空（没开成）时停掉半开的窗口
    audioTest = null
  }
  const out = (st) => ({ heard: st.maxDb > -50, maxDb: st.maxDb, seconds: Math.round((st.bytes / 32000) * 10) / 10 })
  return { ok: errors.length === 0, error: errors[0] ?? null, system: out(stats.system), mic: withMic ? out(stats.mic) : null }
}

/**
 * 引导的「试听」：电脑声音和麦克风一起开，电脑声音送本地识别（免费、不联网，不算会员场次），
 * 期间发 'audio:level' { source, db } 和 'listen:text' { key, text, final }；本地识别用不了时发 'listen:text' { error }。
 * 最多 90 秒，stopListen() 或开始记录时停。→ { ok } | { ok: false, error }
 */
async function startListen() {
  if (listening) return { ok: true }
  if (engine.state !== 'idle') return { ok: false, error: t('正在记录会议') }
  if (enrolling) return { ok: false, error: t('正在录制声纹') }
  if (audioTest) return { ok: false, error: t('声音测试已经在进行') }
  const me = { stopped: false }
  const backlog = [] // 模型加载的这几秒先攒着（最多 10 秒），连上一起补
  let asr = null
  let ready = false
  const onPcm = (source, buf) => {
    if (me.stopped) return
    const b = Buffer.from(buf)
    toUi('audio:level', { source, db: Math.round(dbfs(new Int16Array(b.buffer, b.byteOffset, b.byteLength >> 1)) * 10) / 10 })
    if (source !== 'system' || !asr) return
    if (ready) asr.sendAudio(b)
    else if (backlog.reduce((n, x) => n + x.length, 0) < 320_000) backlog.push(b)
  }
  const onError = (source, msg) => toUi('listen:text', { error: `${source === 'mic' ? t('麦克风') : t('电脑声音')}：${msg}` })
  const fake = useFakes ? new WavCapture(fakeFiles) : null
  let tap = null
  let token = null
  me.stop = () => {
    if (me.stopped) return
    me.stopped = true
    clearTimeout(me.timer)
    fake?.stop()
    tap?.stop()
    if (!fake) capture.stop(token)
    asr?.close().catch(() => {})
    if (listening === me) listening = null
    if (audioTest === me) audioTest = null
  }
  listening = me
  audioTest = me // 试听时录声纹、声音测试都等一等
  me.timer = setTimeout(() => me.stop(), 90_000)
  if (localAsrAvailable()) {
    asr = new LocalStreamASR()
    asr.on('partial', (e) => toUi('listen:text', { key: e.key, text: e.text, final: false }))
    asr.on('final', (e) => toUi('listen:text', { key: e.key, text: e.text, final: true }))
    asr.on('fatal', (e) => toUi('listen:text', { error: e.message }))
    asr
      .connect()
      .then(() => {
        if (me.stopped) return
        ready = true
        asr.catchUp(backlog.splice(0))
      })
      .catch((e) => toUi('listen:text', { error: e.message }))
  } else toUi('listen:text', { error: t('本地识别模型未安装，试听只检测声音，不显示字幕') })
  try {
    if (fake) await fake.start({ system: true, mic: true, sampleRate: 16000, onPcm })
    else {
      if (isMac) {
        if (!macTapSupported()) throw new Error(t('抓电脑声音需要 macOS 14.2 或更新的系统'))
        tap = new MacSystemAudio({ sampleRate: 16000 })
        tap.on('data', (buf) => onPcm('system', buf))
        tap.on('error', (e) => onError('system', e.message))
        tap.start()
      }
      token = await capture.start({ system: !isMac, mic: true, sampleRate: 16000, micDeviceId: settings.get().micDeviceId, onPcm, onError })
    }
  } catch (e) {
    me.stop()
    return { ok: false, error: e.message }
  }
  return { ok: true }
}

function stopListen() {
  listening?.stop()
}

/** 设置的「权限」页和引导用：麦克风、屏幕录制现在的状态（'granted' | 'denied' | 'not-determined' | 'restricted'）。系统录音没有查询接口，不在这里。 */
function permissionStatus() {
  return { microphone: systemPreferences.getMediaAccessStatus('microphone'), screen: isMac ? screenPermission() : 'granted' }
}

/** 申请权限：kind = 'microphone' | 'screen' | 'systemAudio'。→ { kind, status: 'granted' | 'denied' | 'not-determined' | … } */
async function requestPermission(kind) {
  if (kind === 'systemAudio') {
    // 系统录音没有查询接口：短跑一次 audiotee，没授权时 macOS 弹框
    if (isMac && macTapSupported() && !fakeFiles.system) probeSystemAudio()
    return { kind, status: 'unknown' }
  }
  if (!isMac) return { kind, status: 'granted' }
  if (kind === 'microphone') {
    await systemPreferences.askForMediaAccess('microphone').catch(() => false)
    return { kind, status: systemPreferences.getMediaAccessStatus('microphone') }
  }
  if (kind === 'screen') {
    // 第一次取屏幕会让系统把应用加进「录屏与系统录音」列表并弹授权框
    if (screenPermission() !== 'granted') await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {})
    return { kind, status: screenPermission() }
  }
  return { kind, status: 'unknown' }
}

/* ---------------- 一打开就要权限 ---------------- */

// 麦克风没决定就弹框；屏幕录制、系统录音没给就触发一次系统授权（应用会出现在「录屏与系统录音」列表里），
// 不等开始上课才弹。还没给的在主窗口挂提示。首次引导开着时它会一步步自己要，这里不抢。每次启动只要一次。
let permissionsAsked = false
async function requestPermissionsAtLaunch() {
  if (!isMac || selfTest || uiSelfTest || E2E || permissionsAsked || (onboardingWin && !onboardingWin.isDestroyed())) return
  permissionsAsked = true
  if (systemPreferences.getMediaAccessStatus('microphone') === 'not-determined') await systemPreferences.askForMediaAccess('microphone').catch(() => false)
  if (screenPermission() !== 'granted') await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {})
  if (macTapSupported() && !fakeFiles.system) probeSystemAudio()
  if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
    toUi('engine:notice', { level: 'warn', text: t('会议字幕没有麦克风权限：教室现场上课、你自己说的话都录不到。去「系统设置 → 隐私与安全性 → 麦克风」打开「会议字幕」。'), code: 'mic-permission' })
  }
  if (screenPermission() !== 'granted') {
    toUi('engine:notice', { level: 'warn', text: t('截取画面和 AI 答题带截图要用屏幕录制权限。去「系统设置 → 隐私与安全性 → 录屏与系统录音」打开「会议字幕」，再点「重启」生效。'), code: 'screen-permission' })
  }
}

// 系统录音没有查询接口：短跑一次 audiotee，没授权时系统会弹框；出了数据（已授权或刚点了允许）、出错或 30 秒后就停，数据丢掉
function probeSystemAudio() {
  const tap = new MacSystemAudio({ sampleRate: 16000 })
  let timer
  const stop = () => {
    clearTimeout(timer)
    tap.removeAllListeners()
    tap.stop()
  }
  tap.once('data', stop)
  tap.on('error', stop)
  timer = setTimeout(stop, 30_000)
  tap.start()
}

// 屏幕录制权限给了要重启才生效：主窗口提示里的「重启」。正在记录时不重启
function relaunchApp() {
  if (engine.state !== 'idle') return { ok: false, error: t('正在记录，停止后再重启') }
  app.relaunch()
  app.quit()
  return { ok: true }
}

/* ---------------- 自动更新 ---------------- */

// 开发版（打包时 appId 换成 com.jiazonghan.meetcaption.dev、名字叫「MeetCaption 开发版」）不跟正式版更新，不然会被正式版盖掉
function isDevBuild() {
  if (/开发版/.test(app.getName())) return true
  if (!isMac || !app.isPackaged) return false
  try {
    return execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.resolve(process.execPath, '../../Info.plist')], { timeout: 3000, encoding: 'utf8' }).trim().endsWith('.dev')
  } catch {
    return false
  }
}

// 托盘里点「重启并更新」：正在记录时不能重启，在主窗口说一声
function trayInstallUpdate() {
  const r = installUpdate()
  if (!r.ok) toUi('engine:notice', { level: 'warn', text: r.error, code: 'update-busy' })
}

// 已经下好的新版：退出、装上、重新打开。正在记录或者课堂笔记还在整理时不重启
function installUpdate() {
  if (engine.state !== 'idle') return { ok: false, error: t('正在记录，停止后再重启更新') }
  if (engine.notesFlush) return { ok: false, error: t('正在整理最后一段实时笔记，整理完再重启更新') }
  if (updater?.status().phase !== 'ready' || !updater.install()) return { ok: false, error: t('新版本尚未下载完成') }
  return { ok: true }
}

// 系统设置里「录屏与系统录音」「仅系统录音」两个列表和「退出并重新打开」「以后」两个按钮的原文：按系统语言显示，
// 和界面语言可能不一样（英文系统、中文界面）。读系统设置隐私面板自己的本地化表；读不到（macOS 14 没有「仅系统录音」）的项留空，界面用自己的译文
let sysNames = null
function systemSettingsNames() {
  if (sysNames) return sysNames
  sysNames = {}
  if (!isMac) return sysNames
  const file = '/System/Library/ExtensionKit/Extensions/SecurityPrivacyExtension.appex/Contents/Resources/Localizable.loctable'
  let table
  try {
    table = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { timeout: 3000, maxBuffer: 64 << 20 }))
  } catch (e) {
    console.error('[onboarding] 读不到系统设置的本地化表', e.message)
    return sysNames
  }
  const want = String(app.getPreferredSystemLanguages()[0] ?? 'en')
  const [base, ...rest] = want.split('-')
  const script = rest.find((x) => /^[A-Z][a-z]{3}$/.test(x))
  const region = rest.find((x) => /^[A-Z]{2}$|^\d{3}$/.test(x))
  const zh = base === 'zh' ? (script === 'Hant' || ['TW', 'HK', 'MO'].includes(region) ? (region === 'HK' || region === 'MO' ? 'zh_HK' : 'zh_TW') : 'zh_CN') : null
  const lang = [zh, region && `${base}_${region}`, base, 'en'].find((k) => k && table[k])
  const x = table[lang] ?? {}
  sysNames = { screen: x.SCREEN_CAPTURE_HEADER ?? '', audio: x.AUDIO_CAPTURE_HEADER ?? '', quit: x.QUIT_APP ?? '', later: x.QUIT_LATER ?? '' }
  return sysNames
}

// 系统设置的权限列表里显示的应用名：打包后是 Info.plist 的 CFBundleDisplayName（开发版的 productName 和它不一样），开发时授权记在 Electron 身上
let listName = null
function systemListName() {
  if (listName) return listName
  if (!app.isPackaged) return (listName = 'Electron')
  if (!isMac) return (listName = app.getName())
  try {
    listName = execFileSync('plutil', ['-extract', 'CFBundleDisplayName', 'raw', '-o', '-', path.resolve(process.execPath, '../../Info.plist')], { timeout: 3000, encoding: 'utf8' }).trim()
  } catch (e) {
    console.error('[onboarding] 读不到 CFBundleDisplayName', e.message)
  }
  return (listName ||= app.getName())
}

function privacyUrl(kind) {
  if (isMac) return `x-apple.systempreferences:com.apple.preference.security?${kind === 'microphone' ? 'Privacy_Microphone' : 'Privacy_ScreenCapture'}`
  return kind === 'microphone' ? 'ms-settings:privacy-microphone' : 'ms-settings:sound'
}

/* ---------------- 连接测试 ---------------- */

async function testAsr(patch) {
  const s = { ...settings.get(), ...patch }
  const provider =
    s.engine === 'local'
      ? new LocalStreamASR()
      : s.engine === 'volc'
        ? new VolcStreamASR({ appId: s.volcAppId, accessToken: s.volcAccessToken, resourceId: s.volcResourceId })
        : s.engine === 'soniox'
          ? new SonioxStreamASR({ key: s.sonioxKey })
          : new OpenAIRealtimeASR({ key: s.openaiKey, baseUrl: s.openaiBaseUrl, model: s.openaiModel, languages: [], delay: s.openaiDelay })
  let fatal = null
  provider.on('fatal', (e) => (fatal = e))
  try {
    await provider.connect()
    // Soniox 连上以后才看 Key：Key 不对时收到配置后 0.2 秒内回错误
    if (s.engine === 'soniox') await new Promise((r) => setTimeout(r, 1500))
    if (fatal) return { ok: false, error: fatal.message }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e.message }
  } finally {
    provider.close().catch(() => {})
  }
}

async function testLlm(patch) {
  const s = { ...settings.get(), ...patch }
  const st = aiStatus(s)
  if (!st.ready) return { ok: false, error: st.reason }
  try {
    const t0 = Date.now()
    const out = await complete(s, chatgptAuth, { model: 'fast', effort: 'none', timeoutMs: 20_000, messages: [{ role: 'user', content: 'Translate to Chinese: good morning' }] })
    return { ok: true, sample: out, ms: Date.now() - t0, label: st.label }
  } catch (e) {
    return { ok: false, error: e.message }
  }
}

/* ---------------- IPC ---------------- */

function takePendingPricing() {
  const p = pendingPricing
  pendingPricing = null
  return p
}

// 视频处理好了：系统通知，点通知打开主窗口里这个视频的结果页。主窗口在前台时不弹
function videoNotify({ title, body, sessionId }) {
  if (process.env.MEETCAPTION_NO_NOTIFY || !Notification.isSupported()) return
  if (controlWin && !controlWin.isDestroyed() && controlWin.isVisible() && controlWin.isFocused()) return
  const n = new Notification({ title, body, silent: false })
  n.on('click', () => {
    showControl()
    toUi('video:open', { sessionId })
  })
  n.show()
}

function wireIpc() {
  ipcMain.handle('app:init', (e) => ({
    openPricing: BrowserWindow.fromWebContents(e.sender) === controlWin ? takePendingPricing() : null,
    settings: settings.get(),
    snapshot: snapshotForUi(),
    platform: process.platform,
    version: app.getVersion(),
    arch: process.arch,
    translated: !!app.runningUnderARM64Translation,
    hotkey: hotkeyStatus(),
    overlay: { visible: overlayWanted, editMode },
    sessionsDir: store.baseDir(),
    chatgpt: chatgptAuth.status(),
    voiceprint: vpStatus(),
    llm: aiStatus(),
    askAgent: Boolean(askAgent), // 问 AI 借画布笔记的 agent 那一套在不在（不在时对话框用以前那一套）
    llmProviders: PROVIDERS.filter((p) => !p.hidden),
    member: member?.snapshot() ?? null,
    memberPacks: MEMBER_PACKS,
    screenPermission: screenPermission(),
    permissions: permissionStatus(),
    projects: listProjects(),
    currentProjectId: currentProjectId(),
    onboarding: onboardingStatus(),
    onboardingResumed,
    appName: systemListName(),
    sysNames: systemSettingsNames(),
    update: updater?.status() ?? null,
    theme: themeInfo(),
    chrome: chromeInfo(),
    video: videoService?.snapshot() ?? { running: false },
    screenRec: screenRec ? { ...screenRec.status(), frames: [...screenRec.progress.values()] } : null,
  }))
  ipcMain.handle('settings:update', (_e, patch) => settings.update(patch))
  ipcMain.handle('engine:start', (_e, opts) => startEngine(opts ?? {}))
  ipcMain.handle('engine:stop', () => engine.stop())
  ipcMain.handle('engine:pause', () => togglePause(true))
  ipcMain.handle('engine:resume', () => togglePause(false))
  ipcMain.handle('engine:setMic', (_e, id) => settings.update({ micDeviceId: String(id ?? '') }))
  ipcMain.handle('overlay:toggle', () => toggleOverlay())
  ipcMain.handle('overlay:edit', (_e, on) => setEditMode(Boolean(on)))
  ipcMain.handle('overlay:resetPosition', () => {
    resetOverlayBounds()
    saveOverlayBounds()
    const b = resetAnswerBounds(answerWin)
    if (b) settings.update({ overlay: { answerBounds: b } })
  })

  // 项目
  ipcMain.handle('projects:list', () => listProjects())
  ipcMain.handle('projects:get', (_e, id) => getProject(id))
  ipcMain.handle('projects:create', (_e, p) => projects.create(p ?? {}))
  ipcMain.handle('projects:update', (_e, id, patch) => projects.update(id, patch ?? {}))
  ipcMain.handle('projects:delete', (_e, id) => deleteProject(id))
  ipcMain.handle('projects:setCurrent', (_e, id) => setCurrentProject(id))
  ipcMain.handle('projects:openFolder', (_e, id) => shell.openPath(projects.dir(id ?? currentProjectId())))

  // 会议
  ipcMain.handle('sessions:list', (_e, opts) => store.list(opts ?? {}))
  ipcMain.handle('sessions:load', (_e, id) => {
    const s = store.load(id)
    return { ...s, dir: sessionDir(id), slides: withSlideUrls(id, s.slides) }
  })
  ipcMain.handle('sessions:rename', (_e, id, title) => {
    const s = store.update(id, { title: String(title ?? '').slice(0, 120) })
    emitSessions({ sessionId: id, projectId: s.projectId })
    return s
  })
  ipcMain.handle('sessions:move', (_e, id, projectId) => {
    const from = store.projectOf(id)
    const s = store.move(id, projectId)
    emitSessions({ sessionId: s.id, projectId, from, previousId: id !== s.id ? id : undefined })
    emitProjects()
    emitTodos({ sessionId: s.id })
    return s
  })
  ipcMain.handle('sessions:remove', async (e, id) => {
    if (store.isLive(id)) {
      await dialog.showMessageBox(senderWin(e), { type: 'info', message: t('这场会议正在记录'), detail: t('先停止记录再删除。') })
      return false
    }
    const { response } = await dialog.showMessageBox(senderWin(e), {
      type: 'warning',
      buttons: ['删除', '取消'],
      defaultId: 1,
      cancelId: 1,
      message: t('删除这场会议的记录？'),
      detail: t('文件夹将移到废纸篓 / 回收站，可以恢复。'),
    })
    if (response !== 0) return false
    const projectId = store.projectOf(id)
    await store.remove(id)
    emitSessions({ sessionId: id, projectId, removed: true })
    emitProjects()
    emitTodos({ sessionId: id })
    return true
  })
  ipcMain.handle('sessions:openFolder', (_e, id) => shell.openPath(id ? store.dir(id) : store.baseDir()))
  ipcMain.handle('materials:add', (e, id, files) => addMaterials(e, id, files))
  ipcMain.handle('materials:remove', (_e, id, materialId) => {
    removeMaterial(store.dir(id), materialId)
    return changeMaterials(id, (list) => list.filter((m) => m.id !== materialId))
  })
  ipcMain.handle('sessions:pickDir', async (e) => {
    const r = await dialog.showOpenDialog(senderWin(e), { properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })

  // 纪要和待办
  ipcMain.handle('summary:generate', async (_e, id, extraAsk) => {
    try {
      // 录屏的画面还在截（或者录完还没截）：等截完，笔记和纪要才有这些图用；截不出来也照常生成
      await screenRec.frames(id).catch(() => {})
      return { ok: true, ...(await summarizer.generate(id, extraAsk)) }
    } catch (e) {
      return { ok: false, error: isAbort(e) ? t('已取消') : e.message }
    }
  })
  ipcMain.handle('summary:cancel', (_e, id) => summarizer.cancel(id))
  // 图文版课堂笔记：主窗口里直接看；也能用浏览器打开、导出 PDF，这两个在还没有（早先生成的课堂笔记）时先做一份
  async function notesHtmlFile(id) {
    const file = path.join(store.dir(id), NOTES_HTML)
    const htmlError = !store.load(id).summary?.html || !fs.existsSync(file) ? (await summarizer.buildHtml(id)).htmlError : null
    return { file, htmlError }
  }
  ipcMain.handle('notes:buildHtml', async (_e, id) => {
    try {
      return { ok: true, ...(await summarizer.buildHtml(id)) }
    } catch (e) {
      return { ok: false, error: isAbort(e) ? t('已取消') : e.message }
    }
  })
  ipcMain.handle('notes:openHtml', async (_e, id) => {
    try {
      const { file, htmlError } = await notesHtmlFile(id)
      const err = await shell.openPath(file)
      if (err) throw new Error(err)
      return { ok: true, htmlError }
    } catch (e) {
      return { ok: false, error: isAbort(e) ? t('已取消') : e.message }
    }
  })
  // 存在哪由用户选（默认这节课的文件夹），存好用默认程序打开
  ipcMain.handle('notes:exportPdf', async (e, id) => {
    try {
      const { file, htmlError } = await notesHtmlFile(id)
      const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
        title: t('导出图文笔记 PDF'),
        defaultPath: path.join(store.dir(id), `${notesBaseName(store.load(id))}.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      })
      if (r.canceled || !r.filePath) return null
      fs.writeFileSync(r.filePath, await notesPdf(file))
      const err = await shell.openPath(r.filePath)
      return { ok: true, file: r.filePath, htmlError, openError: err || null }
    } catch (e) {
      return { ok: false, error: isAbort(e) ? t('已取消') : e.message }
    }
  })
  ipcMain.handle('todos:extract', async (_e, id) => {
    try {
      return { ok: true, ...(await summarizer.extract(id)) }
    } catch (e) {
      return { ok: false, error: isAbort(e) ? t('已取消') : e.message }
    }
  })
  ipcMain.handle('todos:list', (_e, opts = {}) =>
    aggregateTodos(store.records(), { projectId: opts?.projectId, includeDone: Boolean(opts?.includeDone), knownProjects: new Set(projects.list().map((p) => p.id)) }),
  )
  ipcMain.handle('todos:update', (_e, sessionId, itemId, patch) => updateTodo(sessionId, itemId, patch ?? {}))
  ipcMain.handle('todos:remove', (_e, sessionId, itemId) => removeTodo(sessionId, itemId))
  ipcMain.handle('search:query', (_e, query) => searchLibrary({ query, projects: projects.list(), records: store.records() }))

  // 视频模式：首页第五张卡。选文件、问价、开始、取消；结果页导出 SRT、改说话人的名字
  ipcMain.handle('video:pick', async (e) => {
    // 自测时用 MEETCAPTION_TEST_VIDEO 指定文件，不弹系统的选文件框
    if (process.env.MEETCAPTION_TEST_VIDEO) return process.env.MEETCAPTION_TEST_VIDEO
    const r = await dialog.showOpenDialog(senderWin(e), { title: t('选一个视频'), properties: ['openFile'], filters: [{ name: t('视频和音频'), extensions: [...DROP_EXTS, 'mkv'] }] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('video:quote', async (_e, q) => videoService.quote(q))
  ipcMain.handle('video:start', async (_e, opts) => {
    try {
      return await videoService.start(opts)
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })
  ipcMain.handle('video:cancel', () => videoService.cancel())
  ipcMain.handle('video:exportSrt', async (e, id, variant) => {
    try {
      const session = store.load(id)
      if (!SRT_VARIANTS.includes(variant)) variant = 'both'
      const content = toSrt(session.segments, session.startedAt, variant)
      let file = session.video?.file ? writeSrtBesideVideo(session.video.file, content, variant) : null
      // 视频所在的位置写不了（只读的盘、视频被挪走了）：让用户选
      if (!file) {
        const r = await dialog.showSaveDialog(senderWin(e), { title: t('导出 SRT 字幕'), defaultPath: path.join(store.dir(id), `${path.parse(session.video?.name ?? 'subtitle').name}.srt`), filters: [{ name: 'SRT', extensions: ['srt'] }] })
        if (r.canceled || !r.filePath) return null
        fs.writeFileSync(r.filePath, content)
        file = r.filePath
      }
      if (!process.env.MEETCAPTION_NO_EXTERNAL) shell.showItemInFolder(file) // 在访达里选中它，旁边就是视频
      return { ok: true, file, name: path.basename(file), variant }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })
  // 改说话人的名字，这个人的句子一起改：视频的名字在 video.speakers，实时记的在 speakers；正在记录的这一场交给引擎（它管着名字，字幕窗跟着变）
  const renameSpeaker = (_e, id, index, name) => {
    const clean = String(name ?? '').trim().slice(0, 40)
    if (!clean) return { ok: false, error: t('名字不能是空的') }
    try {
      if (engine.state !== 'idle' && engine.session?.id === id) return { ok: true, speakers: engine.renameSpeaker(index, clean) }
      const s = store.mutate(id, (x) => {
        const names = x.video?.speakers ?? x.speakers
        if (!names || !(index in names)) throw new Error(t('找不到这个说话人'))
        names[index] = clean
        for (const seg of x.segments) if (seg.sp === index && seg.who !== 'me') seg.speaker = clean
      })
      emitSessions({ sessionId: id })
      return { ok: true, speakers: s.video?.speakers ?? s.speakers }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  }
  ipcMain.handle('video:renameSpeaker', renameSpeaker)
  ipcMain.handle('sessions:renameSpeaker', renameSpeaker)

  // 窗口和引导
  ipcMain.handle('window:openSettings', (_e, section) => openSettings(section))
  ipcMain.handle('window:openOnboarding', () => openOnboarding())
  ipcMain.handle('window:showMain', () => showControl())
  ipcMain.handle('onboarding:status', () => onboardingStatus())
  ipcMain.handle('onboarding:finish', (_e, opts) => finishOnboarding(opts ?? {}))
  ipcMain.handle('onboarding:helper', (_e, kind) => {
    if (!kind) return dragHelper.hide()
    if (!['sys', 'scr', 'mic'].includes(kind)) throw new Error(`unknown helper ${kind}`)
    if (!process.env.MEETCAPTION_NO_EXTERNAL) shell.openExternal(privacyUrl(kind === 'mic' ? 'microphone' : 'screen'))
    if (isMac) dragHelper.show(kind)
  })
  ipcMain.handle('update:status', () => updater.status())
  ipcMain.handle('update:check', async () => {
    try {
      return { ok: true, state: await updater.check() }
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).split('\n')[0], state: updater.status() }
    }
  })
  ipcMain.handle('update:install', () => installUpdate())
  ipcMain.handle('listen:start', () => startListen())
  ipcMain.handle('listen:stop', () => stopListen())
  ipcMain.handle('onboarding:step', (_e, key) => settings.update({ onboarding: { step: String(key ?? '') } }) && null)

  ipcMain.handle('test:asr', (_e, patch) => testAsr(patch))
  ipcMain.handle('test:llm', (_e, patch) => testLlm(patch))
  ipcMain.handle('llm:models', () => listModels(settings.get()))
  // 会员：状态、输授权码、解绑、购买（浏览器里结账，付完自动加上）
  const memberCall = (fn) => async (_e, ...args) => {
    try {
      return { ok: true, ...(await fn(...args)) }
    } catch (e) {
      return { ok: false, error: e.message, code: e.code }
    }
  }
  ipcMain.handle('member:refresh', memberCall(() => syncMember()))
  ipcMain.handle(
    'member:activate',
    memberCall(async (code) => {
      await member.activate(String(code ?? ''))
      // 记录中输了授权码、场次加上了：这一场马上接回云识别和 AI；「剩几场」等接回用掉一场以后再报
      await memberLive.topUp().catch((e) => console.error('[member]', e))
      return member.snapshot()
    }),
  )
  ipcMain.handle('member:unbind', memberCall(() => member.unbind()))
  ipcMain.handle(
    'member:buy',
    memberCall(async (pack, currency) => {
      const url = await member.buy(pack, currency === 'usd' ? 'usd' : 'cny')
      // 自测时不打开系统浏览器，结账网址带回去由测试脚本自己付
      if (!process.env.MEETCAPTION_NO_EXTERNAL) await shell.openExternal(url)
      return { ...member.snapshot(), url }
    }),
  )
  ipcMain.handle('member:cancelBuy', () => member.cancelBuy())
  // 引导里把应用图标拖进系统设置的权限列表：拖的是应用本身（.app / 安装目录里的 exe）
  ipcMain.on('app:dragApp', (e) => {
    dragHelper.dragged(e.sender)
    const file = isMac ? path.resolve(process.execPath, '../../..') : process.execPath
    e.sender.startDrag({ file, icon: nativeImage.createFromPath(path.join(root, 'assets/icon.png')).resize({ width: 64, height: 64 }) })
  })
  ipcMain.handle('guide:open', () => {
    showControl()
    toUi('guide:show')
  })
  ipcMain.handle('member:showPricing', () => showPricing())
  ipcMain.handle('test:audio', (_e, opts) => testAudio(opts ?? {}))
  ipcMain.handle('llm:status', () => aiStatus())
  ipcMain.handle('permission:request', (_e, kind) => requestPermission(kind))
  ipcMain.handle('shell:openPrivacy', (_e, kind) => shell.openExternal(privacyUrl(kind)))
  ipcMain.handle('app:relaunch', () => relaunchApp())
  ipcMain.handle('shell:openExternal', (_e, url) => openExternalChecked(url))

  // 画布笔记联动（设置 › 画布笔记、会议页「在画布笔记里继续」）
  canvas.on('status', (st) => toUi('canvas:status', st))
  canvas.on('progress', (p) => toUi('canvas:progress', p))
  ipcMain.handle('canvas:status', () => canvas.status())
  ipcMain.handle('canvas:connect', async (_e, vault) => {
    try {
      return { ok: true, status: await canvas.connect(typeof vault === 'string' ? vault : undefined, { agree: true }) }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })
  ipcMain.handle('canvas:disconnect', () => (canvas.disconnect(), canvas.status()))
  ipcMain.handle('canvas:pickVault', async (e) => {
    const r = await dialog.showOpenDialog(senderWin(e), { properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('canvas:setAudio', async (_e, mode, next) => {
    try {
      return { ok: true, ...(await canvas.setAudio(String(mode), next ?? {})), status: canvas.status() }
    } catch (e) {
      return { ok: false, cancelled: e.code === 'cancelled', error: e.message, status: canvas.status() }
    }
  })
  ipcMain.handle('canvas:cancelMigrate', () => canvas.cancelMigrate())
  ipcMain.handle('canvas:continue', async (_e, sessionId, at) => {
    const url = canvas.continueUrl(String(sessionId), Number(at))
    await shell.openExternal(url)
    return url
  })
  ipcMain.handle('screen:permission', () => screenPermission())
  ipcMain.handle('permission:status', () => permissionStatus())
  // 引导重开后真查一次电脑声音能不能录（MEETCAPTION_FAKE_SYSTEM 时不碰真设备：默认能，MEETCAPTION_FAKE_SYSTEM_PERM=denied 模拟没生效）
  ipcMain.handle('permission:probeSystemAudio', async () => {
    if (!isMac) return 'granted'
    if (fakeFiles.system) return process.env.MEETCAPTION_FAKE_SYSTEM_PERM === 'denied' ? 'denied' : 'granted'
    return macTapSupported() ? probeSystemAudioOnce() : 'denied'
  })

  // ChatGPT 账号登录（status 里没有 token，可以直接给界面）
  ipcMain.handle('chatgpt:status', () => chatgptAuth.status())
  ipcMain.handle('chatgpt:login', async () => {
    try {
      return { ok: true, status: await chatgptAuth.login({ openExternal: (url) => shell.openExternal(url) }) }
    } catch (e) {
      return { ok: false, code: e.code, error: e.message, status: chatgptAuth.status() }
    }
  })
  ipcMain.handle('chatgpt:logout', async () => {
    try {
      await chatgptAuth.logout()
    } catch (e) {
      return { ...chatgptAuth.status(), error: e.message }
    }
    return chatgptAuth.status()
  })
  ipcMain.handle('chatgpt:cancelLogin', () => chatgptAuth.cancelLogin())

  // 声纹
  ipcMain.handle('voiceprint:status', () => vpStatus())
  ipcMain.handle('voiceprint:enroll', (_e, seconds) => enrollVoiceprint(seconds))
  ipcMain.handle('voiceprint:clear', () => {
    vpStore.clear()
    if (engine.state === 'idle') stopVoiceprintWorker()
    emitOnboarding()
    return vpStatus()
  })

  // 课堂
  ipcMain.handle('class:captureSlide', () => captureSlide())
  ipcMain.handle('screenrec:toggle', (_e, on) => screenRec.toggle(typeof on === 'boolean' ? on : undefined))
  ipcMain.handle('notes:export', (e, id) => exportNotes(e, id))

  // 答题
  ipcMain.handle('assist:askLast', () => askLast())
  ipcMain.handle('assist:askSegment', (_e, segId) => askSegment(segId))
  ipcMain.handle('assist:regenerate', (_e, id) => assistant.regenerate(id))
  // 问 AI（课堂、会议、面试的实时页右栏和结束后的详情页）：答案通过 ask:update 一点点来
  // 借画布笔记的 agent 的那一套（askAgent 在时）：谁来答、开关、对话、两颗按钮、撤回、插进上课记录、快捷回复
  const needAgent = () => {
    if (!askAgent) throw new Error(t('这一版的问 AI 没带画布笔记的 agent'))
    return askAgent
  }
  ipcMain.handle('ask:engines', (_e, sessionId) => (askAgent ? askAgent.engines(String(sessionId ?? '')) : null))
  ipcMain.handle('ask:setPick', (_e, p) => (needAgent().setPick(p), toUi('ask:prefs', null)))
  ipcMain.handle('ask:setOmni', (_e, on) => (needAgent().setOmni(on), toUi('ask:prefs', null)))
  ipcMain.handle('ask:setNote', (_e, on) => (needAgent().setNote(on), toUi('ask:prefs', null)))
  ipcMain.handle('ask:chat', (_e, sessionId) => needAgent().chat(String(sessionId ?? '')))
  ipcMain.handle('ask:new', (_e, sessionId) => needAgent().newChat(String(sessionId ?? '')))
  ipcMain.handle('ask:switch', (_e, sessionId, id) => needAgent().switchOlder(String(sessionId ?? ''), id))
  ipcMain.handle('ask:history', (_e, sessionId) => needAgent().history(String(sessionId ?? '')))
  ipcMain.handle('ask:confirm', (_e, id, ok) => needAgent().confirm(id, ok))
  ipcMain.handle('ask:revert', (_e, sessionId, hash) => needAgent().revert(String(sessionId ?? ''), hash))
  ipcMain.handle('ask:insert', (_e, sessionId, msgId) => needAgent().insert(String(sessionId ?? ''), msgId))
  ipcMain.handle('ask:start', (_e, o) => (askAgent ?? classAsk).ask({ sessionId: String(o?.sessionId ?? ''), question: o?.question, quote: o?.quote ?? null, replaceId: o?.replaceId ?? null }).catch((e) => ({ ok: false, error: e.message })))
  ipcMain.handle('ask:stop', (_e, sessionId) => (askAgent ?? classAsk).stop(String(sessionId ?? '')))
  ipcMain.handle('ask:status', (_e, sessionId) => {
    try {
      return (askAgent ?? classAsk).status(String(sessionId ?? ''))
    } catch (e) {
      return { ready: false, reason: e.message }
    }
  })
  ipcMain.on('answer:ready', (e) => {
    if (e.sender !== answerWin?.webContents) return
    toAnswer('answer:config', answerConfig())
    for (const a of assistant.list()) toAnswer('answer:update', a)
  })
  ipcMain.on('answer:regenerate', (_e, id) => assistant.regenerate(id))
  ipcMain.on('answer:doneEditing', () => setEditMode(false))

  // 悬浮窗
  ipcMain.on('overlay:ready', () => {
    toOverlay('overlay:config', overlayConfig())
    toOverlay('overlay:segments', engine.snapshot().segments)
  })
  // 调整位置：拖左右边缘改宽度，高度和上下位置不动，窗口不出屏幕
  const sizingOverlay = gesture(() => getBoundsKept(overlayWin), () => screen.getCursorScreenPoint())
  ipcMain.on('overlay:resizeEdge', (e, r) => {
    if (e.sender !== overlayWin?.webContents || !editMode || !['left', 'right'].includes(r?.side)) return
    const g = sizingOverlay(Boolean(r.first))
    const area = screen.getDisplayMatching(g.start).workArea
    setBoundsKept(overlayWin, resizeBounds(g.start, g.dx, 0, r.side === 'left' ? 'l' : 'r', { width: OVERLAY_MIN_WIDTH, height: 0 }, area))
  })
  ipcMain.on('overlay:doneEditing', () => setEditMode(false))
  ipcMain.on('overlay:hitRect', (e, r) => {
    if (e.sender !== overlayWin?.webContents) return
    overlayHit = r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0 ? r : null
  })
  const movingOverlay = gesture(() => getBoundsKept(overlayWin), () => screen.getCursorScreenPoint())
  ipcMain.on('overlay:moveTo', (e, p) => {
    if (e.sender !== overlayWin?.webContents || editMode) return
    const g = movingOverlay(Boolean(p?.first))
    const b = dragBounds(g.start, g.from, g.now)
    setBoundsKept(overlayWin, { ...b, y: Math.round(clampOverlayY(b.x, b.y, b.width, b.height)) })
  })
  ipcMain.on('overlay:released', (e) => {
    if (e.sender !== overlayWin?.webContents) return
    settleOverlayAnchor()
    saveOverlayBounds()
    overlayFront?.clicked()
  })
}

function wireEngine() {
  engine.on('state', (st) => {
    if (st.state === 'idle') member?.endSession()
    // 云识别断线时临时开起来的本地识别进程（常驻约 250 MB）：这一场结束就关掉，没选本地识别的人平时不占内存
    if (st.state === 'idle' && settings.get().engine !== 'local') stopLocalAsr()
    toUi('engine:state', { ...st, dir: sessionDir(st.sessionId ?? st.lastSessionId) })
    if (st.state === 'running') {
      heardAt = Date.now()
      classAnswered = false
      // 上一场按快捷键藏起来的字幕，新的一场重新显示（不然会以为坏了）
      overlayWanted = true
    }
    if (st.state === 'running' || st.state === 'idle') {
      refreshOverlay()
      // 记录时多一个截取画面的快捷键，面试时答题快捷键强制开：开始和结束时重新注册
      registerHotkeys()
    }
    toOverlay('overlay:config', overlayConfig())
    if (st.state === 'running') {
      toOverlay('overlay:segments', [])
      toAnswer('answer:clear')
      checkScreenPermission()
    }
    if (st.state === 'running' || (st.state === 'idle' && st.lastSessionId)) {
      emitSessions({ sessionId: st.sessionId ?? st.lastSessionId, projectId: st.projectId })
      emitProjects()
    }
  })
  engine.on('segment', (seg) => {
    if (seg.text) heardAt = Date.now()
    toUi('engine:segment', seg)
    toOverlay('overlay:segment', seg)
  })
  engine.on('level', (lv) => toUi('engine:level', lv))
  engine.on('pause', (p) => {
    if (!p.paused) heardAt = Date.now()
    member?.setRunning(!p.paused)
    toUi('engine:pause', p)
    toOverlay('overlay:config', overlayConfig())
    updateTrayMenu()
  })
  engine.on('member', (m) => memberLive.stop(m).catch((e) => console.error('[member]', e)))
  watchMemberIdle()
  engine.on('devices', (d) => toUi('engine:devices', d))
  engine.on('notice', (n) => toUi('engine:notice', n))
  engine.on('notes', (n) => toUi('notes:update', n))
  engine.on('slide', (x) => toUi('slides:added', { ...x, url: slideUrl(x.sessionId, x.file) }))
  screenRec.on('state', (st) => (toUi('screenrec:state', st), updateTrayMenu()))
  screenRec.on('progress', (p) => toUi('recording:progress', p))
  screenRec.on('notice', (n) => toUi('engine:notice', n))
  screenRec.on('changed', (x) => emitSessions({ sessionId: x.sessionId }))
  assistant.on('answer', (a) => {
    toAnswer('answer:update', a)
    toUi('assist:answer', a)
    // 主窗口点提问句答的，回答就在主窗口的小框里，不另外弹悬浮答题框
    if (liveMode() === 'class' && !classAnswered && a.reason !== 'click') {
      classAnswered = true
      refreshOverlay()
    }
  })
  summarizer.on('progress', (p) => toUi('summary:progress', p))
  classAsk.on('update', (a) => toUi('ask:update', a))
  summarizer.on('saved', ({ id, items }) => {
    let projectId = null
    try {
      projectId = store.projectOf(id)
    } catch {}
    emitSessions({ sessionId: id, projectId })
    if (items) {
      emitTodos({ sessionId: id })
      emitProjects()
    }
  })
  chatgptAuth.on('status', (st) => {
    toUi('chatgpt:status', st)
    emitOnboarding()
  })
  projects.on('change', ({ id }) => {
    if (engine.state !== 'idle' && engine.project?.id === id) engine.setProject(projects.get(id))
    emitProjects()
  })
  nativeTheme.on('updated', () => {
    for (const w of [controlWin, settingsWin, onboardingWin]) applyTheme(w, dark())
    toUi('theme:changed', themeInfo())
    updateTrayIcon()
  })
  settings.on('change', (next, prev) => {
    toUi('settings:changed', next)
    // 换了界面语言：主进程的提示换表，所有窗口重新加载（托盘菜单一起换）
    if (next.uiLang !== prev.uiLang) {
      const before = uiLang()
      if (setUiLang(next.uiLang, app.getPreferredSystemLanguages()[0] ?? app.getLocale()) !== before) {
        for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.reload()
        updateTrayMenu()
      }
    }
    if (next.plan === 'member' && prev.plan !== 'member') member.refresh()
    if (
      next.hotkeyToggle !== prev.hotkeyToggle ||
      next.hotkeyRecord !== prev.hotkeyRecord ||
      next.assist.hotkeyAsk !== prev.assist?.hotkeyAsk ||
      next.assist.enabled !== prev.assist?.enabled ||
      next.class?.hotkeySlide !== prev.class?.hotkeySlide
    )
      registerHotkeys()
    if (next.keys.settings !== prev.keys?.settings) buildAppMenu()
    if (next.engine === 'local' && prev.engine !== 'local') prewarmLocalAsr()
    // 换成云端识别：本地识别进程（常驻约 250 MB）关掉；正在用它开会时等下次启动再说
    if (prev.engine === 'local' && next.engine !== 'local' && engine.state === 'idle') stopLocalAsr()
    if (next.theme !== prev.theme) nativeTheme.themeSource = themeSource(next.theme)
    if (next.launchAtLogin !== prev.launchAtLogin) applyLaunchAtLogin(next.launchAtLogin)
    if (next.saveDir !== prev.saveDir) {
      // 换了根目录：重新扫描，那边根目录下的旧会议一样挪进「未归类」
      try {
        initLibrary()
        rootNotice()
      } catch (e) {
        toUi('engine:notice', { level: 'error', text: t(`新的保存位置不可用：{0}`, e.message), code: 'save-dir' })
      }
      emitProjects()
      emitSessions({})
      emitTodos({})
    }
    if (overlayWin && !overlayWin.isDestroyed()) applyOverlayAppearance()
    updateTrayMenu()
    emitOnboarding()
  })
}

// 自测结束直接退出。先标上 quitting：app.exit 会一个个关掉窗口，引导窗口关掉时如果主窗口已经没了会再开一个主窗口，
// 窗口永远关不完，进程就一直挂着（--selftest=ui 带 MEETCAPTION_UI_SHOTS 时就是这样）
function exitNow(code) {
  quitting = true
  app.exit(code)
}

/**
 * 截一个窗口的页面。Electron 45 起从没显示过的窗口（测试模式 E2E=1 窗口不上屏）capturePage 报 UnknownVizError（44 能截）：
 * 这时走 Chromium 自己的截图（CDP Page.captureScreenshot，Playwright 截隐藏窗口用的也是它）。
 */
async function capturePageOrCdp(wc) {
  try {
    const img = await wc.capturePage()
    if (!img.isEmpty()) return img
  } catch (e) {
    if (!/Viz/i.test(e.message)) throw e
  }
  wc.debugger.attach('1.3')
  try {
    // 隐藏的窗口不出新帧：先让页面当自己在前台、重画一帧，再截
    await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    wc.invalidate()
    await new Promise((r) => setTimeout(r, 300))
    const { data } = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true })
    return nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
  } finally {
    wc.debugger.detach()
  }
}

/** --selftest=ui 的窗口截图：每个窗口的页面一张 PNG，另写 windows.json（位置、大小、窗口外观、屏幕可用区域）。 */
async function saveUiShots(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const wins = { main: controlWin, settings: settingsWin, onboarding: onboardingWin, overlay: overlayWin, answer: answerWin }
  const out = {}
  for (const [name, w] of Object.entries(wins)) {
    if (!w || w.isDestroyed()) continue
    try {
      const img = await capturePageOrCdp(w.webContents)
      fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG())
      out[name] = { ...w.getBounds(), visible: w.isVisible(), size: img.getSize() }
    } catch (e) {
      out[name] = { error: e.message }
    }
  }
  const report = { platform: process.platform, chrome: chromeInfo(), workArea: screen.getPrimaryDisplay().workArea, scaleFactor: screen.getPrimaryDisplay().scaleFactor, windows: out }
  fs.writeFileSync(path.join(dir, 'windows.json'), JSON.stringify(report, null, 2))
}

// 再打开一次应用：把已经开着的这个拿到前面
app.on('second-instance', (_e, argv) => {
  const url = argv.find((a) => String(a).startsWith('meetcaption://'))
  if (url) takeMcUrl(url)
  else focusApp()
})

/** 收到的深链（测试模式下记着，自测报告里看） */
const mcLinks = []
async function handleMcUrl(url) {
  const r = parseMcUrl(url)
  console.log('[meetcaption://]', url)
  if (!r) return
  const rec = { url, kind: r.kind, at: Date.now() }
  mcLinks.push(rec)
  if (r.kind === 'start') {
    if (engine.state !== 'idle') {
      showControl()
      rec.result = { ok: false, busy: true }
      return
    }
    const id = r.project ? (projects.has(r.project) ? r.project : projects.list().find((p) => p.name === r.project)?.id) : undefined
    const mode = r.mode === 'online' ? 'class' : r.mode === 'video' ? undefined : r.mode
    const classSource = r.mode === 'online' ? 'system' : r.mode === 'class' ? (r.source ?? 'mic') : undefined
    canvas?.expectBack(r.back)
    showControl()
    rec.result = await startEngine({ projectId: id, mode, classSource })
    if (!rec.result.ok) canvas?.expectBack(null)
    e2eDeepLinkRun(rec)
  } else if (r.kind === 'open') {
    showControl()
    const wc = controlWin?.webContents
    if (wc?.isLoading()) await new Promise((res) => wc.once('did-finish-load', res))
    toUi('canvas:open', { sessionId: r.session, t: r.t })
    rec.result = { ok: true }
  }
}

// 测试模式：MEETCAPTION_E2E_DEEPLINK_RUN=<秒>：深链开始的这一场记这么久就停，等写进库，把收到的深链和写库结果写进 MEETCAPTION_SELFTEST_OUT
function e2eDeepLinkRun(rec) {
  const secs = Number(process.env.MEETCAPTION_E2E_DEEPLINK_RUN)
  if (!E2E || !secs) return
  setTimeout(async () => {
    if (!rec.result?.ok) {
      if (process.env.MEETCAPTION_SELFTEST_OUT) fs.writeFileSync(process.env.MEETCAPTION_SELFTEST_OUT, JSON.stringify({ links: mcLinks, failed: rec.result }, null, 1))
      quitting = true
      return app.quit()
    }
    const id = engine.session?.id
    await engine.stop()
    const written = await canvas.finished(id)
    await canvas.flushPush(60_000)
    // 等第二条深链（open）交进来、主窗口翻到那一场
    for (let i = 0; i < 100 && !mcLinks.some((x) => x.kind === 'open'); i++) await new Promise((res) => setTimeout(res, 100))
    await new Promise((res) => setTimeout(res, 800))
    const route = await controlWin?.webContents.executeJavaScript('window.mcLastOpen ?? null').catch(() => null)
    const out = { links: mcLinks, sessionId: id, session: store.load(id), written, route, screen: globalThis.mcScreen ?? [] }
    if (process.env.MEETCAPTION_SELFTEST_OUT) fs.writeFileSync(process.env.MEETCAPTION_SELFTEST_OUT, JSON.stringify(out, null, 1))
    quitting = true
    app.quit()
  }, secs * 1000)
}

/**
 * 新装第一次打开：语言跟系统。翻译成系统的语言（简体、繁体、德语…，不在清单里就不动）；对方说的默认英语，系统本来就是英语时默认中文。
 * 老用户（已经有设置文件）不动。
 */
function systemLanguageDefaults() {
  const locale = app.getPreferredSystemLanguages()[0] ?? app.getLocale()
  const sys = systemUiLang(locale)
  const base = String(locale).toLowerCase().split(/[-_]/)[0]
  const target = sys.startsWith('zh') ? sys : TARGET_CODES.includes(base) ? base : null
  const patch = { language: base === 'en' ? 'zh' : 'en' }
  if (target) patch.translateTarget = target
  settings.update(patch)
}

app.whenReady().then(async () => {
  settings = new SettingsStore()
  if (settings.isNew) systemLanguageDefaults()
  setUiLang(settings.get().uiLang, app.getPreferredSystemLanguages()[0] ?? app.getLocale())
  ipcMain.on('i18n:get', (e) => (e.returnValue = uiDict()))
  nativeTheme.themeSource = themeSource(settings.get().theme)
  projects = new ProjectStore({ root: rootDir, trash })
  store = new SessionStore({ projects, trash })
  const library = initLibrary()
  // 视频处理到一半就退出了应用：留下的半成品清掉
  store.sweepVideos()
  // 升级（initLibrary 里的 upgradePatch）可能定了界面语言（0.6 以前的老用户保持中文）：窗口还没开，按升级后的再定一次
  setUiLang(settings.get().uiLang, app.getPreferredSystemLanguages()[0] ?? app.getLocale())
  capture = new RendererCapture({ preload: path.join(root, 'preload/capture.cjs'), page: path.join(root, 'renderer/capture/index.html') })
  chatgptAuth = new ChatGPTAuth({ file: path.join(app.getPath('userData'), 'chatgpt-auth.json'), safeStorage })
  // 两段出：小模型先写要点和第一两句，答题模型接着补全（assist/assistant.js）
  assistant = new Assistant({ complete: llm, captureScreen, screenReady: () => screenPermission() === 'granted', quick: true })
  vpStore = new VoiceprintStore(path.join(app.getPath('userData'), 'voiceprint.json'))
  // 测试模式可以把心跳调快（MEETCAPTION_HEARTBEAT_MS），端到端测试不用等 30 秒
  member = new Member({ file: path.join(app.getPath('userData'), 'member.json'), heartbeatMs: (E2E && Number(process.env.MEETCAPTION_HEARTBEAT_MS)) || 30_000 })
  member.on('update', (snap) => {
    toUi('member:update', snap)
    emitOnboarding()
    memberLive?.remind() // 心跳后：最后一场、只剩 10 分钟各提醒一次
  })
  member.on('paid', async (info) => {
    // 记录中付完款：这一场马上接回云识别和 AI（接回要用掉一场）；不把主窗口叫到前面（上课时别挡住屏幕），没在记录才叫出来。
    // 「付款成功」的余额等接回以后再报，和会员卡、接回的提示是同一个数
    if (engine.state === 'running') {
      await memberLive.topUp().catch((e) => console.error('[member]', e))
      toUi('member:paid', { ...info, balance: member.info?.balance ?? info.balance })
    } else {
      toUi('member:paid', info)
      showControl()
    }
  })
  member.on('session', (e) => {
    if (e.type === 'rolled') engine.notice('info', t(`这一场已满 2 小时，自动开始第 {0} 场`, e.charged), 'member-rolled')
    // 本地识别 + 会员 AI 时没有识别连接可断，靠心跳知道用完了
    if (e.type === 'exhausted' && engine.state === 'running' && !engine.paused) memberLive.stop({ type: 'exhausted' }).catch(() => {})
  })
  if (settings.get().plan === 'member') member.refresh()
  engine = new MeetingEngine({
    // 引擎看到的是实际用的设置（会员模式换了识别和 AI 通道）；改设置的事件也换成实际的
    settings: { get: () => effective(), on: (ev, fn) => settings.on(ev, (next, prev) => fn(effective(next), prev)) },
    store,
    rendererCapture: capture,
    llm,
    llmStatus: () => aiStatus(),
    assistant,
    voiceprint: { profile: vpProfile, loadModel: () => loadVoiceprintScorer() },
  })
  memberLive = new MemberLive({ member, engine, isMember: () => settings.get().plan === 'member' })
  summarizer = new Summarizer({ store, projects, llm, aiStatus: (at) => aiStatus(effective(settings.get(), at), at), modelName: (m) => resolveModel(effective(), m), loadImage: slideDataUrl, renderPdf })

  classAsk = new ClassAsk({
    store,
    llm,
    search,
    searchable: canSearch,
    aiStatus: (at) => aiStatus(effective(settings.get(), at), at),
    // 这一场正在记录：用引擎手里的字幕和笔记
    source: (id) => (engine.state !== 'idle' && engine.session?.id === id ? { session: engine.session, segments: engine.snapshot().segments } : null),
    projectOf: (s) => projects.get(s.projectId),
    loadImage: slideDataUrl,
    onSaved: refreshNotesHtmlSoon,
  })

  videoService = new VideoService({
    store,
    projects,
    settings: () => settings.get(),
    member,
    llm,
    summarizer,
    voiceprint: () => loadVoiceprintScorer(),
    aiStatus: () => aiStatus(),
    makeWorkers: () => ({ audio: new VideoWorker(), frames: new VideoWorker() }),
    emit: (channel, payload) => (toUi(channel, payload), channel === 'video:done' && (emitSessions({ sessionId: payload.sessionId }), emitProjects(), emitTodos({ sessionId: payload.sessionId }))),
    notify: videoNotify,
    busy: () => engine.state !== 'idle',
  })

  screenRec = new ScreenRecording({
    engine,
    store,
    makeRecorder: () => new ScreenRecorder(),
    makeWorker: () => new VideoWorker(),
    protect: () => holdContentProtection('rec'),
    frontWindow: () => frontWindowBounds(),
    permission: () => screenPermission(),
  })

  if (useFakes) engine.useFakeSources(fakeFiles)

  // 画布笔记联动：录音（连了库才录）、写库（canvas/）
  audioRec = new AudioRecording({ engine, store, enabled: () => settings.get().recordAudio !== false && Boolean(canvas?.writable()), makeEncoder: () => new OpusEncoder() })
  canvas = new CanvasLink({
    engine,
    store,
    projects,
    settings,
    userData: app.getPath('userData'),
    appData: E2E ? path.join(app.getPath('userData'), 'appData') : app.getPath('appData'),
    audioRec,
    notesFlush: () => engine.notesFlush,
    // 换录音存法时原来那份挪进废纸篓；测试模式挪进设置目录里的 trash，不碰真的废纸篓
    trash: async (p) => {
      if (!fs.existsSync(p)) return
      if (!E2E) return shell.trashItem(p)
      const dir = path.join(app.getPath('userData'), 'trash', String(Date.now()))
      fs.mkdirSync(dir, { recursive: true })
      fs.renameSync(p, path.join(dir, path.basename(p)))
    },
  })
  audioRec.on('error', (x) => console.error('[录音]', x.message))
  canvas.on('error', (x) => console.error('[canvas]', x.message))
  summarizer.on('saved', ({ id }) => {
    try {
      canvas.refresh(id)
    } catch (e) {
      console.error('[canvas] refresh', e.message)
    }
  })
  try {
    if (canvas.adoptOldLink()) console.error('[canvas] 0.6.16 以前连过的库：家族联动 mc-write 拨开了')
  } catch (e) {
    console.error('[canvas] adopt', e.message) // 库读写不了：下次启动再试，不挡启动
  }
  if (canvas.vault()) await canvas.connect().catch((e) => console.error('[canvas] connect', e.message))
  // 问 AI 借画布笔记的 agent（2026-11-25 方案 B）：打包好的 src/agent/dist/agent.mjs 在才有（公开仓库没有画布笔记的代码，照旧用 classAsk）
  // MEETCAPTION_NO_AGENT=1：测以前那一套（scripts/e2e/ask-chat.mjs，公开仓库就是那样）
  const agentMod = process.env.MEETCAPTION_NO_AGENT === '1' ? null : await loadAgentModule().catch((e) => (console.error('[ask] 画布笔记的 agent 加载不了，问 AI 用以前那一套', e), null))
  if (agentMod)
    askAgent = new AskAgent({
      mod: agentMod,
      store,
      settings,
      llm,
      search,
      canSearch,
      aiStatus: (at) => aiStatus(effective(settings.get(), at), at),
      source: (id) => (engine.state !== 'idle' && engine.session?.id === id ? { session: engine.session, segments: engine.snapshot().segments } : null),
      projectOf: (s) => projects.get(s.projectId),
      canvas,
      // 对话放进画布笔记的设置目录（画布笔记打开那篇上课记录时看得到）：测试模式只认 MEETCAPTION_NOTES_DATA，不碰真的
      notesDir: E2E ? process.env.MEETCAPTION_NOTES_DATA || null : isMac && fs.existsSync(path.join(app.getPath('appData'), 'canvas-notes')) ? path.join(app.getPath('appData'), 'canvas-notes') : null,
      ownDir: app.getPath('userData'),
      emit: (e) => toUi('ask:event', e),
      loadImage: slideDataUrl,
      onSaved: refreshNotesHtmlSoon,
      onTodos: (id) => emitTodos({ sessionId: id }),
    })
  if (app.isPackaged && !E2E && !selfTest) app.setAsDefaultProtocolClient('meetcaption')

  if (selfTest && !uiSelfTest) {
    const code = await runSelfTest(selfTest, { engine, settings, store, projects, summarizer, library, capture, assistant, vpStore, root, captureSlide, canvas })
    exitNow(code)
    return
  }

  if (isMac && !E2E) app.dock?.setIcon(path.join(root, 'assets/icon.png'))
  dragHelper = new DragHelper({
    root,
    appName: systemListName(),
    names: () => systemSettingsNames(),
    near: () => (onboardingWin && !onboardingWin.isDestroyed() ? onboardingWin.getBounds() : screen.getPrimaryDisplay().workArea),
    onChange: (e) => send(onboardingWin, 'onboarding:helper', e),
  })
  buildAppMenu()
  wireIpc()
  wireEngine()
  createOverlay()
  createAnswer()
  // 正式版打包后才自动更新；开发版、源码运行、自测不更新。MEETCAPTION_UPDATE_URL：测试时指向本机的更新服务器
  updater = new Updater({
    supported: app.isPackaged && !selfTest && !isDevBuild(),
    enabled: () => settings.get().autoUpdate !== false,
    feedUrl: process.env.MEETCAPTION_UPDATE_URL || '',
    native: isMac ? nativeUpdater : null,
    inApps: !isMac || !app.isPackaged || app.isInApplicationsFolder(),
  })
  let updatePhase = ''
  updater.on('state', (st) => {
    toUi('update:state', st)
    if (st.phase === updatePhase) return // 下载进度每秒一次，托盘菜单只在阶段变了时重建
    updatePhase = st.phase
    if (st.phase === 'ready') toUi('engine:notice', { level: 'info', text: t('新版本 {0} 已下载，重启后即可使用。', st.version), code: 'update-ready' })
    updateTrayMenu()
  })
  // 装新版时先关窗口再退出（Mac 上连 before-quit 都在窗口关完以后才发）：主窗口点关闭只是藏起来，这时要真关
  updater.on('quitting', () => (quitting = true))
  nativeUpdater.on('before-quit-for-update', () => (quitting = true))
  updater.start()
  // 0.6.6 到 0.6.7 有过每天一次的匿名使用统计，现在不再发了：把当时存在本机的随机编号文件也删掉
  fs.rmSync(path.join(app.getPath('userData'), 'usage-ping.json'), { force: true })
  if (!E2E) createTray() // 测试模式不在菜单栏放图标
  registerHotkeys()
  // 第一次启动：先出引导，完成后再开主窗口。没走完就被系统授权重启打断的，接着出（从同一步）；自己关掉的以后从设置里再打开
  const ob = settings.get().onboarding
  if (!ob.done && (!ob.shownAt || ob.resume) && !uiSelfTest) {
    onboardingResumed = Boolean(ob.shownAt && ob.resume)
    if (!ob.shownAt) settings.update({ onboarding: { shownAt: Date.now() } })
    openOnboarding()
  } else createControl()
  lastOnboarding = JSON.stringify(onboardingStatus())
  setInterval(pollPointer, 50)
  mcReady = true
  for (const u of mcUrls.splice(0)) takeMcUrl(u)
  // 启动后在后台进程里先把模型加载好，开会时不用再等：本地识别的模型（用本地识别时），声纹模型（录过声纹时）。
  // 两个都是一两秒到几秒的 CPU 活，各在自己的进程里，不占主进程
  if (settings.get().engine === 'local') setTimeout(() => prewarmLocalAsr(), 1000)
  if (vpProfile()) setTimeout(() => prewarmVoiceprint(), 5000)
  if (uiSelfTest) {
    // 否则截图里看不到字幕窗和答题框
    overlayWin.setContentProtection(false)
    answerWin.setContentProtection(false)
    overlayWin.webContents.once('did-finish-load', () => setEditMode(true))
    // MEETCAPTION_UI_SHOTS=<文件夹>：另外打开设置和引导窗口，退出前把每个窗口的页面各存一张 PNG（CI 的虚拟屏幕太小，整屏截图看不全）
    const shots = process.env.MEETCAPTION_UI_SHOTS
    if (shots) {
      setTimeout(() => (openSettings('overlay'), openOnboarding(), controlWin?.focus()), 1500)
      setTimeout(() => saveUiShots(shots).finally(() => exitNow(0)), Math.max(4000, uiSelfTest * 1000 - 1500))
    } else setTimeout(() => exitNow(0), uiSelfTest * 1000)
  }
  screen.on('display-removed', () => {
    const b = getBoundsKept(overlayWin)
    if (!visibleOnSomeDisplay(b)) resetOverlayBounds()
    if (answerWin && !answerWin.isDestroyed() && !visibleOnSomeDisplay(answerWin.getBounds())) {
      const nb = resetAnswerBounds(answerWin)
      if (nb) settings.update({ overlay: { answerBounds: nb } })
    }
  })
})

app.on('activate', () => focusApp())

app.on('before-quit', async (e) => {
  if (quitting) return
  chatgptAuth?.cancelLogin()
  // 视频还在处理：取消它（没做完的会议删掉，会员这一场结束），最多等 5 秒
  if (videoService?.running) {
    e.preventDefault()
    quitting = true
    videoService.cancel()
    for (let i = 0; i < 50 && videoService.running; i++) await new Promise((r) => setTimeout(r, 100))
    app.quit()
    return
  }
  const busy = engine && engine.state !== 'idle'
  if (busy || engine?.notesFlush) {
    e.preventDefault()
    quitting = true
    if (busy) await engine.stop().catch(() => {})
    // 录屏的最后一段写完、存好再退
    await screenRec?.settled()
    // 下课写进画布笔记的库、录音推到 GitHub：等它做完（最多 60 秒）
    if (engine.session?.id) await Promise.race([canvas?.finished(engine.session.id), new Promise((r) => setTimeout(r, 60_000))])
    await canvas?.flushPush(60_000)
    // 课堂：下课后最后一段实时笔记还在整理（20 到 40 秒），最多等 45 秒再退，不然这段笔记就丢了
    if (engine.notesFlush) {
      tray?.setToolTip('会议字幕：正在整理最后一段笔记，整理完就退出')
      toUi('engine:notice', { level: 'info', text: t('正在整理最后一段实时笔记，整理完就退出（最多 45 秒）。'), code: 'quit-notes' })
      await Promise.race([engine.notesFlush, new Promise((r) => setTimeout(r, 45_000))])
    }
    app.quit()
    return
  }
  // 录音还在推到 GitHub：等它推完再退（最多 60 秒），不然这一场要等下次打开才补推
  if (canvas?.isPushing()) {
    e.preventDefault()
    quitting = true
    await canvas.flushPush(60_000)
    app.quit()
    return
  }
  quitting = true
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  stopLocalAsr()
  stopVoiceprintWorker()
})

app.on('window-all-closed', () => {})
