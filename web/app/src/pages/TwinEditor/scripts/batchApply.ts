/** @fileoverview 批量配置结果的写回工具，负责整份部件配置与草稿绑定的提交及变更计数。 */
import type { BindingPayload } from '@dt/contracts'
import type { TwinConfig } from '@dt/twin-config'

import type { TwinDoc } from './twinDoc'

/**
 * 提交批量修改后的配置并返回实际变更的部件数量，无变更时不提交。
 * @param doc 当前编辑文档
 * @param next 批量修改后的配置
 */
export function applyBatchConfig(doc: TwinDoc, next: TwinConfig): number {
  const count = doc.config.value.parts.filter(
    (part) =>
      JSON.stringify(part) !==
      JSON.stringify(next.parts.find((item) => item.id === part.id)),
  ).length
  if (count > 0) doc.commit(next)
  return count
}

/**
 * 提交批量替换后的绑定并返回点位变更条数，无变更时不提交。
 * @param doc 当前编辑文档
 * @param next 替换后的完整绑定列表
 */
export function applyBatchBindings(
  doc: TwinDoc,
  next: readonly BindingPayload[],
): number {
  const count = next.filter(
    (item) =>
      doc.bindings.value.find((old) => old.id === item.id)?.nodeKey !==
      item.nodeKey,
  ).length
  if (count > 0) doc.commitBindings(next)
  return count
}
