import { promises as fs } from 'node:fs'
import type { OpsAgent, OpsState, SessionInfo, Workspace } from '@shared/types'
import { summarizeInput } from './indexer'

/**
 * Centro de operações: estado ao vivo de cada sessão ativa do Claude (o que está fazendo agora),
 * deduzido do fim do transcript de cada uma. Só roda enquanto a tela do escritório está aberta.
 */

const TAIL_START = 256 * 1024
/** Sessão sem atividade há mais que isso (e sem processo vivo) sai do escritório. */
const RECENT_MS = 20 * 60 * 1000
/** "Concluído" vira "ocioso" depois disso. */
const DONE_MS = 3 * 60 * 1000

interface Tracked {
  file: string
  offset: number
  state: OpsState
  detail: string
  tool?: string
  since: number
  lastEventAt: number
  /** Ferramentas em andamento (id → nome) — Agent/Task contam como subagentes. */
  pending: Map<string, string>
  /** Começou a ler no meio do arquivo: a primeira linha pode estar cortada. */
  fresh: boolean
  /** Última ação concluída — continua visível por alguns segundos (ações rápidas sumiriam entre leituras). */
  recent?: { state: OpsState; detail: string; tool?: string; endedAt: number }
}

/** Tempo mínimo que uma ação fica na tela, para o agente chegar à estação. */
const LINGER_MS = 3000
const ACTION: OpsState[] = ['reading', 'editing', 'running', 'web']

function stateFor(tool: string): OpsState {
  if (/^(Read|Grep|Glob|NotebookRead|LS)$/.test(tool) || /__(buscar_conversas|ler_conversa|memoria_workspace|contexto_projeto|quem_alterou)$/.test(tool))
    return 'reading'
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return 'editing'
  if (/^(Bash|Monitor|BashOutput|KillShell)$/.test(tool) || /__(estado_ambiente|logs_container)$/.test(tool)) return 'running'
  if (/^(WebFetch|WebSearch)$/.test(tool) || tool.startsWith('mcp__claude-in-chrome') || tool.startsWith('mcp__Claude_Browser')) return 'web'
  if (/^(Agent|Task)$/.test(tool)) return 'delegating'
  return 'thinking'
}

const base = (p: string): string => p.split('/').pop() || p

function detailFor(tool: string, input: any): string {
  const s = summarizeInput(input)
  if (/^(Read|Edit|Write|MultiEdit|NotebookEdit)$/.test(tool) && typeof input?.file_path === 'string') return base(input.file_path)
  if (/^(Agent|Task)$/.test(tool)) return String(input?.description ?? 'subagente')
  if (tool.startsWith('mcp__')) return tool.split('__').slice(2).join('__') + (s ? ` · ${s}` : '')
  return s
}

export class OpsTracker {
  private tracked = new Map<string, Tracked>()
  private timer: NodeJS.Timeout | null = null
  private last = ''
  private busy = false

  constructor(
    private ctx: {
      sessions: () => SessionInfo[]
      workspaces: () => Workspace[]
      /** Sessões com chat aberto no Jarvis. */
      jarvisChats: () => Set<string>
      /** Pedidos de permissão em aberto nos chats do Jarvis. */
      pendingPermission: (id: string) => boolean
      emit: (agents: OpsAgent[]) => void
    }
  ) {}

  /** Liga/desliga o acompanhamento (a tela do escritório avisa quando abre e fecha). */
  setActive(on: boolean): void {
    if (on && !this.timer) {
      this.last = ''
      void this.tick()
      this.timer = setInterval(() => void this.tick(), 1200)
    } else if (!on && this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  async snapshot(): Promise<OpsAgent[]> {
    await this.tick(true)
    return this.agents()
  }

  private candidates(): SessionInfo[] {
    const chats = this.ctx.jarvisChats()
    const now = Date.now()
    return this.ctx
      .sessions()
      .filter((s) => s.filePath && (s.live || chats.has(s.id) || now - s.lastActivityAt < RECENT_MS))
  }

  private async tick(quiet = false): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const list = this.candidates()
      const ids = new Set(list.map((s) => s.id))
      for (const id of [...this.tracked.keys()]) if (!ids.has(id)) this.tracked.delete(id)
      for (const s of list) await this.read(s).catch(() => undefined)
      if (quiet) return
      const agents = this.agents()
      const sig = JSON.stringify(agents.map((a) => [a.id, a.state, a.detail, a.subagents, a.live, a.workspaceId, a.title]))
      if (sig !== this.last) {
        this.last = sig
        this.ctx.emit(agents)
      }
    } finally {
      this.busy = false
    }
  }

