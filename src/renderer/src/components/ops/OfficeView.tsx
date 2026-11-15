import { useEffect, useMemo, useRef, useState } from 'react'
import type { NavRequest, OpsAgent, OpsState } from '@shared/types'
import { timeAgo } from '../../lib'
import { createDemo, stepDemo } from './demo'

/**
 * Centro de operações: planta holográfica vista de cima. Cada workspace é uma sala, cada sessão ativa
 * do Claude é um agente com sua estação; ler arquivos, rodar comandos e acessar a web levam o agente
 * às estações compartilhadas do saguão.
 */

export const STATE: Record<OpsState, { label: string; color: string }> = {
  waiting: { label: 'aguardando você', color: '#ffb627' },
  editing: { label: 'editando', color: '#00e5ff' },
  reading: { label: 'lendo', color: '#6aa8ff' },
  running: { label: 'executando', color: '#c792ea' },
  web: { label: 'na web', color: '#ff9ccf' },
  delegating: { label: 'delegando', color: '#00e5ff' },
  thinking: { label: 'pensando', color: '#a9e4ef' },
  done: { label: 'concluído', color: '#3dffb0' },
  idle: { label: 'ocioso', color: '#6b7078' }
}
const ORDER: OpsState[] = ['waiting', 'editing', 'running', 'reading', 'web', 'delegating', 'thinking', 'done', 'idle']

type StationId = 'core' | 'terminal' | 'uplink'
const STATION_OF: Partial<Record<OpsState, StationId>> = { reading: 'core', running: 'terminal', web: 'uplink' }
const STATIONS: { id: StationId; label: string; color: string }[] = [
  { id: 'core', label: 'NÚCLEO DE DADOS', color: STATE.reading.color },
  { id: 'terminal', label: 'TERMINAIS', color: STATE.running.color },
  { id: 'uplink', label: 'UPLINK', color: STATE.web.color }
]

interface Pt {
  x: number
  y: number
}
interface Room {
  id: string
  name: string
  color: string
  x: number
  y: number
  w: number
  h: number
  desks: Map<string, Pt>
}
interface Layout {
  w: number
  h: number
  rooms: Room[]
  hallY: number
  stations: Map<StationId, Pt & { w: number; h: number }>
}
interface Sim {
  x: number
  y: number
  path: Pt[]
  goal: string
  phase: number
}

