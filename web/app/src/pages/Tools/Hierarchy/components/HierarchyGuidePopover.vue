<script setup lang="ts">
/** @fileoverview 层级图工具栏右侧的快速上手与快捷键浮层。 */
import { DtIconButton, DtPopover } from '@dt/ui'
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
      <div class="flex flex-col gap-3 p-1 text-xs leading-relaxed">
        <strong class="text-sm">快速上手</strong>
        <p>1. 添加计量节点，在配置面板填写编号和名称。</p>
        <p>2. 从输出端口连向输入端口，或在“上下游”中搜索建立连接。</p>
        <p>3. 设置图纸宽度，生成预览后导出图片或配置。</p>
        <div class="border-t border-border-subtle pt-2 text-text-secondary">
          <p>Shift + 单击 / 拖动：多选 / 框选</p>
          <p>拖动画布空白处：平移 · 滚轮：缩放</p>
          <p>方向键：微调 · Shift + 方向键：移动 10 px</p>
          <p>Ctrl / ⌘ S：保存 · Ctrl / ⌘ Z：撤销</p>
          <p>Delete：删除选中 · Esc：取消连线</p>
        </div>
      </div>
    </template>
  </DtPopover>
</template>
