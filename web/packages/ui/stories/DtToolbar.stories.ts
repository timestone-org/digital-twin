/** @fileoverview 自适应溢出工具栏组件的展示：宽屏平铺、窄屏收纳、分组浮层与自定义插槽。 */
import type { DtToolbarItem } from '@dt/contracts'
import type { Meta, StoryObj } from '@storybook/vue3-vite'
import { ref } from 'vue'
import {
  DtButton,
  DtIconButton,
  DtNotice,
  DtSegmented,
  DtToolbar,
} from '../src'

// 工具栏示例项配置
const ITEMS: DtToolbarItem[] = [
  { id: 'mode', label: '视口模式', priority: 1, group: '视口', minWidth: 112 },
  {
    id: 'preview',
    label: '预览大屏',
    icon: 'play',
    priority: 2,
    group: '视图',
    minWidth: 36,
  },
  {
    id: 'tidy',
    label: '整理布局',
    icon: 'layout-grid',
    priority: 3,
    group: '视图',
    minWidth: 36,
  },
  {
    id: 'export',
    label: '导出 JSON',
    icon: 'download',
    priority: 4,
    group: '数据',
    minWidth: 36,
  },
  {
    id: 'help',
    label: '快捷键帮助',
    icon: 'keyboard',
    shortcut: '?',
    priority: 5,
    group: '辅助',
    minWidth: 36,
  },
]

const meta = {
  title: '布局/DtToolbar 自适应工具栏',
  component: DtToolbar,
  parameters: {
    docs: {
      description: {
        component:
          '按容器实测宽度自动将低优先级项收纳进分组浮层的单行工具栏。' +
          '常驻项放入 `#start` / `#end` 或声明 `pinned: true`；复杂控件通过 `item-<id>` 与 `overflow-<id>` 插槽定制。',
      },
    },
  },
  args: {
    items: ITEMS,
    label: '演示工具条',
    align: 'end',
    moreLabel: '更多工具',
  },
} satisfies Meta<typeof DtToolbar>

export default meta
/** 当前组件故事类型定义。 */
type Story = StoryObj<typeof meta>

export const 宽度自适应: Story = {
  render: (args) => ({
    components: { DtButton, DtIconButton, DtNotice, DtSegmented, DtToolbar },
    /** 初始化工具栏宽度与演示状态。 */
    setup() {
      const width = ref(340)
      const mode = ref('orbit')
      const lastAction = ref('')
      const modeOptions = [
        { value: 'orbit', label: '轨道' },
        { value: 'game', label: '游戏' },
      ]
      return { args, width, mode, lastAction, modeOptions }
    },
    template: `
      <div class="sb-col" style="gap: 12px; width: 100%;">
        <label class="sb-row" style="gap: 8px;">
          <span>容器宽度：{{ width }}px</span>
          <input v-model.number="width" type="range" min="180" max="640" step="10" />
        </label>
        <div
          class="sb-stage"
          :style="{ width: width + 'px', padding: '10px 12px' }"
        >
          <DtToolbar
            v-bind="args"
            :max-width="width - 24"
            @select="lastAction = $event.label"
          >
            <template #start>
              <DtIconButton size="sm" icon="undo" label="撤销" @click="lastAction = '撤销'" />
              <DtIconButton size="sm" icon="redo" label="重做" @click="lastAction = '重做'" />
            </template>
            <template #item-mode>
              <DtSegmented v-model="mode" size="sm" :options="modeOptions" aria-label="视口模式" />
            </template>
            <template #overflow-mode>
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                <span>视口模式</span>
                <DtSegmented v-model="mode" size="sm" :options="modeOptions" aria-label="视口模式" />
              </div>
            </template>
            <template #end>
              <DtButton size="sm" icon="save" @click="lastAction = '保存'">保存</DtButton>
            </template>
          </DtToolbar>
        </div>
        <DtNotice v-if="lastAction" intent="neutral">触发动作：{{ lastAction }}</DtNotice>
      </div>
    `,
  }),
}
