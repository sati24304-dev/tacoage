import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KITE_IDS, KITE_SPECS } from './kites';
import type { KiteId, ThermalZone } from './types';
import { GOAL_ALTITUDE } from './kiteSim';

export interface CharacterRig {
  root: THREE.Group;
  head?: THREE.Object3D;
  armL?: THREE.Object3D;
  armR?: THREE.Object3D;
  legL?: THREE.Object3D;
  legR?: THREE.Object3D;
}

export interface WorldHandles {
  playerRig: CharacterRig;
  helperRig: CharacterRig;
  kiteGroup: THREE.Group;
  kiteLine: THREE.Line;
  windsockPivot: THREE.Object3D | null;
  sunLight: THREE.DirectionalLight;
  goalBeacon: THREE.Group;
  textures: THREE.Texture[];
  setKiteType: (id: KiteId) => void;
  updateWindStreaks: (dt: number, windAngle: number, windSpeed: number, centerPos: THREE.Vector3) => void;
  updateClouds: (dt: number, windAngle: number, windSpeed: number) => void;
  updateThermals: (thermals: ThermalZone[], time: number) => void;
  updateKiteTails: (time: number, windSpeed: number) => void;
  updateFlags: (time: number, windAngle: number, windSpeed: number) => void;
  spawnConfetti: (origin: THREE.Vector3) => void;
  hideConfetti: () => void;
  updateConfetti: (dt: number) => void;
}

function createContactShadow(radius: number): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(radius * 2, radius * 2);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    uniforms: { uOpacity: { value: 0.42 } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float alpha = (1.0 - smoothstep(0.15, 1.0, d)) * uOpacity;
        gl_FragColor = vec4(0.05, 0.08, 0.14, alpha);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0.025;
  return mesh;
}

function createSunHalo(): THREE.Group {
  const group = new THREE.Group();
  // Core HDR New Year morning sun disc (triggers crisp subtle selective bloom)
  const coreMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.52, 1.28, 0.88),
    fog: false,
    toneMapped: false,
  });
  const core = new THREE.Mesh(new THREE.SphereGeometry(20, 16, 12), coreMat);
  group.add(core);

  // Soft additive atmospheric sunrise/morning glow sprite plane
  const haloMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms: {
      uColor: { value: new THREE.Color('#ffe4ad') },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 mvCenter = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        mvCenter.xy += position.xy;
        gl_Position = projectionMatrix * mvCenter;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float glow = exp(-d * d * 3.6) * 0.44 + exp(-d * d * 13.0) * 0.48;
        float alpha = clamp(glow * (1.0 - smoothstep(0.75, 1.0, d)), 0.0, 1.0);
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(185, 185), haloMat);
  group.add(halo);

  // Positioned in the eastern-northeastern crisp winter morning sky, balancing Mt. Fuji on the left
  group.position.set(285, 185, -340);
  group.matrixAutoUpdate = false;
  group.updateMatrix();
  return group;
}

