/**
 * 软件自己带的那份家族名单（总站 apps.us-cloud.uk/family.json 放同样一份：包里的 family.json 由这里生成，
 * `pnpm --filter @cn/family gen` 重写，测试比对两边一样）。没网、总站还没有名单时就用这份。
 * 文字 zh 必有、en 可缺（缺了用 zh）；{vault} 换成库的名字。
 */
import type { FamilyList } from './index'

const GH = 'https://github.com/SchaeferAnjon'

export const BUILTIN: FamilyList = {
  version: 1,
  updated: '2026-11-25',
  apps: [
    {
      id: 'canvas-notes',
      name: { zh: '画布笔记', en: 'Canvas Notes' },
      one: { zh: '基于本地 Markdown 和 Git 的白板笔记：白板和文档是同一个文件，可在旁边打开网页剪藏。', en: 'Whiteboard notes on local Markdown and Git: a board and a document are one file, with the web beside it for clipping.' },
      icon: 'canvas-notes.png',
      download: 'https://canvas-note.us-cloud.uk',
      mac: { bundleIds: ['com.jiazonghan.canvasnotes'], scheme: 'canvas-notes' },
    },
    {
      id: 'canvas-today',
      name: { zh: '画布今日', en: 'Canvas Today' },
      one: { zh: '笔记中的「- [ ]」即待办：今天、日历、四象限视图，按时在 Mac 上提醒。', en: 'A task is a “- [ ]” line in your notes: today, calendar, four quadrants, and reminders on your Mac.' },
      icon: 'canvas-today.png',
      download: 'https://canvas-note.us-cloud.uk/#today',
      mac: { bundleIds: ['com.jiazonghan.canvastoday'], scheme: 'canvas-today' },
    },
    {
      id: 'canvas-feeds',
      name: { zh: '画布订阅', en: 'Canvas Feeds' },
      one: { zh: '在 Mac 上抓取的 RSS 阅读器：三栏阅读、AI 摘要，一键保存到画布笔记。', en: 'An RSS reader that fetches on your Mac: three-column reading, AI summaries, and one click to save what matters into Canvas Notes.' },
      icon: 'canvas-feeds.png',
      download: 'https://canvas-note.us-cloud.uk/#feeds',
      mac: { bundleIds: ['com.jiazonghan.canvasfeeds'], scheme: 'canvas-feeds' },
    },
    {
      id: 'pararead',
      name: { zh: 'ParaRead' },
      one: { zh: '英文论文双语阅读：每段原文下方显示译文，AI 的回答附带出处。', en: 'Read English papers with a translation under every paragraph; answers from AI cite where they come from.' },
      icon: 'pararead.png',
      download: 'https://pararead.us-cloud.uk',
      mac: { bundleIds: ['com.jiazonghan.pararead'], scheme: 'pararead' },
    },
    {
      id: 'meetcaption',
      name: { zh: 'MeetCaption' },
      one: { zh: '会议和网课的实时双语字幕，可生成会议纪要和课堂笔记。', en: 'Live bilingual captions for meetings and online classes, plus minutes and class notes.' },
      icon: 'meetcaption.png',
      download: 'https://meetcaption.us-cloud.uk',
      mac: { bundleIds: ['com.jiazonghan.meetcaption'], scheme: 'meetcaption' },
    },
    {
      id: 'bookmarkkeeper',
      name: { zh: 'BookmarkKeeper' },
      one: { zh: '替换浏览器的新标签页：已打开的标签页按网站分组，快捷书签通过 iCloud 同步。', en: 'Takes over the browser’s new tab: open tabs sorted by site, quick bookmarks synced through iCloud.' },
      icon: 'bookmarkkeeper.png',
      download: `${GH}/bookmark/releases/latest`,
      mac: { bundleIds: ['io.github.schaeferanjon.BookmarkKeeper'] },
    },
    {
      id: 'chatcards',
      name: { zh: 'ChatCards' },
      one: { zh: '将 AI 对话、PDF 和网页中的要点制成问答卡，一键发送到 Anki。', en: 'Turns what you worked out with AI, and what is worth keeping from PDFs and web pages, into Q&A cards sent to Anki in one click.' },
      icon: 'chatcards.png',
      download: `${GH}/chatcards`,
      // 以前叫 Anki Learn：改名前后两个身份号都认
      mac: { bundleIds: ['io.github.schaeferanjon.chatcards', 'com.ankilearn.app'], scheme: 'chatcards' },
    },
    {
      id: 'askfree',
      name: { zh: 'Ask Free' },
      one: { zh: '按快捷键语音提问，AI 根据屏幕内容回答。', en: 'Press a key and ask out loud; AI answers looking at your screen.' },
      icon: 'askfree.png',
      download: 'https://askfree.us-cloud.uk',
      mac: { bundleIds: ['io.github.schaeferanjon.askfree'] },
    },
    {
      id: 'getnewword',
      name: { zh: 'GetNewWord' },
      one: { zh: '框选外语单词，即时显示在句中的释义，一键添加到 Anki。', en: 'Box a foreign word to see what it means in this sentence, and save it to Anki in one click.' },
      icon: 'getnewword.png',
      download: 'https://getnewword.us-cloud.uk',
      mac: { bundleIds: ['com.getnewword.app', 'com.getnewword.app.dev'] },
    },
    {
      id: 'typeright',
      name: { zh: 'TypeRight' },
      one: { zh: 'Mac 上的英文输入助手：拼写或表达有误时，按 Tab 修正。', en: 'An English typing helper for the Mac: misspelled or stuck, press Tab to fix it.' },
      icon: 'typeright.png',
      download: 'https://typeright.us-cloud.uk',
      mac: { bundleIds: ['com.typeright.app'] },
    },
    {
      id: 'dispatch',
      name: { zh: 'Dispatch' },
      one: { zh: 'Claude Code 和 Codex 的 Mac 客户端：每一步操作清晰可见。', en: 'A Mac window around Claude Code and Codex: you can follow every step.' },
      icon: 'dispatch.png',
      download: 'https://dispatch.us-cloud.uk',
      mac: { bundleIds: ['dev.schaefer.dispatch.ide'], scheme: 'dispatch-ide' },
    },
  ],
  links: [
    {
      id: 'ct-open',
      apps: ['canvas-notes', 'canvas-today'],
      kind: 'toggle',
      default: true,
      pic: 'today',
      in: {
        'canvas-notes': {
          label: { zh: '在待办中显示「在画布今日中打开」', en: 'Put “Open in Canvas Today” on to-dos' },
          desc: { zh: '待办详情底部显示按钮，跳转到画布今日中的同一条待办', en: 'Open a to-do and a button at the bottom jumps to the same one in Canvas Today' },
          off: { zh: '安装后可从待办直接跳转', en: 'Once installed: jump straight there from a to-do' },
          on: { zh: '待办中将显示「在画布今日中打开」', en: 'To-dos now end with “Open in Canvas Today”' },
          offDone: { zh: '待办中不再显示「在画布今日中打开」', en: 'To-dos no longer show “Open in Canvas Today”' },
        },
      },
    },
    {
      id: 'same-vault',
      apps: ['canvas-notes', 'canvas-today'],
      kind: 'status',
      pic: 'vault',
      in: {
        'canvas-notes': {
          label: { zh: '共用同一个库', en: 'One shared vault' },
          desc: { zh: '画布今日也在使用「{vault}」：每条任务对应笔记中的一行', en: 'Canvas Today uses “{vault}” too: each item in its lists is a line in these notes' },
          off: { zh: '安装后自动使用此库，无需另选', en: 'Once installed: it opens this vault, nothing to choose' },
        },
        'canvas-today': {
          label: { zh: '共用同一个库', en: 'One shared vault' },
          desc: { zh: '画布笔记也在使用「{vault}」：每条任务对应其笔记中的一行', en: 'Canvas Notes uses “{vault}” too: each item in these lists is a line in its notes' },
          off: { zh: '画布今日可单独使用此库；安装画布笔记后可在同一个库中写笔记', en: 'Canvas Today works with this vault on its own; with Canvas Notes you write notes in the same vault' },
          go: 'vault',
          goText: { zh: '库设置', en: 'Go to Vault' },
        },
      },
    },
    {
      id: 'cn-open',
      apps: ['canvas-today', 'canvas-notes'],
      kind: 'toggle',
      default: true,
      pic: 'open',
      in: {
        'canvas-today': {
          label: { zh: '用画布笔记打开「打开笔记，到这一行」', en: 'Open “Open note at this line” in Canvas Notes' },
          desc: { zh: '关闭后使用系统默认打开.md 文件的应用', en: 'When off, the app your Mac uses for .md files opens it' },
          off: { zh: '安装后可从任务详情跳转到笔记中的对应行', en: 'Once installed: one click in a task jumps to that line of the note' },
          on: { zh: '「打开笔记，到这一行」将使用画布笔记', en: '“Open note at this line” now jumps into Canvas Notes' },
          offDone: { zh: '「打开笔记，到这一行」将使用系统默认应用', en: '“Open note at this line” now uses your Mac’s default app' },
        },
      },
    },
    {
      id: 'cn-look',
      apps: ['canvas-today', 'canvas-notes'],
      kind: 'goto',
      pic: 'look',
      in: {
        'canvas-today': {
          label: { zh: '外观与画布笔记同步', en: 'Look follows Canvas Notes' },
          desc: { zh: '主题、界面风格和窗口背景与画布笔记保持一致', en: 'Theme, layout style and window background match Canvas Notes and change when it does' },
          off: { zh: '安装后主题和窗口背景与其同步', en: 'Once installed: theme and window background follow it' },
          go: 'followNotes',
          goText: { zh: '外观设置', en: 'Go to Appearance' },
        },
      },
    },
    // 画布订阅（2026-11-25 第一次发版）：只写软件里已经有的（存进画布笔记的库、文件夹首页组件、稍后读进画布今日、外观跟着画布笔记），没有开关
    {
      id: 'cf-save',
      apps: ['canvas-feeds', 'canvas-notes'],
      kind: 'status',
      pic: 'vault',
      in: {
        'canvas-feeds': {
          label: { zh: '保存到画布笔记的库', en: 'Saves into the Canvas Notes vault' },
          desc: { zh: '按 ⌘S 将此篇保存到「{vault}」：写法与画布笔记剪藏网页相同，附带 AI 摘要和划线，一次提交，可撤销', en: '⌘S saves the article into “{vault}”, written the way Canvas Notes clips a web page, with the AI summary and highlights, in one commit you can undo' },
          off: { zh: '安装后自动使用画布笔记上次打开的库，无需另选', en: 'Once installed: it opens the vault Canvas Notes used last, nothing to choose' },
          go: 'vault',
          goText: { zh: '去库', en: 'Go to Vault' },
        },
        'canvas-notes': {
          kind: 'info',
          label: { zh: '画布订阅的文章保存到此库', en: 'Canvas Feeds saves articles into this vault' },
          desc: { zh: '在画布订阅中按 ⌘S，文章以剪藏的形式保存到「{vault}」，AI 摘要和划线一并写入', en: 'Press ⌘S in Canvas Feeds and the article lands in “{vault}” as a clip, with its AI summary and highlights' },
        },
      },
    },
    {
      id: 'cf-widget',
      apps: ['canvas-notes', 'canvas-feeds'],
      kind: 'info',
      pic: 'open',
      in: {
        'canvas-notes': {
          label: { zh: '文件夹首页的「画布订阅」组件', en: 'The “Canvas Feeds” widget on folder homes' },
          desc: { zh: '可添加到文件夹首页，列出一个订阅文件夹中最新的几篇，点击在画布订阅中打开', en: 'A folder home can show the latest articles from one feed folder; click one to open it in Canvas Feeds' },
        },
      },
    },
    {
      id: 'cf-later',
      apps: ['canvas-feeds', 'canvas-today'],
      kind: 'info',
      pic: 'mctodo',
      in: {
        'canvas-feeds': {
          label: { zh: '稍后读进画布今日', en: 'Read later goes into Canvas Today' },
          desc: { zh: '添加稍后读时，在库中「收件箱/稍后读.md」写入一行「- [ ]」；在画布今日中勾选完成，此处也随之移除', en: 'Read later writes a “- [ ]” line into “收件箱/稍后读.md” in the vault; tick it in Canvas Today and it leaves Read later here too' },
        },
        'canvas-today': {
          label: { zh: '画布订阅的稍后读进收件箱', en: 'Read later from Canvas Feeds lands in your Inbox' },
          desc: { zh: '在画布订阅中添加稍后读，「收件箱/稍后读.md」新增一行；在此勾选完成，那边也随之移除，点击链接回到该篇', en: 'Read later in Canvas Feeds adds a line to “收件箱/稍后读.md”; tick it here and it leaves there too, and the link opens the article' },
        },
      },
    },
    {
      id: 'cf-look',
      apps: ['canvas-feeds', 'canvas-notes'],
      kind: 'goto',
      pic: 'look',
      in: {
        'canvas-feeds': {
          label: { zh: '外观跟着画布笔记', en: 'Look follows Canvas Notes' },
          desc: { zh: '主题、界面风格、窗口背景和画布笔记一样，那边换了这边跟着换', en: 'Theme, layout style and window background match Canvas Notes and change when it does' },
          off: { zh: '安装后主题和窗口背景跟随画布笔记', en: 'Once installed: theme and window background follow it' },
          go: 'followNotes',
          goText: { zh: '去外观', en: 'Go to Appearance' },
        },
      },
    },
    {
      id: 'pr-menu',
      apps: ['canvas-notes', 'pararead'],
      kind: 'toggle',
      default: true,
      pic: 'prmenu',
      in: {
        'canvas-notes': {
          label: { zh: '在 PDF 的「⋯」菜单中显示「在 ParaRead 中阅读（双语）」', en: 'Put “Read in ParaRead (bilingual)” in the PDF “⋯” menu' },
          desc: { zh: '在 ParaRead 中打开同一份 PDF，原文下方显示译文', en: 'Opens the same PDF in ParaRead, with a translation under each paragraph' },
          off: { zh: '安装后可一键在 ParaRead 中双语阅读 PDF', en: 'Once installed: switch a PDF to ParaRead for bilingual reading in one click' },
          on: { zh: 'PDF 的「⋯」菜单中将显示「在 ParaRead 中阅读（双语）」', en: 'The PDF “⋯” menu now has “Read in ParaRead (bilingual)”' },
          offDone: { zh: 'PDF 的「⋯」菜单中不再显示 ParaRead', en: 'The PDF “⋯” menu no longer offers ParaRead' },
        },
        pararead: {
          label: { zh: '从画布笔记一键打开 PDF', en: 'Canvas Notes PDFs open here in one click' },
          desc: { zh: '在画布笔记 PDF 的「⋯」菜单中显示「在 ParaRead 中阅读（双语）」', en: 'The PDF “⋯” menu in Canvas Notes gets “Read in ParaRead (bilingual)”' },
          off: { zh: '安装画布笔记后，可一键在此双语阅读其中的 PDF', en: 'With Canvas Notes installed: its PDFs switch here for bilingual reading in one click' },
          on: { zh: '画布笔记 PDF 的「⋯」菜单中将显示「在 ParaRead 中阅读（双语）」', en: 'The PDF “⋯” menu in Canvas Notes now has “Read in ParaRead (bilingual)”' },
          offDone: { zh: '画布笔记 PDF 的「⋯」菜单中不再显示 ParaRead', en: 'The PDF “⋯” menu in Canvas Notes no longer offers ParaRead' },
        },
      },
    },
    {
      id: 'pr-write',
      apps: ['canvas-notes', 'pararead'],
      kind: 'toggle',
      default: false,
      pic: 'prnote',
      // 写进配对笔记是 ParaRead 那边的活，它 0.2.0 起才会
      since: { pararead: '0.2.0' },
      in: {
        'canvas-notes': {
          label: { zh: '允许 ParaRead 写入配对笔记', en: 'ParaRead can write into paired notes' },
          desc: { zh: 'ParaRead 中的提问和划线写入同一篇「<名称> 笔记.md」，可撤销', en: 'Questions and highlights from ParaRead go into “<name> notes.md”, undoable' },
          off: { zh: '安装后，ParaRead 中的提问和划线写入配对笔记', en: 'Once installed: what you ask in ParaRead lands in these notes too' },
          on: { zh: 'ParaRead 的提问和划线将写入配对笔记；ParaRead 中同步开启', en: 'ParaRead questions and highlights now go into paired notes; ParaRead shows it on too' },
          offDone: { zh: 'ParaRead 不再写入库', en: 'ParaRead no longer writes into the vault' },
        },
        pararead: {
          label: { zh: '将提问和划线写入画布笔记的配对笔记', en: 'Write questions and highlights into Canvas Notes' },
          desc: { zh: '此处的提问和划线写入画布笔记库中的「<名称> 笔记.md」，可撤销', en: 'Questions and highlights from here go into “<name> notes.md” in the Canvas Notes vault, undoable' },
          off: { zh: '安装画布笔记后，此处的提问和划线写入其配对笔记', en: 'With Canvas Notes installed: what you ask here lands in its notes too' },
          on: { zh: '提问和划线将写入配对笔记；画布笔记中同步开启', en: 'Questions and highlights now go into paired notes; Canvas Notes shows it on too' },
          offDone: { zh: '不再写入画布笔记的库', en: 'No longer writes into the Canvas Notes vault' },
        },
      },
    },
    {
      id: 'mc-write',
      apps: ['canvas-notes', 'meetcaption'],
      kind: 'toggle',
      default: false,
      pic: 'mc',
      // MeetCaption 那边的联动还在做（另一位 designer），出了那一版再改这里的版本号和说法
      since: { meetcaption: '0.7.0' },
      in: {
        'canvas-notes': {
          label: { zh: '允许 MeetCaption 写入此库', en: 'MeetCaption can write into this vault' },
          desc: { zh: '课堂和会议的双语字幕与纪要写入一篇笔记，放在「课程/<课程名>/」，可继续询问 AI、出卡', en: 'Bilingual captions and minutes from classes and meetings become a note in “Courses/<course>/”, ready for AI and cards' },
          off: { zh: '安装后课堂笔记和会议纪要直接写入库', en: 'Once installed: class notes and meeting minutes go straight into the vault' },
          on: { zh: 'MeetCaption 的纪要和课堂笔记将写入「课程」', en: 'MeetCaption minutes and class notes now go into “Courses”' },
          offDone: { zh: 'MeetCaption 不再写入库', en: 'MeetCaption no longer writes into the vault' },
        },
      },
    },
    {
      id: 'mc-todo',
      apps: ['canvas-today', 'meetcaption'],
      kind: 'toggle',
      default: false,
      pic: 'mctodo',
      since: { meetcaption: '0.7.0' },
      in: {
        'canvas-today': {
          label: { zh: 'MeetCaption 识别的待办添加到待办列表', en: 'To-dos from MeetCaption go into your lists' },
          desc: { zh: '会议中提到的「周三前交」等事项，在纪要中记为一行「- [ ]」；画布今日照常安排日期并提醒', en: 'Things like “due Wednesday” said in a meeting become a “- [ ]” line in the minutes; Canvas Today schedules and reminds as usual' },
          off: { zh: '安装后会议中的待办自动加入任务列表', en: 'Once installed: what you promise in a meeting lands in your lists' },
          on: { zh: '会议中的待办将加入任务列表', en: 'To-dos said in meetings now go into your lists' },
          offDone: { zh: 'MeetCaption 不再在纪要中记录待办', en: 'MeetCaption no longer writes to-dos into minutes' },
        },
      },
    },
    {
      id: 'bk-tab',
      apps: ['canvas-notes', 'bookmarkkeeper'],
      kind: 'goto',
      pic: 'bk',
      in: {
        'canvas-notes': {
          label: { zh: '网页新标签页使用 BookmarkKeeper', en: 'New web tabs use BookmarkKeeper' },
          desc: { zh: '画布笔记已内置；浏览器中也安装时，快捷书签通过 iCloud 同步', en: 'Canvas Notes already includes it; with the browser one installed too, quick bookmarks match everywhere through iCloud' },
          off: { zh: '画布笔记已内置；在浏览器中安装后，快捷书签保持同步', en: 'Canvas Notes already includes it; install the browser one and quick bookmarks match everywhere' },
          go: 'plBook',
          goText: { zh: '插件设置', en: 'Set in Plugins' },
        },
      },
    },
    {
      id: 'cc-card',
      apps: ['canvas-notes', 'chatcards'],
      kind: 'info',
      pic: 'cc',
      in: {
        'canvas-notes': {
          label: { zh: '卡片格式一致', en: 'Cards look the same' },
          desc: { zh: '在画布笔记中出卡，与 ChatCards 使用同一笔记类型「学习卡 · 问答」，可在 Anki 中一起复习', en: 'Cards made here and in ChatCards use the same note type, “Study card · Q&A”, so you review them together in Anki' },
        },
      },
    },
  ],
}
