/** @fileoverview 半透明三角形排序保留顶点、共享原件与绘制回调。 */
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { TransparentGeometry } from '../src/transparentGeometry'

/**
 * 创建包含两个前后三角面的测试缓冲几何。
 * @param indexed 是否生成索引缓冲区
 */
function geometry(indexed = true): THREE.BufferGeometry {
  const result = new THREE.BufferGeometry()
  result.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(
      [-1, -1, -2, 1, -1, -2, 0, 1, -2, -1, -1, -8, 1, -1, -8, 0, 1, -8],
      3,
    ),
  )
  if (indexed) result.setIndex([0, 1, 2, 3, 4, 5])
  return result
}

/**
 * 创建仅返回指定渲染目标的假渲染器。
 * @param target 模拟的渲染目标
 */
function rendererDrawingInto(
  target: THREE.WebGLRenderTarget | null,
): THREE.WebGLRenderer {
  return { getRenderTarget: () => target } as unknown as THREE.WebGLRenderer
}

/**
 * 触发网格的渲染前回调以执行一次透明面排序。
 * @param mesh 待渲染的测试网格
 * @param camera 当前视口相机
 * @param renderer 渲染器实例
 */
function render(
  mesh: THREE.Mesh,
  camera = new THREE.PerspectiveCamera(),
  renderer = rendererDrawingInto(null),
): void {
  mesh.updateMatrixWorld()
  camera.updateMatrixWorld()
  const material = Array.isArray(mesh.material)
    ? mesh.material[0]
    : mesh.material
  if (material === undefined) throw new Error('测试网格没有材质')
  mesh.onBeforeRender(
    renderer,
    new THREE.Scene(),
    camera,
    mesh.geometry,
    material,
    new THREE.Group(),
  )
}

