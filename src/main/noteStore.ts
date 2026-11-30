import { app, ipcMain } from 'electron'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Note } from '../shared/types'

export type { Note }

interface StoreShape {
  notes: Note[]
}

const EMPTY: StoreShape = { notes: [] }

/** 单条上限：随手记是「一句想法」，不是长文；超长截断，避免一条把 UI 和文件撑坏 */
export const MAX_NOTE_LEN = 2000

let file: string

function load(): StoreShape {
  try {
    const raw = readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw) as Partial<StoreShape>
    if (!Array.isArray(parsed.notes)) return { ...EMPTY }
    const notes = parsed.notes.filter(
      (n): n is Note =>
        !!n &&
        typeof n === 'object' &&
        typeof n.id === 'string' &&
        typeof n.text === 'string' &&
        typeof n.createdAt === 'number'
    )
    return { notes }
  } catch {
    return { ...EMPTY }
  }
}

function save(data: StoreShape): void {
  writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 把导入的便签合并进本机列表（SPEC-data-backup-notes）。
 *
 * 两条去重规则，任一命中即跳过：
 * 1. 同 id（重复导入同一份备份）；
 * 2. 同正文（换机器后 id 不同但内容相同）。
 * 其余追加到末尾，写盘后返回合并后的全量列表。
 * 与 mergeTodos / mergeSchedule 同一套约定：合并必须走这里，不要直接写文件。
 */
export function mergeNotes(incoming: Note[]): { list: Note[]; added: number; skipped: number } {
  const data = load()
  const seenIds = new Set(data.notes.map((n) => n.id))
  const seenTexts = new Set(data.notes.map((n) => n.text))
  let added = 0
  let skipped = 0
  for (const n of incoming) {
    if (seenIds.has(n.id) || seenTexts.has(n.text)) {
      skipped += 1
      continue
    }
    data.notes.push(n)
    seenIds.add(n.id)
    seenTexts.add(n.text)
    added += 1
  }
  if (added > 0) save(data)
  return { list: data.notes, added, skipped }
}

/**
 * 随手记存储（SPEC-quick-notes）：JSON 文件持久化在 userData 目录，通过 IPC 供渲染进程读写。
 * 与 todoStore 同一套约定：每次操作整份读改写、返回最新全量列表、写失败不抛给界面。
 */
export function setupNoteStore(): void {
  file = join(app.getPath('userData'), 'notes.json')
  mkdirSync(app.getPath('userData'), { recursive: true })

  ipcMain.handle('notes:list', (): Note[] => load().notes)

  ipcMain.handle('notes:add', (_e, text: unknown): Note[] => {
    const t = String(text ?? '').trim().slice(0, MAX_NOTE_LEN)
    if (!t) return load().notes
    const data = load()
    data.notes.push({ id: newId(), text: t, createdAt: Date.now(), pinned: false })
    save(data)
    return data.notes
  })

  // 编辑正文（SPEC-quick-notes-polish）：不改 createdAt，空串视为取消
  ipcMain.handle('notes:edit', (_e, payload: unknown): Note[] => {
    const { id, text } = (payload ?? {}) as { id?: string; text?: string }
    const t = String(text ?? '').trim().slice(0, MAX_NOTE_LEN)
    if (id && t) {
      const data = load()
      const item = data.notes.find((n) => n.id === id)
      if (item) item.text = t
      save(data)
    }
    return load().notes
  })

  // 置顶开关（SPEC-quick-notes-polish）：排序在渲染层做，这里只翻转落盘
  ipcMain.handle('notes:toggle-pin', (_e, id: unknown): Note[] => {
    const data = load()
    const item = data.notes.find((n) => n.id === id)
    if (item) item.pinned = !item.pinned
    save(data)
    return data.notes
  })

  ipcMain.handle('notes:remove', (_e, id: unknown): Note[] => {
    const data = load()
    data.notes = data.notes.filter((n) => n.id !== id)
    save(data)
    return data.notes
  })
}
