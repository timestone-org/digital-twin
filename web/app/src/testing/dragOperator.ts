/** @fileoverview 从算子库第一项开始拖动，使用同一份浏览器拖放数据在画布落件。 */
import type { VueWrapper } from '@vue/test-utils'

/**
 * 从算子库首项拖动并放置到建模画布指定位置。
 * @param wrapper 组件挂载包装器
 * @param clientX 画布放置点的横坐标
 */
export async function dragOperator(
  wrapper: VueWrapper,
  clientX = 300,
): Promise<void> {
  const dataTransfer = new DataTransfer()
  const source = wrapper.get('.dt-ml-palette__item')
  await source.trigger('dragstart', { dataTransfer })
  await wrapper.get('.dt-ml-canvas').trigger('drop', {
    dataTransfer,
    clientX,
    clientY: 200,
  })
  await source.trigger('dragend', { dataTransfer })
}
