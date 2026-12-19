/**
 * @fileoverview 模块 `values` 袋 → 场景五路实时值的那一次缝合。
 *
 * ⚠ 全仓只有这一处知道「哪个槽键喂哪一层、按什么顺序对齐」。运行态渲染器与
 * 编辑视口各写一份的话，两边迟早会在「信息牌按扁平化后的字段序对齐」这类细节上
 * 漂开——漂开之后两边都有值、都不报错，只是编辑器里核对过的对应关系到了大屏上
 * 全是错的（见 `bindingRows.ts` 的文件头）。
 */
import { animationValuesOf, type TwinAnimationValues } from './animationControl'
import { modelEffectValuesOf } from './modelEffectControl'
import {
  TWIN_ANIMATION_BINDING_KEY,
  TWIN_ANCHOR_BINDING_KEY,
  TWIN_ARROW_BINDING_KEY,
  TWIN_FLOW_BINDING_KEY,
  TWIN_MODEL_EFFECT_BINDING_KEY,
  TWIN_PANEL_BINDING_KEY,
  TWIN_PART_BINDING_KEY,
  TWIN_PART_EFFECT_BINDING_KEY,
  TWIN_PART_FIELD_BINDING_KEY,
} from './constants'
import { flattenPanelFields } from './normalizeElements'
import { flattenPartFields } from './partFields'
import {
  stitchAnchorValues,
  stitchArrowValues,
  stitchFlowValues,
  stitchPanelValues,
  stitchPartFieldValues,
  stitchPartValues,
  stitchPartEffectValues,
} from './twinMath'
import type { TwinConfig, TwinSceneValueMeta } from './types'
import type {
  TwinAnchorValues,
  TwinArrowValues,
  TwinFlowValues,
  TwinModelEffectValues,
  TwinPanelValues,
  TwinPartFieldValues,
  TwinPartValues,
  TwinPartEffectValues,
} from './types'

/** 缝合好的多路实时值，键都是实体或变量自己的 id。 */
export interface TwinSceneValues {
  animations?: TwinAnimationValues
  /** 模型特效变量的实时值，键是变量 key。 */
  modelEffects?: TwinModelEffectValues
  /** 部件状态染色用；键是部件 id，只含配了染色的那些。 */
  parts: TwinPartValues
  /** 效果触发值，独立于染色与详情字段。 */
  effectParts?: TwinPartEffectValues
  anchors: TwinAnchorValues
  arrows: TwinArrowValues
  panels: TwinPanelValues
  flows: TwinFlowValues
  /** 部件详情卡片用；3D 覆盖层不消费它。 */
  partFields: TwinPartFieldValues
}

/**
 * 把一袋模块 `values` 缝成场景六路实时值。
 * @param config **归一化后**的孪生配置；喂原始配置会因为脏条目被丢弃而整体错位一格
 * @param values 模块 values 袋，键是绑定槽键
 * @param meta 运行态逐槽状态与通道连接态；缺席时按无元数据的设计态处理
 */
export function twinSceneValues(
  config: TwinConfig,
  values: Record<string, unknown>,
  meta?: TwinSceneValueMeta,
): TwinSceneValues {
  return {
    ...(config.model.animations.controls.length > 0
      ? {
          animations: animationValuesOf(
            config.model.animations.controls,
            values[TWIN_ANIMATION_BINDING_KEY],
            meta,
          ),
        }
      : {}),
    ...(config.model.effect.variables.length > 0
      ? {
          modelEffects: modelEffectValuesOf(
            config.model.effect.variables,
            values[TWIN_MODEL_EFFECT_BINDING_KEY],
            meta,
          ),
        }
      : {}),
    // ⚠ 喂全部部件、由 `stitchPartValues` 自己过滤：先在这里过滤一遍会多出
    //   一处口径，而两处口径不一致就是「每一行都接错部件」
    parts: stitchPartValues(config.parts, values[TWIN_PART_BINDING_KEY], meta),
    effectParts: stitchPartEffectValues(
      config.parts,
      values[TWIN_PART_EFFECT_BINDING_KEY],
      meta,
    ),
    anchors: stitchAnchorValues(
      config.anchors,
      values[TWIN_ANCHOR_BINDING_KEY],
      meta,
    ),
    arrows: stitchArrowValues(
      config.arrows,
      values[TWIN_ARROW_BINDING_KEY],
      meta,
    ),
    // ⚠ 必须喂扁平化后的字段序：按「第 i 张牌」对齐会让多字段的牌之后整体错位
    panels: stitchPanelValues(
      flattenPanelFields(config.panels),
      values[TWIN_PANEL_BINDING_KEY],
      meta,
    ),
    flows: stitchFlowValues(config.flows, values[TWIN_FLOW_BINDING_KEY], meta),
    // ⚠ 同理：按「第 i 个部件」对齐会让多字段的部件之后整体错位
    partFields: stitchPartFieldValues(
      flattenPartFields(config.parts),
      values[TWIN_PART_FIELD_BINDING_KEY],
      meta,
    ),
  }
}
