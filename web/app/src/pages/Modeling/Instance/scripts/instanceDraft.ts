/** @fileoverview 实例配置草稿上改一个节点的一项参数。 */
import type { EditorState } from './instanceState'

/**
 * 将指定节点的参数项写入配置草稿。
 * @param state 编辑器状态
 * @param node 目标节点 ID
 * @param key 参数字段名
 * @param value 新的参数值
 */
export function changeDraft(
  state: EditorState,
  node: string,
  key: string,
  value: unknown,
): void {
  const configuration = state.parsed.value.value
  if (configuration)
    state.draft.value = JSON.stringify(
      {
        nodes: {
          ...configuration.nodes,
          [node]: { ...configuration.nodes[node], [key]: value },
        },
      },
      null,
      2,
    )
}
