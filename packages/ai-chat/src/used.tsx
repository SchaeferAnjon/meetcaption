/**
 * 回答头（task-9pkxa 设计页 A5，原型 proto-answer.html）：「✓ 读了第4页 · [标志] Claude Code · Opus 5.5 · High · 指令 2 · 记忆 1 ▾」。
 * 「指令 N · 记忆 N」只数用户自己的（task-5qtcl）：自定义指令、文件夹指令、改过的内置提示词、用到的记忆；软件自带的内置提示词每次都带，不数、不列，一样都没有时不出这颗按钮。
 * 点开一张小卡：每样一行带开头一句，点了跳到设置里那一段；底下一行右边「在设置中打开」。照 ChatGPT 回答下面的「来源」，放在回答上面已有的那一行里，不多占一行。
 * RememberedLine：AI 这一轮记下了一条，回答下面一行「已记住：周五要交机器学习的编程作业  撤销 · 管理」（照 Claude Code 的「记住了 2 条」）。
 * 只管画：这次用了什么由宿主算好交进来（AnswerUsed），点了去哪、撤销怎么撤由宿主做。家族几个软件都用这一份（画布笔记 AI 对话和读 PDF、ParaRead、画布订阅）。
 */
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Icon, useUi } from './context'
import { ByLogo } from './engine-logo'
import type { AnswerUsed, Remembered, UsedRow } from './host'
import './used.css'

export interface AnswerHeadProps {
  /** 读了什么（「读了第4页」） */
  read?: string
  /** 谁答的（「Claude Code · Opus 5.5 · High」） */
  by?: string
  /** 勾画成绿的 */
  ok?: boolean
  /** read 前面画别的图标（宿主认的名字），不给画勾 */
  icon?: string
  /** 谁答的那一家的标志（不给按 by 的名字认） */
  logo?: ReactNode
  /** 这次回答用了用户自己的什么；没有（或一样都没带）不画「指令 · 记忆」 */
  used?: AnswerUsed | null
  /** 小卡里点了一行（row.key）或「在设置中打开」（'personal'） */
  onUsed?(key: string): void
}

/** 回答上面那一行 */
export function AnswerHead(p: AnswerHeadProps) {
  const has = !!p.used && (p.used.rules > 0 || p.used.memories > 0)
  if (!p.read && !p.by && !has) return null
  return (
    <div className="read">
      {p.read && <Icon name={p.icon ?? 'check'} size={12} {...(p.ok ? { className: 'ok' } : {})} />}
      {p.read && <span className="rd">{p.read}</span>}
      {p.by && (
        <span className="by">
          {p.read ? ' · ' : ''}
          {p.logo ?? <ByLogo by={p.by} />}
          {p.by}
        </span>
      )}
      {has && <UsedChip used={p.used!} lead={!!(p.read || p.by)} {...(p.onUsed ? { onUsed: p.onUsed } : {})} />}
    </div>
  )
}

function UsedChip(p: { used: AnswerUsed; lead: boolean; onUsed?(key: string): void }) {
  const { t } = useUi()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))
    document.addEventListener('mousedown', off)
    document.addEventListener('keydown', esc, true)
    return () => {
      document.removeEventListener('mousedown', off)
      document.removeEventListener('keydown', esc, true)
    }
  }, [open])
  const u = p.used
  const label = [u.rules ? t('指令 {n}', { n: u.rules }) : '', u.memories ? t('记忆 {n}', { n: u.memories }) : ''].filter(Boolean).join(' · ')
  const go = (key: string) => {
    setOpen(false)
    p.onUsed?.(key)
  }
  return (
    <span className="used-wrap" ref={box}>
      {p.lead && <span className="used-dot">·</span>}
      <button type="button" className={'used' + (open ? ' on' : '')} data-testid="ai-used" aria-expanded={open} aria-label={t('这次回答用了：{what}', { what: label })} onClick={() => setOpen(!open)}>
        <Icon name="account" size={12} />
        {label}
        <Icon name="chevron-down" size={12} />
      </button>
      {open && (
        <div className="used-pop" role="dialog" aria-label={t('这次回答用了')} data-testid="ai-used-pop">
          <h6>{t('这次回答用了')}</h6>
          {u.rows.map((r) => (
            <UsedItem key={r.key} r={r} onClick={() => go(r.key)} />
          ))}
          <div className="used-foot">
            <button type="button" className="used-lnk" onClick={() => go('personal')}>
              {t('在设置中打开')}
            </button>
          </div>
        </div>
      )}
    </span>
  )
}

const ICON: Record<UsedRow['kind'], string> = { custom: 'account', folder: 'folder', prompt: 'book', memory: 'lightbulb' }

function UsedItem(p: { r: UsedRow; onClick(): void }) {
  const { t } = useUi()
  const { r } = p
  const title = r.kind === 'custom' ? t('自定义指令') : r.kind === 'folder' ? t('文件夹指令 · {name}', { name: r.name ?? '' }) : r.kind === 'memory' ? t('记忆 · {n} 条', { n: r.count ?? r.lines.length }) : t(r.name ?? '')
  return (
    <button type="button" className="used-it" data-testid="ai-used-row" onClick={p.onClick}>
      <Icon name={ICON[r.kind]} size={14} />
      <span className="used-tx">
        <b>
          {title}
          {r.mod && <span className="used-tag">{t('已修改')}</span>}
        </b>
        {r.lines.map((l, i) => (
          <small key={i}>{l}</small>
        ))}
      </span>
    </button>
  )
}

/** 回答下面「已记住：……  撤销 · 管理」：AI 这一轮记下的每一条一行；撤销过的不画 */
export function RememberedLine(p: { items?: readonly Remembered[] | null; onUndo(id: string): void; onManage(): void }) {
  const { t } = useUi()
  const left = (p.items ?? []).filter((x) => !x.undone)
  if (!left.length) return null
  return (
    <>
      {left.map((m) => (
        <div key={m.id} className="ai-saved" data-testid="ai-remembered">
          <Icon name="pass-filled" size={14} />
          <span className="ai-saved-tx">{t('已记住：{text}', { text: m.text })}</span>
          <span className="ai-saved-sp" />
          <button type="button" className="used-lnk" onClick={() => p.onUndo(m.id)}>
            {t('撤销')}
          </button>
          <button type="button" className="used-lnk" onClick={p.onManage}>
            {t('管理')}
          </button>
        </div>
      ))}
    </>
  )
}
