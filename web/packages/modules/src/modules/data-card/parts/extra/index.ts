/**
 * @fileoverview 数据卡片附加字段部件定义，配置独立槽位的标签、读数与单位。
 */
import { defineCardPart } from '../../../../cardParts/define'

export default defineCardPart({
  kind: 'extra',
  label: '附加字段',
  icon: 'list-checks',
  hint: '显示附加字段的标签、读数与单位。每个字段可选择独立的绑定槽，缺少读数时显示占位符。',
  slots: ['aux', 'aux2', 'extra1', 'extra2', 'extra3'],
  fields: [
    {
      key: 'slot',
      label: '读数来源',
      type: 'enum',
      default: 'extra1',
      help: '在「数据绑定」中为当前格的对应子槽绑定读数。多个附加字段可分别显示不同来源，未取得读数时显示缺值占位。',
      span: 'half',
      options: [
        { value: 'extra1', label: '附加字段一' },
        { value: 'extra2', label: '附加字段二' },
        { value: 'extra3', label: '附加字段三' },
        { value: 'aux', label: '副读数' },
        { value: 'aux2', label: '第三个数' },
      ],
    },
    {
      key: 'label',
      label: '标签',
      type: 'string',
      default: '',
      span: 'half',
      placeholder: '如 功率',
      help: '留空时仅显示读数。',
    },
    {
      key: 'unit',
      label: '单位',
      type: 'string',
      default: '',
      span: 'half',
      placeholder: '如 kW',
      help: '按部件单独配置，不继承数据格单位；适用于与主读数量纲不同的附加指标。',
    },
    {
      key: 'precision',
      label: '小数位',
      type: 'range',
      default: 1,
      min: 0,
      max: 6,
      step: 1,
      span: 'half',
    },
    {
      key: 'size',
      label: '字号 (px)',
      type: 'range',
      default: 12,
      min: 8,
      max: 32,
      step: 1,
      span: 'half',
    },
    {
      key: 'color',
      label: '读数色',
      type: 'color',
      default: '',
      span: 'half',
      help: '留空则跟随卡片的正文色。',
    },
  ],
  component: () => import('./Extra.vue'),
})
