import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { shell } from 'electron'
import type { AppEntry, AutoAction, AutoResult, Routine } from '@shared/types'
import { loginShellEnv } from './shellEnv'
import { readJsonSafe, writeFileAtomic } from './fsutil'

/**
 * Automação do Linux (GNOME): abrir e fechar apps, ações do sistema e rotinas
 * (sequências de passos definidas pelo usuário).
 */

const HOME = homedir()

/** Pastas de atalhos .desktop, da mais prioritária para a menos (como o XDG define). */
function appDirs(): string[] {
  const dataHome = process.env.XDG_DATA_HOME || join(HOME, '.local', 'share')
  const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)
  return [
    ...new Set([
      join(dataHome, 'applications'),
      join(HOME, '.local', 'share', 'flatpak', 'exports', 'share', 'applications'),
      ...dataDirs.map((d) => join(d, 'applications')),
      '/var/lib/flatpak/exports/share/applications',
      '/var/lib/snapd/desktop/applications',
      '/usr/share/applications'
    ])
  ]
}

function run(cmd: string, args: string[], timeout = 30000): Promise<AutoResult> {
  return loginShellEnv().then(
    ({ env }) =>
      new Promise((resolve) => {
        execFile(cmd, args, { env, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
          resolve({ ok: !err, output: (stdout || stderr || (err ? String(err) : '')).trim() })
        )
      })
  )
}

interface DesktopApp extends AppEntry {
  file: string
  exec: string
  flatpak?: string
}

/** Lê a seção [Desktop Entry] de um .desktop. Devolve null para o que não aparece no menu. */
function parseDesktop(text: string): Record<string, string> | null {
  const out: Record<string, string> = {}
  let inEntry = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('[')) {
      if (inEntry) break
      inEntry = line === '[Desktop Entry]'
      continue
    }
    if (!inEntry || !line || line.startsWith('#')) continue
    const i = line.indexOf('=')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  if (out.Type !== 'Application' || out.NoDisplay === 'true' || out.Hidden === 'true' || !out.Exec) return null
  const desktops = (process.env.XDG_CURRENT_DESKTOP || 'GNOME').split(':')
  const only = out.OnlyShowIn?.split(';').filter(Boolean)
  const not = out.NotShowIn?.split(';').filter(Boolean)
  if (only?.length && !only.some((d) => desktops.includes(d))) return null
  if (not?.some((d) => desktops.includes(d))) return null
  return out
}

/** Nome no idioma do sistema (Name[pt_BR], Name[pt]) ou o nome padrão. */
function localizedName(e: Record<string, string>): string {
  const lang = (process.env.LANG || '').split('.')[0]
  return e[`Name[${lang}]`] || e[`Name[${lang.split('_')[0]}]`] || e.Name
}

let appsCache: { at: number; list: DesktopApp[] } | null = null

