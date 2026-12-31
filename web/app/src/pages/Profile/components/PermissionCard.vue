<script setup lang="ts">
/** @fileoverview 个人资料页的权限计数、角色来源与权限码清单。 */
import { computed, ref, watch } from 'vue'
import { DtButton, DtCard, DtTag } from '@dt/ui'

const props = defineProps<{
  stats: readonly { key: string; label: string; value: number }[]
  roleName: string
  roleCodes: readonly string[]
  directCodes: readonly string[]
  /** 权限码对应的中文名称映射。 */
  labels?: Readonly<Record<string, string>>
}>()

/** 权限标签展示数据。 */
interface PermissionBadge {
  code: string
  name: string | undefined
  source: 'role' | 'direct' | 'both'
  title: string
}

const onlyDirect = ref(false)

watch(
  () => props.directCodes.length,
  (count) => {
    if (count === 0) onlyDirect.value = false
  },
)

const items = computed<PermissionBadge[]>(() => {
  const directSet = new Set(props.directCodes)
  const seen = new Set<string>()
  const roleOnly: PermissionBadge[] = []
  const directGranted: PermissionBadge[] = []

  for (const code of props.roleCodes) {
    if (seen.has(code)) continue
    seen.add(code)
    const isBoth = directSet.has(code)
    const name = props.labels?.[code]
    const entry: PermissionBadge = {
      code,
      name,
      source: isBoth ? 'both' : 'role',
      title: isBoth ? '来自角色权限与单独授予' : '来自角色权限',
    }
    if (isBoth) directGranted.push(entry)
    else roleOnly.push(entry)
  }

  for (const code of props.directCodes) {
    if (seen.has(code)) continue
    seen.add(code)
    directGranted.push({
      code,
      name: props.labels?.[code],
      source: 'direct',
      title: '单独授予的权限',
    })
  }

  return [...directGranted, ...roleOnly]
})

const visibleItems = computed(() =>
  onlyDirect.value
    ? items.value.filter((item) => item.source !== 'role')
    : items.value,
)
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
      class="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary"
    >
      <span>
        角色权限来自
        <strong class="font-medium text-text-primary">{{ roleName }}</strong>
      </span>
      <div
        v-if="directCodes.length > 0"
        class="flex flex-wrap items-center gap-1.5"
      >
        <DtButton
          size="xs"
          :variant="onlyDirect ? 'ghost' : 'soft'"
          :intent="onlyDirect ? 'neutral' : 'primary'"
          @click="onlyDirect = false"
        >
          全部 ({{ items.length }})
        </DtButton>
        <DtButton
          size="xs"
          :variant="onlyDirect ? 'soft' : 'ghost'"
          :intent="onlyDirect ? 'warning' : 'neutral'"
          @click="onlyDirect = true"
        >
          仅看单独授予 ({{ directCodes.length }})
        </DtButton>
      </div>
    </div>

    <div class="flex flex-wrap gap-1.5">
      <DtTag
        v-for="item in visibleItems"
        :key="item.code"
        :intent="item.source === 'role' ? 'neutral' : 'warning'"
        :title="item.name ? `${item.name} · ${item.title}` : item.title"
        :data-source="item.source"
        :mono="!item.name"
      >
        <span class="inline-flex items-center gap-1">
          <span v-if="item.source !== 'role'" class="dt-perm-direct-mark">
            直权
          </span>
          <span v-if="item.name">{{ item.name }} ·</span>
          <span class="font-mono">{{ item.code }}</span>
        </span>
      </DtTag>
      <span
        v-if="visibleItems.length === 0"
        class="text-[13px] text-text-disabled"
      >
        当前账号没有任何权限码
      </span>
    </div>
  </DtCard>
</template>

<style scoped lang="scss">
.dt-perm-direct-mark {
  display: inline-block;
  padding: 0 4px;
  border-radius: var(--radius-sm);
  background: var(--state-warning);
  color: var(--text-on-emphasis);
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
}
</style>
