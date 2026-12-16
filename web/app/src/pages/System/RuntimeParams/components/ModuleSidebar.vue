<script setup lang="ts">
/** @fileoverview 左栏的业务模块列表卡片：展示可选参数分组与当前选中态。 */
import type { RuntimeParamSection } from '@dt/contracts'
import { DtCard, DtTag } from '@dt/ui'

import type { RuntimeGroup } from '@/config/runtimeGroups'
import ModuleSidebarItem from './ModuleSidebarItem.vue'

defineProps<{
  groups: readonly RuntimeGroup[]
  activeSection: RuntimeParamSection
}>()

const emit = defineEmits<{ select: [section: RuntimeParamSection] }>()
</script>

<template>
  <DtCard
    icon="settings-2"
    title="业务模块"
    class="flex min-h-0 flex-1 flex-col"
  >
    <template #actions>
      <DtTag v-if="groups.length !== 0" size="sm">{{ groups.length }}</DtTag>
    </template>

    <div class="relative min-h-0 flex-1">
      <nav class="absolute inset-0 overflow-y-auto" aria-label="参数分组">
        <div class="flex flex-col gap-2">
          <ModuleSidebarItem
            v-for="group in groups"
            :key="group.section"
            :group="group"
            :active="activeSection === group.section"
            @select="emit('select', group.section)"
          />
        </div>
      </nav>
    </div>
  </DtCard>
</template>
