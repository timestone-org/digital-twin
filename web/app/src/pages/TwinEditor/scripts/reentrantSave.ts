/** @fileoverview 孪生编辑器保存的重入保护，工具栏与助手工具共走一条保存路径。 */

/**
 * 为保存操作加重入保护；在途时复用当前保存结果，完成后若仍有未保存改动则补存一次。
 * @param start 发起一次保存
 * @param isDirty 当前文档是否仍有未落库的改动
 */
export function createReentrantSave(
  start: () => Promise<boolean>,
  isDirty: () => boolean,
): () => Promise<boolean> {
  let inFlight: Promise<boolean> | null = null

  return async function save(): Promise<boolean> {
    if (inFlight === null) {
      inFlight = start().finally(() => {
        inFlight = null
      })
      return await inFlight
    }
    const isSaved = await inFlight
    return isSaved && isDirty() ? await save() : isSaved
  }
}
