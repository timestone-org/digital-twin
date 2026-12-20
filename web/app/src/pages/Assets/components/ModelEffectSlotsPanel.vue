<script setup lang="ts">
/**
 * @fileoverview 模型特效编排台的插件叠加槽位列表与整体坐标对齐面板：支持重命名、排序、显隐与撤回移除。
 */
import {
  DtButton,
  DtDisclosure,
  DtIconButton,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSwitch,
  DtTag,
} from '@dt/ui'
import { ref } from 'vue'

import type {
  DraftCoordTransform,
  DraftPluginSlot,
} from '../scripts/modelEffectComposer'

const props = withDefaults(
  defineProps<{
    slots: readonly DraftPluginSlot[]
    activeSlotKey: string
    addPluginSlug: string
    addPluginOptions: readonly { value: string; label: string }[]
    coordTransform: DraftCoordTransform
    undoSlot?: DraftPluginSlot | null | undefined
    showCoordControls?: boolean | undefined
  }>(),
  { undoSlot: null, showCoordControls: true },
)

const emit = defineEmits<{
  'update:addPluginSlug': [slug: string]
  'update:activeSlotKey': [key: string]
  'update:coordTransform': [next: DraftCoordTransform]
  add: []
  remove: [key: string]
  toggle: [key: string, enabled: boolean]
  rename: [key: string, label: string]
  reorder: [key: string, direction: 'up' | 'down']
  undoRemove: []
  dismissUndo: []
}>()

const editingKey = ref('')
const editingLabel = ref('')

/**
 * 进入指定槽位的名称编辑态。
 * @param slot 目标槽位
 */
function startRename(slot: DraftPluginSlot): void {
  editingKey.value = slot.key
  editingLabel.value = slot.label
}

/** 退出槽位名称编辑态并清空输入。 */
function cancelRename(): void {
  editingKey.value = ''
  editingLabel.value = ''
}

/**
 * 提交槽位新名称并退出编辑态。
 * @param key 目标槽位标识
 */
function commitRename(key: string): void {
  const trimmed = editingLabel.value.trim()
  if (trimmed !== '') emit('rename', key, trimmed)
  cancelRename()
}

/**
 * 更新整体坐标偏移的指定轴数值。
 * @param axis 坐标轴索引
 * @param val 新偏移值
 */
function setPos(axis: 0 | 1 | 2, val: number | undefined): void {
  const pos: [number, number, number] = [...props.coordTransform.position]
  pos[axis] = val ?? 0
  emit('update:coordTransform', { ...props.coordTransform, position: pos })
}

/**
 * 更新整体坐标缩放倍率。
 * @param val 新缩放值
 */
function setScale(val: number | undefined): void {
  emit('update:coordTransform', { ...props.coordTransform, scale: val ?? 1 })
}
</script>

