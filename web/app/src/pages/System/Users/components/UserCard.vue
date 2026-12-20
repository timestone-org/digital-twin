<script setup lang="ts">
/** @fileoverview 用户列表卡片视图项，展示账号关键信息并转发操作事件。 */
import { computed } from 'vue'
import type { UserListItem } from '@dt/contracts'
import { DtCard, DtTag } from '@dt/ui'

import { formatDateTime } from '@/utils/datetime'
import { INACTIVE_CARD_VARS } from '../../scripts/cardVars'
import DirectGrantTag from './DirectGrantTag.vue'
import UserRowActions from './UserRowActions.vue'

const props = defineProps<{ user: UserListItem }>()

const emit = defineEmits<{
  edit: [user: UserListItem]
  'toggle-active': [user: UserListItem]
  'reset-password': [user: UserListItem]
  'assign-role': [user: UserListItem]
  'set-permissions': [user: UserListItem]
  remove: [user: UserListItem]
}>()

const cardStyle = computed(() =>
  props.user.is_active ? undefined : INACTIVE_CARD_VARS,
)
</script>

<template>
  <DtCard padding="sm" class="user-card flex flex-col" :style="cardStyle">
    <template #header>
      <div class="flex w-full min-w-0 items-start justify-between gap-2">
        <div class="min-w-0">
          <h2
            class="m-0 truncate font-display text-sm font-semibold text-text-title"
            :title="props.user.username"
          >
            {{ props.user.username }}
          </h2>
          <p
            class="m-0 truncate text-2xs text-text-disabled"
            :title="props.user.full_name ?? undefined"
          >
            {{ props.user.full_name || '未填写姓名' }}
          </p>
        </div>
        <DtTag
          class="shrink-0"
          size="md"
          :intent="props.user.is_active ? 'success' : 'danger'"
        >
          {{ props.user.is_active ? '已启用' : '已停用' }}
        </DtTag>
      </div>
    </template>

    <dl class="m-0 mb-3 grid grid-cols-2 gap-x-4 gap-y-2 last:mb-0">
      <div class="min-w-0">
        <dt class="text-3xs text-text-disabled">角色</dt>
        <dd class="m-0 mt-1 min-w-0 truncate">
          <DtTag
            class="max-w-full"
            :title="props.user.role.name"
            :intent="props.user.role.is_builtin ? 'primary' : 'neutral'"
          >
            <span class="min-w-0 truncate">{{ props.user.role.name }}</span>
          </DtTag>
        </dd>
      </div>
      <div class="min-w-0">
        <dt class="text-3xs text-text-disabled">直权</dt>
        <dd class="m-0 mt-1">
          <DirectGrantTag :count="props.user.direct_permission_count" />
        </dd>
      </div>
      <div class="min-w-0">
        <dt class="text-3xs text-text-disabled">邮箱</dt>
        <dd
          class="m-0 mt-1 truncate text-xs text-text-secondary"
          :title="props.user.email"
        >
          {{ props.user.email }}
        </dd>
      </div>
      <div class="min-w-0">
        <dt class="text-3xs text-text-disabled">最近登录</dt>
        <dd
          class="m-0 mt-1 text-xs"
          :class="
            props.user.last_login_at === null
              ? 'text-text-disabled'
              : 'font-mono text-text-secondary'
          "
        >
          {{ formatDateTime(props.user.last_login_at, '从未登录') }}
        </dd>
      </div>
    </dl>

    <UserRowActions
      class="mt-auto border-t border-border-subtle pt-2"
      :user="props.user"
      @edit="emit('edit', $event)"
      @toggle-active="emit('toggle-active', $event)"
      @reset-password="emit('reset-password', $event)"
      @assign-role="emit('assign-role', $event)"
      @set-permissions="emit('set-permissions', $event)"
      @remove="emit('remove', $event)"
    />
  </DtCard>
</template>
