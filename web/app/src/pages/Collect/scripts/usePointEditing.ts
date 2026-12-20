/** @fileoverview 管理点位新增、编辑、写值与导出流程的弹窗状态与提交编排。 */
import { ref, type Ref } from 'vue'
import type {
  CollectPoint,
  CollectPointItemInput,
  CollectPointUpdateInput,
} from '@dt/contracts'

import type { PointOps } from './usePointOps'

/** 点位编辑编排上下文。 */
interface Ctx {
  ops: PointOps
  reload: () => Promise<void>
  formOpen: Ref<boolean>
  editing: Ref<CollectPoint | null>
  writeOpen: Ref<boolean>
  writing: Ref<CollectPoint | null>
  exporting: Ref<boolean>
  writeBusy: Ref<boolean>
  formBusy: Ref<boolean>
}

/** 点位编辑流程对外暴露的状态与操作接口。 */
export interface PointEditing {
  formOpen: Ref<boolean>
  editing: Ref<CollectPoint | null>
  writeOpen: Ref<boolean>
  writing: Ref<CollectPoint | null>
  importOpen: Ref<boolean>
  exporting: Ref<boolean>
  writeBusy: Ref<boolean>
  /** 表单请求是否正在提交。 */
  formBusy: Ref<boolean>
  openCreate: () => void
  openEdit: (point: CollectPoint) => void
  openWrite: (point: CollectPoint) => void
  create: (item: CollectPointItemInput) => Promise<void>
  update: (input: CollectPointUpdateInput) => Promise<void>
  write: (payload: { value: unknown; key: string }) => Promise<void>
  exportCsv: (sourceCode: string) => Promise<void>
}

/**
 * 串行提交点位表单，并在成功后关闭弹窗刷新列表。
 * @param ctx 编辑编排上下文
 * @param send 执行提交的异步回调
 */
async function submitForm(
  ctx: Ctx,
  send: () => Promise<boolean>,
): Promise<void> {
  if (ctx.formBusy.value) return
  ctx.formBusy.value = true
  try {
    if (!(await send())) return
  } finally {
    ctx.formBusy.value = false
  }
  ctx.formOpen.value = false
  await ctx.reload()
}

/**
 * 提交新建点位请求。
 * @param ctx 编辑编排上下文
 * @param item 新建点位数据
 */
async function create(ctx: Ctx, item: CollectPointItemInput): Promise<void> {
  await submitForm(ctx, () => ctx.ops.create(item))
}

/**
 * 提交更新当前编辑点位的请求。
 * @param ctx 编辑编排上下文
 * @param input 点位更新数据
 */
async function update(ctx: Ctx, input: CollectPointUpdateInput): Promise<void> {
  const target = ctx.editing.value
  if (target === null) return
  await submitForm(ctx, () => ctx.ops.update(target.id, input))
}

/**
 * 提交当前目标点位的写值请求。
 * @param ctx 编辑编排上下文
 * @param payload 写入值与幂等键
 */
async function write(
  ctx: Ctx,
  payload: { value: unknown; key: string },
): Promise<void> {
  const target = ctx.writing.value
  if (target === null || ctx.writeBusy.value) return
  ctx.writeBusy.value = true
  try {
    if (await ctx.ops.write(target, payload)) {
      if (ctx.writing.value?.id === target.id) ctx.writeOpen.value = false
    }
  } finally {
    ctx.writeBusy.value = false
  }
}

/**
 * 导出指定数据源的点位 CSV 文件。
 * @param ctx 编辑编排上下文
 * @param sourceCode 数据源编码
 */
async function exportCsv(ctx: Ctx, sourceCode: string): Promise<void> {
  if (ctx.exporting.value) return
  ctx.exporting.value = true
  try {
    await ctx.ops.exportCsv(sourceCode)
  } finally {
    ctx.exporting.value = false
  }
}

/**
 * 创建点位编辑编排状态与操作集合。
 * @param ops 点位写操作集合
 * @param reload 变更完成后的刷新回调
 */
export function usePointEditing(
  ops: PointOps,
  reload: () => Promise<void>,
): PointEditing {
  const ctx: Ctx = {
    ops,
    reload,
    formOpen: ref(false),
    editing: ref<CollectPoint | null>(null),
    writeOpen: ref(false),
    writing: ref<CollectPoint | null>(null),
    exporting: ref(false),
    writeBusy: ref(false),
    formBusy: ref(false),
  }
  return {
    formOpen: ctx.formOpen,
    editing: ctx.editing,
    writeOpen: ctx.writeOpen,
    writing: ctx.writing,
    importOpen: ref(false),
    exporting: ctx.exporting,
    writeBusy: ctx.writeBusy,
    formBusy: ctx.formBusy,
    openCreate: () => {
      ctx.editing.value = null
      ctx.formOpen.value = true
    },
    openEdit: (point) => {
      ctx.editing.value = point
      ctx.formOpen.value = true
    },
    openWrite: (point) => {
      ctx.writing.value = point
      ctx.writeOpen.value = true
    },
    create: (item) => create(ctx, item),
    update: (input) => update(ctx, input),
    write: (payload) => write(ctx, payload),
    exportCsv: (sourceCode) => exportCsv(ctx, sourceCode),
  }
}
