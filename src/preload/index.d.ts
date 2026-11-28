import type { IslandApi, Note, Todo, ShelfItem, NotifyItem, NotifyListResult, ScheduleItem } from './index'

declare global {
  interface Window {
    island: IslandApi
  }
}

export type { Note, Todo, ShelfItem, NotifyItem, NotifyListResult, ScheduleItem }
