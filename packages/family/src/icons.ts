/** 十一个软件的真图标（偏好「不用首字母图标」）：软件 id → 打包后的地址。界面那边用（Vite 把 png 打进包里）；总站上同名的图在 apps.us-cloud.uk */
import canvasNotes from '../icons/canvas-notes.png'
import canvasToday from '../icons/canvas-today.png'
import canvasFeeds from '../icons/canvas-feeds.png'
import pararead from '../icons/pararead.png'
import meetcaption from '../icons/meetcaption.png'
import bookmarkkeeper from '../icons/bookmarkkeeper.png'
import chatcards from '../icons/chatcards.png'
import askfree from '../icons/askfree.png'
import getnewword from '../icons/getnewword.png'
import typeright from '../icons/typeright.png'
import dispatch from '../icons/dispatch.png'
import canvasNotesSmall from '../icons/canvas-notes-small.svg'

export const FAMILY_ICONS: Record<string, string> = {
  'canvas-notes': canvasNotes,
  'canvas-today': canvasToday,
  'canvas-feeds': canvasFeeds,
  'pararead': pararead,
  'meetcaption': meetcaption,
  'bookmarkkeeper': bookmarkkeeper,
  'chatcards': chatcards,
  'askfree': askfree,
  'getnewword': getnewword,
  'typeright': typeright,
  'dispatch': dispatch,
}

/**
 * 小尺寸（14 到 24 像素：按钮、菜单、提示条里的图标）用的简化版：大图留白多、细节糊成一团，照 macOS 小尺寸 App 图标另画一张（task-a7qv9）。
 * 没有简化版的软件用 FAMILY_ICONS 那张。各软件「去画布笔记」的入口都用这一张，不各自拷一份
 */
export const FAMILY_ICONS_SMALL: Record<string, string> = {
  'canvas-notes': canvasNotesSmall,
}

/** 这个软件在 px 像素大小时用哪张图 */
export const familyIcon = (id: string, px: number): string | undefined => (px <= 24 ? (FAMILY_ICONS_SMALL[id] ?? FAMILY_ICONS[id]) : FAMILY_ICONS[id])
