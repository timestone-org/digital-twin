/**
 * @fileoverview 验证 3D 孪生模块清单的声明、配置分组、取值范围、异步组件加载、
 * 绑定行信息、子编辑器摘要及不支持的外部外观键列表。
 */
import {
  TWIN_CONFIG_KEY,
  TWIN_NAVIGATION_MODES,
  TWIN_VIEW_BINDINGS,
} from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/twin-view/manifest'

const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] // 标题四角定位选项

/**
 * 按键名查找清单配置字段。
 * @param key 配置字段键名
 */
function field(key: string) {
  return manifest.configSchema.find((item) => item.key === key)
}

/**
 * 读取指定配置字段的全部枚举选项值。
 * @param key 配置字段键名
 */
function optionValues(key: string): unknown[] {
  return (field(key)?.options ?? []).map((option) => option.value)
}

/**
 * 读取指定配置字段的所属分组名。
 * @param key 配置字段键名
 */
function groupOf(key: string): string | undefined {
  return field(key)?.group
}

/** 验证 3D 孪生清单的基础声明。 */
describe('孪生清单的声明', () => {
  /** 验证异步加载提示文案。 */
  it('异步组件未就绪时的场景提示由清单提供', () => {
    expect(manifest.loadingTitle).toBe('正在准备场景…')
  })

  /** 验证模块类型、分类与无边框模式。 */
  it('3D 画布自己就是整块内容，不套卡片框', () => {
    expect(manifest.type).toBe('twin-view')
    expect(manifest.category).toBe('孪生')
    expect(manifest.chrome).toBe('bare')
  })

  /** 验证绑定槽列表与公共常量一致。 */
  it('绑定槽直接摊开公共常量，不在清单里抄一份键名', () => {
    expect(manifest.bindings).toEqual([...TWIN_VIEW_BINDINGS])
  })

  /** 验证模块自行管理局部绑定状态显示。 */
  it('多点位场景自行交代局部状态，不因一条绑定失败遮住整张场景', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
  })

  /** 验证清单未提供默认预览。 */
  it('刻意不给预览：编造一份只会在画布上留一块空白', () => {
    expect(manifest.preview).toBeUndefined()
  })

  /** 验证内容键覆盖场景文档与运行态工具开关。 */
  it('套用外观不会覆盖场景文档与运行态工具', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      'showSceneTools',
      'collapseSceneTools',
      'controlsAtBottom',
      'centerSceneControls',
      'showStructureTree',
      'showEffectControls',
      'navigationMode',
      TWIN_CONFIG_KEY,
    ])
  })
})

/** 验证配置字段分组及默认值设置。 */
describe('孪生清单的分组', () => {
  /** 验证配置分组划分为模型、标题与运行态。 */
  it('配置面按标题、运行态、模型三组分开，没有一组叫模块名', () => {
    const groups = [...new Set(manifest.configSchema.map((item) => item.group))]

    expect(groups).toEqual(['模型', '标题', '运行态'])
    expect(groups).not.toContain(manifest.displayName)
  })

  /** 验证工具条开关未设置默认值。 */
  it('工具条开关刻意不给 default，缺省即不显示', () => {
    expect(field('showSceneTools')?.default).toBeUndefined()
  })

  /** 验证底部操作栏居中选项的显示条件与默认值。 */
  it('场景工具居中只有底部操作栏开启才可配置，且缺省关闭', () => {
    expect(field('centerSceneControls')).toMatchObject({
      type: 'boolean',
      group: '运行态',
      when: { key: 'controlsAtBottom', in: [true] },
    })
    expect(field('centerSceneControls')?.default).toBeUndefined()
  })

  /** 验证关键字段均归入预期分组。 */
  it('每个字段都落在自己那一组里', () => {
    expect(groupOf('title')).toBe('标题')
    expect(groupOf('titlePosition')).toBe('标题')
    expect(groupOf('titleFontSize')).toBe('标题')
    expect(groupOf('showEffectControls')).toBe('运行态')
    expect(field('showEffectControls')?.default).toBeUndefined()
    expect(groupOf('navigationMode')).toBe('运行态')
    expect(groupOf(TWIN_CONFIG_KEY)).toBe('模型')
  })
})

/** 验证配置字段枚举与数值取值范围。 */
describe('孪生清单的取值范围', () => {
  /** 验证标题位置选项与默认值。 */
  it('标题位置是四个角，缺省与写死那版逐字相同', () => {
    expect(optionValues('titlePosition')).toEqual(CORNERS)
    expect(field('titlePosition')?.default).toBe('top-left')
  })

  /** 验证标题字号默认值与范围。 */
  it('标题字号的范围就是组件的夹取区间', () => {
    expect(field('titleFontSize')).toMatchObject({
      default: 16,
      min: 8,
      max: 72,
    })
  })

  /** 验证标题字段未设置默认值。 */
  it('标题刻意不给缺省', () => {
    expect(field('title')?.default).toBeUndefined()
  })

  /** 验证导航模式选项集合、文案与默认值。 */
  it('预览操作模式只允许环绕视角与自由飞行两档，存量配置回落环绕视角', () => {
    expect(optionValues('navigationMode')).toEqual(TWIN_NAVIGATION_MODES)
    expect(field('navigationMode')?.options?.map((o) => o.label)).toEqual([
      '环绕视角',
      '自由飞行（WASD / 空格 / Shift）',
    ])
    expect(field('navigationMode')?.default).toBe('orbit')
  })
})

