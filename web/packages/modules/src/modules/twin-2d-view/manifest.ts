/** @fileoverview 2D 孪生模块清单，声明配置项、绑定槽、交互事件与子编辑器入口。 */
import type { ConfigOption } from '@dt/contracts'
import {
  TWIN_2D_CONFIG_KEY,
  TWIN_2D_DEFAULT_FIT_PADDING,
  TWIN_2D_DEFAULT_FLOW_SPEED,
  TWIN_2D_FIT_MODES,
  TWIN_2D_MAX_FIT_PADDING,
  TWIN_2D_MAX_FLOW_SPEED,
  TWIN_2D_MIN_FIT_PADDING,
  TWIN_2D_MIN_FLOW_SPEED,
  TWIN_2D_VIEW_BINDINGS,
  normalizeTwin2dConfig,
  twin2dRowCounts,
  twin2dRowLabels,
} from '@dt/twin2d'
import type { Twin2dFitMode } from '@dt/twin2d'

import { defineModule } from '../../registry'

// 缩放方式显示名称映射
const FIT_MODE_LABELS: Record<Twin2dFitMode, string> = {
  contain: '完整显示',
  width: '按宽铺满',
  height: '按高铺满',
  stretch: '拉满（会变形）',
  none: '原尺寸（不缩放）',
}

// 缩放方式下拉选项列表
const FIT_MODE_OPTIONS: ConfigOption[] = TWIN_2D_FIT_MODES.map((value) => ({
  value,
  label: FIT_MODE_LABELS[value],
}))

const FIT_PADDING_STEP = 1 // 留白百分比步长
const FLOW_SPEED_STEP = 0.1 // 流动速度倍率步长

// 模块库预览使用的示例拓扑图
const PREVIEW_SCENE = {
  version: 1,
  canvas: { width: 1280, height: 720 },
  nodes: [
    { id: 'src', styleId: 'waste-heat-source', x: 90, y: 250, label: '余热源' },
    { id: 'hx', styleId: 'heat-exchanger', x: 560, y: 280, label: '换热站' },
    { id: 'term', styleId: 'bath-terminal', x: 980, y: 280, label: '洗浴终端' },
  ],
  edges: [
    {
      id: 'e1',
      styleId: 'waste-heat',
      from: { nodeId: 'src' },
      to: { nodeId: 'hx' },
    },
    {
      id: 'e2',
      styleId: 'water',
      from: { nodeId: 'hx' },
      to: { nodeId: 'term' },
    },
  ],
}

// 2D 孪生子编辑器说明文案
const SCENE_EDITOR_HELP =
  '打开 2D 孪生编辑器，拖入节点、连接管线、添加标注，并给图元设置数据绑定。保存后可在大屏查看整图。'

export default defineModule({
  type: 'twin-2d-view',
  description:
    '2D 数字孪生模块，用于构建流程图、系统图、管网和一次接线图；三维模型场景应选择 3D 孪生。图元文档由 2D 孪生编辑器维护，属性面板仅控制标题、五档缩放和流动效果。节点数值、节点状态及连线数据通过三个实体钉定的数组槽按文档顺序关联。节点点击发送带稳定节点 id 的 `select` 事件，连线动画总开关关闭时所有流动效果停止。',
  displayName: '2D 孪生',
  category: '孪生',
  icon: 'network',
  keywords: [
    '2d',
    'twin',
    'luansheng',
    '孪生',
    '流程',
    '系统图',
    '接线',
    '电路',
  ],
  defaultSize: { width: 1280, height: 480, minWidth: 240, minHeight: 120 },
  contentKeys: ['title', TWIN_2D_CONFIG_KEY, 'showSprite'],
  configSchema: [
    {
      key: TWIN_2D_CONFIG_KEY,
      label: '2D 孪生画面',
      type: 'object',
      group: '画面',
      span: 'full',
      help: SCENE_EDITOR_HELP,
    },
    {
      key: 'title',
      label: '标题',
      type: 'string',
      group: '标题',
      span: 'full',
      help: '留空则不显示标题条。',
    },

    {
      key: 'fitMode',
      label: '缩放方式',
      type: 'enum',
      group: '画面',
      default: 'contain',
      span: 'half',
      options: FIT_MODE_OPTIONS,
      help: '「完整显示」保留安全边距；「拉满」可产生变形；「原尺寸」保持 1:1，超出模块的部分会被裁剪。',
    },
    {
      key: 'fitPadding',
      label: '四周留白 (%)',
      type: 'range',
      group: '画面',
      default: TWIN_2D_DEFAULT_FIT_PADDING,
      min: TWIN_2D_MIN_FIT_PADDING,
      max: TWIN_2D_MAX_FIT_PADDING,
      step: FIT_PADDING_STEP,
      span: 'half',
      when: { key: 'fitMode', in: ['contain'] },
      help: '在「完整显示」基础上给画面四周留出空间。数值越大，图面越小。',
    },
    {
      key: 'showSprite',
      label: '使用内置图标集',
      type: 'boolean',
      group: '画面',
      default: true,
      span: 'half',
      help: '用于显示图元所引用的内置符号。通过素材库添加的图标单独加载。',
    },
    {
      key: 'animateFlow',
      label: '连线流动动画',
      type: 'boolean',
      group: '运行态',
      span: 'half',
      help: '全局开关；关闭时忽略各连线样式中的流动配置。',
    },
    {
      key: 'flowSpeed',
      label: '流动速度',
      type: 'range',
      group: '运行态',
      default: TWIN_2D_DEFAULT_FLOW_SPEED,
      min: TWIN_2D_MIN_FLOW_SPEED,
      max: TWIN_2D_MAX_FLOW_SPEED,
      step: FLOW_SPEED_STEP,
      span: 'half',
      when: { key: 'animateFlow', in: [true] },
      help: '以连线样式中的原始速度为基准。1 倍保持原速，2 倍让相同路径的播放时间减半。',
    },
  ],
  bindings: [...TWIN_2D_VIEW_BINDINGS],
  ownsStatusDisplay: true,
  emitsInteractions: true,
  interactionEvents: ['select'],
  subEditor: {
    configKey: TWIN_2D_CONFIG_KEY,
    routeName: 'twin-2d-editor',
    label: '打开 2D 孪生编辑器',
    hint: SCENE_EDITOR_HELP,
  },
  bindingRowLabels: (config) =>
    twin2dRowLabels(normalizeTwin2dConfig(config[TWIN_2D_CONFIG_KEY])),
  bindingRowCounts: (config) =>
    twin2dRowCounts(normalizeTwin2dConfig(config[TWIN_2D_CONFIG_KEY])),
  preview: { config: { [TWIN_2D_CONFIG_KEY]: PREVIEW_SCENE } },
  component: () => import('./Component.vue'),
})
