<script setup lang="ts">
/** @fileoverview 用户直接授予权限码数量的展示标签。 */
import { computed } from 'vue'
import { DtTag } from '@dt/ui'

const props = defineProps<{ count: number }>()

const hint = computed(() => `比角色多 ${props.count} 个直接授予的权限码`)
</script>

<template>
  <span v-if="props.count === 0" class="text-xs text-text-disabled">无</span>
  <DtTag v-else intent="info" mono :title="hint">+{{ props.count }}</DtTag>
</template>
