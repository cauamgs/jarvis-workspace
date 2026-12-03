import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppEntry, AutoAction, NavRequest, Routine, SessionInfo, Workspace } from '@shared/types'
import { ArcReactor } from './components/ArcReactor'
import { inWorkspace, timeAgo } from './lib'
import { parseCommand, type Command } from './commands'

type Item =
  | { kind: 'open' }
  | { kind: 'cmd'; cmd: Command }
  | { kind: 'app'; app: AppEntry }
  | { kind: 'routine'; routine: Routine }
  | { kind: 'session'; s: SessionInfo; running: boolean }
  | { kind: 'ws'; ws: Workspace }
  | { kind: 'new'; label: string; cwd: string; workspaceId?: string; color?: string }

interface Group {
  title: string
  items: Item[]
}

/** Busca rápida (Ctrl+Shift+J): encontra sessões, workspaces ou começa uma sessão nova com o pedido digitado. */
export function Palette(): React.JSX.Element {
  const [sessions, setSessions] = useState<SessionInfo[]>([])
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [active, setActive] = useState<Set<string>>(new Set())
  const [apps, setApps] = useState<AppEntry[]>([])
  const [routines, setRoutines] = useState<Routine[]>([])
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  async function refresh(): Promise<void> {
    const [s, w, a, ap, r] = await Promise.all([
      window.jarvis.listSessions(),
      window.jarvis.listWorkspaces(),
      window.jarvis.chatActive(),
      window.jarvis.autoApps(),
      window.jarvis.autoRoutines()
    ])
    setSessions(s)
    setWorkspaces(w)
    setActive(new Set(a))
    setApps(ap)
    setRoutines(r)
  }

  useEffect(() => {
    void refresh()
    const offShown = window.jarvis.onPaletteShown(() => {
      setQuery('')
      setIndex(0)
      void refresh()
      requestAnimationFrame(() => input.current?.focus())
    })
    return offShown
  }, [])

  const groups = useMemo<Group[]>(() => {
    const q = query.trim().toLowerCase()
    const visible = sessions
    const isRunning = (s: SessionInfo): boolean => s.live || active.has(s.id)
    const toItem = (s: SessionInfo): Item => ({ kind: 'session', s, running: isRunning(s) })

    if (!q) {
      const running = visible.filter(isRunning)
      const recent = visible.filter((s) => !isRunning(s)).slice(0, 6)
      const groups: Group[] = [
        { title: 'AÇÕES', items: [{ kind: 'open' }] },
        { title: 'ROTINAS', items: routines.map((routine) => ({ kind: 'routine', routine }) as Item) },
        { title: 'EM EXECUÇÃO', items: running.slice(0, 6).map(toItem) },
        { title: 'RECENTES', items: recent.map(toItem) },
        { title: 'WORKSPACES', items: workspaces.map((ws) => ({ kind: 'ws', ws }) as Item) }
      ]
      return groups.filter((g) => g.items.length)
    }

    const words = q.split(/\s+/)
    const matches = (text: string): boolean => words.every((w) => text.includes(w))
    const found = visible
      .filter((s) => {
        const wsNames = workspaces.filter((w) => inWorkspace(w, s)).map((w) => w.name)
        return matches([s.title, s.projectName, s.branch ?? '', ...wsNames].join(' ').toLowerCase())
      })
      .slice(0, 7)

    // "Nova sessão com este pedido": workspaces com pasta vinculada + projetos recentes.
    const targets: Item[] = []
    const seen = new Set<string>()
    for (const ws of workspaces) {
      const cwd = ws.autoPaths[0]
      if (!cwd || seen.has(cwd)) continue
      seen.add(cwd)
      targets.push({ kind: 'new', label: ws.name, cwd, workspaceId: ws.id, color: ws.color })
    }
    for (const s of sessions) {
      if (targets.length >= 5) break
      if (seen.has(s.projectPath)) continue
      seen.add(s.projectPath)
      targets.push({ kind: 'new', label: s.projectName, cwd: s.projectPath })
    }

    const cmd = parseCommand(query, { sessions, workspaces, apps, routines })
    const nq = q.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    const plain = (x: string): string => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    const appHits = apps.filter((a) => plain(a.name).includes(nq)).sort((a, b) => Number(!plain(a.name).startsWith(nq)) - Number(!plain(b.name).startsWith(nq))).slice(0, 5)
    const routineHits = routines.filter((r) => [r.name, ...r.triggers].some((g) => plain(g).includes(nq)))
    return [
      ...(cmd ? [{ title: 'COMANDO', items: [{ kind: 'cmd', cmd } as Item] }] : []),
      { title: 'ROTINAS', items: routineHits.map((routine) => ({ kind: 'routine', routine }) as Item) },
      { title: 'APPS', items: appHits.map((app) => ({ kind: 'app', app }) as Item) },
      { title: 'SESSÕES', items: found.map(toItem) },
      { title: 'WORKSPACES', items: workspaces.filter((w) => matches(w.name.toLowerCase())).map((ws) => ({ kind: 'ws', ws }) as Item) },
      { title: 'NOVA SESSÃO COM ESTE PEDIDO', items: targets }
    ].filter((g) => g.items.length)
  }, [query, sessions, workspaces, active, apps, routines])

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups])
  const current = flat[Math.min(index, flat.length - 1)]

  useEffect(() => setIndex(0), [query])
  useEffect(() => {
    list.current?.querySelector('.p-item.on')?.scrollIntoView({ block: 'nearest' })
  }, [index])

  function run(item: Item | undefined, sendText: boolean): void {
    if (!item) return
    const text = query.trim()
    let req: NavRequest
    switch (item.kind) {
      case 'open':
        req = { type: 'show' }
        break
      case 'cmd':
        return void execute(item.cmd)
      case 'app':
        return void execute({ auto: { type: 'app', target: item.app.path }, label: `Abrir ${item.app.name}` })
      case 'routine':
        return void execute({ routine: item.routine, label: `Executar ${item.routine.name}` })
      case 'session':
        req = { type: 'session', id: item.s.id, send: sendText && text ? text : undefined }
        break
      case 'ws':
        req = { type: 'workspace', id: item.ws.id }
        break
      case 'new':
        req = { type: 'new', cwd: item.cwd, workspaceId: item.workspaceId, text: text || undefined }
        break
    }
    window.jarvis.navigate(req)
  }

  /** Executa um comando local: navegação, ação do sistema ou rotina. */
  async function execute(cmd: Command): Promise<void> {
    if ('req' in cmd) return window.jarvis.navigate(cmd.req)
    window.jarvis.hidePalette()
    if ('routine' in cmd) await window.jarvis.autoRunRoutine(cmd.routine.id)
    else await window.jarvis.autoRun(cmd.auto as AutoAction)
  }

  function onKey(e: React.KeyboardEvent): void {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIndex((i) => Math.min(i + 1, flat.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(current, e.ctrlKey)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      if (query) setQuery('')
      else window.jarvis.hidePalette()
    }
  }

  let n = -1
  return (
    <div className="palette-root" onMouseDown={(e) => e.target === e.currentTarget && window.jarvis.hidePalette()}>
      <div className="panel palette">
        <div className="p-input">
          <div className="p-reactor">
            <ArcReactor size={34} />
          </div>
          <input
            ref={input}
            autoFocus
            value={query}
            placeholder="Às suas ordens. Buscar sessão ou descrever uma tarefa…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
          />
          <span className="p-shortcut">{window.jarvis.shortcutLabel}</span>
        </div>
        <div className="p-list" ref={list}>
          {groups.map((g) => (
            <div key={g.title}>
              <div className="p-group">{g.title}</div>
              {g.items.map((item) => {
                n++
                const i = n
                return (
                  <div
                    key={i}
                    className={`p-item${current === item ? ' on' : ''}`}
                    onMouseMove={() => setIndex(i)}
                    onClick={(e) => run(item, e.ctrlKey)}
                  >
                    <ItemView item={item} hasText={!!query.trim()} />
                  </div>
                )
              })}
            </div>
          ))}
          {!flat.length && <div className="empty">Nada encontrado</div>}
        </div>
        <div className="p-foot">
          <span><b>↑↓</b> navegar</span>
          <span><b>↵</b> {current?.kind === 'new' ? 'criar e enviar' : 'abrir'}</span>
          {current?.kind === 'session' && query.trim() && <span><b>Ctrl+↵</b> enviar pedido para esta sessão</span>}
          <span className="right"><b>esc</b> fechar</span>
        </div>
      </div>
    </div>
  )
}

