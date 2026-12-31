/** @fileoverview 模型管理写入后刷新当前后端页，并有界纠正已删除的末页。 */
import type { AsyncList } from '@/composables/useAsyncList'

/**
 * 刷新异步列表当前页，并在页码越界时跳回末页。
 * @param list 目标异步分页列表
 */
export async function reloadModelingPage<TRow>(
  list: AsyncList<TRow>,
): Promise<void> {
  await list.reload()
  if (list.loading.value || list.error.value !== null) return
  const { page, size } = list.pager.value
  const lastPage = Math.max(1, Math.ceil(list.total.value / size))
  if (page > lastPage) await list.goToPage(lastPage)
}
