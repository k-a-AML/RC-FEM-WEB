import * as THREE from 'three';

export const MAX_CRACK_SEGMENTS = 256;

const VERTEX_SHADER = /* glsl */ `
precision highp float;

in vec3 position;
in vec3 normal;
in vec4 color;

uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat3 normalMatrix;

out vec3 vPositionWS;
out vec3 vPositionOS;
out vec3 vNormalWS;
out vec4 vColor;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vPositionWS = worldPos.xyz;
  vPositionOS = position;
  vNormalWS = normalize(mat3(modelMatrix) * normal);
  vColor = color;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;
precision highp sampler2D;

in vec3 vPositionWS;
in vec3 vPositionOS;
in vec3 vNormalWS;
in vec4 vColor;

uniform vec3 cameraPosition;

// Concrete PBR Procedural Settings
uniform float uHardEdge;
uniform vec3  uBaseColor;
uniform vec3  uDarkColor;
uniform vec3  uPinholeColor;
uniform float uSmoothness;
uniform float uBumpIntensity;
uniform float uGrainScale;
uniform float uMottleScale;

// FEM Contour & Crack Settings
uniform vec3  uCrackColor;
uniform float uShowContour;
uniform float uEnableCracks;
uniform float uCutoutRatio;
uniform float uCutoutMinWidth;
uniform float uCrackJitterAmp;
uniform float uCrackJitterFreq;
uniform float uXRayAlpha;

// Fracture & Crushing States
uniform float uIsShearFailed;
uniform float uShearGapBoost;
uniform vec3  uShearCenter;
uniform float uIsConcreteCrushed;
uniform float uPreCrushProgress;
uniform vec3  uCrushCenter;

// Crack Segment DataTexture (width = 256, height = 2, RGBA32F)
// Row 0: (p0.x, p0.y, p0.z, w0)
// Row 1: (p1.x, p1.y, p1.z, w1)
uniform sampler2D uCrackTex;
uniform int uSegmentCount;

out vec4 fragColor;

float hash31(vec3 p) {
  p = fract(p * vec3(443.897, 441.423, 437.195));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}

float valueNoise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);

  return mix(
    mix(mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), u.x),
        mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), u.x), u.y),
    mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), u.x),
        mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), u.x), u.y),
    u.z
  );
}

void sampleConcreteProcedural(vec3 osPos, out vec3 concreteCol, out float microBump, out float smoothOut) {
  float nMed1 = valueNoise3D(osPos * uMottleScale);
  float nMed2 = valueNoise3D(osPos * (uMottleScale * 2.1) + vec3(4.2, 1.7, 9.1));
  float mottle = nMed1 * 0.65 + nMed2 * 0.35;

  float nFine = valueNoise3D(osPos * uGrainScale);
  float nMicro = valueNoise3D(osPos * (uGrainScale * 2.8));
  float grain = nFine * 0.7 + nMicro * 0.3;

  float nHole = valueNoise3D(osPos * (uGrainScale * 0.45));
  float pinholeMask = clamp((nHole - 0.78) * 6.0, 0.0, 1.0);

  vec3 col = mix(uBaseColor, uDarkColor, clamp(mottle * 0.55, 0.0, 1.0));
  col *= (0.94 + grain * 0.12);
  col = mix(col, uPinholeColor, pinholeMask * 0.32);

  concreteCol = col;
  microBump = (grain * 0.35 + mottle * 0.25) - pinholeMask * 0.18;
  smoothOut = clamp(uSmoothness * (1.0 - pinholeMask * 0.35) * (0.9 + mottle * 0.15), 0.0, 1.0);
}

vec3 rainbowColorMap(float val) {
  val = clamp(val, 0.0, 1.0);
  float r = clamp(1.5 - abs(val * 4.0 - 3.0), 0.0, 1.0);
  float g = clamp(1.5 - abs(val * 4.0 - 2.0), 0.0, 1.0);
  float b = clamp(1.5 - abs(val * 4.0 - 1.0), 0.0, 1.0);
  return vec3(r, g, b);
}

void main() {
  vec3 smoothN = normalize(vNormalWS);
  vec3 V = normalize(cameraPosition - vPositionWS);

  // ピン角（ハードエッジ）再現
  vec3 ddxPos = dFdx(vPositionWS);
  vec3 ddyPos = dFdy(vPositionWS);
  vec3 flatN = normalize(cross(ddxPos, ddyPos));
  vec3 baseN = normalize(mix(smoothN, flatN, uHardEdge));
  if (dot(baseN, V) < 0.0) baseN = -baseN;

  vec3 concreteAlbedo;
  float hCenter;
  float surfaceSmoothness;
  sampleConcreteProcedural(vPositionOS, concreteAlbedo, hCenter, surfaceSmoothness);

  // マイクロバンプ法線摂動
  float delta = 0.002;
  vec3 dCol; float dS;
  float hX, hY, hZ;
  sampleConcreteProcedural(vPositionOS + vec3(delta, 0.0, 0.0), dCol, hX, dS);
  sampleConcreteProcedural(vPositionOS + vec3(0.0, delta, 0.0), dCol, hY, dS);
  sampleConcreteProcedural(vPositionOS + vec3(0.0, 0.0, delta), dCol, hZ, dS);
  vec3 gradOS = vec3(hX - hCenter, hY - hCenter, hZ - hCenter) / delta;
  vec3 N = normalize(baseN - gradOS * (uBumpIntensity * 0.0018));

  // コンター合成
  vec3 albedo = concreteAlbedo;
  if (uShowContour > 0.5) {
    vec3 contourCol = rainbowColorMap(vColor.r);
    float lum = dot(concreteAlbedo, vec3(0.299, 0.587, 0.114)) * 1.25;
    albedo = contourCol * mix(1.0, lum, 0.25);
  }

  // 圧壊前兆・圧壊プロシージャルダメージ（変形不変の正規化高さ vColor.g & 実測FEM圧壊度 vColor.b で完全追従）
  float normHeight = vColor.g;
  float localCrush = vColor.b;
  float crushGlobal = max(uPreCrushProgress, uIsConcreteCrushed);
  if (crushGlobal > 0.02 || localCrush > 0.02) {
    // 梁上縁かぶり帯 (上端から約30mm: normHeight 0.78〜1.00) に集中
    float topBand = smoothstep(0.76, 0.96, normHeight);
    float distZ = abs(vPositionOS.z - uCrushCenter.z);
    float zoneFallback = crushGlobal * clamp(1.0 - (distZ / 0.22), 0.0, 1.0);
    float crushStrength = max(localCrush, zoneFallback * 0.85) * topBand;

    if (crushStrength > 0.01) {
      // 変形しても模様が流れないよう、材料固定の仮想Y座標 (normHeight * 0.18) を使用
      vec3 matCoord = vec3(vPositionOS.x, normHeight * 0.18, vPositionOS.z);
      // 水平〜わずかに波打つ圧縮割裂クラック帯
      float wave = (valueNoise3D(matCoord * 28.0) - 0.5) * 0.010;
      vec3 splitCoord = vec3(matCoord.x * 24.0, (matCoord.y + wave) * 340.0, matCoord.z * 22.0);
      float hCrack = smoothstep(0.56, 0.76, valueNoise3D(splitCoord));
      float meshCrack = smoothstep(0.60, 0.80, valueNoise3D(matCoord * vec3(55.0, 180.0, 55.0) + vec3(7.3, 2.1, 4.9)));
      float spallNoise = valueNoise3D(matCoord * 165.0);

      float splitMask = max(hCrack, meshCrack * 0.75);
      float spallBlend = clamp(crushStrength * (0.45 + uIsConcreteCrushed * 0.55), 0.0, 0.92);
      float crackBlend = clamp(splitMask * crushStrength * (1.15 + uIsConcreteCrushed * 0.45), 0.0, 0.98);

      vec3 spallColor = mix(vec3(0.24, 0.22, 0.20), vec3(0.38, 0.35, 0.32), spallNoise);
      albedo = mix(albedo, spallColor, spallBlend * (0.45 + 0.45 * spallNoise));
      albedo = mix(albedo, uCrackColor * 0.45, crackBlend);
      surfaceSmoothness = mix(surfaceSmoothness, 0.02, clamp(spallBlend + crackBlend, 0.0, 1.0));
      N = normalize(mix(N, N + vec3(0.0, (hCrack - 0.3) * 0.45, (spallNoise - 0.5) * 0.35), spallBlend));
    }
  }

  float currentAlpha = uXRayAlpha;

  // 離散亀裂ネットワーク SDF (DataTexture経由)
  if (uEnableCracks > 0.5 && uSegmentCount > 0) {
    vec3 crackSamplePos = vPositionOS;

    // 骨材迂回ジグザグノイズ歪み
    if (uCrackJitterAmp > 1e-5) {
      vec3 jCoord = crackSamplePos * uCrackJitterFreq;
      vec3 coarseJ = vec3(
        valueNoise3D(jCoord + vec3(11.3, 4.7, 2.1)),
        valueNoise3D(jCoord + vec3(5.9, 17.2, 8.4)),
        valueNoise3D(jCoord + vec3(23.1, 1.4, 13.8))
      ) - 0.5;
      float fineJ = valueNoise3D(jCoord * 2.4 + vec3(3.1, 7.7, 19.3)) - 0.5;
      crackSamplePos += (coarseJ * 1.35 + fineJ * 0.4) * uCrackJitterAmp;
    }

    float localGapScale = 1.0;
    if (uIsShearFailed > 0.5) {
      float distFromShear = length(vPositionOS - uShearCenter);
      float boostMask = clamp(1.0 - (distFromShear / 0.22), 0.0, 1.0);
      localGapScale = mix(1.0, uShearGapBoost, boostMask);
    }

    float minSDF_outer = 1000.0;
    float minSDF_inner = 1000.0;
    float bestEdgeRatio = 1.0;

    int segMax = min(uSegmentCount, 256);
    for (int i = 0; i < 256; i++) {
      if (i >= segMax) break;
      vec4 row0 = texelFetch(uCrackTex, ivec2(i, 0), 0);
      vec4 row1 = texelFetch(uCrackTex, ivec2(i, 1), 0);

      // [2026-12-31] 追加: 線分AABBによる早期カリング（描画結果は完全同一のまま距離計算を削減）
      float maxSegW = max(row0.w, row1.w) * localGapScale;
      vec3 segMin = min(row0.xyz, row1.xyz) - vec3(maxSegW);
      vec3 segMax = max(row0.xyz, row1.xyz) + vec3(maxSegW);
      if (any(lessThan(crackSamplePos, segMin)) || any(greaterThan(crackSamplePos, segMax))) {
        continue;
      }

      vec3 pa = crackSamplePos - row0.xyz;
      vec3 ba = row1.xyz - row0.xyz;
      float baLenSq = max(1e-6, dot(ba, ba));
      float h = clamp(dot(pa, ba) / baLenSq, 0.0, 1.0);

      float d = length(pa - ba * h);
      float w = mix(row0.w, row1.w, h) * localGapScale;

      float sdfOuter = d - w;
      if (sdfOuter < minSDF_outer) {
        minSDF_outer = sdfOuter;
        bestEdgeRatio = clamp(d / max(w, 1e-5), 0.0, 1.0);
      }

      // 下端の白い貫通スリットを防ぐため、通常曲げひび割れは暗い凹み溝として描画し、
      // 貫通透過(discard)はせん断脆性破壊時の主破断開口部のみに限定
      if (uIsShearFailed > 0.5 && localGapScale > 1.15) {
        float cutoutMask = smoothstep(uCutoutMinWidth * 0.8, max(uCutoutMinWidth * 1.6, uCutoutMinWidth + 0.0003), w);
        float effCutout = uCutoutRatio * cutoutMask;
        if (effCutout > 0.05) {
          minSDF_inner = min(minSDF_inner, d - (w * effCutout));
        }
      }
    }

    if (uCutoutRatio > 0.0 && minSDF_inner <= 0.0) {
      discard;
    } else if (minSDF_outer <= 0.0) {
      float grooveBlend = smoothstep(1.0, 0.15, bestEdgeRatio);
      vec3 crackShade = mix(uCrackColor * 1.15, uCrackColor * 0.22, grooveBlend);
      albedo = mix(albedo, crackShade, clamp(grooveBlend * 1.2, 0.0, 1.0));
      currentAlpha = mix(currentAlpha, 1.0, grooveBlend * 0.92);
      surfaceSmoothness = mix(surfaceSmoothness, 0.01, grooveBlend);
    }
  }

  // PBRライティング（上面白飛びを抑えつつ正面・斜めから凹凸とひび割れが映える配置）
  vec3 L1 = normalize(vec3(-0.52, 0.68, 0.42));
  vec3 L2 = normalize(vec3(0.55, 0.35, -0.55));
  vec3 H1 = normalize(L1 + V);

  float NdotL1 = clamp(dot(N, L1), 0.0, 1.0);
  float NdotL2 = clamp(dot(N, L2), 0.0, 1.0);
  float NdotV  = clamp(dot(N, V),  0.0, 1.0);
  float NdotH1 = clamp(dot(N, H1), 0.0, 1.0);

  vec3 f0 = vec3(0.04);
  vec3 fresnel = f0 + (1.0 - f0) * pow(1.0 - NdotV, 5.0) * surfaceSmoothness;
  float shininess = exp2(6.5 * surfaceSmoothness + 1.0);
  vec3 spec = pow(NdotH1, shininess) * fresnel * (shininess / 8.0) * NdotL1 * 0.45;

  vec3 diffuse = albedo * (NdotL1 * 0.76 + NdotL2 * 0.24);
  vec3 skyCol = vec3(0.22, 0.25, 0.29);
  vec3 gndCol = vec3(0.12, 0.13, 0.15);
  vec3 ambient = mix(gndCol, skyCol, clamp(N.y * 0.5 + 0.5, 0.0, 1.0)) * albedo;

  float rim = pow(1.0 - NdotV, 3.5) * 0.36;
  vec3 rimGlow = vec3(0.70, 0.84, 1.0) * rim * (1.0 - currentAlpha);

  fragColor = vec4(diffuse + spec + ambient + rimGlow, currentAlpha);
}
`;

