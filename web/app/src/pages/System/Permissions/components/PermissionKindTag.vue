<script setup lang="ts">
/** @fileoverview 权限档位标签，通过颜色、文字和图标展示权限级别。 */
import { computed } from 'vue'
import type { DtIntent, PermissionKind } from '@dt/contracts'
import { DtIcon, DtTag } from '@dt/ui'

// 权限档位的文案、色意与图标映射
const KIND_META: Record<
  PermissionKind,
  { label: string; intent: DtIntent; icon: string }
> = {
  view: { label: '查看', intent: 'neutral', icon: 'eye' },
  manage: { label: '管理', intent: 'primary', icon: 'pencil' },
  operate: { label: '操作', intent: 'warning', icon: 'activity' },
  admin: { label: '高危', intent: 'danger', icon: 'alert-triangle' },
}

const props = defineProps<{ kind: PermissionKind; size?: 'sm' | 'md' }>()

const meta = computed(() => KIND_META[props.kind])
const tagSize = computed<'sm' | 'md'>(() => props.size ?? 'sm')
const iconPx = computed(() => (tagSize.value === 'md' ? 12 : 10))
</script>

<template>
  <DtTag :intent="meta.intent" :size="tagSize">
    <DtIcon :name="meta.icon" :size="iconPx" />{{ meta.label }}
  </DtTag>
</template>
