/**
 * @fileoverview 节点树组装、容器识别与配置默认值合并测试。
 */
import { describe, expect, it } from 'vitest'

import { buildNodeTree, resolveModuleConfig } from '../src/nodeTree'
import { fakeCatalog, fakeManifest, fakeNode } from '../src/testing/fixtures'

const shellManifest = fakeManifest({
  type: 'shell',
  isContainer: true,
  configSchema: [
    { key: 'pad', label: '内边距', type: 'number', default: 8 },
    { key: 'title', label: '标题', type: 'string', default: '未命名' },
  ],
})

const leafManifest = fakeManifest({ type: 'leaf' })

const catalog = fakeCatalog([shellManifest, leafManifest])

/** 验证扁平节点表组装为树结构的规则。 */
describe('树的组装', () => {
  /** 验证父子节点层级归属与根节点筛选。 */
  it('子节点挂在父节点下，顶层只留 parentId 为 null 的那些', () => {
    const view = buildNodeTree(
      [
        fakeNode({ id: 'root', moduleType: 'shell' }),
        fakeNode({ id: 'child', moduleType: 'leaf', parentId: 'root' }),
      ],
      catalog,
    )

    expect(view.roots.map((node) => node.id)).toEqual(['root'])
    expect(
      view.roots.flatMap((node) => node.children.map((n) => n.id)),
    ).toEqual(['child'])
  })

  /** 验证同层节点按 zIndex 与 id 稳定排序。 */
  it('同层按 zIndex 排，zIndex 相同再按 id', () => {
    const view = buildNodeTree(
      [
        fakeNode({ id: 'b', moduleType: 'leaf', zIndex: 2 }),
        fakeNode({ id: 'c', moduleType: 'leaf', zIndex: 1 }),
        fakeNode({ id: 'a', moduleType: 'leaf', zIndex: 1 }),
      ],
      catalog,
    )

    expect(view.roots.map((node) => node.id)).toEqual(['a', 'c', 'b'])
  })

  /** 验证节点几何尺寸与显隐状态保留在树节点中。 */
  it('几何、显隐与绑定原样带进树视图', () => {
    const view = buildNodeTree(
      [
        fakeNode({
          id: 'one',
          moduleType: 'leaf',
          x: 12,
          y: 34,
          w: 300,
          h: 120,
          isVisible: false,
        }),
      ],
      catalog,
    )

    expect(view.roots.map((node) => node.box)).toEqual([
      { x: 12, y: 34, w: 300, h: 120 },
    ])
    expect(view.roots.map((node) => node.isVisible)).toEqual([false])
  })
})

/** 验证容器身份依赖注入的清单解析器判定。 */
describe('容器身份靠注入的清单解析器', () => {
  /** 验证清单标记为容器的节点被识别为容器。 */
  it('清单说是容器就是容器', () => {
    const view = buildNodeTree(
      [fakeNode({ id: 'root', moduleType: 'shell' })],
      catalog,
    )

    expect(view.roots.map((node) => node.isContainer)).toEqual([true])
  })

  /** 验证未提供解析器时所有节点按非容器处理。 */
  it('不传解析器时一个容器都认不出来', () => {
    const view = buildNodeTree([fakeNode({ id: 'root', moduleType: 'shell' })])

    expect(view.roots.map((node) => node.isContainer)).toEqual([false])
  })

  /** 验证未知模块类型按非容器处理。 */
  it('清单里没有这个类型时按非容器算', () => {
    const view = buildNodeTree(
      [fakeNode({ id: 'root', moduleType: 'vendor-gauge' })],
      catalog,
    )

    expect(view.roots.map((node) => node.isContainer)).toEqual([false])
  })
})

/** 验证清单默认配置与用户配置合并行为。 */
describe('配置的缺省铺底', () => {
  /** 验证清单默认值铺底且用户配置覆盖同名键。 */
  it('清单缺省铺底，用户配置覆盖同名键', () => {
    const view = buildNodeTree(
      [
        fakeNode({
          id: 'root',
          moduleType: 'shell',
          configJson: { pad: 20 },
        }),
      ],
      catalog,
    )

    expect(view.roots.map((node) => node.config)).toEqual([
      { pad: 20, title: '未命名' },
    ])
  })

  /** 验证默认值合并具备幂等性。 */
  it('对已经铺过缺省的配置再铺一次结果不变', () => {
    const once = resolveModuleConfig(shellManifest, { pad: 20 })

    expect(resolveModuleConfig(shellManifest, once)).toEqual(once)
  })

  /** 验证缺少清单时保留用户配置。 */
  it('清单缺失时只剩用户配置', () => {
    expect(resolveModuleConfig(undefined, { pad: 20 })).toEqual({ pad: 20 })
  })

  /** 验证缺少用户配置时返回清单默认值。 */
  it('没有用户配置时就是一份清单缺省', () => {
    expect(resolveModuleConfig(shellManifest, undefined)).toEqual({
      pad: 8,
      title: '未命名',
    })
  })
})

/** 验证孤立与成环节点的剔除与上报行为。 */
describe('进不了树的节点', () => {
  /** 验证父节点缺失的节点归入游离节点列表。 */
  it('父节点不存在的节点不冒充顶层，另行报出', () => {
    const view = buildNodeTree(
      [
        fakeNode({ id: 'root', moduleType: 'shell' }),
        fakeNode({ id: 'lost', moduleType: 'leaf', parentId: 'ghost' }),
      ],
      catalog,
    )

    expect(view.roots.map((node) => node.id)).toEqual(['root'])
    expect(view.detachedIds).toEqual(['lost'])
  })

  /** 验证相互成环的节点不会进入树结构。 */
  it('父子成环的那一圈进不了树，也不会无限递归', () => {
    const view = buildNodeTree(
      [
        fakeNode({ id: 'a', moduleType: 'shell', parentId: 'b' }),
        fakeNode({ id: 'b', moduleType: 'shell', parentId: 'a' }),
        fakeNode({ id: 'top', moduleType: 'leaf' }),
      ],
      catalog,
    )

    expect(view.roots.map((node) => node.id)).toEqual(['top'])
    expect(view.detachedIds).toEqual(['a', 'b'])
  })

  /** 验证自引用的节点归入游离节点列表。 */
  it('自己当自己父节点的那一个同样进不了树', () => {
    const view = buildNodeTree(
      [fakeNode({ id: 'self', moduleType: 'shell', parentId: 'self' })],
      catalog,
    )

    expect(view.roots).toEqual([])
    expect(view.detachedIds).toEqual(['self'])
  })
})
