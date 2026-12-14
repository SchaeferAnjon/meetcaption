// 本机的一个转发口：Claude Code 经它（ANTHROPIC_BASE_URL=http://127.0.0.1:<口>）连 api.anthropic.com，
// 请求体里含 mark 的第一个 /v1/messages 流式回答在正文出了 after 段（text_delta）以后掐断（掐在想的时候 Claude Code 只是整个重发，不算），模拟「回答中途断了」（task-615my）。别的请求原样转发。
// 请求头里有登录令牌：只转发，不记、不打印。端口由系统挑。
import http from 'node:http'
import https from 'node:https'

/** 起一个；返回 { url, cuts（掐断过几次）, log（转发过的消息请求、掐在哪）, close } */
export function cutProxy({ mark, after = 8 }) {
  const st = { cuts: 0, cutDone: false, log: [] }
  const srv = http.createServer((req, res) => {
    const body = []
    req.on('data', (d) => body.push(d))
    req.on('end', () => {
      const raw = Buffer.concat(body)
      const cut = !st.cutDone && req.method === 'POST' && /\/v1\/messages(\?|$)/.test(req.url) && raw.includes(Buffer.from(mark))
      if (cut) st.cutDone = true
      if (/\/v1\/messages(\?|$)/.test(req.url)) st.log.push(`${req.method} /v1/messages${cut ? '（要掐的这一问）' : ''}`)
      const headers = { ...req.headers, host: 'api.anthropic.com' }
      delete headers['accept-encoding']
      const up = https.request({ host: 'api.anthropic.com', port: 443, path: req.url, method: req.method, headers }, (ur) => {
        res.writeHead(ur.statusCode ?? 502, ur.headers)
        if (!cut) return void ur.pipe(res)
        let texts = 0
        ur.on('data', (chunk) => {
          if (res.destroyed) return
          res.write(chunk)
          texts += (chunk.toString('utf8').match(/"type":"text_delta"/g) ?? []).length
          if (texts >= after) {
            st.cuts++
            // 只记掐在第几段正文、掐之前给出去了什么（模型的话，不含请求头）
            st.log.push(`掐断：正文第 ${texts} 段后`)
            ur.destroy()
            res.socket?.destroy()
          }
        })
        ur.on('end', () => res.end())
      })
      up.on('error', () => res.socket?.destroy())
      up.end(raw)
    })
  })
  return new Promise((ok) =>
    srv.listen(0, '127.0.0.1', () =>
      ok({ url: `http://127.0.0.1:${srv.address().port}`, cuts: () => st.cuts, log: () => st.log, close: () => new Promise((r) => (srv.closeAllConnections?.(), srv.close(() => r()))) })
    )
  )
}
