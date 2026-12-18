<script setup lang="ts">
/** @fileoverview 西门子 S7 DB 块批量建点的管理权限入口。 */
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton } from '@dt/ui'
import PermGuard from '@/components/PermGuard.vue'

defineEmits<{ open: [] }>()
</script>

<template>
  <PermGuard :codes="[PERMISSION_CODES.collectManage]">
    <DtButton variant="outline" size="sm" @click="$emit('open')">
      从 DB 块批量生成
    </DtButton>
  </PermGuard>
</template>
