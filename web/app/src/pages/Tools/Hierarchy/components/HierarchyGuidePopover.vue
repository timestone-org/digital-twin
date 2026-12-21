<script setup lang="ts">
/** @fileoverview 层级图工具栏右侧的快速上手与快捷键浮层。 */
import { DtIconButton, DtPopover } from '@dt/ui'

// 快速上手步骤说明
const STEPS = [
  '添加计量节点，在配置面板填写编号和名称。',
  '从输出端口连向输入端口，或在“上下游”中搜索建立连接。',
  '设置图纸宽度，生成预览后导出图片或配置。',
]

// 常用画布快捷键清单
const SHORTCUTS = [
  { keys: 'Shift + 单击 / 拖动', desc: '多选 / 框选节点' },
  { keys: '拖动空白 / 滚轮', desc: '平移画布 / 缩放' },
  { keys: '方向键 / Shift + 方向键', desc: '微调 1 px / 移动 10 px' },
  { keys: 'Ctrl / ⌘ S · Z', desc: '保存 / 撤销' },
  { keys: 'Delete · Esc', desc: '删除选中 / 取消连线' },
]
</script>

<template>
  <DtPopover align="end" panel-label="层级图操作指南">
    <template #default="{ toggle, isOpen }">
      <DtIconButton
        icon="circle-question"
        label="操作指南"
        :pressed="isOpen"
        @click="toggle"
      />
    </template>
    <template #content>
      <div class="guide-panel flex flex-col gap-3 p-1 text-xs leading-relaxed">
        <section class="flex flex-col gap-1.5">
          <h4 class="m-0 text-sm font-semibold text-text-title">快速上手</h4>
          <ol class="m-0 flex list-none flex-col gap-1.5 p-0">
            <li
              v-for="(step, index) in STEPS"
              :key="step"
              class="flex items-start gap-2 text-text-secondary"
            >
              <span class="guide-step">{{ index + 1 }}</span>
              <span class="min-w-0 flex-1">{{ step }}</span>
            </li>
          </ol>
        </section>

        <section
          class="flex flex-col gap-1.5 border-t border-border-subtle pt-2.5"
        >
          <h4 class="m-0 text-xs font-semibold text-text-secondary">
            快捷键与手势
          </h4>
          <dl class="guide-keys m-0">
            <template v-for="item in SHORTCUTS" :key="item.keys">
              <dt class="font-mono text-text-primary">{{ item.keys }}</dt>
              <dd class="m-0 text-text-secondary">{{ item.desc }}</dd>
            </template>
          </dl>
        </section>
      </div>
    </template>
  </DtPopover>
</template>

<style scoped lang="scss">
.guide-panel {
  width: min(22rem, 84vw);
}

.guide-step {
  display: inline-grid;
  width: 18px;
  height: 18px;
  flex: none;
  place-items: center;
  border-radius: var(--radius-pill);
  background: rgba(var(--accent-primary-rgb), 0.14);
  color: var(--accent-on-surface);
  font-size: var(--font-size-caption);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.guide-keys {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 4px 12px;
  align-items: baseline;
}
</style>
