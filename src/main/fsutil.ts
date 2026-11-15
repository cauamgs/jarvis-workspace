import { promises as fs } from 'node:fs'

/** Escritas em andamento por arquivo: cada nova espera a anterior terminar. */
const queues = new Map<string, Promise<void>>()
let seq = 0

/**
 * Grava um arquivo de forma atômica (temporário + rename) e em fila por arquivo — duas gravações
 * simultâneas nunca se misturam, e quem lê vê sempre o arquivo antigo inteiro ou o novo inteiro.
 */
export function writeFileAtomic(file: string, data: string): Promise<void> {
  const prev = queues.get(file) ?? Promise.resolve()
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      const tmp = `${file}.${process.pid}.${++seq}.tmp`
      await fs.writeFile(tmp, data)
      await fs.rename(tmp, file)
    })
  queues.set(file, next)
  void next.finally(() => {
    if (queues.get(file) === next) queues.delete(file)
  })
  return next
}

/**
 * Lê um JSON de dados do Jarvis. Arquivo ausente → null. Arquivo ilegível → guarda uma cópia
 * (`.corrompido-<data>`) antes de devolver null, para a próxima gravação não apagar os dados de vez.
 */
export async function readJsonSafe<T>(file: string): Promise<T | null> {
  let text: string
  try {
    text = await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
  try {
    return JSON.parse(text) as T
  } catch {
    await fs.copyFile(file, `${file}.corrompido-${new Date().toISOString().replace(/[:.]/g, '-')}`).catch(() => undefined)
    return null
  }
}
