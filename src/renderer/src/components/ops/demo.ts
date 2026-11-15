import type { OpsAgent, OpsState } from '@shared/types'

/**
 * Modo demonstração do centro de operações: agentes fictícios que passam pelos estados sozinhos,
 * só na interface (não chama o Claude nem lê sessões).
 */

const ROOMS = [
  { id: 'demo-plat', name: 'Plataforma', color: '#7c8cff' },
  { id: 'demo-site', name: 'Site & Marketing', color: '#ff9ccf' },
  { id: 'demo-mobile', name: 'App Mobile', color: '#3dffb0' }
]

const PEOPLE: { title: string; project: string; room: number }[] = [
  { title: 'API de pagamentos', project: 'payments-api', room: 0 },
  { title: 'Migração do banco', project: 'core-db', room: 0 },
  { title: 'Refatorar autenticação', project: 'auth-service', room: 0 },
  { title: 'Landing page nova', project: 'site', room: 1 },
  { title: 'Campanha de e-mail', project: 'marketing', room: 1 },
  { title: 'Tela de checkout', project: 'mobile-app', room: 2 },
  { title: 'Testes de integração', project: 'mobile-app', room: 2 }
]

const DETAILS: Record<OpsState, string[]> = {
  reading: ['schema.prisma', 'routes.ts', 'README.md', 'buscando "useAuth"', 'package.json', 'checkout.tsx'],
  editing: ['payment.service.ts', 'Hero.tsx', 'migrations/0042.sql', 'auth.middleware.ts', 'Checkout.tsx', 'styles.css'],
  running: ['npm test', 'npm run build', 'docker compose up -d', 'git status', 'npx prisma migrate dev', 'pytest -q'],
  web: ['documentação do Stripe', 'pesquisando "react native pix"', 'changelog do Next.js', 'MDN: fetch'],
  delegating: ['revisar o código', 'escrever testes', 'investigar bug no login'],
  thinking: ['pensando', 'analisando o resultado', 'planejando os próximos passos'],
  waiting: ['aguardando sua permissão'],
  done: ['Pronto: testes passando.', 'Feito, deploy de preview no ar.', 'Concluído. Mandei o resumo.'],
  idle: ['']
}

const pick = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)]

interface Script {
  next: number
  steps: number
}
const scripts = new Map<string, Script>()

export function createDemo(): OpsAgent[] {
  const now = Date.now()
  scripts.clear()
  return PEOPLE.map((p, i) => {
    const id = `demo-${i}`
    const state: OpsState = i % 3 === 0 ? 'idle' : 'thinking'
    scripts.set(id, { next: now + 800 + i * 700, steps: 0 })
    return {
      id,
      title: p.title,
      projectName: p.project,
      source: i % 2 ? 'desktop' : 'cli',
      workspaceId: ROOMS[p.room].id,
      workspaceName: ROOMS[p.room].name,
      color: ROOMS[p.room].color,
      state,
      detail: DETAILS[state][0],
      since: now,
      lastEventAt: now,
      subagents: 0,
      live: true,
      inJarvis: false
    }
  })
}

/** Próximo estado de um agente: alterna pensar ↔ agir, às vezes pede permissão, e termina depois de alguns passos. */
function nextState(cur: OpsState, steps: number): OpsState {
  if (cur === 'done') return 'idle'
  if (cur === 'idle') return 'thinking'
  if (cur === 'waiting') return 'editing'
  if (cur !== 'thinking') return 'thinking'
  if (steps > 6 + Math.random() * 4) return 'done'
  const r = Math.random()
  return r < 0.07 ? 'waiting' : r < 0.3 ? 'reading' : r < 0.52 ? 'editing' : r < 0.72 ? 'running' : r < 0.86 ? 'web' : 'delegating'
}

const DURATION: Record<OpsState, [number, number]> = {
  thinking: [1500, 3000],
  reading: [3500, 6000],
  editing: [4000, 8000],
  running: [4000, 8000],
  web: [4000, 7000],
  delegating: [7000, 11000],
  waiting: [6000, 9000],
  done: [5000, 8000],
  idle: [3000, 9000]
}

export function stepDemo(list: OpsAgent[]): OpsAgent[] {
  const now = Date.now()
  let changed = false
  const out = list.map((a) => {
    const sc = scripts.get(a.id)
    if (!sc || now < sc.next) return a
    changed = true
    const state = nextState(a.state, sc.steps)
    sc.steps = state === 'idle' ? 0 : sc.steps + 1
    const [lo, hi] = DURATION[state]
    sc.next = now + lo + Math.random() * (hi - lo)
    return {
      ...a,
      state,
      detail: pick(DETAILS[state]),
      subagents: state === 'delegating' ? 1 + Math.floor(Math.random() * 3) : 0,
      since: now,
      lastEventAt: now
    }
  })
  return changed ? out : list
}
