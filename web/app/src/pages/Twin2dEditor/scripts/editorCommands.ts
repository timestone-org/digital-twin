/**
 * @fileoverview 键盘手势命令绑定模块，负责将撤销重做、剪贴板操作、删除、全选、取消与方向键微调分派到文档与选中状态。
 */
import type { Pt, Twin2dConfig, Twin2dNodeStyle } from '@dt/twin2d'

import {
  createTwin2dClipboard,
  pasteTwin2dEntities,
  pasteTwin2dPrims,
  twin2dCut,
  twin2dEntityClip,
  twin2dPasteNotice,
  twin2dPrimClip,
} from './clipboard'
import type {
  Twin2dClipboard,
  Twin2dEntityClip,
  Twin2dPrimClip,
} from './clipboard'
import { duplicateEdges, removeEdges } from './edgeOps'
import type { Twin2dEditorSelection, Twin2dPickKind } from './editorSelection'
import { duplicateMarks, moveMarks, removeMarks } from './markOps'
import { duplicateNodes, moveNodes, removeNodes } from './nodeOps'
import type { Twin2dCopied } from './nodeOps'
import { findTwin2dPrim, removePrim, twin2dPrimIds } from './primOps'
import type { Twin2dShortcutHandlers } from './shortcuts'
import { twin2dNodeStyleOf, writeNodeStyle } from './styleOps'

/** 创建命令处理器所需的依赖。 */
export interface Twin2dCommandDeps {
  /** 读取当前配置，未就绪时返回 null。 */
  config: () => Twin2dConfig | null
  /** 编辑器选中状态。 */
  selection: Twin2dEditorSelection
  /** 提交新配置。 */
  commit: (next: Twin2dConfig) => void
  /** 按合并键提交连续动作的配置帧。 */
  commitMerged?: (next: Twin2dConfig, key: string) => void
  /** 结束当前的连续动作合并段。 */
  endMerge?: () => void
  /** 取消进行中的画布手势。 */
  cancelGesture?: () => boolean
  /** 判断覆盖层是否处于打开状态。 */
  isOverlayOpen?: () => boolean
  /** 向用户展示操作提示。 */
  notify?: (text: string) => void
  /** 执行撤销。 */
  undo: () => void
  /** 执行重做。 */
  redo: () => void
  /** 保存当前配置。 */
  save: () => void
  /** 获取图元树当前选中的图元 id，未选中时为空串。 */
  selectedPrim: () => string
  /** 设置图元树当前选中的图元 id，空串表示取消选中。 */
  pickPrim: (primId: string) => void
}

/** 已绑定的快捷键与图元剪贴板命令处理器集合。 */
export interface Twin2dCommands {
  handlers: Twin2dShortcutHandlers
  /**
   * 仅复制目标样式中当前选中的图元，不回退到画布实体。
   * @param styleId 可选的节点样式标识
   */
  copyPrim: (styleId?: string) => boolean
  /**
   * 仅在剪贴板为图元载荷时粘贴到目标样式，不粘贴画布实体。
   * @param styleId 可选的节点样式标识
   */
  pastePrim: (styleId?: string) => boolean
}

/** 当前实体操作的目标上下文。 */
interface Twin2dAim {
  config: Twin2dConfig
  kind: Twin2dPickKind
  ids: readonly string[]
}

/** 当前图元操作的目标上下文。 */
interface Twin2dPrimAim {
  config: Twin2dConfig
  style: Twin2dNodeStyle
}

/** 命令执行的共享上下文。 */
interface Ctx {
  deps: Twin2dCommandDeps
  clipboard: Twin2dClipboard
}

const FALLBACK_KIND: Twin2dPickKind = 'nodes' // 无选中时的默认操作类别
const PICK_KINDS: readonly Twin2dPickKind[] = ['nodes', 'edges', 'marks'] // 粘贴后选择焦点的类别优先级

/**
 * 解析当前实体操作目标，配置未就绪时返回 null。
 * @param ctx 命令上下文
 */
function aimOf(ctx: Ctx): Twin2dAim | null {
  const config = ctx.deps.config()
  if (config === null) return null
  const kind = ctx.deps.selection.pick.value?.kind ?? FALLBACK_KIND
  return { config, kind, ids: ctx.deps.selection.idsOf(kind) }
}

/**
 * 按目标类别复制一批实体并按栅格错开副本。
 * @param aim 当前实体操作目标
 */