/** 验证半透明三角面的深度排序、缓存跳过、材质组边界与资源回收。 */
describe('透明三角形排序', () => {
  /** 验证按距离重排索引且不影响原始顶点与共享几何。 */
  it('从远到近重排索引，不改顶点且不污染共享几何', () => {
    const original = geometry()
    const mesh = new THREE.Mesh(original)
    const other = new THREE.Mesh(original)
    const sorter = new TransparentGeometry(mesh)

    render(mesh)

    expect(mesh.geometry).not.toBe(original)
    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([3, 4, 5, 0, 1, 2]),
    )
    expect(mesh.geometry.getAttribute('position').array).toEqual(
      original.getAttribute('position').array,
    )
    expect(other.geometry).toBe(original)
    expect(original.index?.array).toEqual(new Uint16Array([0, 1, 2, 3, 4, 5]))
    sorter.dispose()
    expect(mesh.geometry).toBe(original)
  })

  /** 验证非索引几何生成顺序索引后完成排序且保留原几何。 */
  it('非索引几何生成顺序索引后排序，不移动属性', () => {
    const original = geometry(false)
    const mesh = new THREE.Mesh(original)
    const sorter = new TransparentGeometry(mesh)

    render(mesh)

    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([3, 4, 5, 0, 1, 2]),
    )
    expect(original.index).toBeNull()
    sorter.dispose()
  })

  /** 验证相机与模型旋转后均按当前视向重新排序。 */
  it('相机旋转与模型旋转都按当帧视向重新排序', () => {
    const mesh = new THREE.Mesh(geometry())
    const sorter = new TransparentGeometry(mesh)
    const camera = new THREE.PerspectiveCamera()
    render(mesh, camera)

    camera.rotation.y = Math.PI
    render(mesh, camera)
    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([0, 1, 2, 3, 4, 5]),
    )

    mesh.rotation.y = Math.PI
    render(mesh, camera)
    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([3, 4, 5, 0, 1, 2]),
    )
    sorter.dispose()
  })

  /** 验证视向与属性未变化时跳过索引重传。 */
  it('视向与属性未变时跳过索引上传，相机纯平移也跳过', () => {
    const mesh = new THREE.Mesh(geometry())
    const sorter = new TransparentGeometry(mesh)
    const camera = new THREE.PerspectiveCamera()
    render(mesh, camera)
    const version = mesh.geometry.index?.version
    render(mesh, camera)
    camera.position.set(12, 5, 10)
    render(mesh, camera)

    expect(mesh.geometry.index?.version).toBe(version)
    sorter.dispose()
  })

  /** 验证离屏渲染趟沿用主视图排序结果而不重新排序。 */
  it('画进离屏目标的那一趟沿用主视图的顺序，不重排', () => {
    const mesh = new THREE.Mesh(geometry())
    const sorter = new TransparentGeometry(mesh)
    const camera = new THREE.PerspectiveCamera()
    const mirrored = new THREE.PerspectiveCamera()
    mirrored.rotation.y = Math.PI
    const reflection = rendererDrawingInto(new THREE.WebGLRenderTarget(1, 1))
    render(mesh, camera)
    const version = mesh.geometry.index?.version

    render(mesh, mirrored, reflection)
    render(mesh, camera)

    expect(mesh.geometry.index?.version).toBe(version)
    sorter.dispose()
  })

  /** 验证位置属性更新后重新计算三角形中心并排序。 */
  it('位置属性版本改变时重新计算三角形中心', () => {
    const mesh = new THREE.Mesh(geometry())
    const sorter = new TransparentGeometry(mesh)
    render(mesh)
    const position = mesh.geometry.getAttribute('position')
    for (let vertex = 0; vertex < 3; vertex += 1) position.setZ(vertex, -20)
    position.needsUpdate = true

    render(mesh)

    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([0, 1, 2, 3, 4, 5]),
    )
    sorter.dispose()
  })

  /** 验证交错顶点属性被深克隆且能识别其缓冲区更新。 */
  it('深克隆交错属性且识别交错缓冲区的更新版本', () => {
    const original = geometry()
    const position = original.getAttribute('position')
    original.setAttribute(
      'position',
      new THREE.InterleavedBufferAttribute(
        new THREE.InterleavedBuffer(new Float32Array(position.array), 3),
        3,
        0,
      ),
    )
    const mesh = new THREE.Mesh(original)
    const sorter = new TransparentGeometry(mesh)
    render(mesh)
    const cloned = mesh.geometry.getAttribute('position')
    expect(cloned.array).not.toBe(original.getAttribute('position').array)
    for (let vertex = 0; vertex < 3; vertex += 1) cloned.setZ(vertex, -20)
    cloned.needsUpdate = true

    render(mesh)

    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([0, 1, 2, 3, 4, 5]),
    )
    expect(original.getAttribute('position').getZ(0)).toBe(-2)
    sorter.dispose()
  })

  /** 验证单材质网格在完整绘制范围内排序并保留面组信息。 */
  it('单材质忽略几何面组，在完整绘制范围内排序', () => {
    const original = geometry()
    original.addGroup(0, 3, 0)
    original.addGroup(3, 3, 1)
    const mesh = new THREE.Mesh(original, new THREE.MeshBasicMaterial())
    const sorter = new TransparentGeometry(mesh)

    render(mesh)

    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([3, 4, 5, 0, 1, 2]),
    )
    expect(mesh.geometry.groups).toEqual(original.groups)
    sorter.dispose()
  })

  /** 验证多材质网格仅在各面组内部排序并保留归属与范围。 */
  it('多材质只在各面组内排序，保留材质归属和绘制范围', () => {
    const original = geometry()
    original.addGroup(0, 3, 0)
    original.addGroup(3, 3, 1)
    const mesh = new THREE.Mesh(original, [
      new THREE.MeshBasicMaterial(),
      new THREE.MeshBasicMaterial(),
    ])
    const sorter = new TransparentGeometry(mesh)

    render(mesh)

    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([0, 1, 2, 3, 4, 5]),
    )
    expect(mesh.geometry.groups).toEqual(original.groups)
    expect(mesh.geometry.drawRange).toEqual(original.drawRange)
    sorter.dispose()
  })

  /** 验证多个材质组各自独立按远到近排序且不跨组移动。 */
  it('多个材质组分别由远到近，不把远三角形移入其他材质组', () => {
    const original = geometry().setIndex([0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5])
    original.addGroup(0, 6, 0)
    original.addGroup(6, 6, 1)
    const mesh = new THREE.Mesh(original, [
      new THREE.MeshBasicMaterial(),
      new THREE.MeshBasicMaterial(),
    ])
    const sorter = new TransparentGeometry(mesh)

    render(mesh)

    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([3, 4, 5, 0, 1, 2, 3, 4, 5, 0, 1, 2]),
    )
    expect(mesh.geometry.groups).toEqual(original.groups)
    sorter.dispose()
  })

  /** 验证绘制范围之外的三角面不会被移入可见绘制范围。 */
  it('部分绘制范围之外的三角形不移入可见范围', () => {
    const original = geometry()
    original.setDrawRange(0, 3)
    const mesh = new THREE.Mesh(original)
    const sorter = new TransparentGeometry(mesh)

    render(mesh)

    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([0, 1, 2, 3, 4, 5]),
    )
    expect(mesh.geometry.drawRange).toEqual({ start: 0, count: 3 })
    sorter.dispose()
  })

  /** 验证包装原渲染前回调时保持上下文与参数并在释放后恢复。 */
  it('调用旧回调时保持网格this与全部渲染参数，释放后恢复回调', () => {
    const mesh = new THREE.Mesh(geometry(), new THREE.MeshBasicMaterial())
    const previous = vi.fn(function (this: THREE.Mesh) {
      expect(this).toBe(mesh)
    })
    mesh.onBeforeRender = previous
    const sorter = new TransparentGeometry(mesh)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const group = new THREE.Group()
    const renderer = rendererDrawingInto(null)
    mesh.onBeforeRender(
      renderer,
      scene,
      camera,
      mesh.geometry,
      mesh.material,
      group,
    )

    expect(previous).toHaveBeenCalledExactlyOnceWith(
      renderer,
      scene,
      camera,
      mesh.geometry,
      mesh.material,
      group,
    )
    sorter.dispose()
    expect(mesh).toHaveProperty('onBeforeRender', previous)
  })

  /** 验证释放时先还原原始几何且仅销毁克隆几何一次。 */
  it('释放克隆一次且先还原几何，不释放共享原件', () => {
    const original = geometry()
    const mesh = new THREE.Mesh(original)
    const sorter = new TransparentGeometry(mesh)
    const release = vi.spyOn(mesh.geometry, 'dispose')
    const originalRelease = vi.spyOn(original, 'dispose')
    mesh.geometry.addEventListener('dispose', () =>
      expect(mesh.geometry).toBe(original),
    )

    sorter.dispose()
    sorter.dispose()

    expect(release).toHaveBeenCalledOnce()
    expect(originalRelease).not.toHaveBeenCalled()
  })

  /** 验证同深度三角面保持原顺序且替换属性后重新计算。 */
  it('相同深度保留原三角形顺序，属性替换也能重新计算', () => {
    const mesh = new THREE.Mesh(geometry())
    const sorter = new TransparentGeometry(mesh)
    render(mesh)
    const position = mesh.geometry.getAttribute('position')
    const replacement = new THREE.Float32BufferAttribute(
      new Float32Array(position.array),
      3,
    )
    for (let vertex = 0; vertex < 6; vertex += 1) replacement.setZ(vertex, -2)
    mesh.geometry.setAttribute('position', replacement)

    render(mesh)

    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([0, 1, 2, 3, 4, 5]),
    )
    sorter.dispose()
  })

  /** 验证法线、纹理坐标与颜色等附加顶点属性逐项深克隆。 */
  it('顶点附加属性逐项深克隆，不改法线与纹理数据', () => {
    const original = geometry()
    original.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute(new Float32Array(18).fill(1), 3),
    )
    original.setAttribute(
      'uv',
      new THREE.Float32BufferAttribute(new Float32Array(12).fill(0.5), 2),
    )
    original.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(new Float32Array(18).fill(0.7), 3),
    )
    const mesh = new THREE.Mesh(original)
    const sorter = new TransparentGeometry(mesh)

    render(mesh)

    for (const name of ['position', 'normal', 'uv', 'color']) {
      expect(mesh.geometry.getAttribute(name).array).toEqual(
        original.getAttribute(name).array,
      )
      expect(mesh.geometry.getAttribute(name).array).not.toBe(
        original.getAttribute(name).array,
      )
    }
    sorter.dispose()
  })

  /** 验证释放时不会覆盖外部已替换的新几何或回调。 */
  it('外部更换几何或回调时不覆盖外部的新资源', () => {
    const mesh = new THREE.Mesh(geometry())
    const sorter = new TransparentGeometry(mesh)
    const replacement = geometry()
    mesh.geometry = replacement
    render(mesh)
    const callback = vi.fn()
    mesh.onBeforeRender = callback

    sorter.dispose()

    expect(mesh.geometry).toBe(replacement)
    expect(mesh).toHaveProperty('onBeforeRender', callback)
  })
})

