<script setup lang="ts">
/** @fileoverview 单条路由规则的操作按钮组，提供编辑、启停与删除入口。 */
import type { RouteRule } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtIconButton } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'

const props = defineProps<{ rule: RouteRule }>()

const emit = defineEmits<{
  edit: [rule: RouteRule]
  'toggle-enabled': [rule: RouteRule]
  remove: [rule: RouteRule]
}>()

defineOptions({ inheritAttrs: false })
</script>

<template>
  <PermGuard :codes="[PERMISSION_CODES.routeRuleManage]">
    <div v-bind="$attrs" class="flex items-center justify-end gap-1">
      <DtIconButton
        intent="primary"
        icon="pencil"
        label="编辑规则"
        @click="emit('edit', props.rule)"
      />
      <DtIconButton
        intent="primary"
        :icon="props.rule.is_enabled ? 'toggle-right' : 'toggle-left'"
        :label="props.rule.is_enabled ? '停用' : '启用'"
        @click="emit('toggle-enabled', props.rule)"
      />
      <DtIconButton
        v-if="!props.rule.is_builtin"
        intent="danger"
        icon="trash"
        label="删除规则"
        @click="emit('remove', props.rule)"
      />
    </div>
  </PermGuard>
</template>
