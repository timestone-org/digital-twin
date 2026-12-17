<script setup lang="ts">
/** @fileoverview 个人资料页的权限计数、角色来源与权限码清单。 */
import { computed } from 'vue'
import { DtCard, DtTag } from '@dt/ui'

const props = defineProps<{
  stats: readonly { key: string; label: string; value: number }[]
  roleName: string
  roleCodes: readonly string[]
  directCodes: readonly string[]
}>()

interface PermissionBadge {
  code: string
  source: 'role' | 'direct' | 'both'
  title: string
}

/** 合并重复的权限码：同时存在于角色与单独授予时只显示一次并注明双重来源。 */
const items = computed<PermissionBadge[]>(() => {
  const directSet = new Set(props.directCodes)
  const seen = new Set<string>()
  const result: PermissionBadge[] = []

  for (const code of props.roleCodes) {
    if (seen.has(code)) continue
    seen.add(code)
    const isBoth = directSet.has(code)
    result.push({
      code,
      source: isBoth ? 'both' : 'role',
      title: isBoth ? '来自角色权限与单独授予' : '来自角色权限',
    })
  }

  for (const code of props.directCodes) {
    if (seen.has(code)) continue
    seen.add(code)
    result.push({
      code,
      source: 'direct',
      title: '单独授予的权限',
    })
  }

  return result
})
</script>

<template>
  <DtCard title="我的权限" icon="key-round">
    <dl
      class="m-0 mb-3 grid grid-cols-3 gap-3 border-b border-border-subtle pb-3"
      aria-label="权限计数"
    >
      <div v-for="stat in stats" :key="stat.key">
        <dt class="m-0 text-2xs text-text-disabled">{{ stat.label }}</dt>
        <dd
          class="m-0 mt-0.5 text-lg font-semibold text-text-title tabular-nums"
        >
          {{ stat.value }}
        </dd>
      </div>
    </dl>

    <div
      class="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary"
    >
      <span
        >角色权限来自
        <strong class="font-medium text-text-primary">{{
          roleName
        }}</strong></span
      >
      <span v-if="directCodes.length" class="text-2xs text-text-disabled"
        >高亮标签包含单独授予的权限</span
      >
    </div>

    <div class="flex flex-wrap gap-1.5">
      <DtTag
        v-for="item in items"
        :key="item.code"
        :intent="item.source === 'role' ? 'neutral' : 'primary'"
        :title="item.title"
        :data-source="item.source"
        mono
      >
        {{ item.code }}
      </DtTag>
      <span v-if="items.length === 0" class="text-[13px] text-text-disabled">
        当前账号没有任何权限码
      </span>
    </div>
  </DtCard>
</template>
