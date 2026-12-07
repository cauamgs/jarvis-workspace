import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { cpus, loadavg, totalmem, uptime } from 'node:os'
import type { ContainerInfo, DockerState, ListeningPort, ProcessInfo, SystemSnapshot } from '@shared/types'
import { loginShellEnv } from './shellEnv'

/**
 * Coleta de métricas do Linux para o painel do sistema. Lê /proc e /sys direto
 * (memória, bateria, rede) e usa lsof, ps e o CLI do docker.
 */

function run(cmd: string, args: string[], timeout = 8000): Promise<string> {
  return loginShellEnv().then(
    ({ env }) =>
      new Promise((resolve) => {
        execFile(cmd, args, { env, timeout, maxBuffer: 8 * 1024 * 1024 }, (_err, stdout) => resolve(stdout ?? ''))
      })
  )
}

function runResult(cmd: string, args: string[], timeout = 20000): Promise<{ ok: boolean; out: string }> {
  return loginShellEnv().then(
    ({ env }) =>
      new Promise((resolve) => {
        execFile(cmd, args, { env, timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) =>
          resolve({ ok: !err, out: (stdout || stderr || String(err ?? '')).trim() })
        )
      })
  )
}

// ---------- CPU (delta entre amostras) ----------

let prevCpu: { idle: number; total: number }[] | null = null

function sampleCpu(): { total: number; cores: number[] } {
  const now = cpus().map((c) => {
    const t = c.times
    return { idle: t.idle, total: t.user + t.nice + t.sys + t.irq + t.idle }
  })
  const prev = prevCpu ?? now.map(() => ({ idle: 0, total: 0 }))
  prevCpu = now
  const cores = now.map((c, i) => {
    const dt = c.total - prev[i].total
    return dt > 0 ? Math.round((1 - (c.idle - prev[i].idle) / dt) * 100) : 0
  })
  return { total: Math.round(cores.reduce((a, b) => a + b, 0) / Math.max(1, cores.length)), cores }
}

// ---------- memória (/proc/meminfo, como o `free`) ----------

async function readMeminfo(): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  const text = await fs.readFile('/proc/meminfo', 'utf8').catch(() => '')
  for (const line of text.split('\n')) {
    const m = /^(\w+):\s+(\d+)(?:\s+kB)?/.exec(line)
    if (m) map.set(m[1], Number(m[2]) * 1024)
  }
  return map
}

async function sampleMemory(): Promise<SystemSnapshot['memory']> {
  const mi = await readMeminfo()
  const total = mi.get('MemTotal') || totalmem()
  // Usada = total − disponível (o cache que o kernel libera sob demanda não conta).
  const available = mi.get('MemAvailable') ?? mi.get('MemFree') ?? 0
  const used = Math.max(0, total - available)
  const swap = Math.max(0, (mi.get('SwapTotal') ?? 0) - (mi.get('SwapFree') ?? 0))
  return { used, total, swap, percent: Math.round((used / total) * 100) }
}

// ---------- disco ----------

async function sampleDisk(): Promise<{ used: number; total: number }> {
  try {
    // Mesma conta do `df`: o espaço reservado ao root (5% no ext4) não entra no total nem no livre.
    const s = await fs.statfs('/')
    const used = (s.blocks - s.bfree) * s.bsize
    return { used, total: used + s.bavail * s.bsize }
  } catch {
    return { used: 0, total: 0 }
  }
}

// ---------- bateria (/sys/class/power_supply) ----------

const POWER_DIR = '/sys/class/power_supply'

const readSys = (dir: string, file: string): Promise<string> =>
  fs.readFile(`${dir}/${file}`, 'utf8').then((s) => s.trim(), () => '')

async function sampleBattery(): Promise<SystemSnapshot['battery']> {
  let names: string[] = []
  try {
    names = await fs.readdir(POWER_DIR)
  } catch {
    return null
  }
  let battery: string | null = null
  let ac = false
  for (const n of names) {
    const dir = `${POWER_DIR}/${n}`
    const type = await readSys(dir, 'type')
    // Baterias de periféricos (mouse, fone) têm scope=Device e não são a bateria do notebook.
    if (type === 'Battery' && !battery && (await readSys(dir, 'scope')) !== 'Device') battery = dir
    else if ((type === 'Mains' || type.startsWith('USB')) && (await readSys(dir, 'online')) === '1') ac = true
  }
  if (!battery) return null
  const status = await readSys(battery, 'status')
  const percent = Number(await readSys(battery, 'capacity'))
  if (!Number.isFinite(percent)) return null
  const charging = status === 'Charging' || status === 'Full'
  // Tempo restante: energia (µWh) / potência (µW), ou carga (µAh) / corrente (µA).
  const num = async (f: string): Promise<number> => Number(await readSys(battery!, f)) || 0
  const [eNow, eFull, pNow] = await Promise.all([num('energy_now'), num('energy_full'), num('power_now')])
  const [cNow, cFull, iNow] = eNow ? [0, 0, 0] : await Promise.all([num('charge_now'), num('charge_full'), num('current_now')])
  const now = eNow || cNow
  const full = eFull || cFull
  const rate = eNow ? pNow : iNow
  let remaining: string | undefined
  if (rate > 0 && status === 'Discharging') remaining = hours(now / rate)
  else if (rate > 0 && status === 'Charging' && full > now) remaining = hours((full - now) / rate)
  return { percent: Math.round(percent), charging, source: ac || status === 'Charging' || status === 'Full' ? 'ac' : 'battery', remaining }
}

