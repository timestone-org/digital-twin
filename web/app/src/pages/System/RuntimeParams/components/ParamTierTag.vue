<script setup lang="ts">
/** @fileoverview 运行参数生效档位徽标：表格、卡片与编辑弹窗共用。 */
import { computed } from 'vue'
import type { RuntimeParamTier } from '@dt/contracts'
import { DtTag } from '@dt/ui'

import { TIER_TEXT, tierIntent } from '../scripts/runtimeParamsMeta'

const props = defineProps<{ tier: RuntimeParamTier }>()

const meta = computed(
  () => TIER_TEXT[props.tier] ?? { label: props.tier, title: '' },
)
</script>

<template>
  <DtTag size="sm" :intent="tierIntent(tier)" :title="meta.title">
    {{ meta.label }}
  </DtTag>
</template>
