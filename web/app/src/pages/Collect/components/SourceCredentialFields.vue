<script setup lang="ts">
/** @fileoverview 数据源凭据表单字段，提供用户名、密码与清空已存密码控制。 */
import { DtField, DtInput, DtSwitch } from '@dt/ui'

defineProps<{
  isEdit: boolean
  /** 是否已保存过密码。 */
  hasCredential: boolean
}>()

const username = defineModel<string>('username', { required: true })
const credential = defineModel<string>('credential', { required: true })
const isCleared = defineModel<boolean>('isCleared', { required: true })
</script>

<template>
  <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
    <DtField label="用户名">
      <DtInput v-model="username" placeholder="匿名连接可留空" />
    </DtField>
    <DtField
      label="密码"
      :hint="isEdit ? '留空保持原密码。' : '只以密文入库，任何接口都不会回它。'"
    >
      <DtInput
        v-model="credential"
        type="password"
        :disabled="isCleared"
        :placeholder="isEdit ? '留空表示不修改' : '匿名连接可留空'"
      />
    </DtField>
  </div>

  <DtField v-if="isEdit && hasCredential" label="清空密码">
    <DtSwitch v-model="isCleared" label="清除已保存的密码" />
  </DtField>
</template>
