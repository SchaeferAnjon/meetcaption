/**
 * 输入框里排着的几问（AI 正在答时又发的，task-wejy8 照 Claude Code：答着的时候再发一句先排队，这一问答完依次发）：
 * 附图那一排下面、字上面，一问一行「排队中：问的话」，后面「立即发送」（AI 还在答、这家能立即发送时，task-irkps）、「撤销」（话退回输入框）。
 * 读 PDF、AI 对话、旁支、ParaRead 共用（以前读 PDF 自己画一份）
 */
import { Icon, useUi } from './context'
import './queued.css'

export function QueuedAsks(p: { items: { text: string; page?: number; fixed?: boolean }[]; onCancel(i: number): void; testid: string; onNow?: ((i: number) => void) | null }) {
  const { t } = useUi()
  if (!p.items.length) return null
  return (
    <span className="ai-queue">
      {p.items.map((q, i) => (
        <span key={i} className="ai-queue-row" role="status" data-testid={p.testid} title={q.text}>
          <Icon name="history" size={12} />
          <span className="ai-queue-tx">{q.page ? t('排队中 · 第 {n} 页：{text}', { n: q.page, text: q.text }) : t('排队中：{text}', { text: q.text })}</span>
          {/* AI 还在答、这家能立即发送（task-irkps）：这一句马上插进去，和直接立即发送一样；带图和引用的（fixed）只能排队 */}
          {p.onNow && !q.fixed && (
            <button className="ai-queue-undo" data-testid={`${p.testid}-now`} onClick={() => p.onNow!(i)}>
              {t('立即发送')}
            </button>
          )}
          <button className="ai-queue-undo" onClick={() => p.onCancel(i)}>
            {t('撤销')}
          </button>
        </span>
      ))}
    </span>
  )
}