function hours(h: number): string | undefined {
  if (!Number.isFinite(h) || h <= 0 || h > 48) return undefined
  const min = Math.round(h * 60)
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`
}

// ---------- rede (/proc/net/dev, interfaces físicas, em taxa) ----------

let prevNet: { at: number; rx: number; tx: number } | null = null
const physical = new Map<string, boolean>()

async function isPhysical(iface: string): Promise<boolean> {
  // Interfaces físicas (Wi-Fi, cabo, adaptador USB) têm `device` no sysfs; lo, docker0, veth* e VPNs não.
  let v = physical.get(iface)
  if (v === undefined) {
    v = await fs.access(`/sys/class/net/${iface}/device`).then(() => true, () => false)
    physical.set(iface, v)
  }
  return v
}

async function sampleNetwork(): Promise<{ rxPerSec: number; txPerSec: number }> {
  const text = await fs.readFile('/proc/net/dev', 'utf8').catch(() => '')
  let rx = 0
  let tx = 0
  for (const line of text.split('\n').slice(2)) {
    const m = /^\s*([^:\s]+):\s*(.*)$/.exec(line)
    if (!m || !(await isPhysical(m[1]))) continue
    const c = m[2].trim().split(/\s+/)
    rx += Number(c[0]) || 0
    tx += Number(c[8]) || 0
  }
  const now = Date.now()
  const prev = prevNet
  prevNet = { at: now, rx, tx }
  if (!prev || now <= prev.at) return { rxPerSec: 0, txPerSec: 0 }
  const dt = (now - prev.at) / 1000
  return { rxPerSec: Math.max(0, (rx - prev.rx) / dt), txPerSec: Math.max(0, (tx - prev.tx) / dt) }
}

export async function snapshot(): Promise<SystemSnapshot> {
  const [memory, disk, battery, network] = await Promise.all([sampleMemory(), sampleDisk(), sampleBattery(), sampleNetwork()])
  return {
    at: Date.now(),
    cpu: { ...sampleCpu(), load: loadavg().map((l) => Math.round(l * 100) / 100), model: cpus()[0]?.model ?? '' },
    memory,
    disk,
    battery,
    network,
    uptime: uptime()
  }
}

// ---------- portas em escuta ----------

export async function listeningPorts(): Promise<ListeningPort[]> {
  const out = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcnL'])
  // Saída -F: linhas prefixadas (p=pid, c=comando, L=usuário, n=endereço).
  const ports = new Map<string, ListeningPort>()
  let pid = 0
  let command = ''
  let user = ''
  for (const line of out.split('\n')) {
    const tag = line[0]
    const v = line.slice(1)
    if (tag === 'p') pid = Number(v)
    else if (tag === 'c') command = v
    else if (tag === 'L') user = v
    else if (tag === 'n') {
      const m = /^(.*):(\d+)$/.exec(v)
      if (!m) continue
      const port = Number(m[2])
      const address = m[1] === '*' ? 'todas' : m[1].replace(/^\[|\]$/g, '')
      const key = `${pid}:${port}`
      if (!ports.has(key)) ports.set(key, { port, pid, command, user, address })
    }
  }
  const list = [...ports.values()]
  // Linha de comando completa ajuda a reconhecer "qual node é qual".
  const args = await processArgs(list.map((p) => p.pid))
  for (const p of list) p.args = args.get(p.pid)
  return list.sort((a, b) => a.port - b.port)
}

async function processArgs(pids: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>()
  if (!pids.length) return map
  const out = await run('ps', ['-o', 'pid=,args=', '-p', [...new Set(pids)].join(',')])
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (m) map.set(Number(m[1]), m[2])
  }
  return map
}

// ---------- processos ----------

/** CPU acumulada (ticks) de cada processo na última amostra, para calcular o uso atual. */
let prevTicks: { at: number; ticks: Map<number, number> } | null = null
const CLK_TCK = 100

async function readTicks(pids: number[]): Promise<Map<number, number>> {
  const map = new Map<number, number>()
  await Promise.all(
    pids.map(async (pid) => {
      const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')
      // O nome (2º campo) pode ter espaços e parênteses: os números vêm depois do último ")".
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const ticks = Number(rest[11]) + Number(rest[12]) // utime + stime
      if (Number.isFinite(ticks)) map.set(pid, ticks)
    })
  )
  return map
}

export async function processes(): Promise<ProcessInfo[]> {
  // No Linux `comm` é só o nome curto (pode ter espaços): fica por último; a linha de comando vem à parte.
  const [out, args] = await Promise.all([
    run('ps', ['-Ao', 'pid=,ppid=,pcpu=,pmem=,rss=,etime=,user:32=,comm=']),
    run('ps', ['-Ao', 'pid=,args='])
  ])
  const cmdline = new Map<number, string>()
  for (const line of args.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (m) cmdline.set(Number(m[1]), m[2].trim())
  }
  const list: ProcessInfo[] = []
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!m) continue
    const pid = Number(m[1])
    const ppid = Number(m[2])
    const name = m[8].trim()
    // Os `ps` da própria coleta.
    if (ppid === process.pid && name === 'ps') continue
    list.push({
      pid,
      ppid,
      cpu: Number(m[3]),
      mem: Number(m[4]),
      rss: Number(m[5]) * 1024,
      elapsed: m[6],
      user: m[7],
      name,
      path: cmdline.get(pid) || name
    })
  }
  // O %CPU do `ps` no Linux é a média desde o início do processo; o uso atual sai da diferença
  // de ticks entre esta amostra e a anterior (como o top). Na primeira amostra fica a média.
  const now = Date.now()
  const ticks = await readTicks(list.map((p) => p.pid))
  const prev = prevTicks
  prevTicks = { at: now, ticks }
  if (prev && now > prev.at) {
    const dt = (now - prev.at) / 1000
    for (const p of list) {
      const a = prev.ticks.get(p.pid)
      const b = ticks.get(p.pid)
      if (a !== undefined && b !== undefined) p.cpu = Math.round(((b - a) / CLK_TCK / dt) * 1000) / 10
    }
  }
  return list
}

export function killProcess(pid: number, force: boolean): { ok: boolean; error?: string } {
  // Nunca o próprio Jarvis nem processos do sistema base.
  if (pid <= 1 || pid === process.pid || pid === process.ppid) return { ok: false, error: 'Processo protegido.' }
  try {
    process.kill(pid, force ? 'SIGKILL' : 'SIGTERM')
    return { ok: true }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return { ok: false, error: code === 'EPERM' ? 'Sem permissão (processo de outro usuário ou do sistema).' : String(err) }
  }
}

// ---------- Docker ----------

export async function docker(): Promise<DockerState> {
  const { env } = await loginShellEnv()
  const hasCli = await new Promise<boolean>((r) => execFile('which', ['docker'], { env }, (e) => r(!e)))
  if (!hasCli) return { status: 'missing', containers: [] }
  const ps = await runResult('docker', ['ps', '-a', '--no-trunc', '--format', '{{json .}}'], 6000)
  if (!ps.ok) return { status: 'stopped', containers: [], error: ps.out.split('\n')[0] }

  const rows = ps.out.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const stats = new Map<string, { cpu: number; mem: string }>()
  if (rows.some((r) => r.State === 'running')) {
    const st = await runResult('docker', ['stats', '--no-stream', '--format', '{{json .}}'], 8000)
    for (const l of st.out.split('\n').filter((x) => x.startsWith('{'))) {
      const s = JSON.parse(l)
      stats.set(s.ID, { cpu: parseFloat(s.CPUPerc) || 0, mem: String(s.MemUsage ?? '').split('/')[0].trim() })
    }
  }
  const containers: ContainerInfo[] = rows.map((r) => {
    const labels = String(r.Labels ?? '')
    const project = /com\.docker\.compose\.project=([^,]+)/.exec(labels)?.[1]
    const s = stats.get(String(r.ID).slice(0, 12)) ?? stats.get(r.ID)
    return {
      id: r.ID,
      name: r.Names,
      image: r.Image,
      state: r.State,
      status: r.Status,
      ports: r.Ports,
      project,
      cpu: s?.cpu,
      mem: s?.mem
    }
  })
  return { status: 'running', containers }
}

export async function dockerAction(id: string, action: 'start' | 'stop' | 'restart'): Promise<{ ok: boolean; error?: string }> {
  if (!/^[\w.-]+$/.test(id)) return { ok: false, error: 'ID inválido.' }
  const r = await runResult('docker', [action, id], 60000)
  return r.ok ? { ok: true } : { ok: false, error: r.out }
}

export async function dockerLogs(id: string): Promise<string> {
  if (!/^[\w.-]+$/.test(id)) return ''
  const r = await runResult('docker', ['logs', '--tail', '300', '--timestamps', id], 10000)
  return r.out
}

/**
 * Liga o motor de containers: Docker rootless ou Docker Desktop (serviços do usuário) e,
 * por último, o serviço do sistema — este pede a senha pelo diálogo do polkit.
 */
export async function startDockerEngine(): Promise<{ ok: boolean; error?: string }> {
  const attempts: string[][] = [
    ['--user', 'start', 'docker'],
    ['--user', 'start', 'docker-desktop'],
    ['start', 'docker']
  ]
  let last = ''
  for (const args of attempts) {
    const r = await runResult('systemctl', args, 90000)
    if (r.ok) return { ok: true }
    last = r.out
  }
  return { ok: false, error: last || 'Não foi possível iniciar o Docker.' }
}
