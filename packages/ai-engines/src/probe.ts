/**
 * 查一下就走的命令行（`--version`、拉模型、自查、握手）：单独一个进程组，超时和软件退出时连它起的子进程一起杀掉。
 * 为什么：gemini 这类 node 命令行会再起一个 node 子进程干活，只杀外面那个，里面那个照样跑完；软件退出时还没跑完的查询
 * 也不会跟着退（macOS 上父进程退了子进程不退），退出后还往家目录里写 .gemini、.local/share/opencode 这些。
 * 宿主在退出时调 stopProbes()（画布笔记 main/index.ts 的 will-quit）。
 */
import { type ChildProcess, spawn, type SpawnOptions } from 'node:child_process'

const live = new Set<ChildProcess>()
/** Windows 上 detached 会另开一个控制台窗口，也没有进程组：那里照旧只杀它自己 */
const GROUP = process.platform !== 'win32'

export function spawnProbe(exe: string, args: string[], o: SpawnOptions): ChildProcess {
  const child = spawn(exe, args, { ...o, detached: GROUP })
  live.add(child)
  const gone = () => live.delete(child)
  child.on('exit', gone)
  child.on('error', gone)
  return child
}

/** 连它起的子进程一起杀（整个进程组） */
export function killProbe(child: ChildProcess, signal: NodeJS.Signals = 'SIGKILL') {
  if (GROUP && child.pid) {
    try {
      process.kill(-child.pid, signal)
      return
    } catch {
      // 进程组已经没了：下面再对它自己发一次（已退出时什么也不做）
    }
  }
  child.kill(signal)
}

/** 软件退出：还没跑完的查询全杀掉 */
export function stopProbes() {
  for (const c of live) killProbe(c)
  live.clear()
}