function buildLayout(agents: OpsAgent[], w: number, h: number): Layout {
  const groups = new Map<string, { name: string; color: string; ids: string[] }>()
  for (const a of agents) {
    const key = a.workspaceId ?? '_none'
    const g = groups.get(key) ?? { name: a.workspaceName ?? 'SEM WORKSPACE', color: a.color ?? '#6b7078', ids: [] }
    g.ids.push(a.id)
    groups.set(key, g)
  }
  const list = [...groups.entries()].sort((a, b) => (a[0] === '_none' ? 1 : b[0] === '_none' ? -1 : a[1].name.localeCompare(b[1].name)))
  const pad = 22
  const cols = Math.max(1, Math.min(list.length, w > 1100 ? 3 : 2))
  const rows = Math.max(1, Math.ceil(list.length / cols))
  const rw = (w - pad * (cols + 1)) / cols
  const dc = Math.max(1, Math.floor((rw - 30) / 120))
  const deskRows = (n: number): number => Math.max(1, Math.ceil(n / dc))
  // Altura de cada fileira de salas: o suficiente para as mesas da sala mais cheia da fileira.
  const rowH = Array.from({ length: rows }, (_, r) =>
    Math.max(150, 58 + 100 * Math.max(...list.slice(r * cols, r * cols + cols).map(([, g]) => deskRows(g.ids.length))))
  )
  const hallBlock = 190
  const contentH = rowH.reduce((a, b) => a + b, 0) + pad * (rows - 1) + 30 + hallBlock
  // Planta centralizada na vertical; se não couber, as salas encolhem.
  const scale = Math.min(1, (h - pad * 2 - hallBlock - 30 - pad * (rows - 1)) / rowH.reduce((a, b) => a + b, 0))
  const rh = rowH.map((x) => x * scale)
  let y0 = Math.max(pad, (h - (rh.reduce((a, b) => a + b, 0) + pad * (rows - 1) + 30 + hallBlock)) / 2)
  void contentH
  const rowY: number[] = []
  for (const x of rh) {
    rowY.push(y0)
    y0 += x + pad
  }
  const rooms: Room[] = list.map(([id, g], i) => {
    const row = Math.floor(i / cols)
    const r: Room = { id, name: g.name.toUpperCase(), color: g.color, x: pad + (i % cols) * (rw + pad), y: rowY[row], w: rw, h: rh[row], desks: new Map() }
    const n = g.ids.length
    const perRow = Math.min(n, dc)
    const cw = (rw - 30) / perRow
    const ch = (r.h - 50) / deskRows(n)
    g.ids.forEach((aid, k) => {
      r.desks.set(aid, { x: r.x + 15 + cw * (k % perRow) + cw / 2, y: r.y + 44 + ch * Math.floor(k / perRow) + Math.min(ch, 100) / 2 })
    })
    return r
  })
  const roomsBottom = y0 - pad
  const hallY = roomsBottom + 34
  const stations = new Map<StationId, Pt & { w: number; h: number }>()
  STATIONS.forEach((st, i) => {
    const sw = Math.min(220, (w - pad * 4) / 3)
    stations.set(st.id, { x: (w / 4) * (i + 1), y: hallY + 105, w: sw, h: 70 })
  })
  return { w, h, rooms, hallY, stations }
}

/** Posição de destino de um agente conforme o estado. */
function goalOf(a: OpsAgent, L: Layout, slot: number): { key: string; pt: Pt; room?: Room } {
  const st = STATION_OF[a.state]
  if (st) {
    const s = L.stations.get(st)!
    // Até 3 lado a lado (centro, esquerda, direita); os seguintes numa fileira acima.
    const off = [0, -1, 1][slot % 3] * Math.min(105, s.w / 2)
    return { key: `st:${st}`, pt: { x: s.x + off, y: s.y - s.h / 2 - 30 - Math.floor(slot / 3) * 38 } }
  }
  const room = L.rooms.find((r) => r.desks.has(a.id))!
  const d = room.desks.get(a.id)!
  return { key: `desk:${room.id}`, pt: { x: d.x, y: d.y + 16 }, room }
}

