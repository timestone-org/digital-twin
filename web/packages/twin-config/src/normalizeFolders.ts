/** @fileoverview 大纲文件夹配置的归一化、缺省标识分配与成员去重清洗。 */
import { isRecord, stringList, toArray, trimmedString } from './sanitize'
import { TWIN_FOLDER_KINDS } from './types'
import type { TwinFolderKind, TwinOutlineFolder } from './types'

/** 各类已归一化实体表的标识集合映射。 */
export type TwinFolderHosts = Readonly<
  Record<TwinFolderKind, readonly { id: string }[]>
>

/** 携带原始下标的待分配标识文件夹记录。 */
interface ParsedFolder {
  folder: TwinOutlineFolder
  rawIndex: number
}

/**
 * 解析单个文件夹对象并校验类型合法性。
 * @param raw 原始文件夹数据
 */
function parseFolder(raw: unknown): TwinOutlineFolder | null {
  if (!isRecord(raw)) return null
  const kind = TWIN_FOLDER_KINDS.find((item) => item === raw.kind)
  if (kind === undefined) return null
  return {
    id: trimmedString(raw.id),
    kind,
    name: trimmedString(raw.name),
    itemIds: stringList(raw.itemIds),
  }
}

/**
 * 为缺失标识的文件夹分配唯一且不冲突的标识。
 * @param parsed 已解析的文件夹列表
 */
function mintFolderIds(parsed: readonly ParsedFolder[]): TwinOutlineFolder[] {
  const taken = new Set(
    parsed.map(({ folder }) => folder.id).filter((id) => id !== ''),
  )
  return parsed.map(({ folder, rawIndex }) => {
    if (folder.id !== '') return folder
    let seq = rawIndex
    while (taken.has(`fold-${seq}`)) seq += 1
    const id = `fold-${seq}`
    taken.add(id)
    return { ...folder, id }
  })
}

/**
 * 幂等归一化大纲文件夹列表并剔除无效与重复成员。
 * @param raw 原始文件夹配置
 * @param hosts 已归一化的各类实体表
 */
export function normalizeFolders(
  raw: unknown,
  hosts: TwinFolderHosts,
): TwinOutlineFolder[] {
  const parsed: ParsedFolder[] = []
  toArray(raw).forEach((item, rawIndex) => {
    const folder = parseFolder(item)
    if (folder !== null) parsed.push({ folder, rawIndex })
  })
  const claimed = new Map<TwinFolderKind, Set<string>>()
  return mintFolderIds(parsed).map((folder) => {
    const valid = new Set(hosts[folder.kind].map((item) => item.id))
    const taken = claimed.get(folder.kind) ?? new Set<string>()
    claimed.set(folder.kind, taken)
    const itemIds = folder.itemIds.filter((id) => {
      if (!valid.has(id) || taken.has(id)) return false
      taken.add(id)
      return true
    })
    return { ...folder, itemIds }
  })
}