export function createConcreteMaterial(crackTex) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: true,
    uniforms: {
      uHardEdge: { value: 1.0 },
      uBaseColor: { value: new THREE.Color(0.78, 0.79, 0.80) },
      uDarkColor: { value: new THREE.Color(0.68, 0.69, 0.71) },
      uPinholeColor: { value: new THREE.Color(0.42, 0.43, 0.45) },
      uSmoothness: { value: 0.28 },
      uBumpIntensity: { value: 0.22 },
      uGrainScale: { value: 140.0 },
      uMottleScale: { value: 10.0 },
      uCrackColor: { value: new THREE.Color(0.03, 0.03, 0.04) },
      uShowContour: { value: 1.0 },
      uEnableCracks: { value: 1.0 },
      uCutoutRatio: { value: 0.75 },
      uCutoutMinWidth: { value: 0.00085 },
      uCrackJitterAmp: { value: 0.00032 },
      uCrackJitterFreq: { value: 260.0 },
      uXRayAlpha: { value: 0.82 },
      uIsShearFailed: { value: 0.0 },
      uShearGapBoost: { value: 1.85 },
      uShearCenter: { value: new THREE.Vector3(0, 0, 0.3) },
      uIsConcreteCrushed: { value: 0.0 },
      uPreCrushProgress: { value: 0.0 },
      uCrushCenter: { value: new THREE.Vector3(0, 0.09, 0.7) },
      uCrackTex: { value: crackTex },
      uSegmentCount: { value: 0 },
    },
  });
}

