/** @fileoverview 工作台最近选中项目的读取与保存能力。 */
import { STORAGE_KEYS } from '@/config/storage'

/** 读取上次选中的项目标识；无记录或不可用时返回 null。 */
export function readLastProject(): string | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.lastProject)
    return raw === null || raw.trim() === '' ? null : raw
  } catch {
    return null
  }
}

/**
 * 保存当前选中的项目标识。
 * @param projectId 项目标识，传 null 表示清除记录
 */
export function writeLastProject(projectId: string | null): void {
  try {
    if (projectId === null) localStorage.removeItem(STORAGE_KEYS.lastProject)
    else localStorage.setItem(STORAGE_KEYS.lastProject, projectId)
    // eslint-disable-next-line no-empty
  } catch {}
}
