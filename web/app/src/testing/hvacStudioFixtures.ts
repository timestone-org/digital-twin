/** @fileoverview 房间工作流及冻结训练记录的组件测试夹具。 */
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { model, STAMP } from '@/testing/modelFixtures'
import { run } from '@/testing/modelingTemplateFixtures'
import { HVAC_TEMPLATES } from '@/pages/Modeling/Pipelines/scripts/hvacTemplates'
export const service = model({
  half_life_days: 66,
  precomputed_batch_id: 'batch-1',
})
export const room = {
  ...service.room,
  workshop: service.workshop,
  ac_unit_count: 2,
  created_at: STAMP,
  updated_at: STAMP,
}
export const workflow = {
  id: 'pipeline-1',
  name: '房间预测',
  code: 'from-an-import',
  node_count: 3,
  description: null,
  source_table_codes: [],
  created_by_name: null,
  created_at: STAMP,
  updated_at: STAMP,
}
/**
 * 构造已冻结的暖通模板训练记录夹具。
 * @param startup 是否使用启动模板，为 false 时使用停机降温模板
 * @param groups 机组运行组合列表
 */
export function frozen(startup = true, groups: string[][] = [['K11']]) {
  const graph = HVAC_TEMPLATES.find(
    (item) => item.key === (startup ? 'hvac_startup' : 'hvac_shutdown_loss'),
  )?.build()
  if (!graph) throw new Error('缺少模板')
  for (const node of graph.nodes) {
    if (node.id === 's') node.config['room_id'] = room.id
    if (startup && node.operator === 'hvac_startup_filter' && groups[0])
      node.config['running_set'] = groups[0]
  }
  return {
    ...run,
    graph,
    pipeline_id: workflow.id,
    published_version_id: 'version-1',
  }
}
export const batchList = {
  items: [],
  current: null,
  coverage: [{ running_set: ['K11'], usable_count: 3 }],
  expected_fingerprint: 'fp',
  is_stale: false,
  source_range: null,
}
export const dialogStubs = {
  teleport: true,
  transition: true,
  PlanCombination: true,
}
/**
 * 按按钮文本查找并点击按钮，等待异步更新完成。
 * @param wrapper 组件挂载包装器
 * @param label 按钮显示文本
 */
export async function clickButton(wrapper: VueWrapper, label: string) {
  const button = wrapper
    .findAll('button')
    .find((item) => item.text().trim() === label)
  if (!button) throw new Error('缺少按钮 ' + label)
  await button.trigger('click')
  await flushPromises()
}