function createMtFuji(): THREE.Mesh {
  // Stylized iconic Mt. Fuji (富士山) placed far behind the green foreground hills on the distant horizon (1 draw call)
  const radialSegs = 64;
  const heightSegs = 24;
  const baseRadius = 560;
  const topRadius = 52;
  const height = 385;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= heightSegs; iy++) {
    const t = iy / heightSegs; // 0 = base, 1 = summit rim
    // Classic sweeping concave catenary silhouette of Mt. Fuji
    const rBase = topRadius + (baseRadius - topRadius) * Math.pow(1 - t, 1.82);
    const yBase = t * height;

    for (let ix = 0; ix <= radialSegs; ix++) {
      const u = ix / radialSegs;
      const ang = u * Math.PI * 2;
      // Subtle volcanic ridges & gullies radiating from the summit
      const ridge =
        Math.sin(ang * 7.0 + 0.6) * 0.024 +
        Math.sin(ang * 13.0 - 1.1) * 0.012 +
        Math.cos(ang * 5.0 + 2.2) * 0.016;
      const r = rBase * (1 + ridge * (1 - t * 0.55));
      // Slight gentle undulation along the caldera summit rim (剣ヶ峰 silhouette)
      const rimDip = t > 0.92 ? Math.sin(ang * 3.0 + 0.4) * 5.4 * ((t - 0.92) / 0.08) : 0;
      const x = Math.cos(ang) * r;
      const z = Math.sin(ang) * r;
      positions.push(x, yBase + rimDip, z);
      uvs.push(u, t);
    }
  }

  // Close the flat caldera summit cap
  const stride = radialSegs + 1;
  for (let iy = 0; iy < heightSegs; iy++) {
    for (let ix = 0; ix < radialSegs; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }
  const centerIdx = positions.length / 3;
  positions.push(0, height - 5.0, 0);
  uvs.push(0.5, 1.0);
  const topRowStart = heightSegs * stride;
  for (let ix = 0; ix < radialSegs; ix++) {
    indices.push(topRowStart + ix, centerIdx, topRowStart + ix + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.62, 0.56, -0.54).normalize() },
      uFogColor: { value: new THREE.Color('#d6ebff') },
    },
    vertexShader: `
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vLocalPos = position;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;
      varying vec2 vUv;
      void main() {
        vec3 N = normalize(vWorldNormal);
        float h = clamp(vUv.y, 0.0, 1.0);
        float ang = atan(vLocalPos.z, vLocalPos.x);

        // Jagged natural snow-cap fingers descending into volcanic gullies
        float snowLine = 0.56
          + sin(ang * 9.0 + 0.5) * 0.075
          + sin(ang * 17.0 - 1.2) * 0.042
          + cos(ang * 5.0 + 2.0) * 0.032;
        float snowMask = smoothstep(snowLine - 0.035, snowLine + 0.035, h);

        // Distant indigo-blue mountain slope transitioning to paler misty foothills
        vec3 slopeDeep = vec3(0.26, 0.42, 0.68);
        vec3 slopeMid = vec3(0.44, 0.60, 0.82);
        vec3 slopeCol = mix(slopeMid, slopeDeep, smoothstep(0.08, 0.68, h));

        // Crisp sunlit snow with warm morning sunlight & cool sky shadows
        float ndl = dot(N, uSunDir);
        float sunLit = smoothstep(-0.18, 0.78, ndl);
        vec3 snowLit = vec3(1.0, 0.99, 0.96);
        vec3 snowShade = vec3(0.72, 0.84, 0.98);
        vec3 snowCol = mix(snowShade, snowLit, sunLit);

        // Warm morning peach-gold sheen on sunlit slopes
        vec3 slopeShaded = slopeCol * (0.78 + 0.34 * sunLit) + vec3(0.08, 0.05, 0.02) * max(ndl, 0.0);
        vec3 col = mix(slopeShaded, snowCol, snowMask);

        // Distant atmospheric aerial perspective so Mt. Fuji sits far behind the green foreground hills
        float baseHaze = (1.0 - smoothstep(0.0, 0.52, h)) * 0.56;
        float distHaze = 0.24;
        col = mix(col, uFogColor, clamp(baseHaze + distHaze, 0.0, 0.74));

        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  // Placed far behind the foreground green hills (hills sit at z ~ -460..-660; Fuji front skirt starts at z = -1000)
  mesh.position.set(-240, -18, -1560);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

function addSubtleClothGrain(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // Subtle woven fabric horizontal/vertical sheen + hoist edge shadow
  ctx.fillStyle = 'rgba(0, 0, 0, 0.03)';
  for (let y = 0; y < h; y += 6) {
    ctx.fillRect(0, y, w, 1);
  }
  const hoistGrad = ctx.createLinearGradient(0, 0, 26, 0);
  hoistGrad.addColorStop(0, 'rgba(0, 0, 0, 0.14)');
  hoistGrad.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = hoistGrad;
  ctx.fillRect(0, 0, 26, h);
}

function createHinomaruTexture(): THREE.CanvasTexture {
  // Official 3:2 Japanese National Flag (日本国旗 / 日の丸)
  const w = 512;
  const h = 342;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#fcfcfa';
  ctx.fillRect(0, 0, w, h);

  // Crimson-red disc, diameter = 3/5 of height
  ctx.fillStyle = '#bc002d';
  ctx.beginPath();
  ctx.arc(w * 0.5, h * 0.5, h * 0.3, 0, Math.PI * 2);
  ctx.fill();

  addSubtleClothGrain(ctx, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createKyokujitsukiTexture(): THREE.CanvasTexture {
  // 16-ray Rising Sun Flag (旭日旗) in 3:2 aspect ratio
  const w = 512;
  const h = 342;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#fcfcfa';
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.5;
  const outerR = Math.hypot(w, h);
  const rays = 16;
  const step = (Math.PI * 2) / rays; // 22.5 deg per pair
  const halfRay = step * 0.25;       // 11.25 deg red, 11.25 deg white

  ctx.fillStyle = '#bc002d';
  for (let i = 0; i < rays; i++) {
    const a = i * step;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a - halfRay) * outerR, cy + Math.sin(a - halfRay) * outerR);
    ctx.lineTo(cx + Math.cos(a + halfRay) * outerR, cy + Math.sin(a + halfRay) * outerR);
    ctx.closePath();
    ctx.fill();
  }

  // Central crimson sun disc
  ctx.beginPath();
  ctx.arc(cx, cy, h * 0.25, 0, Math.PI * 2);
  ctx.fill();

  addSubtleClothGrain(ctx, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createFlagMaterial(
  tex: THREE.CanvasTexture,
  sharedUniforms: { uTime: { value: number }; uWindSpeed: { value: number } },
  phase: number
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    map: tex,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'school-flag-flutter-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uWindSpeed = sharedUniforms.uWindSpeed;
    shader.uniforms.uPhase = { value: phase };
    shader.vertexShader =
      `uniform float uTime;\nuniform float uWindSpeed;\nuniform float uPhase;\n` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
      #include <begin_vertex>
      // Left edge (uv.x = 0) is pinned to the flagpole; fly end (uv.x = 1) billows in the wind
      float fly = pow(uv.x, 1.15);
      float spd = 4.2 + uWindSpeed * 0.48;
      float wave1 = sin(uTime * spd - uv.x * 5.2 + uv.y * 1.4 + uPhase);
      float wave2 = sin(uTime * (spd * 1.65) - uv.x * 9.0 - uv.y * 2.2 + uPhase * 1.7);
      transformed.z += (wave1 * 0.28 + wave2 * 0.08) * fly;
      transformed.y += cos(uTime * (spd * 0.85) - uv.x * 3.8 + uPhase) * 0.08 * fly - 0.14 * fly * (1.0 - clamp(uWindSpeed / 14.0, 0.2, 1.0));
      `
    );
  };
  return mat;
}

