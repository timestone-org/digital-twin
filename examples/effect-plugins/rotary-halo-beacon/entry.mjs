/** @fileoverview 旋转全息遥测光环与状态光柱特效插件示例。 */

/** 创建旋转全息遥测光环与状态光柱特效插件实例。 */
export default function createEffectPlugin() {
  let holder = null
  let outerRing = null
  let innerRing = null
  let orbitGroup = null
  let beamMesh = null
  let ringMat = null
  let beamMat = null
  let activeCfg = {}

  /**
   * 将输入值解析为三维坐标，缺失或无效时回退至默认值。
   * @param raw 原始坐标输入
   * @param fallback 默认三维坐标
   */
  function readVec3(raw, fallback) {
    if (Array.isArray(raw) && raw.length >= 3) {
      return [Number(raw[0]) || 0, Number(raw[1]) || 0, Number(raw[2]) || 0]
    }
    return fallback
  }

  /**
   * 清理并释放当前已创建的特效场景对象与材质。
   * @param ctx 特效运行时上下文
   */
  function clearMeshes(ctx) {
    if (holder !== null) {
      holder.removeFromParent()
      holder.traverse((obj) => {
        if (obj.geometry && typeof obj.geometry.dispose === 'function') {
          obj.geometry.dispose()
        }
      })
      holder = null
    }
    if (ringMat !== null) {
      ringMat.dispose()
      ringMat = null
    }
    if (beamMat !== null) {
      beamMat.dispose()
      beamMat = null
    }
    outerRing = null
    innerRing = null
    orbitGroup = null
    beamMesh = null
    if (ctx && ctx.root) ctx.root.clear()
  }

  /**
   * 根据配置构建或重建特效场景对象。
   * @param ctx 特效运行时上下文
   * @param cfg 特效配置项
   */
  function buildScene(ctx, cfg) {
    clearMeshes(ctx)
    activeCfg = cfg || {}
    const THREE = ctx.THREE
    const radius = Math.max(0.3, Number(activeCfg.radius) || 1.65)
    const center = readVec3(activeCfg.center, [0, 1.1, 0])
    const colorHex =
      typeof activeCfg.ringColor === 'string' ? activeCfg.ringColor : '#00f0ff'

    holder = new THREE.Group()
    holder.position.set(center[0], center[1], center[2])

    ringMat = ctx.track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(colorHex),
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    )

    outerRing = new THREE.Mesh(
      ctx.track(new THREE.TorusGeometry(radius, 0.032, 12, 64)),
      ringMat,
    )
    outerRing.rotation.x = Math.PI / 2
    holder.add(outerRing)

    innerRing = new THREE.Mesh(
      ctx.track(new THREE.TorusGeometry(radius * 0.78, 0.02, 10, 48)),
      ringMat,
    )
    innerRing.rotation.x = Math.PI / 2
    holder.add(innerRing)

    orbitGroup = new THREE.Group()
    const nodeGeom = ctx.track(new THREE.SphereGeometry(0.08, 12, 12))
    for (let i = 0; i < 6; i += 1) {
      const angle = (i / 6) * Math.PI * 2
      const dot = new THREE.Mesh(nodeGeom, ringMat)
      dot.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius)
      orbitGroup.add(dot)
    }
    holder.add(orbitGroup)

    if (activeCfg.showBeam !== false) {
      const beamHeight = Math.max(0.4, Number(activeCfg.beamHeight) || 2.6)
      beamMat = ctx.track(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(colorHex),
          transparent: true,
          opacity: 0.24,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      )
      beamMesh = new THREE.Mesh(
        ctx.track(
          new THREE.CylinderGeometry(radius * 0.14, radius * 0.36, beamHeight, 24, 1, true),
        ),
        beamMat,
      )
      beamMesh.position.y = beamHeight * 0.5
      holder.add(beamMesh)
    }

    ctx.root.add(holder)
  }

  return {
    /**
     * 挂载特效并初始化显示内容。
     * @param ctx 特效运行时上下文
     */
    mount(ctx) {
      buildScene(ctx, ctx.config)
    },
    /**
     * 应用更新后的特效配置。
     * @param ctx 特效运行时上下文
     * @param nextConfig 更新后的特效配置项
     */
    applyConfig(ctx, nextConfig) {
      buildScene(ctx, nextConfig)
    },
    /**
     * 根据当前帧时间与测点状态更新特效动效和外观。
     * @param ctx 特效运行时上下文
     * @param frame 当前渲染帧数据
     */
    update(ctx, frame) {
      if (holder === null || ringMat === null) return
      const speedVar =
        typeof activeCfg.speedVar === 'string' && activeCfg.speedVar
          ? activeCfg.speedVar
          : 'speed'
      const faultVar =
        typeof activeCfg.faultVar === 'string' && activeCfg.faultVar
          ? activeCfg.faultVar
          : 'fault'
      const speed = Math.max(0, frame.readVar(speedVar))
      const isFault = frame.readVar(faultVar) >= 0.5
      const omega = (0.4 + (speed / 60) * 2.2) * frame.motionScale

      if (orbitGroup !== null) orbitGroup.rotation.y += frame.dt * omega
      if (innerRing !== null) {
        innerRing.rotation.z -= frame.dt * omega * 0.75
        innerRing.position.y = Math.sin(frame.elapsed * 2.4) * 0.12
      }
      if (outerRing !== null) {
        const s = 1 + Math.sin(frame.elapsed * (isFault ? 8 : 2.2)) * 0.04
        outerRing.scale.set(s, s, 1)
      }

      const targetHex = isFault
        ? typeof activeCfg.faultColor === 'string'
          ? activeCfg.faultColor
          : '#ff3352'
        : typeof activeCfg.ringColor === 'string'
          ? activeCfg.ringColor
          : '#00f0ff'
      ringMat.color.set(targetHex)
      ringMat.opacity = isFault
        ? 0.45 + 0.5 * Math.abs(Math.sin(frame.elapsed * 7))
        : 0.82
      if (beamMat !== null) {
        beamMat.color.set(targetHex)
        beamMat.opacity = isFault
          ? 0.18 + 0.25 * Math.abs(Math.sin(frame.elapsed * 7))
          : 0.22
      }
    },
    /**
     * 卸载特效并释放占用资源。
     * @param ctx 特效运行时上下文
     */
    dispose(ctx) {
      clearMeshes(ctx)
    },
  }
}
