/** @fileoverview 提供画布操作快捷键与交互说明的分组清单。 */

/** 单条快捷键说明项。 */
export interface ShortcutRow {
  keys: string
  desc: string
}

/** 快捷键说明分组。 */
export interface ShortcutSection {
  title: string
  rows: readonly ShortcutRow[]
}

// 与平台无关的静态快捷键分组。
const STATIC_SECTIONS: readonly ShortcutSection[] = [
  {
    title: '布局',
    rows: [
      {
        keys: '拖动或双击算子',
        desc: '从左侧面板拖入或双击算子添加到画布。',
      },
      { keys: '拖动卡片', desc: '靠近其他卡片时自动吸附并显示参考线。' },
      { keys: '按住 Alt 拖', desc: '平移画布，也可按住鼠标中键拖动。' },
      { keys: '方向键', desc: '微调位置，按住 Shift 可增大步长。' },
      { keys: '空白处拖', desc: '框选' },
    ],
  },
  {
    title: '连线',
    rows: [
      { keys: '从圆点拖出', desc: '拖至下游卡片即可连接，无需对准端口。' },
      { keys: '反向拖', desc: '从下游输入端口连接至上游输出端口。' },
      {
        keys: '选中连线 + Delete',
        desc: '删除连线，也可使用线上的删除按钮。',
      },
    ],
  },
]

/**
 * 生成包含平台修饰键的完整快捷键说明分组。
 * @param mod 当前平台主修饰键显示名。
 */
export function shortcutSections(mod: string): ShortcutSection[] {
  return [
    ...STATIC_SECTIONS,
    {
      title: '编辑',
      rows: [
        { keys: `${mod}Z / ${mod}⇧Z`, desc: '撤销 / 重做' },
        { keys: `${mod}A`, desc: '全选' },
        { keys: `${mod}C / ${mod}V`, desc: '复制与粘贴，支持跨工作流。' },
        { keys: `${mod}D`, desc: '在当前位置创建副本' },
        { keys: `${mod}S`, desc: '保存工作流' },
        { keys: 'Delete', desc: '删除所选卡片及连线' },
        { keys: 'F2', desc: '重命名当前节点' },
        { keys: 'Enter / 双击', desc: '打开参数' },
        { keys: 'Esc', desc: '取消选中' },
      ],
    },
    {
      title: '整理',
      rows: [
        { keys: '选中 ≥2 张后右键', desc: '六向对齐，至少 3 张可等距分布。' },
        { keys: '右键 → 一键整理', desc: '按数据流方向重新排列全部节点。' },
        { keys: `${mod}0`, desc: '适应视图，将整张画布缩放居中展示。' },
        { keys: '滚轮', desc: '以指针为中心缩放，右下角可适应视图。' },
      ],
    },
  ]
}