function ItemView({ item, hasText }: { item: Item; hasText: boolean }): React.JSX.Element {
  switch (item.kind) {
    case 'cmd':
      return (
        <>
          <span className="p-glyph">⚡</span>
          <span className="p-title">{item.cmd.label}</span>
          <span className="p-meta">comando</span>
        </>
      )
    case 'app':
      return (
        <>
          <span className="p-glyph">▣</span>
          <span className="p-title">Abrir <b>{item.app.name}</b></span>
          <span className="p-meta">app</span>
        </>
      )
    case 'routine':
      return (
        <>
          <span className="p-glyph">{item.routine.icon}</span>
          <span className="p-title">{item.routine.name}</span>
          <span className="p-meta">{item.routine.steps.length} passos</span>
        </>
      )
    case 'open':
      return (
        <>
          <span className="p-glyph">◎</span>
          <span className="p-title">Abrir Jarvis WorkSpace</span>
        </>
      )
    case 'session':
      return (
        <>
          <span className="p-glyph">{item.running ? <i className="live-dot" /> : '◇'}</span>
          <span className="p-title">{item.s.title}</span>
          <span className="p-meta">
            {item.s.projectName} · {timeAgo(item.s.lastActivityAt)}
          </span>
        </>
      )
    case 'ws':
      return (
        <>
          <span className="p-glyph" style={{ color: item.ws.color }}>{item.ws.icon}</span>
          <span className="p-title">{item.ws.name}</span>
          <span className="p-meta">workspace</span>
        </>
      )
    case 'new':
      return (
        <>
          <span className="p-glyph" style={{ color: item.color ?? 'var(--amber)' }}>+</span>
          <span className="p-title">
            Nova sessão em <b>{item.label}</b>
          </span>
          <span className="p-meta">{hasText ? 'envia o pedido' : ''}</span>
        </>
      )
  }
}
