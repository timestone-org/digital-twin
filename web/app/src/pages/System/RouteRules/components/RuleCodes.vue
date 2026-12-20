<script setup lang="ts">
/**
 * @fileoverview 路由规则所需权限码展示组件。
 */
import { computed } from 'vue'
import type { MatchMode } from '@dt/contracts'
import { DtTag } from '@dt/ui'

import CodeChips from '@/pages/System/components/CodeChips.vue'

const props = defineProps<{ codes: readonly string[]; mode: MatchMode }>()

const anyMode = computed(() => props.mode === 'any' && props.codes.length > 1)
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5">
    <DtTag v-if="anyMode" intent="info" title="持有其中任意一个即可通过">
      满足其一
    </DtTag>
    <CodeChips :codes="codes" empty="任意登录用户" />
  </div>
</template>