/** 验证异步组件加载声明。 */
describe('孪生清单的渲染组件', () => {
  /** 验证组件通过异步工厂加载。 */
  it('渲染组件是异步装载的，清单本身不把 three 拽进首屏包体', async () => {
    const loaded = await manifest.component()

    expect(loaded.default).toBeDefined()
  })
})

/** 验证绑定面板行标题生成规则。 */
describe('绑点面板的行名', () => {
  /** 验证行标题包含实体名称与标识。 */
  it('按配置里的实体名给出每一行的名字，而不是让人数行号', () => {
    const labels = manifest.bindingRowLabels?.({
      twin: {
        anchors: [
          { id: 'a1', name: '一号机组', position: [0, 0, 0] },
          { id: 'a2', name: '二号机组', position: [1, 0, 0] },
        ],
      },
    })

    expect(labels?.['anchorValues[0].value']?.title).toContain('一号机组')
    expect(labels?.['anchorValues[1].value']?.title).toContain('二号机组')
    expect(labels?.['anchorValues[0].value']?.id).toBe('a1')
  })

  /** 验证空配置返回空行标题映射。 */
  it('配置为空时给一张空表，绑点面板自己退回「第 N 行」', () => {
    expect(manifest.bindingRowLabels?.({})).toEqual({})
  })
})

/** 验证绑定面板行数与子编辑器摘要计算。 */
describe('绑点面板的行数', () => {
  /** 验证实体与信息牌字段对应的绑定行数。 */
  it('按实体数给，信息牌按摊平后的字段数', () => {
    const counts = manifest.bindingRowCounts?.({
      twin: {
        anchors: [{ id: 'a1' }, { id: 'a2' }],
        panels: [{ id: 'p1', fields: [{ key: 'a' }, { key: 'b' }] }],
      },
    })

    expect(counts?.anchorValues).toBe(2)
    expect(counts?.panelValues).toBe(2)
  })

  /** 验证子编辑器摘要正确反映模型、特效与变量绑定进度。 */
  it('子编辑器摘要汇报三维模型、特效方案与变量绑定进度', () => {
    expect(manifest.subEditorSummary?.({}, [])).toEqual([
      { label: '三维模型', value: '尚未选择', intent: 'neutral' },
      { label: '模型特效', value: '未启用', intent: 'neutral' },
    ])
    const summary = manifest.subEditorSummary?.(
      {
        twin: {
          model: {
            asset: 'asset:0192f0aa-0000-7000-8000-000000000001',
            effect: {
              enabled: true,
              effectId: '0192f0aa-0000-7000-8000-000000000002',
              variables: [{ key: 'a' }, { key: 'b' }],
            },
          },
        },
      },
      [
        {
          id: 'b1',
          fieldKey: 'modelEffectValues[0].value',
          sourceKind: 'opcua',
          nodeKey: 's1:a',
          staticValueJson: null,
          computeJson: null,
          detailJson: null,
          transformJson: null,
        },
      ],
    )
    expect(summary).toEqual([
      {
        label: '三维模型',
        value: 'asset:0192f0aa-0000-7000-8000-000000000001',
        assetRef: 'asset:0192f0aa-0000-7000-8000-000000000001',
        intent: 'info',
      },
      {
        label: '模型特效',
        value: '已启用',
        modelEffectRef: {
          assetRef: 'asset:0192f0aa-0000-7000-8000-000000000001',
          effectId: '0192f0aa-0000-7000-8000-000000000002',
        },
        intent: 'success',
      },
      {
        label: '变量绑定',
        value: '已绑 1 / 2 个变量',
        intent: 'warning',
      },
    ])
  })

  /** 验证空配置时九个绑定槽的行数均为零。 */
  it('配置为空时九个槽全是 0，而不是漏掉键', () => {
    expect(manifest.bindingRowCounts?.({})).toEqual({
      animationValues: 0,
      modelEffectValues: 0,
      partValues: 0,
      partEffectValues: 0,
      anchorValues: 0,
      panelValues: 0,
      arrowValues: 0,
      flowValues: 0,
      partFieldValues: 0,
    })
  })
})

/** 验证孪生壳声明不支持的外观配置键集合。 */
describe('孪生壳不消费的 chrome 键', () => {
  /** 验证全部标题相关键与正文字体字色键均列为不支持。 */
  it('逐键声明：整套标题键与正文字体字色', () => {
    expect(manifest.unsupportedChromeKeys).toEqual([
      'showTitle',
      'titleColor',
      'titleAlign',
      'titlePadding',
      'titleGap',
      'titleFontSize',
      'titleFontWeight',
      'titleLetterSpacing',
      'titleBarWidth',
      'titleBarFull',
      'titleBarRadius',
      'titleBarGlow',
      'titleBarColor',
      'titleBarColorAlt',
      'titlePulse',
      'titlePulseDuration',
      'titleRule',
      'titleRuleHeight',
      'titleRuleOpacity',
      'fontFamily',
      'textColor',
    ])
  })
})