function makeTrackMarkings(): THREE.Group {
  const group = new THREE.Group();
  const lineMat = new THREE.MeshBasicMaterial({
    color: 0xfafbf7,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  // Merge all 3 oval track lanes into a single draw call (scaled 2x width & depth for 4x-area yard)
  const rz = 52;
  const straightHalf = 44;
  const centerZ = 8;
  const ribbonVerts: number[] = [];
  const width = 0.38;
  const pDir = new THREE.Vector3();
  const pSide = new THREE.Vector3();

  for (const laneOffset of [0, 5.2, 10.4]) {
    const pts: THREE.Vector3[] = [];
    const r = rz + laneOffset;
    const segs = 44;
    for (let i = 0; i <= segs; i++) {
      const a = -Math.PI / 2 + (Math.PI * i) / segs;
      pts.push(new THREE.Vector3(straightHalf + Math.cos(a) * r, 0.03, Math.sin(a) * r + centerZ));
    }
    for (let i = 0; i <= segs; i++) {
      const a = Math.PI / 2 + (Math.PI * i) / segs;
      pts.push(new THREE.Vector3(-straightHalf + Math.cos(a) * r, 0.03, Math.sin(a) * r + centerZ));
    }
    pts.push(pts[0]);

    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      pDir.subVectors(p1, p0).normalize();
      pSide.set(-pDir.z * width * 0.5, 0, pDir.x * width * 0.5);
      const ax = p0.x + pSide.x, az = p0.z + pSide.z;
      const bx = p0.x - pSide.x, bz = p0.z - pSide.z;
      const cx = p1.x + pSide.x, cz = p1.z + pSide.z;
      const dx = p1.x - pSide.x, dz = p1.z - pSide.z;
      ribbonVerts.push(ax, 0.03, az, bx, 0.03, bz, cx, 0.03, cz);
      ribbonVerts.push(bx, 0.03, bz, dx, 0.03, dz, cx, 0.03, cz);
    }
  }
  const mergedGeo = new THREE.BufferGeometry();
  mergedGeo.setAttribute('position', new THREE.Float32BufferAttribute(ribbonVerts, 3));
  const lanesMesh = new THREE.Mesh(mergedGeo, lineMat);
  lanesMesh.matrixAutoUpdate = false;
  lanesMesh.updateMatrix();
  group.add(lanesMesh);

  // Center finish line across south straightaway
  const finishGeo = new THREE.PlaneGeometry(0.70, 11.4);
  finishGeo.rotateX(-Math.PI / 2);
  const finishMesh = new THREE.Mesh(finishGeo, lineMat);
  finishMesh.position.set(0, 0.032, centerZ + rz + 5.2);
  finishMesh.matrixAutoUpdate = false;
  finishMesh.updateMatrix();
  group.add(finishMesh);

  // Midfield circle
  const circleGeo = new THREE.RingGeometry(14.0, 14.48, 56);
  circleGeo.rotateX(-Math.PI / 2);
  const circleMesh = new THREE.Mesh(circleGeo, lineMat);
  circleMesh.position.set(0, 0.03, centerZ);
  circleMesh.matrixAutoUpdate = false;
  circleMesh.updateMatrix();
  group.add(circleMesh);

  group.matrixAutoUpdate = false;
  group.updateMatrix();
  return group;
}

function createKiteTailMaterial(
  colorHex: number,
  sharedUniforms: { uTime: { value: number }; uWindSpeed: { value: number } },
  phase: number
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    color: colorHex,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'kite-tail-wave-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uWindSpeed = sharedUniforms.uWindSpeed;
    shader.uniforms.uPhase = { value: phase };
    shader.vertexShader =
      `uniform float uTime;\nuniform float uWindSpeed;\nuniform float uPhase;\n` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
      #include <begin_vertex>
      float tailT = max(0.0, -transformed.y / 3.5);
      float wSpd = 6.0 + uWindSpeed * 0.7;
      transformed.z += sin(uTime * wSpd - tailT * 6.5 + uPhase) * 0.34 * tailT;
      transformed.x += cos(uTime * (wSpd * 0.7) - tailT * 4.5 + uPhase) * 0.16 * tailT;
      `
    );
  };
  return mat;
}

function extractRig(sceneObj: THREE.Object3D): CharacterRig {
  const root = new THREE.Group();
  root.add(sceneObj);
  sceneObj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = false;
    }
  });
  return {
    root,
    head: sceneObj.getObjectByName('HeadPivot') ?? undefined,
    armL: sceneObj.getObjectByName('ArmLPivot') ?? undefined,
    armR: sceneObj.getObjectByName('ArmRPivot') ?? undefined,
    legL: sceneObj.getObjectByName('LegLPivot') ?? undefined,
    legR: sceneObj.getObjectByName('LegRPivot') ?? undefined,
  };
}

export async function buildWorld(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  isMobile = false
): Promise<WorldHandles> {
  const loader = new GLTFLoader();
  const texLoader = new THREE.TextureLoader();

  // Crisp winter / New Year morning atmospheric fog (clear visibility so Mt. Fuji reads sharply)
  scene.fog = new THREE.Fog('#d6ebff', 290, 980);

  // Balanced 3-point crisp New Year morning rig (paired with PMREM sky environment)
  const hemiLight = new THREE.HemisphereLight(0xcbe8ff, 0xd4b68c, 1.14);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xffe9be, 2.45);
  sunLight.position.set(42, 48, 28);
  sunLight.castShadow = true;
  const shadowRes = isMobile ? 1024 : 2048;
  sunLight.shadow.mapSize.set(shadowRes, shadowRes);
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 145;
  const d = 30;
  sunLight.shadow.camera.left = -d;
  sunLight.shadow.camera.right = d;
  sunLight.shadow.camera.top = d;
  sunLight.shadow.camera.bottom = -d;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.03;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const fillLight = new THREE.DirectionalLight(0x8ec6ff, 0.56);
  fillLight.position.set(-42, 30, -34);
  scene.add(fillLight);

  // Glowing New Year morning sun disc + atmospheric halo & iconic distant Mt. Fuji (富士山)
  scene.add(createSunHalo());
  scene.add(createMtFuji());

  // Load Nano Banana PBR textures + equirectangular sky + all GLB models in parallel
  const [
    skyTex,
    clayTex,
    clayNormalTex,
    clayRoughTex,
    grassTex,
    playerGltf,
    helperGltf,
    wadakoGltf,
    deltaGltf,
    parafoilGltf,
    schoolGltf,
    treeGltf,
    windsockGltf,
    choureidaiGltf,
    flagpoleGltf,
  ] = await Promise.all([
    texLoader.loadAsync('assets/textures/sky_equirect.png'),
    texLoader.loadAsync('assets/textures/ground_clay.png'),
    texLoader.loadAsync('assets/textures/ground_clay_normal.data.png'),
    texLoader.loadAsync('assets/textures/ground_clay_roughness.data.png'),
    texLoader.loadAsync('assets/textures/meadow_grass.png'),
    loader.loadAsync('assets/models/player.glb'),
    loader.loadAsync('assets/models/helper.glb'),
    loader.loadAsync(KITE_SPECS.wadako.modelPath),
    loader.loadAsync(KITE_SPECS.delta.modelPath),
    loader.loadAsync(KITE_SPECS.parafoil.modelPath),
    loader.loadAsync('assets/models/school_building.glb'),
    loader.loadAsync('assets/models/tree.glb'),
    loader.loadAsync('assets/models/windsock.glb'),
    loader.loadAsync('assets/models/choureidai.glb'),
    loader.loadAsync('assets/models/flagpole.glb'),
  ]);

  // Painted equirectangular skybox + PMREM environment reflections
  skyTex.colorSpace = THREE.SRGBColorSpace;
  skyTex.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = skyTex;
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envTex = pmrem.fromEquirectangular(skyTex).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.58;
  pmrem.dispose();

  const maxAniso = isMobile ? 4 : 8;
  const configureTileTex = (tex: THREE.Texture, rx: number, ry: number, isColor: boolean) => {
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(rx, ry);
    tex.anisotropy = maxAniso;
  };

  configureTileTex(clayTex, 42, 32, true);
  configureTileTex(clayNormalTex, 42, 32, false);
  configureTileTex(clayRoughTex, 42, 32, false);
  configureTileTex(grassTex, 72, 72, true);

  // Schoolyard packed clay/dirt field with PBR normal & roughness maps
  const yardGeo = new THREE.PlaneGeometry(384, 288);
  yardGeo.rotateX(-Math.PI / 2);
  const yardMat = new THREE.MeshStandardMaterial({
    map: clayTex,
    color: 0xffeccf,
    normalMap: clayNormalTex,
    normalScale: new THREE.Vector2(0.42, 0.42),
    roughnessMap: clayRoughTex,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.32,
  });
  const yardMesh = new THREE.Mesh(yardGeo, yardMat);
  yardMesh.position.set(0, 0, 8);
  yardMesh.receiveShadow = true;
  yardMesh.matrixAutoUpdate = false;
  yardMesh.updateMatrix();
  scene.add(yardMesh);

  // Outer surrounding sunlit meadow plane
  const grassGeo = new THREE.CircleGeometry(880, 40);
  grassGeo.rotateX(-Math.PI / 2);
  const grassMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    color: 0xdeefd0,
    roughness: 0.92,
    metalness: 0.0,
  });
  const grassMesh = new THREE.Mesh(grassGeo, grassMat);
  grassMesh.position.y = -0.05;
  grassMesh.matrixAutoUpdate = false;
  grassMesh.updateMatrix();
  scene.add(grassMesh);

  // Reusable build helper matrix
  const tmpMat = new THREE.Matrix4();
  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  const tmpEuler = new THREE.Euler();

  // Distant rolling hills ring with meadow texture & soft atmospheric tint -> 1 single InstancedMesh
  const hillGrassTex = grassTex.clone();
  hillGrassTex.needsUpdate = true;
  configureTileTex(hillGrassTex, 6, 3, true);
  const hillGeo = new THREE.SphereGeometry(1, 16, 10);
  const hillMat = new THREE.MeshStandardMaterial({
    map: hillGrassTex,
    color: 0x8ec298,
    roughness: 0.94,
    metalness: 0.0,
  });
  const hillInst = new THREE.InstancedMesh(hillGeo, hillMat, 16);
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * Math.PI * 2;
    const dist = 460 + (i % 3) * 65;
    tmpPos.set(Math.cos(ang) * dist, -10, Math.sin(ang) * dist);
    tmpQuat.identity();
    tmpScale.set(110 + (i % 4) * 32, 38 + (i % 3) * 18, 95 + (i % 2) * 36);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    hillInst.setMatrixAt(i, tmpMat);
  }
  hillInst.instanceMatrix.needsUpdate = true;
  hillInst.matrixAutoUpdate = false;
  hillInst.updateMatrix();
  scene.add(hillInst);

  // Track markings on the schoolyard
  scene.add(makeTrackMarkings());

  // Perimeter low fence (posts + rails) -> 1 single InstancedMesh draw call (2x width & depth)
  const fenceTransforms: Array<[number, number, number, number, number, number]> = [
    // Rails: [x, y, z, sx, sy, sz]
    [0, 2.1, 136, 352, 0.14, 0.14], // South rail
    [176, 2.1, 8, 0.14, 0.14, 256], // East rail
    [-176, 2.1, 8, 0.14, 0.14, 256], // West rail
    [-106, 2.1, -120, 140, 0.14, 0.14], // North-West flank rail beside school
    [106, 2.1, -120, 140, 0.14, 0.14], // North-East flank rail beside school
  ];
  for (let x = -176; x <= 176; x += 16) {
    fenceTransforms.push([x, 1.1, 136, 0.18, 2.2, 0.18]);
  }
  for (let z = -120; z <= 136; z += 16) {
    fenceTransforms.push([-176, 1.1, z, 0.18, 2.2, 0.18]);
    fenceTransforms.push([176, 1.1, z, 0.18, 2.2, 0.18]);
  }
  for (let x = -160; x <= -40; x += 16) {
    fenceTransforms.push([x, 1.1, -120, 0.18, 2.2, 0.18]);
    fenceTransforms.push([-x, 1.1, -120, 0.18, 2.2, 0.18]);
  }
  const fenceInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: 0xe2eaf2, roughness: 0.38, metalness: 0.45 }),
    fenceTransforms.length
  );
  tmpQuat.identity();
  for (let i = 0; i < fenceTransforms.length; i++) {
    const [x, y, z, sx, sy, sz] = fenceTransforms[i];
    tmpPos.set(x, y, z);
    tmpScale.set(sx, sy, sz);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    fenceInst.setMatrixAt(i, tmpMat);
  }
  fenceInst.instanceMatrix.needsUpdate = true;
  fenceInst.matrixAutoUpdate = false;
  fenceInst.updateMatrix();
  scene.add(fenceInst);

  // School Building along north edge (z = -126, scaled to match expanded yard)
  const schoolObj = schoolGltf.scene;
  schoolObj.position.set(0, 0, -126);
  schoolObj.scale.setScalar(1.35);
  schoolObj.traverse((c) => {
    if (c instanceof THREE.Mesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  schoolObj.updateMatrixWorld(true);
  scene.add(schoolObj);

  // Trees lining the expanded schoolyard perimeter -> InstancedMesh per mesh part
  const treeCoords: Array<[number, number, number]> = [
    // North flanks beside school building
    [-168, -114, 1.3],
    [-144, -116, 1.15],
    [-120, -114, 1.25],
    [-96, -116, 1.1],
    [-72, -114, 1.2],
    [-48, -116, 1.15],
    [48, -116, 1.15],
    [72, -114, 1.2],
    [96, -116, 1.1],
    [120, -114, 1.25],
    [144, -116, 1.15],
    [168, -114, 1.3],
    // West perimeter
    [-184, -96, 1.25],
    [-184, -68, 1.15],
    [-184, -40, 1.3],
    [-184, -12, 1.1],
    [-184, 16, 1.25],
    [-184, 44, 1.15],
    [-184, 72, 1.25],
    [-184, 100, 1.15],
    [-184, 124, 1.3],
    // East perimeter
    [184, -96, 1.2],
    [184, -68, 1.3],
    [184, -40, 1.15],
    [184, -12, 1.25],
    [184, 16, 1.1],
    [184, 44, 1.25],
    [184, 72, 1.15],
    [184, 100, 1.3],
    [184, 124, 1.2],
    // South perimeter
    [-156, 142, 1.25],
    [-128, 143, 1.15],
    [-100, 142, 1.25],
    [-72, 143, 1.1],
    [-44, 142, 1.2],
    [-16, 143, 1.15],
    [16, 143, 1.15],
    [44, 142, 1.2],
    [72, 143, 1.1],
    [100, 142, 1.25],
    [128, 143, 1.15],
    [156, 142, 1.25],
  ];
  treeGltf.scene.updateMatrixWorld(true);
  const treeParts: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; localMat: THREE.Matrix4 }> = [];
  treeGltf.scene.traverse((c) => {
    if (c instanceof THREE.Mesh) {
      treeParts.push({
        geometry: c.geometry,
        material: c.material,
        localMat: c.matrixWorld.clone(),
      });
    }
  });
  const treeRootMat = new THREE.Matrix4();
  const finalPartMat = new THREE.Matrix4();
  for (const part of treeParts) {
    const inst = new THREE.InstancedMesh(part.geometry, part.material, treeCoords.length);
    for (let i = 0; i < treeCoords.length; i++) {
      const [tx, tz, sc] = treeCoords[i];
      tmpPos.set(tx, 0, tz);
      tmpEuler.set(0, (tx * 1.7 + tz * 0.9) % (Math.PI * 2), 0);
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.setScalar(sc);
      treeRootMat.compose(tmpPos, tmpQuat, tmpScale);
      finalPartMat.multiplyMatrices(treeRootMat, part.localMat);
      inst.setMatrixAt(i, finalPartMat);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.matrixAutoUpdate = false;
    inst.updateMatrix();
    scene.add(inst);
  }

  // Windsock pole at NE corner of the track
  const windsockObj = windsockGltf.scene;
  windsockObj.position.set(72, 0, -56);
  windsockObj.traverse((c) => {
    if (c instanceof THREE.Mesh) c.castShadow = true;
  });
  scene.add(windsockObj);
  const windsockPivot = windsockObj.getObjectByName('SockPivot') ?? null;

  // Player & Helper characters
  const playerRig = extractRig(playerGltf.scene);
  playerRig.root.add(createContactShadow(0.45));
  scene.add(playerRig.root);

  const helperRig = extractRig(helperGltf.scene);
  helperRig.root.add(createContactShadow(0.45));
  scene.add(helperRig.root);

  // Kite variants (和凧 / デルタカイト / ふわっとカイト) + GPU-animated fluttering tails
  const kiteGroup = new THREE.Group();
  const tailUniforms = {
    uTime: { value: 0 },
    uWindSpeed: { value: 6.8 },
  };

  const kiteScenes: Record<KiteId, THREE.Object3D> = {
    wadako: wadakoGltf.scene,
    delta: deltaGltf.scene,
    parafoil: parafoilGltf.scene,
  };

  const kiteVariants = {} as Record<KiteId, THREE.Group>;
  for (const id of KITE_IDS) {
    const spec = KITE_SPECS[id];
    const variantGroup = new THREE.Group();
    variantGroup.name = `KiteVariant_${id}`;

    const model = kiteScenes[id];
    model.position.y = spec.modelYOffset;
    model.traverse((c) => {
      if (c instanceof THREE.Mesh) c.castShadow = true;
    });
    variantGroup.add(model);

    for (const tail of spec.tails) {
      const tailGeo = new THREE.PlaneGeometry(tail.width, tail.length, 1, 10);
      tailGeo.translate(0, -tail.length * 0.5, 0);
      const tailMesh = new THREE.Mesh(tailGeo, createKiteTailMaterial(tail.color, tailUniforms, tail.phase));
      tailMesh.position.set(tail.x, tail.y, tail.z);
      variantGroup.add(tailMesh);
    }

    variantGroup.visible = id === 'wadako';
    kiteVariants[id] = variantGroup;
    kiteGroup.add(variantGroup);
  }

  const setKiteType = (id: KiteId) => {
    for (const kid of KITE_IDS) {
      kiteVariants[kid].visible = kid === id;
    }
  };

  scene.add(kiteGroup);

  // Dynamic catenary kite string (18 segments is plenty smooth & lighter)
  const linePts = Array.from({ length: 18 }, () => new THREE.Vector3());
  const lineGeo = new THREE.BufferGeometry().setFromPoints(linePts);
  const lineMat = new THREE.LineBasicMaterial({ color: 0xfffef5 });
  const kiteLine = new THREE.Line(lineGeo, lineMat);
  kiteLine.frustumCulled = false;
  scene.add(kiteLine);

  // ---------------------------------------------------------------------------
  // Morning Assembly Podium (朝礼台) & Flanking School Flagpoles (日本国旗・旭日旗)
  // ---------------------------------------------------------------------------
  const choureidaiObj = choureidaiGltf.scene;
  choureidaiObj.position.set(0, 0, -108.5);
  choureidaiObj.scale.setScalar(1.15);
  choureidaiObj.traverse((c) => {
    if (c instanceof THREE.Mesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  choureidaiObj.matrixAutoUpdate = false;
  choureidaiObj.updateMatrix();
  scene.add(choureidaiObj);

  // Two tall flagpoles flanking the left & right sides of the morning assembly podium
  // School main building is ~17.3m tall; flags centered at y = 8.55m (~half school height)
  const hinomaruTex = createHinomaruTexture();
  const kyokujitsuTex = createKyokujitsukiTexture();
  const flagUniforms = {
    uTime: { value: 0 },
    uWindSpeed: { value: 6.8 },
  };

  const flagGeo = new THREE.PlaneGeometry(4.5, 3.0, 14, 6);
  flagGeo.translate(2.33, 0, 0); // Hoist edge sits cleanly beside the mast (+0.08m clearance)

  const flagSpecs: Array<{ x: number; z: number; tex: THREE.CanvasTexture; phase: number }> = [
    { x: -8.0, z: -108.5, tex: hinomaruTex, phase: 0.0 },   // Left pole: 日本国旗 (Hinomaru)
    { x: 8.0, z: -108.5, tex: kyokujitsuTex, phase: 1.75 }, // Right pole: 旭日旗 (16-ray Kyokujitsuki)
  ];

  const flagPivots: Array<{ pivot: THREE.Group; phase: number }> = [];
  for (let i = 0; i < flagSpecs.length; i++) {
    const spec = flagSpecs[i];
    const poleObj = i === 0 ? flagpoleGltf.scene : flagpoleGltf.scene.clone(true);
    poleObj.position.set(spec.x, 0, spec.z);
    poleObj.traverse((c) => {
      if (c instanceof THREE.Mesh) {
        c.castShadow = true;
        c.receiveShadow = true;
      }
    });
    poleObj.matrixAutoUpdate = false;
    poleObj.updateMatrix();
    scene.add(poleObj);

    const pivot = new THREE.Group();
    pivot.position.set(spec.x, 8.55, spec.z);
    const flagMesh = new THREE.Mesh(flagGeo, createFlagMaterial(spec.tex, flagUniforms, spec.phase));
    flagMesh.castShadow = true;
    pivot.add(flagMesh);
    scene.add(pivot);
    flagPivots.push({ pivot, phase: spec.phase });
  }

  // Multi-layered Painterly Soft-Lit 3D Clouds -> 1 single InstancedMesh with GPU vertex-shader drift!
  const cloudSpecs: Array<[number, number, number, number, boolean]> = [
    // Mid-altitude clouds across expanded yard
    [-115, 42, -92, 4.2, true],
    [118, 48, -74, 4.5, true],
    [-48, 52, -135, 4.8, true],
    [42, 56, 72, 4.4, true],
    [-145, 54, 48, 4.6, false],
    [142, 58, 62, 4.8, true],
    [-15, 46, -42, 3.6, true],
    // Main cloud deck (70..96m) covering the full 4x sky
    [-82, 72, -48, 6.0, true],
    [0, 75, -36, 6.4, true],
    [78, 74, -26, 5.8, true],
    [-44, 81, 28, 6.2, false],
    [48, 83, 38, 6.0, true],
    [-112, 84, -104, 6.8, false],
    [108, 86, -108, 7.0, true],
    [0, 90, -78, 7.2, true],
    [-34, 93, 2, 6.2, true],
    [38, 92, -12, 6.2, true],
    [-148, 78, -12, 6.4, true],
    [152, 80, 14, 6.5, false],
    [-96, 88, 96, 6.6, true],
    [98, 89, 102, 6.8, false],
    [0, 86, 118, 6.4, true],
    [-168, 92, -88, 7.0, true],
    [168, 94, -76, 7.2, true],
  ];
  const puffOffsets: Array<[number, number, number, number]> = [
    [0, 0.2, 0, 2.3],
    [-2.0, -0.1, 0.3, 1.7],
    [2.1, -0.15, -0.2, 1.85],
    [-0.9, 0.85, -0.4, 1.55],
    [1.1, 0.75, 0.5, 1.5],
    [0.2, -0.35, 1.3, 1.4],
  ];

  const totalCloudPuffs = cloudSpecs.length * puffOffsets.length;
  const cloudGeo = new THREE.SphereGeometry(1, 14, 10);
  const clusterMeta = new Float32Array(totalCloudPuffs * 3); // baseX, baseZ, speed
  const cloudDriftUniform = { value: new THREE.Vector2(0, 0) };

  const cloudMat = new THREE.ShaderMaterial({
    uniforms: {
      uCloudDrift: cloudDriftUniform,
      uSunDir: { value: new THREE.Vector3(0.62, 0.56, -0.54).normalize() },
      uTopColor: { value: new THREE.Color('#fffcf2') },
      uShadowColor: { value: new THREE.Color('#a9ccf0') },
      uRimColor: { value: new THREE.Color('#ffe4b0') },
      uFogColor: { value: new THREE.Color('#d6ebff') },
      uFogNear: { value: 290.0 },
      uFogFar: { value: 980.0 },
    },
    vertexShader: `
      attribute vec3 aCloudCluster;
      uniform vec2 uCloudDrift;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vTint;
      varying float vFogDepth;
      void main() {
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0);
        #endif
        vec4 localPos = vec4(position, 1.0);
        vec3 n = normal;
        #ifdef USE_INSTANCING
          localPos = instanceMatrix * localPos;
          n = mat3(instanceMatrix) * n;
        #endif
        float cSpeed = aCloudCluster.z;
        float wrappedX = mod(aCloudCluster.x + uCloudDrift.x * cSpeed + 240.0, 480.0) - 240.0;
        float wrappedZ = mod(aCloudCluster.y + uCloudDrift.y * cSpeed + 210.0, 420.0) - 210.0;
        localPos.x += (wrappedX - aCloudCluster.x);
        localPos.z += (wrappedZ - aCloudCluster.y);
        vec4 worldPos = modelMatrix * localPos;
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * n);
        vec4 mvPosition = viewMatrix * worldPos;
        vFogDepth = -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uTopColor;
      uniform vec3 uShadowColor;
      uniform vec3 uRimColor;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vTint;
      varying float vFogDepth;
      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        // Soft wrap diffuse + upward sky hemisphere lighting so undersides glow pale sky-blue instead of muddy grey
        float ndl = dot(N, uSunDir) * 0.5 + 0.5;
        float upFactor = N.y * 0.5 + 0.5;
        float lightMix = smoothstep(0.18, 0.88, ndl * 0.65 + upFactor * 0.35);
        vec3 col = mix(uShadowColor, uTopColor, lightMix) * vTint;
        // Subtle sunlit silver-lining Fresnel rim
        float rim = pow(max(1.0 - max(dot(N, V), 0.0), 0.0), 2.6);
        float sunAlign = smoothstep(-0.2, 0.9, dot(-V, uSunDir));
        col += uRimColor * rim * (0.12 + 0.22 * sunAlign);
        // Linear horizon fog blend
        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogFactor * 0.72);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const cloudInst = new THREE.InstancedMesh(cloudGeo, cloudMat, totalCloudPuffs);
  const brightCol = new THREE.Color(0xffffff);
  const softCol = new THREE.Color(0xf2f7ff);
  tmpQuat.identity();
  let puffIdx = 0;
  for (let c = 0; c < cloudSpecs.length; c++) {
    const [cx, cy, cz, sc, bright] = cloudSpecs[c];
    const cSpeed = 0.35 + (sc % 1) * 0.4;
    const col = bright ? brightCol : softCol;
    for (let p = 0; p < puffOffsets.length; p++) {
      const [ox, oy, oz, r] = puffOffsets[p];
      tmpPos.set(cx + ox * sc, cy + oy * sc, cz + oz * sc);
      tmpScale.set(r * sc * 1.15, r * sc * 0.78, r * sc * 1.05);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      cloudInst.setMatrixAt(puffIdx, tmpMat);
      cloudInst.setColorAt(puffIdx, col);
      clusterMeta[puffIdx * 3] = cx;
      clusterMeta[puffIdx * 3 + 1] = cz;
      clusterMeta[puffIdx * 3 + 2] = cSpeed;
      puffIdx++;
    }
  }
  cloudGeo.setAttribute('aCloudCluster', new THREE.InstancedBufferAttribute(clusterMeta, 3));
  cloudInst.instanceMatrix.needsUpdate = true;
  if (cloudInst.instanceColor) cloudInst.instanceColor.needsUpdate = true;
  cloudInst.frustumCulled = false;
  cloudInst.matrixAutoUpdate = false;
  cloudInst.updateMatrix();
  scene.add(cloudInst);

  // Celebratory Golden Goal Ring above the clouds (y = 100m) with selective bloom glow
  const goalBeacon = new THREE.Group();
  const ringMat = new THREE.MeshStandardMaterial({
    color: 0xffe478,
    emissive: 0xffbf24,
    emissiveIntensity: 1.55,
    roughness: 0.25,
    metalness: 0.35,
    transparent: true,
    opacity: 0.85,
  });
  const mainRing = new THREE.Mesh(new THREE.TorusGeometry(32, 0.72, 10, 48), ringMat);
  mainRing.rotation.x = Math.PI / 2;
  goalBeacon.add(mainRing);
  goalBeacon.position.set(0, GOAL_ALTITUDE, -12);
  scene.add(goalBeacon);

  // Visible Thermal Updraft Rings (上昇気流) -> 1 single InstancedMesh (20 instances for 5 thermals)
  const THERMAL_RING_COUNT = 20;
  const thermalRingGeo = new THREE.RingGeometry(4.6, 5.5, 28);
  thermalRingGeo.rotateX(-Math.PI / 2);
  const thermalMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.35, 1.25, 0.68),
    transparent: true,
    opacity: 0.44,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: false,
  });
  const thermalInst = new THREE.InstancedMesh(thermalRingGeo, thermalMat, THERMAL_RING_COUNT);
  thermalInst.frustumCulled = false;
  scene.add(thermalInst);

  // 3D Wind Streak Ribbons -> 1 single InstancedMesh (40 instances)
  const STREAK_COUNT = 40;
  const streakGeo = new THREE.PlaneGeometry(4.6, 0.15);
  const streakMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.48,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const streakInst = new THREE.InstancedMesh(streakGeo, streakMat, STREAK_COUNT);
  streakInst.frustumCulled = false;
  const streakOffsets: Array<{ x: number; y: number; z: number; speedMul: number }> = [];
  for (let i = 0; i < STREAK_COUNT; i++) {
    streakOffsets.push({
      x: (Math.random() - 0.5) * 150,
      y: 4 + Math.random() * 98,
      z: (Math.random() - 0.5) * 150,
      speedMul: 0.8 + Math.random() * 0.6,
    });
  }
  scene.add(streakInst);

  // Pooled Confetti -> 1 single InstancedMesh (48 instances, instanceColor set before warmup)
  const CONFETTI_COUNT = 48;
  const confGeo = new THREE.PlaneGeometry(0.45, 0.25);
  const confMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const confettiInst = new THREE.InstancedMesh(confGeo, confMat, CONFETTI_COUNT);
  const confColors = [0xe63946, 0xffd166, 0xffffff, 0x2a9d8f, 0xff9ebb];
  const confColorObj = new THREE.Color();
  const confettiData: Array<{
    x: number; y: number; z: number;
    vx: number; vy: number; vz: number;
    rx: number; ry: number; rz: number;
    vrx: number; vry: number; vrz: number;
  }> = [];
  for (let i = 0; i < CONFETTI_COUNT; i++) {
    confColorObj.setHex(confColors[i % confColors.length]);
    confettiInst.setColorAt(i, confColorObj);
    confettiData.push({
      x: 0, y: -100, z: 0,
      vx: 0, vy: 0, vz: 0,
      rx: 0, ry: 0, rz: 0,
      vrx: 0, vry: 0, vrz: 0,
    });
  }
  if (confettiInst.instanceColor) confettiInst.instanceColor.needsUpdate = true;
  confettiInst.visible = false;
  confettiInst.frustumCulled = false;
  scene.add(confettiInst);

  // Pre-allocated update temporaries (zero per-frame allocations)
  const updMat = new THREE.Matrix4();
  const updPos = new THREE.Vector3();
  const updQuat = new THREE.Quaternion();
  const updScale = new THREE.Vector3(1, 1, 1);
  const updEuler = new THREE.Euler();

  const updateWindStreaks = (dt: number, windAngle: number, windSpeed: number, centerPos: THREE.Vector3) => {
    const wx = Math.cos(windAngle);
    const wz = Math.sin(windAngle);
    updEuler.set(0, -windAngle, 0);
    updQuat.setFromEuler(updEuler);
    updScale.set(1, 1, 1);

    for (let i = 0; i < STREAK_COUNT; i++) {
      const s = streakOffsets[i];
      s.x += wx * windSpeed * s.speedMul * 1.4 * dt;
      s.z += wz * windSpeed * s.speedMul * 1.4 * dt;
      const dx = s.x - centerPos.x;
      const dz = s.z - centerPos.z;
      if (dx > 80) s.x -= 160;
      else if (dx < -80) s.x += 160;
      if (dz > 80) s.z -= 160;
      else if (dz < -80) s.z += 160;

      updPos.set(s.x, s.y, s.z);
      updMat.compose(updPos, updQuat, updScale);
      streakInst.setMatrixAt(i, updMat);
    }
    streakInst.instanceMatrix.needsUpdate = true;
  };

  const updateClouds = (dt: number, windAngle: number, windSpeed: number) => {
    cloudDriftUniform.value.x += Math.cos(windAngle) * windSpeed * 0.16 * dt;
    cloudDriftUniform.value.y += Math.sin(windAngle) * windSpeed * 0.16 * dt;
  };

  const updateThermals = (thermals: ThermalZone[], time: number) => {
    updQuat.identity();
    let idx = 0;
    for (let i = 0; i < thermals.length && idx < THERMAL_RING_COUNT; i++) {
      const th = thermals[i];
      const span = th.yMax - th.yMin;
      for (let k = 0; k < 4 && idx < THERMAL_RING_COUNT; k++) {
        const yOff = (time * 11 + k * (span / 4)) % span;
        const pulse = 0.85 + Math.sin((yOff / span) * Math.PI) * 0.45;
        updPos.set(th.x, th.yMin + yOff, th.z);
        updScale.setScalar(pulse);
        updMat.compose(updPos, updQuat, updScale);
        thermalInst.setMatrixAt(idx, updMat);
        idx++;
      }
    }
    thermalInst.instanceMatrix.needsUpdate = true;
  };

  const updateKiteTails = (time: number, windSpeed: number) => {
    tailUniforms.uTime.value = time;
    tailUniforms.uWindSpeed.value = windSpeed;
  };

  const updateFlags = (time: number, windAngle: number, windSpeed: number) => {
    flagUniforms.uTime.value = time;
    flagUniforms.uWindSpeed.value = windSpeed;
    // Deflect head-on north wind gently along the school facade so both flags read cleanly while tracking live wind shifts
    const wx = Math.cos(windAngle);
    const wz = Math.sin(windAngle);
    const deflectedX = wx + (wz < 0 ? 0.68 * -wz : 0.25);
    const deflectedZ = wz * 0.42;
    const baseYaw = -Math.atan2(deflectedZ, deflectedX);
    for (const fp of flagPivots) {
      fp.pivot.rotation.y = baseYaw + Math.sin(time * 2.1 + fp.phase) * 0.06;
    }
  };

  const spawnConfetti = (origin: THREE.Vector3) => {
    confettiInst.visible = true;
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const p = confettiData[i];
      p.x = origin.x + (Math.random() - 0.5) * 8;
      p.y = origin.y + (Math.random() - 0.5) * 4;
      p.z = origin.z + (Math.random() - 0.5) * 8;
      p.vx = (Math.random() - 0.5) * 12;
      p.vy = 4 + Math.random() * 8;
      p.vz = (Math.random() - 0.5) * 12;
      p.rx = Math.random() * 6;
      p.ry = Math.random() * 6;
      p.rz = Math.random() * 6;
      p.vrx = Math.random() * 6;
      p.vry = Math.random() * 6;
      p.vrz = Math.random() * 6;
    }
  };

  const hideConfetti = () => {
    confettiInst.visible = false;
  };

  const updateConfetti = (dt: number) => {
    if (!confettiInst.visible) return;
    updScale.set(1, 1, 1);
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const p = confettiData[i];
      p.vy -= 5.5 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rx += p.vrx * dt;
      p.ry += p.vry * dt;
      p.rz += p.vrz * dt;
      updPos.set(p.x, p.y, p.z);
      updEuler.set(p.rx, p.ry, p.rz);
      updQuat.setFromEuler(updEuler);
      updMat.compose(updPos, updQuat, updScale);
      confettiInst.setMatrixAt(i, updMat);
    }
    confettiInst.instanceMatrix.needsUpdate = true;
  };

  return {
    playerRig,
    helperRig,
    kiteGroup,
    kiteLine,
    windsockPivot,
    sunLight,
    goalBeacon,
    textures: [skyTex, clayTex, clayNormalTex, clayRoughTex, grassTex, hillGrassTex, hinomaruTex, kyokujitsuTex],
    setKiteType,
    updateWindStreaks,
    updateClouds,
    updateThermals,
    updateKiteTails,
    updateFlags,
    spawnConfetti,
    hideConfetti,
    updateConfetti,
  };
}
