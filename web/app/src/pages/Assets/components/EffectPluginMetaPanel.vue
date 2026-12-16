<script setup lang="ts">
/**
 * @fileoverview 特效插件版本治理（发布/弃用/停用/删除）与清单元信息面板。
 */
import type { EffectPluginDetail, EffectPluginVersion } from '@dt/contracts'
import { DtButton, DtTag } from '@dt/ui'

import { formatDateTime } from '@/utils/datetime'
import { formatSize } from '@/utils/filesize'
import {
  CATEGORY_LABELS,
  RUNTIME_LABELS,
  STATUS_META,
} from '../scripts/effectPluginHelpers'

defineProps<{
  mode: 'versions' | 'info'
  detail: EffectPluginDetail
  activeVersion: EffectPluginVersion | null
  canManagePlugins: boolean
  busy: boolean
}>()

const emit = defineEmits<{
  action: [kind: 'publish' | 'deprecate' | 'disable' | 'delete']
  selectVersion: [version: string]
}>()
</script>

<template>
  <div v-if="mode === 'versions'" class="flex flex-col gap-2.5">
    <div
      v-for="ver in detail.versions"
      :key="ver.id"
      role="button"
      tabindex="0"
      class="dt-plugin-meta__ver"
      :class="{ 'is-active': ver.version === activeVersion?.version }"
      :aria-current="
        ver.version === activeVersion?.version ? 'true' : undefined
      "
      @click="
        ver.version !== activeVersion?.version &&
        emit('selectVersion', ver.version)
      "
      @keydown.enter.prevent="
        ver.version !== activeVersion?.version &&
        emit('selectVersion', ver.version)
      "
      @keydown.space.prevent="
        ver.version !== activeVersion?.version &&
        emit('selectVersion', ver.version)
      "
    >
      <div class="flex flex-wrap items-center gap-1.5">
        <DtTag mono>v{{ ver.version }}</DtTag>
        <DtTag :intent="STATUS_META[ver.status].intent" size="sm">
          {{ STATUS_META[ver.status].label }}
        </DtTag>
        <DtTag size="sm">{{ RUNTIME_LABELS[ver.runtime] }}</DtTag>
        <DtTag size="sm">{{ ver.referenceCount }} 处引用</DtTag>
      </div>
      <p v-if="ver.releaseNotes" class="m-0 text-xs text-text-secondary">
        {{ ver.releaseNotes }}
      </p>
      <p class="m-0 text-xs text-text-disabled">
        {{ formatSize(ver.packageSizeBytes) }} ·
        {{ formatDateTime(ver.createdAt) }} · {{ ver.createdBy }}
      </p>
      <div
        v-if="
          canManagePlugins &&
          detail.source !== 'builtin' &&
          ver.version === activeVersion?.version
        "
        class="flex flex-wrap gap-1.5 pt-1"
        @click.stop
      >
        <DtButton
          v-if="ver.status === 'draft'"
          size="sm"
          icon="check"
          :loading="busy"
          @click="emit('action', 'publish')"
        >
          发布为正式版
        </DtButton>
        <DtButton
          v-if="ver.status === 'published'"
          size="sm"
          variant="outline"
          :loading="busy"
          @click="emit('action', 'deprecate')"
        >
          标记弃用
        </DtButton>
        <DtButton
          v-if="ver.status !== 'disabled'"
          size="sm"
          variant="outline"
          intent="warning"
          :loading="busy"
          @click="emit('action', 'disable')"
        >
          停用
        </DtButton>
        <DtButton
          size="sm"
          variant="ghost"
          intent="danger"
          icon="trash"
          :title="
            ver.referenceCount > 0
              ? `正被 ${ver.referenceCount} 份模型特效引用，点击可查看具体占用明细`
              : '删除此版本'
          "
          :loading="busy"
          @click="emit('action', 'delete')"
        >
          删除版本
        </DtButton>
      </div>
    </div>
  </div>

  <dl v-else class="dt-plugin-meta__facts">
    <dt>技术标识</dt>
    <dd class="font-mono text-xs">{{ detail.slug }}</dd>
    <dt>分类 / 运行时</dt>
    <dd>
      {{ CATEGORY_LABELS[detail.category] }} ·
      {{ RUNTIME_LABELS[detail.runtime] }}
    </dd>
    <dt>来源</dt>
    <dd>{{ detail.source === 'builtin' ? '系统内置' : '自定义导入' }}</dd>
    <dt>作者 / 许可</dt>
    <dd>
      {{ activeVersion?.manifest.author || '未填写' }} /
      {{ activeVersion?.manifest.license || '未填写' }}
    </dd>
    <dt>入口文件</dt>
    <dd class="font-mono text-xs">{{ activeVersion?.entryFile }}</dd>
    <dt>校验和</dt>
    <dd class="break-all font-mono text-xs">{{ activeVersion?.checksum }}</dd>
    <dt>包内文件</dt>
    <dd>
      <ul class="m-0 list-none p-0 text-xs">
        <li
          v-for="f in activeVersion?.files ?? []"
          :key="f.path"
          class="font-mono"
        >
          {{ f.path }}（{{ formatSize(f.sizeBytes) }}）
        </li>
      </ul>
    </dd>
  </dl>
</template>

<style scoped lang="scss">
.dt-plugin-meta__ver {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--border-focus);
    outline-offset: 2px;
  }

  &.is-active {
    border-color: var(--border-focus);
    background: var(--surface-base);
  }
}

.dt-plugin-meta__facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 8px 14px;
  margin: 0;
  padding: 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  font-size: var(--font-size-body);

  dt {
    color: var(--text-secondary);
  }

  dd {
    margin: 0;
  }
}
</style>