function copyOf(aim: Twin2dAim): Twin2dCopied {
  const step = aim.config.canvas.grid
  const at: Pt = { x: step, y: step }
  if (aim.kind === 'nodes') return duplicateNodes(aim.config, aim.ids, at)
  if (aim.kind === 'marks') return duplicateMarks(aim.config, aim.ids, at)
  return duplicateEdges(aim.config, aim.ids)
}

/**
 * 按目标类别删除一批实体。
 * @param aim 当前实体操作目标
 */
function removeOf(aim: Twin2dAim): Twin2dConfig {
  if (aim.kind === 'nodes') return removeNodes(aim.config, aim.ids).config
  if (aim.kind === 'marks') return removeMarks(aim.config, aim.ids).config
  return removeEdges(aim.config, aim.ids).config
}

/**
 * 按目标类别整体平移一批实体；连线保持不变。
 * @param aim 当前实体操作目标
 * @param at 位移量
 */
function moveOf(aim: Twin2dAim, at: Pt): Twin2dConfig {
  if (aim.kind === 'nodes') return moveNodes(aim.config, aim.ids, at)
  if (aim.kind === 'marks') return moveMarks(aim.config, aim.ids, at)
  return aim.config
}

/**
 * 解析当前图元操作目标；显式传入样式标识时直接按其解析，否则取当前样式焦点。
 * @param ctx 命令上下文
 * @param styleId 可选的节点样式标识
 */
function primAimOf(ctx: Ctx, styleId?: string): Twin2dPrimAim | null {
  const config = ctx.deps.config()
  if (config === null) return null
  let targetId = styleId
  if (targetId === undefined) {
    const focus = ctx.deps.selection.styleFocus.value
    if (focus === null || focus.kind !== 'styles') return null
    targetId = focus.id
  }
  if (targetId === '') return null
  const style = twin2dNodeStyleOf(config, targetId)
  return style === null ? null : { config, style }
}

/**
 * 复制当前选中的图元到剪贴板，未执行复制时返回 false。
 * @param ctx 命令上下文
 * @param styleId 可选的节点样式标识
 */
function copyPrimCmd(ctx: Ctx, styleId?: string): boolean {
  const aim = primAimOf(ctx, styleId)
  if (aim === null) return false
  const at = findTwin2dPrim(aim.style.prims, ctx.deps.selectedPrim())
  const clip = twin2dPrimClip(at === null ? [] : [at.prim])
  if (clip === null) return false
  ctx.clipboard.write(clip)
  return true
}

/**
 * 剪切当前选中的图元并清除其选中状态，未执行剪切时返回 false。
 * @param ctx 命令上下文
 */
function cutPrimCmd(ctx: Ctx): boolean {
  const aim = primAimOf(ctx)
  if (aim === null || !copyPrimCmd(ctx)) return false
  ctx.deps.commit(removePrim(aim.config, aim.style, ctx.deps.selectedPrim()))
  ctx.deps.pickPrim('')
  return true
}

/**
 * 将图元载荷粘贴到目标节点样式末尾并选中副本。
 * @param ctx 命令上下文
 * @param clip 图元剪贴板载荷
 * @param styleId 可选的节点样式标识
 */
function pastePrimsCmd(
  ctx: Ctx,
  clip: Twin2dPrimClip,
  styleId?: string,
): boolean {
  const aim = primAimOf(ctx, styleId)
  if (aim === null) return false
  const pasted = pasteTwin2dPrims({
    list: aim.style.prims,
    clip,
    taken: twin2dPrimIds(aim.style.prims),
  })
  ctx.deps.commit(
    writeNodeStyle(aim.config, { ...aim.style, prims: pasted.list }),
  )
  ctx.deps.pickPrim(pasted.ids.at(-1) ?? '')
  return true
}

/**
 * 仅在剪贴板载荷为图元时将其粘贴到目标节点样式。
 * @param ctx 命令上下文
 * @param styleId 可选的节点样式标识
 */
function pastePrimOnlyCmd(ctx: Ctx, styleId?: string): boolean {
  const clip = ctx.clipboard.read()
  if (clip === null || clip.kind !== 'prims') return false
  return pastePrimsCmd(ctx, clip, styleId)
}

/**
 * 复制当前选中的图元或画布实体到剪贴板。
 * @param ctx 命令上下文
 */
function copyCmd(ctx: Ctx): void {
  if (copyPrimCmd(ctx)) return
  const aim = aimOf(ctx)
  if (aim === null) return
  const clip = twin2dEntityClip(aim.config, aim.kind, aim.ids)
  if (clip !== null) ctx.clipboard.write(clip)
}

