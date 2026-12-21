<script setup lang="ts">
/**
 * @fileoverview 样式工作台快捷键速查弹窗，按节点或连线模式分组展示常用视图、
 * 直操、矢量取点与编辑快捷键。
 */
import { DtButton, DtModal } from '@dt/ui'
import { computed } from 'vue'

/** 快捷键速查分组定义。 */
interface ShortcutGroup {
  title: string
  items: readonly { keys: string; desc: string }[]
}

// 节点样式工作台快捷键分组
const NODE_GROUPS: readonly ShortcutGroup[] = [
  {
    title: '画布与视图',
    items: [
      { keys: '+ / - / 滚轮', desc: '放大或缩小工作台画布' },
      { keys: '0', desc: '重置画布缩放与居中' },
      { keys: '中键拖动', desc: '平移工作台画布' },
      { keys: 'G / O', desc: '切换背景网格 / 轮廓与引脚叠加层' },
    ],
  },
  {
    title: '图元选择与重叠穿透',
    items: [
      {
        keys: '点击小图元内部',
        desc: '被外层大图元盖住时自动优先选中内层小图元',
      },
      { keys: '同点再单击', desc: '重叠处逐层穿透切换下层图元' },
      { keys: 'Alt 悬停 / 点击', desc: '透视下层轮廓并立即穿透选中拖动' },
      { keys: '右键重叠处', desc: '打开重叠图层菜单精准切换、透视或解锁' },
      {
        keys: '拖边框 / 顶栏把柄',
        desc: '直接拖动当前选中图元（即使被上层完全遮挡）',
      },
      { keys: 'L', desc: '锁定/解锁选中图元（锁定后点击与拖动直接透传下层）' },
    ],
  },
  {
    title: '图元直操与图层',
    items: [
      { keys: '方向键 / Shift+方向键', desc: '按 1px / 10px 精调图元位置' },
      { keys: '拖动时按住 Alt', desc: '临时关闭磁吸与参考线对齐' },
      { keys: '[ / ]', desc: '上移或下移选中图元层级' },
      { keys: 'H', desc: '切换选中图元显隐（录制态仅写入补丁）' },
      { keys: 'V / P', desc: '切换选择工具 / 引脚点选工具' },
    ],
  },
  {
    title: '矢量取点与多边形顶点',
    items: [
      { keys: '左键点击', desc: '取点模式下依次添加折点（Alt 关吸附）' },
      { keys: '右键点击', desc: '取点模式撤销上一点 / 普通模式删除顶点' },
      { keys: '双击 / Enter / Esc', desc: '完成并退出画布取点模式' },
    ],
  },
  {
    title: '通用编辑',
    items: [
      { keys: '⌘Z / ⌘⇧Z', desc: '撤销 / 重做（与 2D 主画布共用撤销栈）' },
      { keys: '⌘C / ⌘V / ⌘D', desc: '复制 / 粘贴 / 再制选中图元' },
      { keys: '⌘S / Esc / ?', desc: '保存 / 退回上一层焦点 / 打开本速查' },
    ],
  },
]

// 连线样式工作台快捷键分组
const EDGE_GROUPS: readonly ShortcutGroup[] = [
  {
    title: '预览舞台与视图',
    items: [
      { keys: '+ / - / 滚轮', desc: '放大或缩小连线预览舞台' },
      { keys: '0', desc: '重置缩放与演示节点位置' },
      { keys: '拖动演示节点', desc: '自由调整起终点位置，实时核对拐角与箭头' },
      { keys: 'G', desc: '切换背景网格' },
    ],
  },
  {
    title: '通用编辑',
    items: [
      { keys: '⌘Z / ⌘⇧Z', desc: '撤销 / 重做（与 2D 主画布共用撤销栈）' },
      { keys: '⌘S / Esc / ?', desc: '保存 / 关闭弹窗 / 打开本速查' },
    ],
  },
]

const props = defineProps<{
  open: boolean
  mode: 'node' | 'edge'
}>()

const emit = defineEmits<{
  'update:open': [open: boolean]
}>()

const groups = computed(() =>
  props.mode === 'edge' ? EDGE_GROUPS : NODE_GROUPS,
)
</script>

<template>
  <DtModal
    :model-value="open"
    :title="mode === 'edge' ? '连线样式工作台快捷键' : '节点样式工作台快捷键'"
    description="输入框或下拉获得焦点时，单键快捷键会自动让位以避免误触。"
    width="34rem"
    @update:model-value="emit('update:open', $event)"
  >
    <div data-test="studio-shortcut-help" class="flex flex-col gap-3">
      <section
        v-for="group in groups"
        :key="group.title"
        class="flex flex-col gap-1.5"
      >
        <h4 class="text-xs font-medium text-text-secondary">
          {{ group.title }}
        </h4>
        <ul class="flex flex-col gap-1">
          <li
            v-for="item in group.items"
            :key="item.keys"
            class="flex items-center justify-between gap-3 rounded border border-border-subtle bg-surface-sunken px-2.5 py-1.5 text-xs"
          >
            <span class="text-text-primary">{{ item.desc }}</span>
            <kbd
              class="shrink-0 rounded border border-border-default bg-surface-panel px-1.5 py-0.5 font-mono text-2xs text-text-secondary"
            >
              {{ item.keys }}
            </kbd>
          </li>
        </ul>
      </section>
    </div>

    <template #footer>
      <DtButton
        variant="outline"
        intent="neutral"
        data-test="studio-shortcut-help-close"
        @click="emit('update:open', false)"
      >
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>