/** 验证支持排序的几何边界条件与不支持用例的跳过行为。 */
describe('排序范围', () => {
  /**
   * 验证不受支持的几何或网格类型保持原几何与原渲染回调。
   * @param _name 测试用例名称
   * @param create 测试网格工厂函数
   */
  it.each([
    [
      '非整数位置数量',
      () =>
        new THREE.Mesh(
          new THREE.BufferGeometry()
            .setAttribute(
              'position',
              new THREE.Float32BufferAttribute(new Float32Array(5), 3),
            )
            .setIndex([0, 0, 0]),
        ),
    ],
    [
      '归一化索引',
      () =>
        new THREE.Mesh(
          geometry().setIndex(
            new THREE.Uint16BufferAttribute([0, 1, 2], 1, true),
          ),
        ),
    ],
    ['位置缺失', () => new THREE.Mesh(new THREE.BufferGeometry())],
    [
      '空位置',
      () =>
        new THREE.Mesh(
          new THREE.BufferGeometry().setAttribute(
            'position',
            new THREE.Float32BufferAttribute([], 3),
          ),
        ),
    ],
    [
      '位置分量不足',
      () =>
        new THREE.Mesh(
          new THREE.BufferGeometry().setAttribute(
            'position',
            new THREE.Float32BufferAttribute([0, 0, 1, 1, 2, 2], 2),
          ),
        ),
    ],
    [
      '顶点不完整',
      () =>
        new THREE.Mesh(
          new THREE.BufferGeometry().setAttribute(
            'position',
            new THREE.Float32BufferAttribute(new Float32Array(15), 3),
          ),
        ),
    ],
    ['索引不完整', () => new THREE.Mesh(geometry().setIndex([0, 1]))],
    ['索引越界', () => new THREE.Mesh(geometry().setIndex([0, 1, 6]))],
    [
      '浮点索引',
      () =>
        new THREE.Mesh(
          geometry().setIndex(new THREE.Float32BufferAttribute([0, 0.5, 2], 1)),
        ),
    ],
    [
      '索引尺寸错误',
      () =>
        new THREE.Mesh(
          geometry().setIndex(
            new THREE.Uint16BufferAttribute([0, 1, 2, 3, 4, 5], 2),
          ),
        ),
    ],
    ['蒙皮', () => new THREE.SkinnedMesh(geometry())],
    [
      '实例',
      () =>
        new THREE.InstancedMesh(geometry(), new THREE.MeshBasicMaterial(), 1),
    ],
    ['批次实例', () => new THREE.BatchedMesh(1, 20, 60)],
    [
      '形变',
      () => {
        const result = geometry()
        result.morphAttributes.position = [
          new THREE.Float32BufferAttribute(new Float32Array(18), 3),
        ]
        return new THREE.Mesh(result)
      },
    ],
    [
      '形变权重',
      () => {
        const mesh = new THREE.Mesh(geometry())
        mesh.morphTargetInfluences = [1]
        return mesh
      },
    ],
    [
      '超出两万三角形',
      () =>
        new THREE.Mesh(
          new THREE.BufferGeometry().setAttribute(
            'position',
            new THREE.Float32BufferAttribute(new Float32Array(20_001 * 9), 3),
          ),
        ),
    ],
    [
      '绘制范围不完整',
      () => {
        const result = geometry()
        result.setDrawRange(1, 3)
        return new THREE.Mesh(result)
      },
    ],
    [
      '绘制范围负数',
      () => {
        const result = geometry()
        result.setDrawRange(-3, 3)
        return new THREE.Mesh(result)
      },
    ],
    [
      '材质组重叠',
      () => {
        const result = geometry()
        result.addGroup(0, 6, 0)
        result.addGroup(3, 3, 1)
        return new THREE.Mesh(result, [
          new THREE.MeshBasicMaterial(),
          new THREE.MeshBasicMaterial(),
        ])
      },
    ],
    [
      '材质组负数',
      () => {
        const result = geometry()
        result.addGroup(-3, 3, 0)
        return new THREE.Mesh(result, [new THREE.MeshBasicMaterial()])
      },
    ],
  ])('%s 保持原几何与渲染回调', (_name, create) => {
    const mesh = create()
    const original = mesh.geometry
    const before = vi.fn()
    mesh.onBeforeRender = before

    expect(TransparentGeometry.supports(mesh)).toBe(false)
    const sorter = new TransparentGeometry(mesh)
    expect(mesh.geometry).toBe(original)
    expect(mesh).toHaveProperty('onBeforeRender', before)
    sorter.dispose()
    expect(mesh.geometry).toBe(original)
  })

  /** 验证处于上限阈值的静态三角形几何允许参与排序。 */
  it('恰好两万完整静态三角形可以排序', () => {
    const result = new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.Float32BufferAttribute(new Float32Array(20_000 * 9), 3),
    )

    expect(TransparentGeometry.supports(new THREE.Mesh(result))).toBe(true)
  })

  /** 验证材质组与部分绘制范围按交集排序且保留范围外三角形。 */
  it('材质组与部分绘制范围取交集，非绘制三角形保留', () => {
    const original = geometry()
    original.addGroup(0, 6, 0)
    original.addGroup(6, 0, 1)
    original.setDrawRange(3, Infinity)
    const mesh = new THREE.Mesh(original, [new THREE.MeshBasicMaterial()])
    const sorter = new TransparentGeometry(mesh)

    render(mesh)

    expect(mesh.geometry.index?.array).toEqual(
      new Uint16Array([0, 1, 2, 3, 4, 5]),
    )
    expect(mesh.geometry.groups).toEqual(original.groups)
    expect(mesh.geometry.drawRange).toEqual(original.drawRange)
    sorter.dispose()
  })
})
