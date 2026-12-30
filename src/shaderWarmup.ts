import * as THREE from 'three';
import type { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';

export interface WarmupOptions {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
  composer?: EffectComposer;
  textures?: THREE.Texture[];
}

export async function warmupShaders({
  renderer,
  scene,
  camera,
  composer,
  textures = [],
}: WarmupOptions): Promise<void> {
  const saved: Array<{ obj: THREE.Object3D; visible: boolean; frustumCulled: boolean }> = [];
  const liveLights = new Set<THREE.Light>();
  scene.traverseVisible((obj) => {
    if (obj instanceof THREE.Light) liveLights.add(obj);
  });

  const prevTarget = renderer.getRenderTarget();
  const usesOffscreenPass =
    composer !== undefined && composer.passes.filter((pass) => pass.enabled).length > 1;

  try {
    scene.traverse((obj) => {
      if (obj instanceof THREE.Light) {
        if (obj.visible && !liveLights.has(obj)) {
          saved.push({ obj, visible: obj.visible, frustumCulled: obj.frustumCulled });
          obj.visible = false;
        }
        return;
      }
      if (obj instanceof THREE.Camera) return;
      if (!obj.visible || obj.frustumCulled) {
        saved.push({ obj, visible: obj.visible, frustumCulled: obj.frustumCulled });
        obj.visible = true;
        obj.frustumCulled = false;
      }
    });

    for (const tex of textures) {
      renderer.initTexture(tex);
    }

    if (usesOffscreenPass && composer) {
      renderer.setRenderTarget(composer.readBuffer);
    }
    await renderer.compileAsync(scene, camera);
    if (usesOffscreenPass) {
      renderer.setRenderTarget(prevTarget);
    }

    if (composer) {
      composer.render();
    } else {
      renderer.render(scene, camera);
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  } finally {
    if (usesOffscreenPass) {
      renderer.setRenderTarget(prevTarget);
    }
    for (const entry of saved) {
      entry.obj.visible = entry.visible;
      entry.obj.frustumCulled = entry.frustumCulled;
    }
  }
}
