/**
 * 记进笔记的一条旁支，在笔记里照右栏的样子画（task-f4tbd，用户定「笔记里旁支照右栏样子」）：左边一道竖线，头上「⌄ 旁支 · 问题」，
 * 问的话是右侧的气泡，下面是回答。和右栏就地展开的那一块（SideInline）用同一套样式（side-inline.css 的 .side-inl），
 * 只是不带输入框和那排按钮（接着问点头上的「继续提问」，开出 SideInline）。⌄ 折成只剩头一行，折不折由宿主记（在本机，不写进文件）。
 */
import { type ReactNode } from 'react'
import { Icon, useChat, useUi } from '../context'
import './side-inline.css'

export interface SideCardProps {
  /** 这一条的身份（页面上认它用：小标点了跳到这里） */
  id: string
  name: string
  turns: { q: string; a: string }[]
  folded: boolean
  onFold(folded: boolean): void
  /** 「继续提问」：开出能接着问的那一块；没给就不放这颗 */
  onAsk?: () => void
  /** 回答画成什么样的那段对话（渲染公式、链接用） */
  conv: string
  /** 回答下面再挂的东西（「已记进」那一行） */
  foot?: ReactNode
}

export function SideCard(p: SideCardProps) {
  const { t } = useUi()
  const chat = useChat()
  return (
    <div className={'side-inl side-card' + (p.folded ? ' folded' : '')} role="group" aria-label={t('旁支')} data-sidecard={p.id} onContextMenu={(e) => e.stopPropagation()}>
      <div className="sd-head">
        <button className="ib" aria-label={p.folded ? t('展开旁支') : t('折叠旁支')} aria-expanded={!p.folded} onClick={() => p.onFold(!p.folded)}>
          <Icon name={p.folded ? 'chevron-right' : 'chevron-down'} size={12} />
        </button>
        <Icon name="comment-discussion" size={14} />
        <b>{t('旁支')}</b>
        <span className="s" data-tip={p.name}>{`· ${p.name}`}</span>
        <span className="sp" />
        {p.onAsk && !p.folded && (
          <button className="ib" aria-label={t('继续提问')} title={t('继续提问')} onClick={p.onAsk}>
            <Icon name="comment" size={14} />
          </button>
        )}
      </div>
      {!p.folded && (
        <div className="qa">
          {p.turns.map((x, i) => (
            <div key={i} className="turn">
              <div className="sq">
                <span>{x.q}</span>
              </div>
              <div className="sa" data-testid="side-msg">
                <div className="sat">{chat.renderMarkdown(x.a, { conv: p.conv })}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      {!p.folded && p.foot}
    </div>
  )
}
