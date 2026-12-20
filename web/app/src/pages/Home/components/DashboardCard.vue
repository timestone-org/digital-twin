<script setup lang="ts">
/** @fileoverview 展示单张大屏的缩略图、状态、元信息及卡片操作菜单。 */

import { computed, ref } from 'vue'
import type { DtMenuItem } from '@dt/contracts'
import { DtButton, DtCard, DtDropdownMenu, DtSpinner, DtTag } from '@dt/ui'

import type { DashboardSummary } from '@/api/dashboardWire'
import { useAuthStore } from '@/stores/auth'
import { formatSince } from '@/utils/datetime'
import {
  CARD_ACTION_CODES,
  CARD_MENU,
  toCardMenuAction,
  type CardMenuAction,
} from '../scripts/cardActions'
import DashboardThumbnail from './DashboardThumbnail.vue'
import { aspectLabel } from '../scripts/ratioPresets'
import InlineRenameField from './InlineRenameField.vue'

const props = withDefaults(
  defineProps<{
    dashboard: DashboardSummary
    thumbnailVersion?: number
    busy?: boolean
    busyLabel?: string
  }>(),
  { thumbnailVersion: 0, busy: false, busyLabel: '处理中…' },
)

const emit = defineEmits<{
  preview: []
  share: []
  edit: []
  duplicate: []
  validate: []
  'save-as-template': []
  export: []
  delete: []
  rename: [name: string]
}>()

const auth = useAuthStore()
const isRenaming = ref(false)

// 菜单动作与事件分派
const EMIT_ACTION: Record<Exclude<CardMenuAction, 'rename'>, () => void> = {
  share: () => emit('share'),
  edit: () => emit('edit'),
  duplicate: () => emit('duplicate'),
  validate: () => emit('validate'),
  'save-as-template': () => emit('save-as-template'),
  export: () => emit('export'),
  delete: () => emit('delete'),
}

/**
 * 判断当前用户是否有权执行指定卡片动作。
 * @param action 卡片动作标识
 */
function allows(action: keyof typeof CARD_ACTION_CODES): boolean {
  const codes = CARD_ACTION_CODES[action]
  return codes.length === 0 || auth.can(codes, 'any')
}

const canEdit = computed(() => allows('edit'))

const menuItems = computed<DtMenuItem[]>(() =>
  CARD_MENU.filter((entry) => allows(entry.action)).map((entry) => ({
    value: entry.action,
    label: entry.label,
    icon: entry.icon,
    ...(entry.danger === true ? { danger: true } : {}),
  })),
)

const metaText = computed(
  () =>
    `v${props.dashboard.rowVersion} · 更新 ${formatSince(props.dashboard.updatedAt)}`,
)

const aspect = computed(() =>
  aspectLabel(props.dashboard.designWidth, props.dashboard.designHeight),
)

/**
 * 处理卡片更多操作菜单的选项选择。
 * @param item 选中的菜单项
 */
function onMenuSelect(item: DtMenuItem): void {
  const action = toCardMenuAction(item.value)
  if (action === null) return
  if (action === 'rename') {
    isRenaming.value = true
    return
  }
  EMIT_ACTION[action]()
}

/**
 * 提交内联重命名后的大屏名称。
 * @param name 新的大屏名称
 */
function onRename(name: string): void {
  isRenaming.value = false
  emit('rename', name)
}

/**
 * 在点击卡片非交互区域时触发预览。
 * @param event 鼠标点击事件
 */
function onCardClick(event: MouseEvent): void {
  if (props.busy || isRenaming.value) return
  const target = event.target
  if (
    target instanceof Element &&
    target.closest('button,a,input,[role="menuitem"]') !== null
  ) {
    return
  }
  emit('preview')
}
</script>

<template>
  <DtCard
    padding="none"
    class="group relative overflow-hidden"
    :class="{ 'pointer-events-none': busy }"
    data-test="dashboard-card"
    @click="onCardClick"
  >
    <div class="relative">
      <DashboardThumbnail
        :key="dashboard.rowVersion + '-' + props.thumbnailVersion"
        :version="dashboard.rowVersion + '-' + props.thumbnailVersion"
        :dashboard-id="dashboard.id"
        :has-thumbnail="
          props.thumbnailVersion > 0 || (dashboard.hasThumbnail ?? true)
        "
      />

      <div
        v-if="!isRenaming"
        class="absolute inset-0 flex items-center justify-center gap-2 bg-surface-overlay/70 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
      >
        <DtButton
          size="sm"
          variant="soft"
          data-test="card-preview"
          intent="primary"
          icon="eye"
          @click="emit('preview')"
        >
          预览
        </DtButton>
        <DtButton
          v-if="canEdit"
          size="sm"
          data-test="card-edit"
          variant="solid"
          intent="primary"
          icon="pencil"
          @click="emit('edit')"
        >
          编辑
        </DtButton>
      </div>

      <span
        class="pointer-events-none absolute left-2 top-2 inline-flex rounded-full bg-surface-base/85 backdrop-blur-sm"
      >
        <DtTag intent="info" data-test="card-aspect">
          {{ aspect }}
        </DtTag>
      </span>

      <span
        v-if="dashboard.isPublic"
        class="pointer-events-none absolute right-2 top-2 inline-flex rounded-full bg-surface-base/85 backdrop-blur-sm"
      >
        <DtTag intent="success">已发布</DtTag>
      </span>
    </div>

    <div class="flex items-start gap-2 p-3">
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <InlineRenameField
          v-if="isRenaming"
          :value="dashboard.name"
          label="大屏名称"
          @commit="onRename"
          @cancel="isRenaming = false"
        />
        <p v-else class="truncate text-sm font-medium text-text-primary">
          {{ dashboard.name }}
        </p>
        <p class="truncate text-2xs text-text-disabled">{{ metaText }}</p>
      </div>

      <DtDropdownMenu
        v-if="menuItems.length > 0"
        size="sm"
        label="更多操作"
        :items="menuItems"
        @select="onMenuSelect"
      />
    </div>

    <div
      v-if="busy"
      class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-surface-overlay/70"
      data-test="card-busy"
    >
      <DtSpinner :size="24" />
      <span class="text-2xs text-text-secondary">{{ busyLabel }}</span>
    </div>
  </DtCard>
</template>