function roomAt(L: Layout, p: Pt): Room | undefined {
  return L.rooms.find((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h)
}

/** Caminho por portas e corredor: sala → porta → saguão → destino. */
function route(L: Layout, from: Pt, to: Pt, toRoom?: Room): Pt[] {
  const a = roomAt(L, from)
  const pts: Pt[] = []
  if (a && a === toRoom) return [to]
  if (a) {
    const door = { x: a.x + a.w / 2, y: a.y + a.h }
    pts.push({ x: door.x, y: door.y - 8 }, { x: door.x, y: L.hallY })
  } else pts.push({ x: from.x, y: L.hallY })
  if (toRoom) {
    const door = { x: toRoom.x + toRoom.w / 2, y: toRoom.y + toRoom.h }
    pts.push({ x: door.x, y: L.hallY }, { x: door.x, y: door.y - 8 })
  } else pts.push({ x: to.x, y: L.hallY })
  pts.push(to)
  return pts
}

export function OfficeView({ onNavigate }: { onNavigate: (req: NavRequest) => void }): React.JSX.Element {
  const [real, setAgents] = useState<OpsAgent[]>([])
  /** Modo demonstração: agentes fictícios no lugar das sessões reais. */
  const [demo, setDemo] = useState<OpsAgent[] | null>(null)
  const agents = demo ?? real
  const [hover, setHover] = useState<string | null>(null)
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const agentsRef = useRef<OpsAgent[]>([])
  const hoverRef = useRef<string | null>(null)
  agentsRef.current = agents
  hoverRef.current = hover

  useEffect(() => {
    window.jarvis.opsWatch(true)
    void window.jarvis.opsSnapshot().then(setAgents)
    const off = window.jarvis.onOps(setAgents)
    return () => {
      off()
      window.jarvis.opsWatch(false)
    }
  }, [])

  useEffect(() => {
    if (!demo) return
    const t = setInterval(() => setDemo((d) => (d ? stepDemo(d) : d)), 400)
    return () => clearInterval(t)
  }, [demo !== null]) // eslint-disable-line react-hooks/exhaustive-deps

  const open = (id: string): void => {
    if (!demo) onNavigate({ type: 'session', id })
  }

  // Laço de animação (30 fps; quase parado com a janela fora de foco).
  useEffect(() => {
    const canvas = canvasRef.current!
    const wrap = wrapRef.current!
    const ctx = canvas.getContext('2d')!
    const sims = new Map<string, Sim>()
    let layout: Layout | null = null
    let layoutSig = ''
    let size = { w: 0, h: 0 }
    let raf = 0
    let last = performance.now()
    let acc = 0

    const resize = (): void => {
      const r = wrap.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      size = { w: Math.max(300, r.width), h: Math.max(300, r.height) }
      canvas.width = size.w * dpr
      canvas.height = size.h * dpr
      canvas.style.width = `${size.w}px`
      canvas.style.height = `${size.h}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      layoutSig = ''
    }
    const ro = new ResizeObserver(resize)
    ro.observe(wrap)
    resize()

    const frame = (now: number): void => {
      raf = requestAnimationFrame(frame)
      const paused = document.documentElement.classList.contains('paused') || document.hidden
      const step = paused ? 500 : 33
      acc += now - last
      last = now
      if (acc < step) return
      // Fora de foco desenha pouco, mas os agentes continuam andando no mesmo ritmo.
      const dt = Math.min(paused ? 0.6 : 0.1, acc / 1000)
      acc = 0

      const list = agentsRef.current
      const sig = list.map((a) => a.id + (a.workspaceId ?? '')).join('|') + `@${size.w}x${size.h}`
      if (sig !== layoutSig) {
        layout = buildLayout(list, size.w, size.h)
        layoutSig = sig
        for (const s of sims.values()) s.goal = '' // recalcula destinos
      }
      const L = layout!
      const slots = new Map<string, number>()
      for (const a of list) {
        const st = STATION_OF[a.state] ?? 'desk'
        const slot = slots.get(st) ?? 0
        slots.set(st, slot + 1)
        const g = goalOf(a, L, slot)
        let s = sims.get(a.id)
        if (!s) {
          s = { x: g.pt.x, y: g.pt.y, path: [], goal: g.key + slot, phase: Math.random() * 6 }
          sims.set(a.id, s)
        } else if (s.goal !== g.key + slot) {
          s.goal = g.key + slot
          s.path = route(L, s, g.pt, g.room)
        }
        // Anda em direção ao próximo ponto do caminho.
        const next = s.path[0]
        if (next) {
          const dx = next.x - s.x
          const dy = next.y - s.y
          const dist = Math.hypot(dx, dy)
          const v = 150 * dt
          if (dist <= v) {
            s.x = next.x
            s.y = next.y
            s.path.shift()
          } else {
            s.x += (dx / dist) * v
            s.y += (dy / dist) * v
          }
        }
        s.phase += dt
      }
      for (const id of [...sims.keys()]) if (!list.some((a) => a.id === id)) sims.delete(id)
      draw(ctx, L, list, sims, hoverRef.current, now / 1000)
    }
    raf = requestAnimationFrame(frame)
    ;(canvas as any).__sims = sims
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  function hit(e: React.MouseEvent): string | null {
    const r = canvasRef.current!.getBoundingClientRect()
    const x = e.clientX - r.left
    const y = e.clientY - r.top
    const sims: Map<string, Sim> = (canvasRef.current as any).__sims
    let best: string | null = null
    let bd = 22
    for (const [id, s] of sims) {
      const d = Math.hypot(s.x - x, s.y - 8 - y)
      if (d < bd) {
        bd = d
        best = id
      }
    }
    return best
  }

  const sorted = useMemo(() => [...agents].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.lastEventAt - a.lastEventAt), [agents])
  const counts = useMemo(() => {
    const c: Partial<Record<OpsState, number>> = {}
    for (const a of agents) c[a.state] = (c[a.state] ?? 0) + 1
    return c
  }, [agents])
  const active = agents.filter((a) => !['idle', 'done'].includes(a.state)).length
  const hovered = agents.find((a) => a.id === hover)

  return (
    <div className="opsview">
      <section className="panel">
        <div className="panel-header">
          Centro de operações
          {demo && <span className="ops-demo-tag">DEMONSTRAÇÃO</span>}
          <span className="count">
            {String(active).padStart(2, '0')} ATIVOS · {String(agents.length).padStart(2, '0')} AGENTES
          </span>
          <button className={`btn sm${demo ? ' primary' : ''}`} onClick={() => setDemo((d) => (d ? null : createDemo()))}>
            {demo ? '■ Sair da demonstração' : '▶ Demonstração'}
          </button>
        </div>
        <div className="ops-legend">
          {ORDER.filter((s) => s !== 'delegating').map((s) => (
            <span key={s} className={counts[s] ? 'on' : ''}>
              <i style={{ background: STATE[s].color }} />
              {STATE[s].label}
              {counts[s] ? ` ${counts[s]}` : ''}
            </span>
          ))}
        </div>
        <div
          className="ops-canvas"
          ref={wrapRef}
          onMouseMove={(e) => {
            const id = hit(e)
            setHover(id)
            const r = wrapRef.current!.getBoundingClientRect()
            setTip(id ? { x: e.clientX - r.left, y: e.clientY - r.top } : null)
          }}
          onMouseLeave={() => {
            setHover(null)
            setTip(null)
          }}
          onClick={(e) => {
            const id = hit(e)
            if (id) open(id)
          }}
          style={{ cursor: hover ? 'pointer' : 'default' }}
        >
          <canvas ref={canvasRef} />
          {agents.length === 0 && (
            <div className="ops-empty" style={{ pointerEvents: 'auto' }}>
              <h2>ESCRITÓRIO VAZIO</h2>
              <p>Nenhuma sessão do Claude ativa nos últimos 20 minutos. Quando uma sessão trabalhar — no Jarvis, no terminal ou no Claude Desktop — o agente aparece aqui.</p>
              <p style={{ marginTop: 14 }}>
                <button className="btn" onClick={() => setDemo(createDemo())}>▶ Ver demonstração</button>
              </p>
            </div>
          )}
          {hovered && tip && (
            <div className="ops-tip" style={{ left: Math.min(tip.x + 16, (wrapRef.current?.clientWidth ?? 600) - 290), top: tip.y + 14 }}>
              <div className="t">{hovered.title}</div>
              <div className="m">{hovered.projectName}{hovered.workspaceName ? ` · ${hovered.workspaceName}` : ''} · {hovered.source === 'desktop' ? 'Desktop' : 'terminal'}{hovered.inJarvis ? ' · Jarvis' : ''}</div>
              <div className="s" style={{ color: STATE[hovered.state].color }}>
                ● {STATE[hovered.state].label}{hovered.subagents ? ` · ${hovered.subagents} subagente(s)` : ''} · há {timeAgo(hovered.since).replace(/^agora$/, 'instantes')}
              </div>
              {hovered.detail && <div className="d">{hovered.detail}</div>}
              <div className="h">{demo ? 'Agente de demonstração' : 'Clique para abrir a sessão'}</div>
            </div>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          Agentes
          <span className="count">{String(agents.length).padStart(2, '0')}</span>
        </div>
        <div className="panel-body">
          {sorted.map((a) => (
            <div
              key={a.id}
              className={`ops-row${hover === a.id ? ' on' : ''}`}
              onMouseEnter={() => setHover(a.id)}
              onMouseLeave={() => setHover(null)}
              onClick={() => open(a.id)}
            >
              <span className={`ops-dot${['idle', 'done'].includes(a.state) ? '' : ' live'}`} style={{ background: STATE[a.state].color, color: STATE[a.state].color }} />
              <div className="ops-row-main">
                <div className="t">{a.title}</div>
                <div className="s">
                  <b style={{ color: STATE[a.state].color }}>{STATE[a.state].label}</b>
                  {a.detail ? ` · ${a.detail}` : ''}
                </div>
                <div className="m">
                  {a.workspaceName ?? a.projectName} · {a.source === 'desktop' ? 'Desktop' : 'terminal'}
                  {a.inJarvis ? ' · Jarvis' : ''} · {timeAgo(a.lastEventAt)}
                </div>
              </div>
            </div>
          ))}
          {agents.length === 0 && <div className="empty">Nenhum agente</div>}
        </div>
      </section>
    </div>
  )
}

// ---------------------------------------------------------------- desenho

function chamferRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: number): void {
  ctx.beginPath()
  ctx.moveTo(x + c, y)
  ctx.lineTo(x + w, y)
  ctx.lineTo(x + w, y + h - c)
  ctx.lineTo(x + w - c, y + h)
  ctx.lineTo(x, y + h)
  ctx.lineTo(x, y + c)
  ctx.closePath()
}

function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}

function draw(ctx: CanvasRenderingContext2D, L: Layout, agents: OpsAgent[], sims: Map<string, Sim>, hover: string | null, t: number): void {
  const { w, h } = L
  ctx.clearRect(0, 0, w, h)

  // Grade do piso.
  ctx.strokeStyle = 'rgba(255,255,255,0.025)'
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let x = 0; x < w; x += 28) {
    ctx.moveTo(x + 0.5, 0)
    ctx.lineTo(x + 0.5, h)
  }
  for (let y = 0; y < h; y += 28) {
    ctx.moveTo(0, y + 0.5)
    ctx.lineTo(w, y + 0.5)
  }
  ctx.stroke()

  // Corredor do saguão.
  ctx.strokeStyle = 'rgba(0,229,255,0.10)'
  ctx.setLineDash([6, 8])
  ctx.beginPath()
  ctx.moveTo(14, L.hallY)
  ctx.lineTo(w - 14, L.hallY)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.font = '10px "Share Tech Mono", monospace'
  ctx.fillStyle = 'rgba(155,158,164,0.5)'
  ctx.fillText('SAGUÃO', 18, L.hallY - 8)

  const byId = new Map(agents.map((a) => [a.id, a]))

  // Salas (workspaces).
  for (const r of L.rooms) {
    chamferRect(ctx, r.x, r.y, r.w, r.h, 12)
    ctx.fillStyle = 'rgba(23,23,25,0.75)'
    ctx.fill()
    ctx.strokeStyle = alpha(r.color.startsWith('#') ? r.color : '#00e5ff', 0.35)
    ctx.lineWidth = 1
    ctx.stroke()
    // Porta.
    ctx.fillStyle = '#0c0c0d'
    ctx.fillRect(r.x + r.w / 2 - 18, r.y + r.h - 1.5, 36, 3)
    ctx.fillStyle = alpha(r.color.startsWith('#') ? r.color : '#00e5ff', 0.9)
    ctx.font = '600 11px Orbitron, sans-serif'
    ctx.fillText(r.name, r.x + 16, r.y + 22)

    for (const [id, d] of r.desks) {
      const a = byId.get(id)
      const atDesk = a && !STATION_OF[a.state]
      const working = atDesk && ['editing', 'thinking', 'delegating', 'waiting'].includes(a!.state)
      const col = a ? STATE[a.state].color : '#6b7078'
      // Mesa em "L" e monitor.
      ctx.strokeStyle = 'rgba(255,255,255,0.12)'
      ctx.strokeRect(d.x - 26, d.y - 14, 52, 20)
      ctx.fillStyle = working ? alpha(col, 0.25 + 0.15 * Math.sin(t * 4)) : 'rgba(255,255,255,0.05)'
      ctx.fillRect(d.x - 14, d.y - 12, 28, 7)
      if (atDesk && a!.state === 'editing') {
        // Linhas de código surgindo no monitor.
        ctx.fillStyle = alpha(col, 0.9)
        for (let i = 0; i < 3; i++) {
          const lw = 4 + ((Math.sin(t * 7 + i * 2) + 1) / 2) * 14
          ctx.fillRect(d.x - 12, d.y - 11 + i * 2, lw, 1)
        }
      }
    }
  }

  // Estações compartilhadas.
  for (const s of STATIONS) {
    const p = L.stations.get(s.id)!
    const busy = agents.filter((a) => STATION_OF[a.state] === s.id).length
    chamferRect(ctx, p.x - p.w / 2, p.y - p.h / 2, p.w, p.h, 10)
    ctx.fillStyle = busy ? alpha(s.color, 0.07) : 'rgba(23,23,25,0.7)'
    ctx.fill()
    ctx.strokeStyle = alpha(s.color, busy ? 0.7 : 0.25)
    ctx.stroke()
    // Ícone animado de cada estação.
    ctx.save()
    ctx.translate(p.x, p.y + 4)
    ctx.strokeStyle = alpha(s.color, busy ? 0.9 : 0.35)
    ctx.lineWidth = 1.2
    if (s.id === 'core') {
      for (let i = 0; i < 3; i++) {
        ctx.beginPath()
        ctx.arc(0, 0, 8 + i * 6, t * (busy ? 1.5 : 0.3) * (i % 2 ? -1 : 1), t * (busy ? 1.5 : 0.3) * (i % 2 ? -1 : 1) + Math.PI * 1.2)
        ctx.stroke()
      }
    } else if (s.id === 'terminal') {
      for (let i = -1; i <= 1; i++) {
        ctx.strokeRect(i * 26 - 10, -9, 20, 15)
        if (busy) {
          ctx.fillStyle = alpha(s.color, 0.8)
          ctx.fillRect(i * 26 - 7, -6 + ((t * 8 + i * 3) % 10), 9, 1.2)
        }
      }
    } else {
      ctx.beginPath()
      ctx.moveTo(0, 12)
      ctx.lineTo(0, -6)
      ctx.stroke()
      for (let i = 1; i <= 3; i++) {
        const ph = busy ? (t * 1.2 + i * 0.33) % 1 : 0.3 * i
        ctx.strokeStyle = alpha(s.color, (busy ? 0.9 : 0.35) * (1 - ph))
        ctx.beginPath()
        ctx.arc(0, -6, 6 + ph * 20, -Math.PI * 0.8, -Math.PI * 0.2)
        ctx.stroke()
      }
    }
    ctx.restore()
    ctx.fillStyle = alpha(s.color, busy ? 0.95 : 0.5)
    ctx.font = '10px "Share Tech Mono", monospace'
    ctx.textAlign = 'center'
    ctx.fillText(s.label + (busy ? ` · ${busy}` : ''), p.x, p.y + p.h / 2 - 7)
    ctx.textAlign = 'left'
  }

  // Agentes.
  for (const a of agents) {
    const s = sims.get(a.id)
    if (!s) continue
    const col = STATE[a.state].color
    const moving = s.path.length > 0
    const bob = moving ? Math.sin(s.phase * 14) * 1.5 : Math.sin(s.phase * 2) * 0.6
    const x = s.x
    const y = s.y + bob
    const dim = a.state === 'idle'
    const hl = hover === a.id

    // Halo no chão.
    const g = ctx.createRadialGradient(x, s.y + 4, 0, x, s.y + 4, hl ? 26 : 18)
    g.addColorStop(0, alpha(col, dim ? 0.12 : 0.35))
    g.addColorStop(1, alpha(col, 0))
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.ellipse(x, s.y + 4, hl ? 26 : 18, hl ? 10 : 7, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = alpha(col, dim ? 0.25 : 0.7)
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.ellipse(x, s.y + 4, 9, 3.5, 0, 0, Math.PI * 2)
    ctx.stroke()

    // Corpo holográfico.
    ctx.fillStyle = alpha(col, dim ? 0.35 : 0.85)
    ctx.beginPath()
    ctx.moveTo(x - 6, y + 2)
    ctx.lineTo(x - 4, y - 9)
    ctx.lineTo(x + 4, y - 9)
    ctx.lineTo(x + 6, y + 2)
    ctx.closePath()
    ctx.fill()
    ctx.beginPath()
    ctx.arc(x, y - 14, 4.2, 0, Math.PI * 2)
    ctx.fill()
    if (!dim) {
      ctx.fillStyle = 'rgba(255,255,255,0.7)'
      ctx.fillRect(x - 2, y - 15, 4, 1)
    }

    // Indicador acima da cabeça.
    const hy = y - 26
    if (a.state === 'thinking') {
      ctx.strokeStyle = alpha(col, 0.9)
      ctx.beginPath()
      ctx.arc(x, hy, 5, t * 5, t * 5 + Math.PI * 1.3)
      ctx.stroke()
    } else if (a.state === 'waiting') {
      const p = (Math.sin(t * 5) + 1) / 2
      ctx.strokeStyle = alpha(col, 0.4 + p * 0.6)
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(x, hy, 6 + p * 3, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fillStyle = col
      ctx.font = 'bold 10px "Share Tech Mono", monospace'
      ctx.textAlign = 'center'
      ctx.fillText('!', x, hy + 3.5)
      ctx.textAlign = 'left'
    } else if (a.state === 'done') {
      ctx.strokeStyle = col
      ctx.lineWidth = 1.6
      ctx.beginPath()
      ctx.moveTo(x - 4, hy)
      ctx.lineTo(x - 1, hy + 3)
      ctx.lineTo(x + 5, hy - 3)
      ctx.stroke()
    } else if (a.state === 'idle') {
      ctx.fillStyle = alpha(col, 0.6)
      ctx.font = '9px "Share Tech Mono", monospace'
      ctx.fillText('z', x + 5, hy + 2 - ((t * 6) % 6))
    }
    ctx.lineWidth = 1

    // Subagentes: drones em órbita.
    for (let i = 0; i < a.subagents; i++) {
      const ang = t * 2.2 + (i * Math.PI * 2) / a.subagents
      const dx = x + Math.cos(ang) * 17
      const dy = y - 8 + Math.sin(ang) * 7
      ctx.fillStyle = alpha('#00e5ff', 0.9)
      ctx.beginPath()
      ctx.moveTo(dx, dy - 3)
      ctx.lineTo(dx + 3, dy + 2)
      ctx.lineTo(dx - 3, dy + 2)
      ctx.closePath()
      ctx.fill()
    }

    // Nome.
    const name = a.title.length > 22 ? a.title.slice(0, 21) + '…' : a.title
    ctx.font = `${hl ? '600 ' : ''}11px Rajdhani, sans-serif`
    ctx.textAlign = 'center'
    ctx.fillStyle = hl ? '#ffffff' : dim ? 'rgba(155,158,164,0.6)' : 'rgba(230,231,233,0.9)'
    ctx.fillText(name, x, s.y + 20)
    ctx.textAlign = 'left'
  }
}
