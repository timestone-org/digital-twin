<script setup lang="ts">
/** @fileoverview 空调台账行的操作入口，按权限提供查看数据、编辑、配置与删除操作。 */
import { RouterLink } from 'vue-router'
import type { AcUnit } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtIcon, DtIconButton } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'

const props = defineProps<{ unit: AcUnit }>()

const emit = defineEmits<{
  edit: [unit: AcUnit]
  configure: [unit: AcUnit]
  remove: [unit: AcUnit]
}>()

defineOptions({ inheritAttrs: false })
</script>

<template>
  <div v-bind="$attrs" class="flex items-center justify-end gap-1">
    <PermGuard :codes="[PERMISSION_CODES.acView]">
      <RouterLink
        :to="`/hvac/ac-units/${props.unit.id}/data`"
        class="inline-flex h-8 w-8 items-center justify-center rounded-md text-accent-on-surface transition-colors hover:bg-accent-primary/10"
        aria-label="查看数据"
        title="查看数据"
      >
        <DtIcon name="activity" :size="16" />
      </RouterLink>
    </PermGuard>

    <PermGuard :codes="[PERMISSION_CODES.acManage]">
      <DtIconButton
        intent="primary"
        icon="pencil"
        label="编辑空调"
        @click="emit('edit', props.unit)"
      />
      <DtIconButton
        intent="primary"
        icon="settings"
        label="数据与达标"
        @click="emit('configure', props.unit)"
      />
      <DtIconButton
        intent="danger"
        icon="trash"
        label="删除空调"
        @click="emit('remove', props.unit)"
      />
    </PermGuard>
  </div>
</template>
