/**
 * @fileoverview 读数部件：这一格的主读数 + 单位。卡片上最常摆的那一件。
 * ⚠ 单位与小数位取**格级口径**，不在这里重配：同一格里三个部件读同一个值却显示成
 * 三种小数位，是用户第一眼就会当成 bug 的那种不一致（`CardCellFormat`）。
 */
import { defineCardPart } from '../../../../cardParts/define'

export default defineCardPart({
  kind: 'value',
  label: '读数',
  icon: 'ruler',
  hint: '显示数据格的主读数与单位。如需显示占比，请使用「进度条」。',
  slots: ['value'],
  fields: [
    {
      key: 'size',
      label: '字号 (px)',
      type: 'range',
      default: 0,
      min: 0,
      max: 200,
      step: 1,
      span: 'half',
      help: '设为 0 时按数据格宽度自动调整字号。设置固定字号可使多列读数的字号保持一致。',
    },
    {
      key: 'color',
      label: '颜色',
      type: 'color',
      default: 'var(--accent-primary)',
      span: 'half',
      help: '请使用 var(--…) 引用主题变量，以便颜色随主题切换。',
    },
    {
      key: 'font',
      label: '字体',
      type: 'enum',
      default: 'digit',
      span: 'half',
      help: '使用等宽数字字体，使读数更新时的显示宽度保持稳定。',
      options: [
        { value: 'digit', label: '数字字体' },
        { value: 'sans', label: '正文字体' },
      ],
    },
    {
      key: 'glow',
      label: '辉光 (px)',
      type: 'range',
      default: 0,
      min: 0,
      max: 24,
      step: 1,
      span: 'half',
    },
    {
      key: 'showUnit',
      label: '带单位',
      type: 'boolean',
      default: true,
      span: 'half',
      help: '单位沿用数据格的设置，此处仅控制是否显示单位。',
    },
    {
      key: 'unitSize',
      label: '单位字号 (px)',
      type: 'range',
      default: 12,
      min: 8,
      max: 32,
      step: 1,
      span: 'half',
      when: { key: 'showUnit', in: [true] },
    },
  ],
  component: () => import('./Value.vue'),
})
