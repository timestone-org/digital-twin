<script setup lang="ts">
/** @fileoverview 声明随页面状态生效和解除的页面级警告。 */
import { DtNotice } from '@dt/ui'
import { usePageWarning } from './pageWarnings'

const props = defineProps<{ title: string; message: string }>()
const inTopbar = usePageWarning(props)
</script>

<template>
  <DtNotice v-if="!inTopbar" intent="warning" icon="alert-triangle">
    {{ message }}
  </DtNotice>
</template>
