<script setup lang="ts">
/** @fileoverview 用户列表操作按钮组，按权限展示编辑、启停、重置密码、授权与删除入口。 */
import { computed } from 'vue'
import type { UserListItem } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtIconButton } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import { useAuthStore } from '@/stores/auth'

// 展示操作区所需的任一权限码
const ANY_ACTION_CODES: readonly string[] = [
  PERMISSION_CODES.userManage,
  PERMISSION_CODES.userGrant,
  PERMISSION_CODES.userDelete,
]

const props = defineProps<{ user: UserListItem }>()

const emit = defineEmits<{
  edit: [user: UserListItem]
  'toggle-active': [user: UserListItem]
  'reset-password': [user: UserListItem]
  'assign-role': [user: UserListItem]
  'set-permissions': [user: UserListItem]
  remove: [user: UserListItem]
}>()

defineOptions({ inheritAttrs: false })

const auth = useAuthStore()
const isSelf = computed(() => auth.user?.id === props.user.id)
</script>

<template>
  <PermGuard :codes="ANY_ACTION_CODES" mode="any">
    <div v-bind="$attrs" class="flex items-center justify-end gap-1">
      <PermGuard :codes="[PERMISSION_CODES.userManage]">
        <DtIconButton
          intent="primary"
          icon="pencil"
          label="编辑资料"
          @click="emit('edit', props.user)"
        />
        <DtIconButton
          v-if="!isSelf"
          intent="primary"
          :icon="props.user.is_active ? 'toggle-right' : 'toggle-left'"
          :label="props.user.is_active ? '停用' : '启用'"
          @click="emit('toggle-active', props.user)"
        />
        <DtIconButton
          intent="primary"
          icon="key-round"
          label="重置密码"
          @click="emit('reset-password', props.user)"
        />
      </PermGuard>
      <PermGuard :codes="[PERMISSION_CODES.userGrant]">
        <DtIconButton
          v-if="!isSelf"
          intent="primary"
          icon="shield-check"
          label="改派角色"
          @click="emit('assign-role', props.user)"
        />
        <DtIconButton
          intent="primary"
          icon="list-checks"
          label="设置直权"
          @click="emit('set-permissions', props.user)"
        />
      </PermGuard>
      <PermGuard :codes="[PERMISSION_CODES.userDelete]">
        <DtIconButton
          v-if="!isSelf"
          intent="danger"
          icon="trash"
          label="删除"
          @click="emit('remove', props.user)"
        />
      </PermGuard>
    </div>
  </PermGuard>
</template>
