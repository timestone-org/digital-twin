<script setup lang="ts">
/** @fileoverview 模型服务的调用方式与调用量。 */
import type { ModelCallStat, ModelDeployment } from '@dt/contracts'
import {
  DtButton,
  DtIconButton,
  DtInput,
  DtModal,
  DtNotice,
  DtSpinner,
} from '@dt/ui'
import { computed, onBeforeUnmount, ref } from 'vue'
import { copyText } from '@/utils/clipboard'
import { servingAction, taskLabel } from '../../scripts/taskPresentation'

import CallStatList from './CallStatList.vue'
import RuleResultGuide from './RuleResultGuide.vue'
import DeploymentTrial from './DeploymentTrial.vue'

const props = defineProps<{
  deployment: ModelDeployment | null
  stats: readonly ModelCallStat[]
  isLoading: boolean
  error: string | null
}>()

const emit = defineEmits<{ close: []; called: [] }>()

const endpointPath = computed(() => {
  const deployment = props.deployment
  return deployment
    ? (deployment.invoke_url ??
        `/api/v1/platform/open-models/${encodeURIComponent(deployment.code)}:${servingAction(deployment.task)}`)
    : ''
})

const endpoint = computed(() =>
  endpointPath.value ? `POST ${endpointPath.value}` : '',
)
const signatureUrl = computed(() => {
  const deployment = props.deployment
  return deployment
    ? (deployment.signature_url ??
        `/api/v1/platform/open-models/${encodeURIComponent(deployment.code)}`)
    : ''
})
const curlSnippet = computed(() =>
  endpointPath.value
    ? [
        `curl -X POST "<服务地址>${endpointPath.value}" \\`,
        '  -H "Authorization: Bearer <用户 APIKey>" \\',
        '  -H "Content-Type: application/json" \\',
        '  -d \'{"rows": [{}]}\'',
      ].join('\n')
    : '',
)
const pythonSnippet = computed(() =>
  endpointPath.value
    ? [
        'import requests',
        '',
        'resp = requests.post(',
        `    "<服务地址>${endpointPath.value}",`,
        '    headers={"Authorization": "Bearer <用户 APIKey>"},',
        '    json={"rows": [{}]},',
        '    timeout=15,',
        ')',
        'print(resp.json())',
      ].join('\n')
    : '',
)
const copiedKey = ref('')
let copyTimer = 0
/**
 * 复制指定文本并更新短暂的已复制提示状态。
 * @param key 剪贴板反馈标识
 * @param text 待复制的文本内容
 */
async function copySnippet(key: string, text: string): Promise<void> {
  if (!text) return
  if (await copyText(text)) {
    copiedKey.value = key
    window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => {
      copiedKey.value = ''
    }, 2000)
  }
}
onBeforeUnmount(() => window.clearTimeout(copyTimer))
</script>

<template>
  <DtModal
    :model-value="props.deployment !== null"
    :title="props.deployment ? `「${props.deployment.name}」的调用说明` : ''"
    width="44rem"
    @update:model-value="emit('close')"
  >
    <div class="dt-ml-keys flex flex-col gap-4">
      <div class="dt-ml-keys__line">
        <p class="dt-ml-keys__endpoint">{{ endpoint }}</p>
        <DtIconButton
          icon="copy"
          size="sm"
          variant="ghost"
          label="复制调用地址"
          :tooltip="copiedKey === 'endpoint' ? '已复制' : '复制调用地址'"
          @click="void copySnippet('endpoint', endpointPath)"
        />
      </div>
      <p v-if="props.deployment">
        模型类型：{{ taskLabel(props.deployment.task) }}。
        <template v-if="props.deployment.task === 'anomaly_detection'">
          :detect 返回 is_anomaly、score、threshold。
        </template>
        <template v-else-if="props.deployment.task === 'rule_calculation'">
          :calculate 返回结构化结果，results 中包含归集、核算、路径或诊断明细。
        </template>
        <template v-else> :predict 返回 predictions 预测结果。 </template>
        使用用户 APIKey，输入格式为 {"rows": [{…}]}，具体字段见下方输入参数。
        调用频率由接入方控制，并受本服务配额限制。
      </p>
      <RuleResultGuide v-if="props.deployment?.task === 'rule_calculation'" />

      <DtNotice intent="info">
        统一使用用户 APIKey，账号需具有 modeling:view 权限。
        每个账号在不同部署中分别计数，同账号多把 APIKey 共用配额。
      </DtNotice>
      <DtInput
        model-value="Authorization: Bearer <用户 APIKey>"
        label="请求头"
        readonly
      />
      <div class="dt-ml-keys__line">
        <p class="dt-ml-keys__endpoint">GET {{ signatureUrl }}</p>
        <DtIconButton
          icon="copy"
          size="sm"
          variant="ghost"
          label="复制签名地址"
          :tooltip="copiedKey === 'signature' ? '已复制' : '复制签名地址'"
          @click="void copySnippet('signature', signatureUrl)"
        />
      </div>

      <section v-if="curlSnippet" class="dt-ml-keys__snippets">
        <div class="dt-ml-keys__snippet-head">
          <h4 class="dt-ml-keys__title">cURL 调用示例</h4>
          <DtButton
            size="xs"
            variant="ghost"
            icon="copy"
            aria-label="复制 cURL 示例"
            @click="void copySnippet('curl', curlSnippet)"
          >
            {{ copiedKey === 'curl' ? '已复制' : '复制 cURL' }}
          </DtButton>
        </div>
        <pre class="dt-ml-keys__code"><code>{{ curlSnippet }}</code></pre>
        <div class="dt-ml-keys__snippet-head">
          <h4 class="dt-ml-keys__title">Python 调用示例</h4>
          <DtButton
            size="xs"
            variant="ghost"
            icon="copy"
            aria-label="复制 Python 示例"
            @click="void copySnippet('python', pythonSnippet)"
          >
            {{ copiedKey === 'python' ? '已复制' : '复制 Python' }}
          </DtButton>
        </div>
        <pre class="dt-ml-keys__code"><code>{{ pythonSnippet }}</code></pre>
      </section>

      <DeploymentTrial
        v-if="props.deployment"
        :deployment="props.deployment"
        @called="emit('called')"
      />

      <section>
        <h4 class="dt-ml-keys__title">近一个月的调用量</h4>
        <DtNotice v-if="props.error" intent="danger">{{
          props.error
        }}</DtNotice>
        <DtSpinner v-else-if="props.isLoading" />
        <CallStatList v-else :rows="props.stats" />
      </section>
    </div>
    <template #footer>
      <DtButton variant="ghost" @click="emit('close')">关闭</DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-ml-keys {
  &__line {
    display: flex;
    align-items: center;
    gap: 0.375rem;

    > :first-child {
      flex: 1;
      min-width: 0;
    }
  }

  &__endpoint {
    margin: 0;
    padding: 0.375rem 0.5rem;
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
    color: var(--text-title);
    font-family: var(--font-mono);
    font-size: var(--ctl-hint-fs-md);
    overflow-x: auto;
  }

  &__snippets {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }

  &__snippet-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  &__code {
    margin: 0;
    padding: 0.5rem 0.625rem;
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--ctl-hint-fs-sm);
    overflow-x: auto;
  }

  &__title {
    margin: 0 0 0.375rem;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
