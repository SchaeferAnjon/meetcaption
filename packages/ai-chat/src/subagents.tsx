/**
 * 输入框正上方那一条：这段对话派出去的子 Agent（task-wejy8，用户 558、560：「无论跑几个子 Agent 都占这么大的地方，可点击可展开」）。
 * 收起时一行，高度固定（跑几个都一样大）：「2 个子 Agent 运行中 · 信号处理前置知识可视化页」，都结束了换成「已完成」那一句；
 * 点了就地展开成列表（在这一行上面长出来，最多露 5 行，多了在里面滚）：每个一行，名字、在做哪一步（和步骤行同一个说法）、
 * 跑了多久、状态；行尾一个动作（字按钮）：跑着的「停止」，做完的「打开」做好的文件，中断了、失败的「重新运行」。没有子 Agent 时整条不出。
 * 画布笔记右栏 AI、读 PDF 的 AI、ParaRead 共用；动作交给宿主。样子照步骤行（steps.tsx）：12px 字、图标 12、在跑转圈 --accent、做完绿勾、出错红
 */
import { useEffect, useState } from 'react'
import { agentTook, type SubAgent } from '@cn/ai-engines/shared'
import { Icon, useUi } from './context'
import './subagents.css'

export interface SubAgentBarProps {
  agents: SubAgent[]
  onStop(id: string): void
  onRerun(id: string): void
  /** 做好的文件（库里的是相对路径）在软件里打开 */
  onOpen(path: string): void
  /** 这个文件软件里打得开（库外的不给「打开」）；不给是都打得开 */
  canOpen?(path: string): boolean
  /** 都结束了：收起这一条（做完、中断的拿掉） */
  onClear(): void
}

const ICON: Record<SubAgent['status'], string> = { run: 'loading', ok: 'check', err: 'error', cut: 'circle-slash' }

export function SubAgentBar(p: SubAgentBarProps) {
  const { t } = useUi()
  const [open, setOpen] = useState(false)
  const running = p.agents.filter((a) => a.status === 'run')
  // 跑着的每秒走一下「跑了多久」
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running.length) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [running.length > 0])
  if (!p.agents.length) return null
  const n = p.agents.length
  const count = (s: SubAgent['status']) => p.agents.filter((a) => a.status === s).length
  const latest = [...p.agents].sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))[0]!
  // 收起时那一句：都一样时「2 个子 Agent 运行中 / 已完成 / 已中断 / 失败」，混着时按状态各数一下「1 个已完成 · 1 个已中断」
  const same = (st: SubAgent['status']) => count(st) === n
  const head = running.length
    ? t('{n} 个子 Agent 运行中', { n: running.length })
    : same('ok')
      ? t('{n} 个子 Agent 已完成', { n })
      : same('cut')
        ? t('{n} 个子 Agent 已中断', { n })
        : same('err')
          ? t('{n} 个子 Agent 失败', { n })
          : [count('ok') && t('{n} 个已完成', { n: count('ok') }), count('err') && t('{n} 个失败', { n: count('err') }), count('cut') && t('{n} 个已中断', { n: count('cut') })].filter(Boolean).join(' · ')
  const lead = running.length ? running[0]! : latest
  const state: SubAgent['status'] = running.length ? 'run' : count('ok') === n ? 'ok' : count('err') ? 'err' : 'cut'
  return (
    <div className={'sagents' + (open ? ' open' : '')} data-testid="subagents" data-state={state}>
      {open && (
        <ul className="sag-list" role="list" aria-label={t('子 Agent')}>
          {p.agents.map((a) => (
            <li key={a.id} className={'sag-row ' + a.status} data-testid="subagent" data-status={a.status}>
              <Icon name={ICON[a.status]} size={12} className={a.status === 'run' ? 'spin' : ''} />
              <span className="sag-nm" title={a.name}>
                {a.name}
              </span>
              <span className="sag-st" title={a.status === 'ok' ? a.result?.label : a.step}>
                {a.status === 'run' ? (a.step ?? t('运行中')) : a.status === 'ok' ? t('已完成') : a.status === 'err' ? t('失败') : t('已中断')}
              </span>
              <span className="sag-tm">{agentTook(a, now)}</span>
              {a.status === 'run' && (
                <button className="sag-act" data-testid="subagent-stop" onClick={() => p.onStop(a.id)}>
                  {t('停止')}
                </button>
              )}
              {a.status === 'ok' && a.result?.paths?.[0] && (p.canOpen?.(a.result.paths[0]) ?? true) && (
                <button className="sag-act" data-testid="subagent-open" title={a.result.paths[0]} onClick={() => p.onOpen(a.result!.paths![0]!)}>
                  {t('打开')}
                </button>
              )}
              {(a.status === 'cut' || a.status === 'err') && (
                <button className="sag-act" data-testid="subagent-rerun" onClick={() => p.onRerun(a.id)}>
                  {t('重新运行')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="sag-head">
        <button className="sag-sum" data-testid="subagents-toggle" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
          <Icon name={ICON[state]} size={12} className={state === 'run' ? 'spin' : ''} />
          <span className="sag-hd">{head}</span>
          <span className="sag-dot" aria-hidden="true">
            ·
          </span>
          <span className="sag-lead">{lead.name}</span>
          <Icon name="chevron-down" size={12} className="sag-chev" />
        </button>
        {!running.length && (
          <button className="sag-ib" data-testid="subagents-clear" aria-label={t('清除')} data-tip={t('清除')} onClick={p.onClear}>
            <Icon name="close" size={12} />
          </button>
        )}
      </div>
    </div>
  )
}
