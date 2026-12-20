<script setup lang="ts">
/**
 * @fileoverview 路由规则状态标签组组件，展示启用状态与内置标识。
 */
import type { RouteRule } from '@dt/contracts'
import { DtTag } from '@dt/ui'

withDefaults(defineProps<{ rule: RouteRule; emphasis?: boolean }>(), {
  emphasis: false,
})
</script>

<template>
  <span class="flex shrink-0 items-center gap-1.5">
    <DtTag
      :intent="rule.is_enabled ? 'success' : 'danger'"
      :size="emphasis ? 'md' : 'sm'"
    >
      {{ rule.is_enabled ? '已启用' : '已停用' }}
    </DtTag>
    <DtTag
      v-if="rule.is_builtin"
      intent="primary"
      title="由系统维护。下次同步将覆盖手动修改。"
    >
      内置
    </DtTag>
  </span>
</template>
