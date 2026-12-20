<script setup lang="ts">
/** @fileoverview 点位表批量操作条，提供批量编辑、记录历史开关、删除与取消选择入口。 */
import { DtButton } from '@dt/ui'

defineProps<{
  count: number
  busy: boolean
}>()

defineEmits<{
  edit: []
  batch: [next: boolean]
  remove: []
  clear: []
}>()
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-2 rounded-md border border-accent-primary/30 bg-accent-primary/10 px-3 py-2 text-xs"
  >
    <span class="text-text-secondary">已选 {{ count }} 项</span>
    <DtButton variant="ghost" size="sm" :disabled="busy" @click="$emit('edit')"
      >批量编辑</DtButton
    >
    <span class="h-3.5 w-px bg-border-subtle" />
    <DtButton
      variant="ghost"
      size="sm"
      icon="database"
      :loading="busy"
      @click="$emit('batch', true)"
    >
      批量开启记录历史
    </DtButton>
    <DtButton
      variant="ghost"
      size="sm"
      icon="database-zap"
      :loading="busy"
      @click="$emit('batch', false)"
    >
      批量关闭记录历史
    </DtButton>
    <DtButton
      variant="ghost"
      size="sm"
      icon="trash"
      intent="danger"
      class="ml-auto"
      data-test="batch-delete-points"
      @click="$emit('remove')"
    >
      批量删除
    </DtButton>
    <span class="h-3.5 w-px bg-border-subtle" />
    <DtButton variant="ghost" size="sm" @click="$emit('clear')">
      取消选择
    </DtButton>
  </div>
</template>
