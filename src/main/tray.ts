import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import * as autostart from './autostart'
import type { NavRequest, SessionInfo, Workspace } from '@shared/types'

export interface TrayState {
  sessions: SessionInfo[]
  workspaces: Workspace[]
  /** Sessões com processo rodando dentro do Jarvis (chat ou terminal). */
  inJarvis: Set<string>
  /** Sessões aguardando aprovação de permissão → quantidade. */
  pending: Map<string, number>
  shortcut: string
  shortcutOk: boolean
}

interface Actions {
  state: () => TrayState
  showMain: () => void
  showPalette: () => void
  nav: (req: NavRequest) => void
}

const MAX_TITLE = 42

function label(s: SessionInfo): string {
  const t = s.title.length > MAX_TITLE ? s.title.slice(0, MAX_TITLE - 1) + '…' : s.title
  return `${t}  ·  ${s.projectName}`
}

/**
 * Ícone do reator na bandeja do GNOME (AppIndicator). No Linux o menu não é montado no clique:
 * ele é fixado com setContextMenu e reconstruído quando o estado muda (refresh).
 */
export class JarvisTray {
  private tray: Tray | null = null
  private pendingCount = 0
  private timer: NodeJS.Timeout | null = null

  constructor(private a: Actions) {}

  private icon(alert: boolean): Electron.NativeImage {
    const dir = app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources')
    return nativeImage.createFromPath(join(dir, alert ? 'trayAlert.png' : 'tray.png'))
  }

  create(): void {
    this.tray = new Tray(this.icon(false))
    this.tray.setToolTip('Jarvis WorkSpace')
    // Onde o clique simples chega (alguns painéis), abre a janela; o menu fica no clique do indicador.
    this.tray.on('click', this.a.showMain)
    this.render()
  }

  /** Pede a reconstrução do menu (agrupa chamadas próximas). */
  refresh(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.render()
    }, 300)
  }

  private render(): void {
    this.tray?.setContextMenu(this.menu())
  }

  /** Permissões aguardando o usuário: ícone com alerta, dica e item no menu. */
  setPending(count: number): void {
    if (count === this.pendingCount) return
    if (!!count !== !!this.pendingCount) this.tray?.setImage(this.icon(count > 0))
    this.pendingCount = count
    this.tray?.setToolTip(count ? `Jarvis WorkSpace — ${count} permissão(ões) aguardando` : 'Jarvis WorkSpace')
    this.refresh()
  }

  private menu(): Menu {
    const st = this.a.state()
    const byId = new Map(st.sessions.map((s) => [s.id, s]))
    const open = (id: string) => () => this.a.nav({ type: 'session', id })
    const items: MenuItemConstructorOptions[] = [
      { label: 'Abrir Jarvis', click: this.a.showMain },
      {
        label: st.shortcutOk ? `Busca rápida        ${st.shortcut}` : 'Busca rápida  (atalho indisponível)',
        click: this.a.showPalette
      }
    ]

    const pending = [...st.pending.keys()].map((id) => byId.get(id)).filter((s): s is SessionInfo => !!s)
    if (pending.length) {
      items.push({ type: 'separator' }, { label: 'PRECISA DE VOCÊ', enabled: false })
      for (const s of pending) items.push({ label: `⚠  ${label(s)}`, click: open(s.id) })
    }

    const running = st.sessions.filter((s) => (s.live || st.inJarvis.has(s.id)) && !st.pending.has(s.id))
    if (running.length) {
      items.push({ type: 'separator' }, { label: 'EM EXECUÇÃO', enabled: false })
      for (const s of running.slice(0, 8))
        items.push({ label: `${st.inJarvis.has(s.id) ? '◆' : '●'}  ${label(s)}`, click: open(s.id) })
    }

    const recent = st.sessions.filter((s) => !running.includes(s) && !st.pending.has(s.id)).slice(0, 6)
    if (recent.length) {
      items.push({ type: 'separator' }, { label: 'RECENTES', enabled: false })
      for (const s of recent) items.push({ label: label(s), click: open(s.id) })
    }

    items.push({ type: 'separator' })
    items.push({
      label: 'Workspaces',
      enabled: st.workspaces.length > 0,
      submenu: st.workspaces.map((w) => ({
        label: `${w.icon}  ${w.name}`,
        click: () => this.a.nav({ type: 'workspace', id: w.id })
      }))
    })

    items.push(
      { type: 'separator' },
      {
        label: 'Iniciar com o sistema',
        type: 'checkbox',
        enabled: app.isPackaged,
        checked: autostart.isEnabled(),
        click: (item) => autostart.setEnabled(item.checked)
      },
      { label: 'Sair do Jarvis', click: () => app.quit() }
    )
    return Menu.buildFromTemplate(items)
  }
}