async function desktopApps(): Promise<DesktopApp[]> {
  if (appsCache && Date.now() - appsCache.at < 60_000) return appsCache.list
  const seen = new Set<string>()
  const list: DesktopApp[] = []
  for (const dir of appDirs()) {
    // O ID de um .desktop em subpasta usa "-" no lugar da "/" (spec XDG).
    async function walk(sub: string): Promise<void> {
      let entries: import('node:fs').Dirent[] = []
      try {
        entries = await fs.readdir(join(dir, sub), { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        const rel = sub ? `${sub}/${e.name}` : e.name
        if (e.isDirectory()) await walk(rel)
        else if (e.name.endsWith('.desktop')) {
          const id = rel.slice(0, -'.desktop'.length).replace(/\//g, '-')
          // A primeira pasta vence: ~/.local/share/applications sobrepõe (ou esconde) /usr/share/applications.
          if (seen.has(id)) continue
          seen.add(id)
          const file = join(dir, rel)
          const entry = parseDesktop(await fs.readFile(file, 'utf8').catch(() => ''))
          if (entry) list.push({ name: localizedName(entry), path: id, file, exec: entry.Exec, flatpak: entry['X-Flatpak'] })
        }
      }
    }
    await walk('')
  }
  list.sort((a, b) => a.name.localeCompare(b.name))
  appsCache = { at: Date.now(), list }
  return list
}

export async function listApps(): Promise<AppEntry[]> {
  return (await desktopApps()).map(({ name, path }) => ({ name, path }))
}

/** Acha o app pelo ID do .desktop ou pelo nome mostrado no menu (sem diferenciar maiúsculas). */
async function findApp(target: string): Promise<DesktopApp | undefined> {
  const t = target.trim().replace(/\.desktop$/, '')
  const apps = await desktopApps()
  const low = t.toLowerCase()
  return apps.find((a) => a.path === t) ?? apps.find((a) => a.name.toLowerCase() === low) ?? apps.find((a) => a.path.toLowerCase() === low)
}

/** Nome do executável de um Exec= (ignorando env VAR=…, códigos %f/%u e caminhos). */
function execName(exec: string): string | null {
  const tokens = exec.match(/"[^"]*"|\S+/g)?.map((t) => t.replace(/^"|"$/g, '')) ?? []
  let i = 0
  if (tokens[i] && /(^|\/)env$/.test(tokens[i])) {
    i++
    while (tokens[i] && (/^\w+=/.test(tokens[i]) || tokens[i].startsWith('-'))) i++
  }
  const bin = tokens[i]
  return bin && !bin.startsWith('%') ? bin.split('/').pop()! : null
}

async function launchApp(target: string): Promise<AutoResult> {
  const app = await findApp(target)
  if (!app) return { ok: false, output: `App não encontrado: ${target}` }
  const r = await run('gtk-launch', [app.path], 15000)
  // gtk-launch só acha .desktop nas pastas do XDG_DATA_DIRS; o gio abre pelo caminho do arquivo.
  return r.ok ? { ok: true, output: '' } : run('gio', ['launch', app.file], 15000)
}

/**
 * Fecha um app pedindo para ele sair (SIGTERM): no GNOME/Wayland não há como fechar janelas de
 * outros apps de fora, e os apps tratam o SIGTERM como "sair" (salvando a sessão, como o Firefox).
 */
async function quitApp(target: string): Promise<AutoResult> {
  const app = await findApp(target)
  if (app?.flatpak) return run('flatpak', ['kill', app.flatpak])
  const name = (app && execName(app.exec)) || target.trim()
  if (!name || name === 'flatpak') return { ok: false, output: `Não sei qual processo fecha ${target}.` }
  // O nome do processo no Linux tem no máximo 15 caracteres.
  const r = await run('pkill', ['-TERM', '-u', String(process.getuid!()), '-x', name.slice(0, 15)])
  return r.ok ? { ok: true, output: '' } : { ok: false, output: `${app?.name ?? target} não está aberto.` }
}

async function setVolume(percent: number): Promise<AutoResult> {
  // PipeWire (padrão do Ubuntu) pelo wpctl; PulseAudio pelo pactl.
  const w = await run('wpctl', ['set-volume', '@DEFAULT_AUDIO_SINK@', (percent / 100).toFixed(2)])
  if (w.ok) {
    await run('wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', percent === 0 ? '1' : '0'])
    return { ok: true, output: '' }
  }
  const p = await run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${percent}%`])
  if (p.ok) await run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', percent === 0 ? '1' : '0'])
  return p.ok ? { ok: true, output: '' } : { ok: false, output: w.output || p.output }
}

const IFACE = 'org.gnome.desktop.interface'

async function setDarkMode(mode: string): Promise<AutoResult> {
  const current = (await run('gsettings', ['get', IFACE, 'color-scheme'])).output.replace(/'/g, '')
  const dark = mode === 'on' ? true : mode === 'off' ? false : current !== 'prefer-dark'
  const r = await run('gsettings', ['set', IFACE, 'color-scheme', dark ? 'prefer-dark' : 'default'])
  if (!r.ok) return r
  // Apps GTK3 seguem o tema, não o color-scheme: no Ubuntu (Yaru) troca a variante -dark também.
  const theme = (await run('gsettings', ['get', IFACE, 'gtk-theme'])).output.replace(/'/g, '')
  if (theme.startsWith('Yaru')) {
    const base = theme.replace(/-dark$/, '')
    const next = dark ? `${base}-dark` : base
    if (next !== theme) await run('gsettings', ['set', IFACE, 'gtk-theme', next])
  }
  return { ok: true, output: '' }
}

/** Apaga a tela pelo protetor de tela do GNOME (que também bloqueia, se o bloqueio estiver ativo). */
function sleepDisplay(): Promise<AutoResult> {
  return run('gdbus', [
    'call', '--session',
    '--dest', 'org.gnome.ScreenSaver',
    '--object-path', '/org/gnome/ScreenSaver',
    '--method', 'org.gnome.ScreenSaver.SetActive', 'true'
  ])
}

/** Executa uma ação. Ações de shell só vêm de rotinas criadas pelo próprio usuário. */
export async function runAction(a: AutoAction): Promise<AutoResult> {
  switch (a.type) {
    case 'app':
      return launchApp(a.target)
    case 'quit':
      return quitApp(a.target)
    case 'url':
      if (!/^https?:\/\//.test(a.target)) return { ok: false, output: 'Só endereços http(s).' }
      await shell.openExternal(a.target)
      return { ok: true, output: '' }
    case 'folder': {
      const err = await shell.openPath(a.target.replace(/^~(?=\/|$)/, HOME))
      return { ok: !err, output: err }
    }
    case 'volume':
      return setVolume(Math.max(0, Math.min(100, Math.round(Number(a.target)))))
    case 'darkmode':
      return setDarkMode(a.target)
    case 'sleep-display':
      return sleepDisplay()
    case 'shell': {
      const { env } = await loginShellEnv()
      return new Promise((resolve) =>
        execFile(process.env.SHELL || '/bin/bash', ['-l', '-c', a.target], { env, cwd: HOME, timeout: 120000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
          resolve({ ok: !err, output: (stdout || stderr || (err ? String(err) : '')).trim() })
        )
      )
    }
    case 'wait':
      await new Promise((r) => setTimeout(r, Math.min(30000, Number(a.target) * 1000 || 0)))
      return { ok: true, output: '' }
    default:
      // Rotinas salvas podem ter tipos de passo que não existem mais.
      return { ok: false, output: `Ação não suportada: ${(a as AutoAction).type}` }
  }
}

export async function runRoutine(r: Routine, onStep?: (i: number, res: AutoResult) => void): Promise<AutoResult[]> {
  const results: AutoResult[] = []
  for (let i = 0; i < r.steps.length; i++) {
    const res = await runAction(r.steps[i])
    results.push(res)
    onStep?.(i, res)
    // Um passo que falha não impede os seguintes (ex.: app já fechado).
  }
  return results
}

/** Rotinas do usuário, salvas em routines.json no diretório de dados do Jarvis. */
export class RoutineStore {
  private routines: Routine[] = []

  constructor(private file: string) {}

  async load(): Promise<void> {
    this.routines = (await readJsonSafe<{ routines?: Routine[] }>(this.file))?.routines ?? []
  }

  list(): Routine[] {
    return this.routines
  }

  async save(r: Routine): Promise<Routine[]> {
    const i = this.routines.findIndex((x) => x.id === r.id)
    if (i >= 0) this.routines[i] = r
    else this.routines.push(r)
    await this.flush()
    return this.routines
  }

  async remove(id: string): Promise<Routine[]> {
    this.routines = this.routines.filter((r) => r.id !== id)
    await this.flush()
    return this.routines
  }

  private async flush(): Promise<void> {
    await writeFileAtomic(this.file, JSON.stringify({ version: 1, routines: this.routines }, null, 2))
  }
}