  /** Lê o que foi acrescentado ao transcript desde a última vez. */
  private async read(s: SessionInfo): Promise<void> {
    const st = await fs.stat(s.filePath)
    let t = this.tracked.get(s.id)
    if (!t || t.file !== s.filePath || st.size < t.offset) {
      t = { file: s.filePath, offset: Math.max(0, st.size - TAIL_START), state: 'idle', detail: '', since: s.lastActivityAt, lastEventAt: s.lastActivityAt, pending: new Map(), fresh: st.size > TAIL_START }
      this.tracked.set(s.id, t)
    }
    if (st.size === t.offset) return
    const fh = await fs.open(s.filePath, 'r')
    try {
      const len = st.size - t.offset
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, t.offset)
      let text = buf.toString('utf8')
      const lastNl = text.lastIndexOf('\n')
      if (lastNl < 0) return
      text = text.slice(0, lastNl)
      t.offset += Buffer.byteLength(text, 'utf8') + 1
      const lines = text.split('\n')
      if (t.fresh) lines.shift()
      t.fresh = false
      for (const line of lines) this.apply(t, line)
    } finally {
      await fh.close()
    }
  }

  private apply(t: Tracked, line: string): void {
    if (!line.startsWith('{"') || (!line.includes('"type":"assistant"') && !line.includes('"type":"user"'))) return
    let d: any
    try {
      d = JSON.parse(line)
    } catch {
      return
    }
    if (d.isSidechain === true || d.isMeta) return
    const at = Date.parse(d.timestamp) || Date.now()
    const content = d.message?.content
    const set = (state: OpsState, detail: string, tool?: string): void => {
      if (ACTION.includes(t.state) && state !== t.state) t.recent = { state: t.state, detail: t.detail, tool: t.tool, endedAt: Date.now() }
      if (state !== t.state) t.since = at
      t.state = state
      t.detail = detail
      t.tool = tool
      t.lastEventAt = at
    }

    if (d.type === 'assistant' && Array.isArray(content)) {
      const uses = content.filter((c: any) => c?.type === 'tool_use')
      for (const u of uses) {
        t.pending.set(u.id, u.name)
        set(stateFor(u.name), detailFor(u.name, u.input), u.name)
      }
      if (!uses.length) {
        const stop = d.message?.stop_reason
        if (d.isApiErrorMessage || d.message?.model === '<synthetic>') {
          t.pending.clear()
          const txt = content.find((c: any) => c?.type === 'text')?.text ?? 'erro'
          set('done', `erro: ${String(txt).slice(0, 80)}`)
        } else if (stop && stop !== 'tool_use') {
          t.pending.clear()
          const txt = content.find((c: any) => c?.type === 'text')?.text ?? ''
          set('done', String(txt).replace(/\s+/g, ' ').slice(0, 90))
        } else if (t.state !== 'thinking' && !t.pending.size) set('thinking', 'pensando')
        else t.lastEventAt = at
      }
    } else if (d.type === 'user') {
      if (Array.isArray(content) && content.some((c: any) => c?.type === 'tool_result')) {
        for (const c of content) if (c?.type === 'tool_result') t.pending.delete(c.tool_use_id)
        // Ação recusada ou com erro não fica "rodando" na tela.
        const failed = content.some((c: any) => c?.type === 'tool_result' && c.is_error)
        // Ainda há ferramentas rodando (ex.: subagentes em paralelo) → mantém; senão o modelo volta a pensar.
        if (t.pending.size) {
          const [, name] = [...t.pending].pop()!
          set(stateFor(name), t.detail, name)
        } else {
          set('thinking', 'analisando o resultado')
          if (failed) t.recent = undefined
        }
      } else {
        const txt = typeof content === 'string' ? content : Array.isArray(content) ? content.find((c: any) => c?.type === 'text')?.text ?? '' : ''
        if (txt && !/^<(local-command|command-|system-reminder)/.test(txt)) {
          t.pending.clear()
          set('thinking', 'lendo o pedido')
        }
      }
    }
  }

  private agents(): OpsAgent[] {
    const now = Date.now()
    const chats = this.ctx.jarvisChats()
    const wss = this.ctx.workspaces()
    const out: OpsAgent[] = []
    for (const s of this.candidates()) {
      const t = this.tracked.get(s.id)
      if (!t) continue
      let state = t.state
      let detail = t.detail
      if (state === 'thinking' && t.recent && now - t.recent.endedAt < LINGER_MS) {
        state = t.recent.state
        detail = t.recent.detail
      }
      if (this.ctx.pendingPermission(s.id)) {
        state = 'waiting'
        detail = 'aguardando sua permissão'
      } else if (state === 'done' && now - t.lastEventAt > DONE_MS) state = 'idle'
      // Processo morto no meio de uma ação (fechado, interrompido) → ocioso.
      else if (state !== 'done' && state !== 'idle' && !s.live && !chats.has(s.id) && now - t.lastEventAt > 90_000) state = 'idle'
      const ws = wss.find((w) => w.sessionIds.includes(s.id) || w.autoPaths.some((p) => s.projectPath === p || s.projectPath.startsWith(p + '/')))
      out.push({
        id: s.id,
        title: s.title,
        projectName: s.projectName,
        source: s.source,
        workspaceId: ws?.id,
        workspaceName: ws?.name,
        color: ws?.color,
        state,
        detail: state === 'idle' ? '' : detail,
        tool: state === t.state ? t.tool : t.recent?.tool,
        since: t.since,
        lastEventAt: t.lastEventAt,
        subagents: [...t.pending.values()].filter((n) => n === 'Agent' || n === 'Task').length,
        live: s.live || chats.has(s.id),
        inJarvis: chats.has(s.id)
      })
    }
    return out.sort((a, b) => a.id.localeCompare(b.id))
  }
}
