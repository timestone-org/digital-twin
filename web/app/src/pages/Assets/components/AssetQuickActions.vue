<script setup lang="ts">
/** @fileoverview 素材列表与画廊共用的引用和下载操作。 */
import { DtIconButton } from '@dt/ui'

const emit = defineEmits<{ copy: []; download: [] }>()
</script>

<template>
  <DtIconButton
    variant="ghost"
    intent="neutral"
    size="sm"
    icon="copy"
    label="复制引用"
    @click="emit('copy')"
  />
  <DtIconButton
    variant="ghost"
    intent="neutral"
    size="sm"
    icon="download"
    label="下载原件"
    @click="emit('download')"
  />
</template>
