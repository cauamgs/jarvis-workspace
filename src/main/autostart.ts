import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * Iniciar com o sistema: um .desktop em ~/.config/autostart (padrão XDG, lido pelo GNOME no login).
 * O mesmo arquivo é criado pelo `npm run install:app` quando o usuário escolhe essa opção.
 */

const FILE = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'autostart', 'jarvis-workspace.desktop')

/** Argumento para abrir só na bandeja, sem mostrar a janela (usado no login). */
export const HIDDEN_ARG = '--hidden'

export function isEnabled(): boolean {
  if (!existsSync(FILE)) return false
  const text = readFileSync(FILE, 'utf8')
  return !/^Hidden\s*=\s*true/m.test(text) && !/^X-GNOME-Autostart-enabled\s*=\s*false/m.test(text)
}

/** Comando que abre este executável: o AppImage (se for o caso) ou o binário instalado. */
function launchCommand(): string {
  const bin = process.env.APPIMAGE || process.execPath
  return `"${bin.replace(/(["`$\\])/g, '\\$1')}" ${HIDDEN_ARG}`
}

export function setEnabled(on: boolean): void {
  if (!on) {
    rmSync(FILE, { force: true })
    return
  }
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(
    FILE,
    [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Jarvis WorkSpace',
      'Comment=Central de comando para sessões do Claude Code',
      `Exec=${launchCommand()}`,
      'Icon=jarvis-workspace',
      'Terminal=false',
      'X-GNOME-Autostart-enabled=true',
      ''
    ].join('\n')
  )
}
