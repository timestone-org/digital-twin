/** @fileoverview 提供大纲文件夹增删改及成员移入移出的不可变纯函数。 */
import { type TwinConfig, normalizeTwinConfig } from '@dt/twin-config'

import { freshId, newEntityId } from './entityOps'
import type { TwinIdFactory } from './entityOps'
import type { TwinEntityKind } from './types'

const FOLDER_ID_PREFIX = 'fold' // 文件夹标识前缀

export const NEW_FOLDER_NAME = '新文件夹' // 新建文件夹的默认名称

/**
 * 对修改后的孪生配置执行归一化处理。
 * @param config 待归一化的配置对象
 */
function renormalize(config: unknown): TwinConfig {
  return normalizeTwinConfig(config)
}

/**
 * 新建一个空夹，追加在夹表末尾。
 * @param config 当前配置
 * @param kind 夹所属的实体段
 * @param makeId id 工厂，缺省随机
 */
export function addFolder(
  config: TwinConfig,
  kind: TwinEntityKind,
  makeId: TwinIdFactory = newEntityId,
): { config: TwinConfig; id: string } {
  const taken = new Set(config.folders.map((folder) => folder.id))
  const id = freshId(FOLDER_ID_PREFIX, taken, makeId)
  const folder = { id, kind, name: NEW_FOLDER_NAME, itemIds: [] }
  return {
    config: renormalize({ ...config, folders: [...config.folders, folder] }),
    id,
  }
}

/**
 * 重命名指定文件夹，不存在或名称未变时返回原配置。
 * @param config 当前孪生配置
 * @param id 文件夹标识
 * @param name 新文件夹名称
 */
export function renameFolder(
  config: TwinConfig,
  id: string,
  name: string,
): TwinConfig {
  const target = config.folders.find((folder) => folder.id === id)
  if (target === undefined || target.name === name.trim()) return config
  return renormalize({
    ...config,
    folders: config.folders.map((folder) =>
      folder.id === id ? { ...folder, name } : folder,
    ),
  })
}

/**
 * 删掉一个夹：只删夹对象，成员回到散行，实体一个不动。
 * @param config 当前配置
 * @param id 夹 id
 */
export function removeFolder(config: TwinConfig, id: string): TwinConfig {
  if (!config.folders.some((folder) => folder.id === id)) return config
  return renormalize({
    ...config,
    folders: config.folders.filter((folder) => folder.id !== id),
  })
}

/**
 * 将实体移入指定文件夹并从同类其它文件夹移除。
 * @param config 当前孪生配置
 * @param folderId 目标文件夹标识
 * @param itemId 待移动的实体标识
 */
export function moveIntoFolder(
  config: TwinConfig,
  folderId: string,
  itemId: string,
): TwinConfig {
  const target = config.folders.find((folder) => folder.id === folderId)
  if (target === undefined) return config
  const members: readonly { id: string }[] = config[target.kind]
  if (!members.some((member) => member.id === itemId)) return config
  const folders = config.folders.map((folder) => {
    if (folder.id === folderId) {
      const kept = folder.itemIds.filter((id) => id !== itemId)
      return { ...folder, itemIds: [...kept, itemId] }
    }
    if (folder.kind !== target.kind) return folder
    return { ...folder, itemIds: folder.itemIds.filter((id) => id !== itemId) }
  })
  return renormalize({ ...config, folders })
}

/**
 * 把一个实体从所在夹移出，回到散行；不在任何夹里时原样返回。
 * @param config 当前配置
 * @param itemId 成员实体 id
 */
export function removeFromFolder(
  config: TwinConfig,
  itemId: string,
): TwinConfig {
  if (!config.folders.some((folder) => folder.itemIds.includes(itemId))) {
    return config
  }
  return renormalize({
    ...config,
    folders: config.folders.map((folder) =>
      folder.itemIds.includes(itemId)
        ? { ...folder, itemIds: folder.itemIds.filter((id) => id !== itemId) }
        : folder,
    ),
  })
}
