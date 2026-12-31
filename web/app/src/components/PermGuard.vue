<script setup lang="ts">
/** @fileoverview 按权限码条件渲染插槽内容，并在无权限时支持显示回退内容或只读提示。 */
import { computed } from 'vue'

import { DtTag } from '@dt/ui'

import { useAuthStore } from '@/stores/auth'

const props = withDefaults(
  defineProps<{
    codes: readonly string[]
    mode?: 'all' | 'any'
    /** 无权限时是否显示只读提示。 */
    explain?: boolean
  }>(),
  { mode: 'all', explain: false },
)

const auth = useAuthStore()
const allowed = computed(() => auth.can(props.codes, props.mode))
</script>

<template>
  <slot v-if="allowed" />
  <slot v-else name="fallback">
    <DtTag v-if="explain" size="sm" data-test="perm-readonly">
      只读 · 当前账号仅可查看
    </DtTag>
  </slot>
</template>
