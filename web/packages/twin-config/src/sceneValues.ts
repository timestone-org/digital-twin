/** @fileoverview 模块实时值袋到场景多路实体实时值的统一缝合。 */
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
 * 将模块实时值袋按槽位配置缝合为场景多路实时值。
 * @param config 归一化后的孪生场景配置
 * @param values 模块实时值袋
 * @param meta 可选的逐槽位运行态与连接元数据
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
    panels: stitchPanelValues(
      flattenPanelFields(config.panels),
      values[TWIN_PANEL_BINDING_KEY],
      meta,
    ),
    flows: stitchFlowValues(config.flows, values[TWIN_FLOW_BINDING_KEY], meta),
    partFields: stitchPartFieldValues(
      flattenPartFields(config.parts),
      values[TWIN_PART_FIELD_BINDING_KEY],
      meta,
    ),
  }
}
