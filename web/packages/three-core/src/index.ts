// ⚠ 启动期代码请使用 `@dt/three-core/host` 入口，避免通过本桶文件引入渲染依赖。
/** @fileoverview `@dt/three-core` 包公共导出入口，聚合场景渲染、模型加载与特效运行时能力。 */
export { default as TwinScene } from './TwinScene.vue'
export type { SceneLayerValues } from './sceneLayers'
export { loadTwinModel } from './modelLoader'
export type {
  GltfSource,
  TwinModelAsset,
  TwinModelLoadOptions,
} from './modelLoader'
export {
  WEBGL_UNAVAILABLE_MESSAGE,
  createSceneCore,
  createWebGLRenderer,
  disposeScene,
  disposeSceneGraph,
  frameObject,
} from './sceneCore'
export type {
  SceneCore,
  SceneCoreOptions,
  SceneRenderer,
  SceneRendererFactory,
} from './sceneCore'
export { captureSnapshotDataUrl, registerGlSnapshot } from './glCapture'
export type {
  GlSnapshotSource,
  SnapshotDataUrlOptions,
  SnapshotableCore,
} from './glCapture'
export {
  configureTwinModelHost,
  resetTwinModelHost,
  resolveTwinEffectPluginFileUrl,
  resolveTwinModelEffectUrl,
  resolveTwinModelUrl,
} from './host'
export type { TwinModelHost } from './host'
export { EditorScene } from './editorScene'
export type { GizmoChange, GizmoMode } from './transformGizmo'
export type {
  EditorSceneCallbacks,
  EditorSceneOptions,
  EditorSceneStatus,
  TwinCameraPose,
  TwinPickMode,
} from './editorScene'
export type { TwinSceneEntityKind, TwinSceneSelection } from './pickTargets'
export { useRenderLoop } from './useRenderLoop'
export type { RenderLoop, RenderLoopOptions } from './useRenderLoop'

export type { ModelAnimationEntry } from './animationCatalog'

export { default as TwinPanelPreview } from './TwinPanelPreview.vue'

export type { TwinPreviewAction } from './previewActions'
export { ModelEffectHost } from './modelEffects/effectHost'
export type {
  EffectActiveScenario,
  ModelEffectUserOverrides,
} from './modelEffects/runtime'
export type {
  EffectCameraPresetSpec,
  EffectLayerSpec,
  EffectScenarioCondition,
  EffectScenarioOperator,
  EffectScenarioSpec,
  EffectThemeSpec,
  EffectVariableSpec,
  ModelEffectPackage,
} from './modelEffects/schema'
export {
  SinglePluginPreviewHost,
  buildPreviewStageModel,
  computeAnchorCoordTransform,
  computeAutoCoordTransform,
} from './modelEffects/pluginRunner'
export type {
  EffectAnchorPreset,
  StageCoordTransform,
} from './modelEffects/pluginRunner'
export {
  SAFE_THREE_API,
  inspectModelStructure,
} from './modelEffects/pluginTypes'
export type {
  DisposableResource,
  EffectPluginDiagnostic,
  EffectPluginInstanceSpec,
  EffectPluginRunStatus,
  ModelStructureSnapshot,
  SafeThreeApi,
} from './modelEffects/pluginTypes'