// =========================================================================
// 内部鉄筋専用 PBR＆応力・降伏コンター可視化シェーダー (Unity FEM/RebarVisualizer 移植版)
// =========================================================================
const REBAR_VERTEX_SHADER = /* glsl */ `
precision highp float;

in vec3 position;
in vec3 normal;
in vec3 color;

uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;

out vec3 vPositionWS;
out vec3 vNormalWS;
out vec3 vColor;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vPositionWS = worldPos.xyz;
  vNormalWS = normalize(mat3(modelMatrix) * normal);
  vColor = color;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const REBAR_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

in vec3 vPositionWS;
in vec3 vNormalWS;
in vec3 vColor;

uniform vec3 cameraPosition;

uniform vec3  uBaseColor;
uniform float uMetallic;
uniform float uSmoothness;
uniform float uContourBlend;
uniform float uYieldGlow;

out vec4 fragColor;

vec3 rainbowColorMap(float val) {
  val = clamp(val, 0.0, 1.0);
  float r = clamp(1.5 - abs(val * 4.0 - 3.0), 0.0, 1.0);
  float g = clamp(1.5 - abs(val * 4.0 - 2.0), 0.0, 1.0);
  float b = clamp(1.5 - abs(val * 4.0 - 1.0), 0.0, 1.0);
  return vec3(r, g, b);
}

void main() {
  vec3 N = normalize(vNormalWS);
  vec3 V = normalize(cameraPosition - vPositionWS);
  if (dot(N, V) < 0.0) N = -N;

  vec3 albedo = uBaseColor;
  vec3 emission = vec3(0.0);

  if (vColor.b > 0.5) {
    // レインボーコンターモード (σ1 / σ3 / PEEQ)
    float contourVal = vColor.r;
    float yieldFactor = vColor.g;

    vec3 contourRgb = rainbowColorMap(contourVal);

    // 降伏時は明瞭な赤〜オレンジで発光強調
    if (yieldFactor > 0.05) {
      vec3 yieldColor = vec3(1.0, 0.15, 0.05);
      contourRgb = mix(contourRgb, yieldColor, clamp(yieldFactor * 1.5, 0.0, 1.0));
    }

    albedo = mix(uBaseColor, contourRgb, uContourBlend);

    // 降伏部の微小自己発光（コンクリート透過時にも視認性を確保）
    if (yieldFactor > 0.05 && uContourBlend > 0.05) {
      emission = vec3(1.0, 0.20, 0.05) * yieldFactor * uYieldGlow;
    }
  } else {
    // Dtモード: 従来どおりの鋼材＋引張オレンジ／圧縮青／降伏赤／破断マゼンタ表示を維持
    float signedRatio = vColor.r * 2.0 - 1.0;
    float stateCode = vColor.g;
    vec3 legacyCol = vec3(0.56, 0.60, 0.66);

    if (stateCode > 0.75) {
      legacyCol = vec3(1.0, 0.12, 0.90);
    } else if (stateCode > 0.25) {
      legacyCol = vec3(1.0, 0.15, 0.12);
    } else if (signedRatio > 0.05) {
      float t = clamp(signedRatio, 0.0, 1.0);
      legacyCol = mix(vec3(0.56, 0.60, 0.66), vec3(1.0, 0.45, 0.10), t);
    } else if (signedRatio < -0.05) {
      float t = clamp(-signedRatio, 0.0, 1.0);
      legacyCol = mix(vec3(0.56, 0.60, 0.66), vec3(0.12, 0.45, 1.0), t);
    }

    albedo = mix(uBaseColor, legacyCol, uContourBlend);
  }

  // PBR金属ライティング (キーライト + 補助ライト + 環境光 + 自己発光)
  vec3 L1 = normalize(vec3(0.45, 0.82, 0.35));
  vec3 L2 = normalize(vec3(-0.6, 0.35, -0.5));
  vec3 H1 = normalize(L1 + V);
  vec3 H2 = normalize(L2 + V);

  float NdotL1 = clamp(dot(N, L1), 0.0, 1.0);
  float NdotL2 = clamp(dot(N, L2), 0.0, 1.0);
  float NdotH1 = clamp(dot(N, H1), 0.0, 1.0);
  float NdotH2 = clamp(dot(N, H2), 0.0, 1.0);

  float shininess = exp2(7.0 * uSmoothness + 1.0);
  vec3 specTint = mix(vec3(0.04), albedo, uMetallic);
  float specNorm = shininess / 8.0;
  vec3 spec = (pow(NdotH1, shininess) * NdotL1 * 0.75 + pow(NdotH2, shininess) * NdotL2 * 0.25) * specNorm * specTint;

  vec3 diffuse = albedo * (NdotL1 * 0.85 + NdotL2 * 0.25);
  vec3 ambient = vec3(0.22, 0.24, 0.27) * albedo;

  fragColor = vec4(diffuse + spec + ambient + emission, 1.0);
}
`;

export function createRebarMaterial() {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: REBAR_VERTEX_SHADER,
    fragmentShader: REBAR_FRAGMENT_SHADER,
    side: THREE.DoubleSide,
    transparent: false,
    depthWrite: true,
    uniforms: {
      uBaseColor: { value: new THREE.Color(0.28, 0.30, 0.32) },
      uMetallic: { value: 0.85 },
      uSmoothness: { value: 0.65 },
      uContourBlend: { value: 0.90 },
      uYieldGlow: { value: 0.80 },
    },
  });
}