/**
 * 剪切当前选中的图元或画布实体。
 * @param ctx 命令上下文
 */
function cutCmd(ctx: Ctx): void {
  if (cutPrimCmd(ctx)) return
  const aim = aimOf(ctx)
  if (aim === null) return
  const done = twin2dCut(aim.config, aim.kind, aim.ids)
  if (done.clip === null) return
  ctx.clipboard.write(done.clip)
  ctx.deps.commit(done.removal.config)
}

/**
 * 将实体载荷粘贴到配置中并更新选中项与提示。
 * @param ctx 命令上下文
 * @param clip 实体剪贴板载荷
 */
function pasteEntitiesCmd(ctx: Ctx, clip: Twin2dEntityClip): void {
  const config = ctx.deps.config()
  if (config === null) return
  const done = pasteTwin2dEntities({
    config,
    clip,
    offset: ctx.clipboard.nextOffset(config.canvas.grid),
  })
  ctx.deps.commit(done.config)
  const notice = twin2dPasteNotice(done, clip, config)
  if (notice !== null) ctx.deps.notify?.(notice)
  const kind = PICK_KINDS.find((item) => done.ids[item].length > 0)
  if (kind !== undefined) {
    ctx.deps.selection.selectMany(kind, done.ids[kind], false)
  }
}

/**
 * 按剪贴板载荷类别分派粘贴操作。
 * @param ctx 命令上下文
 */
function pasteCmd(ctx: Ctx): void {
  const clip = ctx.clipboard.read()
  if (clip === null) return
  if (clip.kind === 'prims') {
    pastePrimsCmd(ctx, clip)
    return
  }
  pasteEntitiesCmd(ctx, clip)
}

/**
 * 就地复制当前选中的实体并将焦点切换到副本。
 * @param ctx 命令上下文
 */
function duplicateCmd(ctx: Ctx): void {
  const aim = aimOf(ctx)
  if (aim === null) return
  const copied = copyOf(aim)
  ctx.deps.commit(copied.config)
  ctx.deps.selection.selectMany(aim.kind, copied.ids, false)
}

/**
 * 删除当前选中的实体。
 * @param ctx 命令上下文
 */
function removeCmd(ctx: Ctx): void {
  const aim = aimOf(ctx)
  if (aim === null) return
  ctx.deps.commit(removeOf(aim))
}

/**
 * 全选当前操作类别下的全部实体。
 * @param ctx 命令上下文
 */
function selectAllCmd(ctx: Ctx): void {
  const aim = aimOf(ctx)
  if (aim === null) return
  ctx.deps.selection.selectMany(
    aim.kind,
    aim.config[aim.kind].map((row) => row.id),
    false,
  )
}

/**
 * 按给定方向微调当前选中的实体。
 * @param ctx 命令上下文
 * @param at 位移量
 * @param repeat 是否为长按触发的连续重复
 */
function nudgeCmd(ctx: Ctx, at: Pt, repeat: boolean): void {
  const aim = aimOf(ctx)
  if (aim === null) return
  const next = moveOf(aim, at)
  const { commitMerged, endMerge } = ctx.deps
  if (commitMerged === undefined) {
    ctx.deps.commit(next)
    return
  }
  if (!repeat) endMerge?.()
  commitMerged(next, `nudge:${aim.kind}:${aim.ids.join(',')}`)
}

/**
 * 创建并组装全部快捷键命令处理器。
 * @param deps 文档状态、选中状态与页面动作依赖
 */
export function createTwin2dCommands(deps: Twin2dCommandDeps): Twin2dCommands {
  const ctx: Ctx = { deps, clipboard: createTwin2dClipboard() }
  return {
    copyPrim: (styleId) => copyPrimCmd(ctx, styleId),
    pastePrim: (styleId) => pastePrimOnlyCmd(ctx, styleId),
    handlers: {
      save: deps.save,
      undo: deps.undo,
      redo: deps.redo,
      copy: () => copyCmd(ctx),
      cut: () => cutCmd(ctx),
      paste: () => pasteCmd(ctx),
      duplicate: () => duplicateCmd(ctx),
      remove: () => removeCmd(ctx),
      selectAll: () => selectAllCmd(ctx),
      escape: () => {
        if (deps.isOverlayOpen?.() === true) return
        if (deps.cancelGesture?.() === true) return
        deps.selection.clear()
      },
      nudge: (at, repeat) => nudgeCmd(ctx, at, repeat),
    },
  }
}
