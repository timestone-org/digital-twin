<script setup lang="ts">
/** @fileoverview OPC UA 实例详情页，提供起停控制与地址空间、会话、安全分区导航。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import type { OpcuaInstance } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtNotice, DtPageState, DtTag } from '@dt/ui'

import * as opcua from '@/api/opcua'
import PermGuard from '@/components/PermGuard.vue'
import type { AppTabItem } from '@/components/layout'
import { AppShell, AppTabNav, PageWarning } from '@/components/layout'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import InstanceStatusTag from '../components/InstanceStatusTag.vue'
import { pendingFieldLabels } from '../scripts/pendingFields'
import type { InstanceVerb } from '../scripts/useInstanceActions'
import { useInstanceActions } from '../scripts/useInstanceActions'

const route = useRoute()
const raced = useRacedFetch()

const instanceId = computed(() => String(route.params.instanceId ?? ''))
const instance = ref<OpcuaInstance | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)

const tabs = computed<AppTabItem[]>(() => {
  const base = `/tools/opcua-servers/${instanceId.value}`
  return [
    {
      key: 'nodes',
      label: '地址空间',
      icon: 'layout-grid',
      to: `${base}/nodes`,
    },
    {
      key: 'sessions',
      label: '在线会话',
      icon: 'users',
      to: `${base}/sessions`,
    },
    {
      key: 'security',
      label: '接入安全',
      icon: 'shield-check',
      to: `${base}/security`,
    },
  ]
})

const pendingLabels = computed(() =>
  pendingFieldLabels(instance.value?.pending_fields ?? []),
)
const pendingMessage = computed(() => {
  const base = '配置已保存但尚未生效，重启实例后才对上位机可见。'
  return pendingLabels.value.length
    ? base + `待生效的实例配置包括${pendingLabels.value.join('、')}。`
    : base
})

/** 加载当前 OPC UA 实例详情。 */
async function load(): Promise<void> {
  loading.value = true
  await raced.run(() => opcua.getInstance(instanceId.value), {
    ok: (result) => {
      instance.value = result
      error.value = null
    },
    fail: (caught) => {
      error.value = describeError(caught)
      instance.value = null
    },
    settled: () => (loading.value = false),
  })
}

const actions = useInstanceActions(load)
const busy = computed(() => loading.value || actions.pending.value)

/**
 * 对当前实例执行起停或重启操作。
 * @param verb 实例操作动作
 */
function act(verb: InstanceVerb): void {
  if (instance.value !== null) void actions.act(instance.value, verb)
}

watch(
  instanceId,
  (id) => {
    if (id !== '') void load()
  },
  { immediate: true },
)

onBeforeUnmount(raced.cancel)
</script>

<template>
  <AppShell
    :title="instance?.name ?? 'OPC UA 实例'"
    subtitle="实例详情"
    back-to="/tools/opcua-servers"
    back-label="返回实例列表"
  >
    <template #actions>
      <PermGuard :codes="[PERMISSION_CODES.opcuaOperate]" explain>
        <div v-if="instance" class="flex items-center gap-2">
          <DtButton
            v-if="!instance.is_running"
            size="sm"
            :disabled="busy"
            @click="act('start')"
          >
            启动
          </DtButton>
          <template v-else>
            <DtButton
              size="sm"
              variant="outline"
              :disabled="busy"
              @click="act('restart')"
            >
              重启
            </DtButton>
            <DtButton
              size="sm"
              variant="outline"
              :disabled="busy"
              @click="act('stop')"
            >
              停止
            </DtButton>
          </template>
        </div>
      </PermGuard>
    </template>

    <DtPageState
      :loading="loading && instance === null"
      :error="error"
      :empty="instance === null && !loading && error === null"
      empty-title="实例不存在"
      @retry="load()"
    >
      <div v-if="instance" class="flex h-full min-h-0 flex-col gap-4">
        <div class="flex flex-wrap items-center gap-2">
          <InstanceStatusTag
            :is-running="instance.is_running"
            :desired-state="instance.desired_state"
          />
          <DtTag mono size="sm">{{ instance.endpoint_url }}</DtTag>
          <DtTag
            v-if="instance.is_anonymous_allowed"
            intent="warning"
            size="sm"
          >
            允许匿名
          </DtTag>
          <DtTag
            v-for="policy in instance.security_policies"
            :key="policy"
            size="sm"
          >
            {{ policy }}
          </DtTag>
        </div>

        <PageWarning
          v-if="
            instance.is_running &&
            (instance.has_pending_restart || pendingLabels.length > 0)
          "
          title="实例需要重启"
          :message="pendingMessage"
        />

        <DtNotice
          v-if="instance.certificate.expires_at === null"
          intent="info"
          icon="alert-circle"
        >
          该实例还没有服务器证书，首次启动时会自签一张。私钥只写在挂载卷上，不入库。
        </DtNotice>

        <AppTabNav :items="tabs" label="实例详情分区" />

        <div class="min-h-0 flex-1 overflow-auto">
          <RouterView v-slot="{ Component }">
            <component
              :is="Component"
              :instance="instance"
              @configuration-changed="load()"
            />
          </RouterView>
        </div>
      </div>
    </DtPageState>
  </AppShell>
</template>
