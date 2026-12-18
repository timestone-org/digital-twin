<script setup lang="ts">
/**
 * @fileoverview 顶栏紧凑吸附设置入口：单枚带状态高亮的触发钮 + 锚定微调浮层。
 */
import { DtButton, DtPopover } from '@dt/ui'
import { computed } from 'vue'

import type { SnapConfig } from '@/features/dashboard/canvasSnap'
import SnapSettingsFields from './SnapSettingsFields.vue'

const props = defineProps<{
  snap: SnapConfig
}>()

const emit = defineEmits<{
  'set-snap': [patch: Partial<SnapConfig>]
}>()

const summary = computed(() => {
  const mode =
    props.snap.mode === 'px' ? `像素 ${props.snap.step}px` : '栅格对齐'
  const state = props.snap.enabled ? `已开启（${mode}）` : '已关闭'
  const guides = props.snap.guides ? '参考线开' : '参考线关'
  return `吸附设置：${state} · ${guides}`
})
</script>

<template>
  <DtPopover side="bottom" align="end" panel-label="吸附设置">
    <template #default="{ toggle, isOpen, panelId }">
      <DtButton
        size="sm"
        :variant="snap.enabled || isOpen ? 'soft' : 'ghost'"
        :intent="snap.enabled || isOpen ? 'primary' : 'neutral'"
        icon="magnet"
        :icon-right="isOpen ? 'chevron-up' : 'chevron-down'"
        :aria-label="summary"
        :title="summary"
        aria-haspopup="dialog"
        :aria-expanded="isOpen"
        :aria-controls="panelId"
        data-test="snap-trigger"
        @click="toggle"
      >
        吸附
      </DtButton>
    </template>

    <template #content>
      <div class="flex flex-col gap-2">
        <p class="m-0 text-xs font-semibold text-text-primary">吸附与参考线</p>
        <SnapSettingsFields :snap="snap" @set-snap="emit('set-snap', $event)" />
      </div>
    </template>
  </DtPopover>
</template>
