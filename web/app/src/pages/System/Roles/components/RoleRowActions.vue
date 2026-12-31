<script setup lang="ts">
/**
 * @fileoverview 角色操作按钮组，提供权限查看或配置、模板新建、编辑及删除入口。
 */
import { computed } from 'vue'
import type { RoleSummary } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtIconButton } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'

const props = defineProps<{ role: RoleSummary }>()

const emit = defineEmits<{
  edit: [role: RoleSummary]
  codes: [role: RoleSummary]
  clone: [role: RoleSummary]
  remove: [role: RoleSummary]
}>()

const codesLabel = computed(() =>
  props.role.is_builtin ? '查看权限' : '设置权限',
)
const codesTitle = computed(() =>
  props.role.is_builtin ? '查看权限（内置角色由系统维护）' : '设置权限',
)
</script>

<template>
  <div class="flex items-center justify-end gap-1">
    <DtIconButton
      intent="primary"
      icon="list-checks"
      :label="codesLabel"
      :tooltip="codesTitle"
      @click="emit('codes', props.role)"
    />
    <PermGuard :codes="[PERMISSION_CODES.roleManage]">
      <DtIconButton
        intent="primary"
        icon="plus"
        label="以此为模板新建角色"
        @click="emit('clone', props.role)"
      />
      <DtIconButton
        intent="primary"
        icon="pencil"
        label="编辑角色"
        @click="emit('edit', props.role)"
      />
      <DtIconButton
        v-if="!props.role.is_builtin"
        intent="danger"
        icon="trash"
        label="删除角色"
        @click="emit('remove', props.role)"
      />
    </PermGuard>
  </div>
</template>
