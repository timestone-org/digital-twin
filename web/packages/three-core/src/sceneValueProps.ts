/** @fileoverview 将可选的场景实时值规整为覆盖层与详情卡片所需的完整值集合。 */
import {
  EMPTY_ANCHOR_VALUES,
  EMPTY_ARROW_VALUES,
  EMPTY_FLOW_VALUES,
  EMPTY_PANEL_VALUES,
  EMPTY_PART_FIELD_VALUES,
  EMPTY_PART_VALUES,
  EMPTY_PART_EFFECT_VALUES,
  type TwinPartFieldValues,
  type TwinSceneValues,
} from '@dt/twin-config'

import type { SceneLayerValues } from './sceneLayers'

/** 宿主组件接收的可选实时值属性结构。 */
export interface SceneValueProps {
  values?: Partial<TwinSceneValues> | undefined
}

/**
 * 提取覆盖层所需的实时值集合，缺项使用共享空引用。
 * @param props 宿主组件的实时值属性
 */
export function sceneValuesOf(props: SceneValueProps): SceneLayerValues {
  const values = props.values ?? {}
  return {
    parts: values.parts ?? EMPTY_PART_VALUES,
    effectParts: values.effectParts ?? EMPTY_PART_EFFECT_VALUES,
    anchors: values.anchors ?? EMPTY_ANCHOR_VALUES,
    arrows: values.arrows ?? EMPTY_ARROW_VALUES,
    panels: values.panels ?? EMPTY_PANEL_VALUES,
    flows: values.flows ?? EMPTY_FLOW_VALUES,
  }
}

/**
 * 提取部件详情卡片所需的字段值集合，缺项使用共享空引用。
 * @param props 宿主组件的实时值属性
 */
export function partFieldValuesOf(props: SceneValueProps): TwinPartFieldValues {
  return props.values?.partFields ?? EMPTY_PART_FIELD_VALUES
}
