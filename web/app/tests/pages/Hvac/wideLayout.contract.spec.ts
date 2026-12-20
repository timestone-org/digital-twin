/** @fileoverview 验证空调模型详情与预测工作台主容器及全部子面板遵循宽屏全宽布局约定。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 空调模型详情与预测工作台涉及的页面与子面板相对路径
const HVAC_LAYOUT_FILES: readonly string[] = [
  'app/src/pages/Hvac/ModelDetail/index.vue',
  'app/src/pages/Hvac/ModelDetail/components/PublicationPanel.vue',
  'app/src/pages/Hvac/ModelDetail/components/ShutdownLossPanel.vue',
  'app/src/pages/Hvac/ModelDetail/components/TrainingSchedulePanel.vue',
  'app/src/pages/Hvac/ModelDetail/components/WorkflowBindingPanel.vue',
  'app/src/pages/Hvac/PredictionStudio/index.vue',
  'app/src/pages/Hvac/PredictionStudio/components/RoomServices.vue',
  'app/src/pages/Hvac/PredictionStudio/components/RoomTrainingPanel.vue',
  'app/src/pages/Hvac/PredictionStudio/components/RoomWorkflows.vue',
]

/** 校验空调模型详情与预测工作台在 1080p 与 4K 宽屏下不硬编码收窄外层容器。 */
describe('空调页面宽屏铺满布局契约', () => {
  /** 验证全部相关页面与子面板不含有 max-w-6xl 或 max-w-[100rem] 左对齐限宽类。 */
  it.each(HVAC_LAYOUT_FILES)('%s 不硬编码容器限宽类', (relativePath) => {
    const content = readFileSync(join(process.cwd(), relativePath), 'utf8')
    expect(content).not.toMatch(/\bmax-w-6xl\b/)
    expect(content).not.toContain('max-w-[100rem]')
  })
})
