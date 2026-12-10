// 会员额度（MeetCaption 自己的）：问 AI 用不了的时候（场次用完、AI 服务没设置好），输入框下面一行说为什么、下一步点哪
// （画布笔记输入框下面「…排在第 2 个 · 去看看」那一行的样子，AiInput 的 below）。
// 会员点「看看场次」打开收费页，自带 Key 的去设置；只在点的时候开，不自己弹。余额提醒的横幅在主窗口的提示条（control/member.js、core.js），不在这里。
export function NoAi({ reason, env }) {
  const member = env.member()
  const why = reason || env.t('AI 服务尚未设置')
  return (
    <div className="aiin-wait mc-noai" data-part="AI 用不了" title={why}>
      <span>
        {env.t('问 AI 不可用')} · {why}
      </span>
      <span aria-hidden="true">·</span>
      <button type="button" onClick={() => (member ? env.openPricing() : env.aiSettings())}>
        {member ? env.t('购买场次') : env.t('打开设置')}
      </button>
    </div>
  )
}