<template>
  <div class="flex flex-col gap-2.5">
    <section class="dt-slots-panel">
      <div class="flex items-end gap-2">
        <DtSelect
          :model-value="addPluginSlug"
          class="min-w-0 flex-1"
          label="叠加已发布特效"
          :options="addPluginOptions"
          size="sm"
          @update:model-value="emit('update:addPluginSlug', $event)"
        />
        <DtButton
          size="sm"
          icon="plus"
          :disabled="addPluginSlug === ''"
          @click="emit('add')"
        >
          添加
        </DtButton>
      </div>

      <div v-if="undoSlot != null" class="dt-slots-panel__undo" role="status">
        <DtNotice intent="warning"> 已移除「{{ undoSlot.label }}」 </DtNotice>
        <div class="flex items-center gap-1">
          <DtButton
            size="sm"
            variant="soft"
            icon="undo"
            @click="emit('undoRemove')"
          >
            撤销
          </DtButton>
          <DtIconButton
            size="sm"
            variant="ghost"
            icon="close"
            label="关闭撤销提示"
            @click="emit('dismissUndo')"
          />
        </div>
      </div>

      <div v-if="slots.length > 0" class="flex flex-col gap-1.5">
        <div
          v-for="(slot, index) in slots"
          :key="slot.key"
          class="dt-slots-panel__row"
          :class="{ 'is-active': slot.key === activeSlotKey }"
          :aria-current="slot.key === activeSlotKey ? 'true' : undefined"
        >
          <template v-if="editingKey === slot.key">
            <DtInput
              v-model="editingLabel"
              class="min-w-0 flex-1"
              size="sm"
              aria-label="槽位名称"
              @enter="commitRename(slot.key)"
            />
            <DtIconButton
              icon="check"
              label="确认槽位名称"
              variant="ghost"
              size="sm"
              @click="commitRename(slot.key)"
            />
            <DtIconButton
              icon="close"
              label="取消重命名"
              variant="ghost"
              size="sm"
              @click="cancelRename"
            />
          </template>
          <template v-else>
            <DtButton
              size="sm"
              variant="ghost"
              class="min-w-0 flex-1 justify-start!"
              @click="emit('update:activeSlotKey', slot.key)"
            >
              {{ slot.label }}
            </DtButton>
            <DtTag v-if="slot.key === activeSlotKey" size="sm" intent="info">
              当前编辑
            </DtTag>
            <DtTag mono size="sm">v{{ slot.pluginVersion }}</DtTag>
            <DtTag
              size="sm"
              :intent="slot.defaultEnabled ? 'success' : 'neutral'"
            >
              {{ slot.defaultEnabled ? '默认显示' : '默认隐藏' }}
            </DtTag>
            <DtIconButton
              icon="pencil"
              label="重命名槽位"
              variant="ghost"
              size="sm"
              @click="startRename(slot)"
            />
            <DtIconButton
              icon="arrow-up"
              label="上移效果槽位"
              variant="ghost"
              size="sm"
              :disabled="index === 0"
              @click="emit('reorder', slot.key, 'up')"
            />
            <DtIconButton
              icon="arrow-down"
              label="下移效果槽位"
              variant="ghost"
              size="sm"
              :disabled="index === slots.length - 1"
              @click="emit('reorder', slot.key, 'down')"
            />
            <DtSwitch
              :model-value="slot.defaultEnabled"
              size="sm"
              aria-label="默认启用"
              @update:model-value="emit('toggle', slot.key, $event)"
            />
            <DtIconButton
              icon="trash"
              label="移除特效"
              variant="ghost"
              intent="danger"
              size="sm"
              @click="emit('remove', slot.key)"
            />
          </template>
        </div>
      </div>
      <p v-else class="m-0 text-xs text-text-secondary">
        请选择上方任意已发布特效并点击「添加」。
      </p>
    </section>

    <section v-if="showCoordControls" class="dt-slots-panel">
      <DtDisclosure title="整体坐标微调（高级）" :default-open="false">
        <fieldset class="dt-slots-panel__coords">
          <legend class="sr-only">整体坐标偏移与缩放</legend>
          <div class="grid grid-cols-4 gap-1.5">
            <DtNumberInput
              :model-value="coordTransform.position[0]"
              label="偏移 X"
              size="sm"
              :steppers="false"
              :range="{ min: -10000, max: 10000, step: 0.1 }"
              @update:model-value="setPos(0, $event)"
            />
            <DtNumberInput
              :model-value="coordTransform.position[1]"
              label="偏移 Y"
              size="sm"
              :steppers="false"
              :range="{ min: -10000, max: 10000, step: 0.1 }"
              @update:model-value="setPos(1, $event)"
            />
            <DtNumberInput
              :model-value="coordTransform.position[2]"
              label="偏移 Z"
              size="sm"
              :steppers="false"
              :range="{ min: -10000, max: 10000, step: 0.1 }"
              @update:model-value="setPos(2, $event)"
            />
            <DtNumberInput
              :model-value="coordTransform.scale"
              label="缩放"
              size="sm"
              :steppers="false"
              :range="{ min: 0.01, max: 1000, step: 0.1 }"
              @update:model-value="setScale($event)"
            />
          </div>
        </fieldset>
      </DtDisclosure>
    </section>
  </div>
</template>

<style scoped lang="scss">
.dt-slots-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  --disclosure-pad-x: 4px;

  &__coords {
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }

  &__undo {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    background: var(--surface-base);
  }

  &__row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-base);

    &.is-active {
      border-color: var(--border-focus);
    }
  }
}
</style>
