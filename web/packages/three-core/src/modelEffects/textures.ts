/** @fileoverview 模型特效程序化贴图生成工具，提供金属拉丝、光晕、雾气与方向箭头贴图。 */
import * as THREE from 'three'

/** 创建不可用绘制上下文时的兜底单像素贴图。 */
function fallbackTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array([255, 255, 255, 255]),
    1,
    1,
    THREE.RGBAFormat,
  )
  tex.needsUpdate = true
  return tex
}

/**
 * 使用指定绘制函数生成画布贴图。
 * @param width 贴图宽度
 * @param height 贴图高度
 * @param draw 画布绘制回调
 */
function makeCanvas(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
): THREE.Texture {
  if (typeof document === 'undefined') return fallbackTexture()
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (ctx === null) return fallbackTexture()
  draw(ctx)
  const texture = new THREE.CanvasTexture(canvas)
  texture.needsUpdate = true
  return texture
}

/** 生成用于金属表面表现的拉丝微纹理贴图。 */
export function createBrushedMetalTexture(): THREE.Texture {
  const tex = makeCanvas(256, 256, (ctx) => {
    ctx.fillStyle = '#808080'
    ctx.fillRect(0, 0, 256, 256)
    let seed = 42
    /** 基于固定种子生成伪随机数。 */
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return seed / 4294967296
    }
    for (let y = 0; y < 256; y++) {
      const shade = Math.round(114 + (rand() - 0.5) * 34)
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`
      ctx.fillRect(0, y, 256, 1)
    }
    for (let i = 0; i < 420; i++) {
      const shade = Math.round(100 + rand() * 58)
      ctx.fillStyle = `rgba(${shade},${shade},${shade},0.35)`
      ctx.fillRect(rand() * 256, rand() * 256, 20 + rand() * 70, 1)
    }
  })
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(3, 3)
  return tex
}

/** 生成中心高亮、边缘衰减的径向光晕贴图。 */
export function createGlowSpriteTexture(): THREE.Texture {
  return makeCanvas(128, 128, (ctx) => {
    const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62)
    g.addColorStop(0, 'rgba(255,255,255,1)')
    g.addColorStop(0.28, 'rgba(255,255,255,0.75)')
    g.addColorStop(0.65, 'rgba(255,255,255,0.18)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 128, 128)
  })
}

/** 生成用于雾气粒子的柔云贴图。 */
export function createSoftMistTexture(): THREE.Texture {
  return makeCanvas(128, 128, (ctx) => {
    const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 60)
    g.addColorStop(0, 'rgba(255,255,255,0.72)')
    g.addColorStop(0.45, 'rgba(255,255,255,0.34)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 128, 128)
  })
}

/** 生成三联方向箭头贴图。 */
export function createChevronTexture(): THREE.Texture {
  return makeCanvas(256, 128, (ctx) => {
    ctx.clearRect(0, 0, 256, 128)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const offsets = [58, 118, 178]
    const alphas = [0.42, 0.72, 1]
    offsets.forEach((cx, idx) => {
      ctx.strokeStyle = `rgba(255,255,255,${alphas[idx] ?? 1})`
      ctx.lineWidth = 14
      ctx.beginPath()
      ctx.moveTo(cx - 24, 24)
      ctx.lineTo(cx + 20, 64)
      ctx.lineTo(cx - 24, 104)
      ctx.stroke()
    })
  })
}
