import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BEAM_GEOMETRY } from '../presets.js';
import { createConcreteMaterial, createRebarMaterial, MAX_CRACK_SEGMENTS } from './concreteShader.js';

export class SceneManager {
  constructor(container) {
    this.container = container;
    this.concreteMesh = null;
    this.rebarMesh = null;
    this.upperRigBaseY = 0;
    this.animFrameId = 0;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.setClearColor(0x0d1117, 1);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(
      38,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.02,
      20
    );

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.35;
    this.controls.maxDistance = 4.5;

    // ライティング
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.9);
    this.scene.add(hemi);
    const dir1 = new THREE.DirectionalLight(0xffffff, 1.2);
    dir1.position.set(-1.5, 2.2, 1.4);
    this.scene.add(dir1);
    const dir2 = new THREE.DirectionalLight(0x93c5fd, 0.45);
    dir2.position.set(1.5, 0.8, -1.2);
    this.scene.add(dir2);

    // 床グリッド
    const grid = new THREE.GridHelper(3.0, 30, 0x2a3441, 0x1a222d);
    grid.position.y = -BEAM_GEOMETRY.beamHeight * 0.5 - 0.14;
    this.scene.add(grid);

    // 梁＋治具ルート（全長中央を原点に配置）
    this.beamGroup = new THREE.Group();
    this.beamGroup.position.set(0, 0, -BEAM_GEOMETRY.totalLength * 0.5);
    this.scene.add(this.beamGroup);

    // ひび割れ用 RGBA32F DataTexture
    this.crackTexBuffer = new Float32Array(MAX_CRACK_SEGMENTS * 2 * 4);
    this.crackDataTex = new THREE.DataTexture(
      this.crackTexBuffer,
      MAX_CRACK_SEGMENTS,
      2,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    this.crackDataTex.minFilter = THREE.NearestFilter;
    this.crackDataTex.magFilter = THREE.NearestFilter;
    this.crackDataTex.generateMipmaps = false;
    this.crackDataTex.needsUpdate = true;

    this.concreteMat = createConcreteMaterial(this.crackDataTex);
    this.rebarMat = createRebarMaterial();

    // 4点曲げ試験治具を構築（支承・載荷パッドの回転追従ピボット保持）
    this.upperRigGroup = new THREE.Group();
    this.leftSupportPlatePivot = null;
    this.rightSupportPlatePivot = null;
    this.leftLoadPadPivot = null;
    this.rightLoadPadPivot = null;
    this.buildTestingRig();

    this.handleResize = this.handleResize.bind(this);
    this.animate = this.animate.bind(this);

    this.setCameraPreset('iso');
    window.addEventListener('resize', this.handleResize);
    this.animate();
  }

  buildTestingRig() {
    const { spanLength, supportOverhang, beamWidth, beamHeight } = BEAM_GEOMETRY;
    const zLeftSup = supportOverhang;
    const zRightSup = supportOverhang + spanLength;
    const zLoadL = supportOverhang + spanLength / 3;
    const zLoadR = supportOverhang + (spanLength * 2) / 3;
    const zMid = supportOverhang + spanLength * 0.5;
    const botY = -beamHeight * 0.5;
    const topY = beamHeight * 0.5;

    const steelDark = new THREE.MeshStandardMaterial({ color: 0x3b4452, roughness: 0.45, metalness: 0.7 });
    const steelLight = new THREE.MeshStandardMaterial({ color: 0x7b8794, roughness: 0.35, metalness: 0.8 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.4, metalness: 0.5 });

    const createSupport = (zPos) => {
      const g = new THREE.Group();

      // 梁底面の接点 (0, botY, zPos) を中心に回転追従する支承プレート
      const platePivot = new THREE.Group();
      platePivot.position.set(0, botY, zPos);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(beamWidth * 1.12, 0.012, 0.032), steelLight);
      plate.position.set(0, -0.006, 0);
      platePivot.add(plate);
      g.add(platePivot);

      const roller = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, beamWidth * 1.15, 24), steelLight);
      roller.rotation.z = Math.PI * 0.5;
      roller.position.set(0, botY - 0.030, zPos);
      g.add(roller);

      const pedestal = new THREE.Mesh(new THREE.BoxGeometry(beamWidth * 1.35, 0.092, 0.11), steelDark);
      pedestal.position.set(0, botY - 0.094, zPos);
      g.add(pedestal);
      this.beamGroup.add(g);
      return platePivot;
    };

    this.leftSupportPlatePivot = createSupport(zLeftSup);
    this.rightSupportPlatePivot = createSupport(zRightSup);

    const baseBed = new THREE.Mesh(
      new THREE.BoxGeometry(beamWidth * 1.8, 0.025, spanLength + 0.32),
      new THREE.MeshStandardMaterial({ color: 0x1e2530, roughness: 0.7, metalness: 0.4 })
    );
    baseBed.position.set(0, botY - 0.152, zMid);
    this.beamGroup.add(baseBed);

    const addLoadNose = (zPos) => {
      const padPivot = new THREE.Group();
      padPivot.position.set(0, topY, zPos);
      const pad = new THREE.Mesh(new THREE.BoxGeometry(beamWidth * 1.08, 0.012, 0.032), steelLight);
      pad.position.set(0, 0.006, 0);
      padPivot.add(pad);
      this.upperRigGroup.add(padPivot);

      const roller = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, beamWidth * 1.05, 18), accentMat);
      roller.rotation.z = Math.PI * 0.5;
      roller.position.set(0, topY + 0.027, zPos);
      this.upperRigGroup.add(roller);
      return padPivot;
    };
    this.leftLoadPadPivot = addLoadNose(zLoadL);
    this.rightLoadPadPivot = addLoadNose(zLoadR);

    const spreader = new THREE.Mesh(
      new THREE.BoxGeometry(beamWidth * 0.9, 0.052, (zLoadR - zLoadL) + 0.09),
      steelDark
    );
    spreader.position.set(0, topY + 0.070, zMid);
    this.upperRigGroup.add(spreader);

    const loadCell = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.045, 24), steelLight);
    loadCell.position.set(0, topY + 0.118, zMid);
    this.upperRigGroup.add(loadCell);

    const ram = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.14, 24), accentMat);
    ram.position.set(0, topY + 0.21, zMid);
    this.upperRigGroup.add(ram);

    this.upperRigBaseY = 0;
    this.beamGroup.add(this.upperRigGroup);
  }

  initMeshes(concretePos, concreteCol, surfaceIdx, rebarPos, rebarNrm, rebarCol, rebarIdx) {
    if (this.concreteMesh) {
      this.beamGroup.remove(this.concreteMesh);
      this.concreteMesh.geometry.dispose();
    }
    if (this.rebarMesh) {
      this.beamGroup.remove(this.rebarMesh);
      this.rebarMesh.geometry.dispose();
    }

    const cGeo = new THREE.BufferGeometry();
    cGeo.setAttribute('position', new THREE.BufferAttribute(concretePos, 3));
    cGeo.setAttribute('color', new THREE.BufferAttribute(concreteCol, 4));
    cGeo.setIndex(new THREE.BufferAttribute(surfaceIdx, 1));
    cGeo.computeVertexNormals();
    this.concreteMesh = new THREE.Mesh(cGeo, this.concreteMat);
    this.concreteMesh.renderOrder = 2;
    this.beamGroup.add(this.concreteMesh);

    if (rebarPos.length > 0 && rebarIdx.length > 0) {
      const rGeo = new THREE.BufferGeometry();
      rGeo.setAttribute('position', new THREE.BufferAttribute(rebarPos, 3));
      rGeo.setAttribute('normal', new THREE.BufferAttribute(rebarNrm, 3));
      rGeo.setAttribute('color', new THREE.BufferAttribute(rebarCol, 3));
      rGeo.setIndex(new THREE.BufferAttribute(rebarIdx, 1));
      this.rebarMesh = new THREE.Mesh(rGeo, this.rebarMat);
      this.rebarMesh.renderOrder = 1;
      this.beamGroup.add(this.rebarMesh);
    } else {
      this.rebarMesh = null;
    }
  }

  updateFrame(concretePos, concreteCol, rebarPos, rebarCol, crackTexData, telemetry, deformationScale) {
    if (this.concreteMesh) {
      const geo = this.concreteMesh.geometry;
      const posAttr = geo.getAttribute('position');
      const colAttr = geo.getAttribute('color');
      posAttr.array.set(concretePos);
      colAttr.array.set(concreteCol);
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
    }

    if (this.rebarMesh && rebarPos.length > 0) {
      const geo = this.rebarMesh.geometry;
      const posAttr = geo.getAttribute('position');
      const colAttr = geo.getAttribute('color');
      posAttr.array.set(rebarPos);
      colAttr.array.set(rebarCol);
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      geo.computeBoundingSphere();
    }

    this.crackTexBuffer.set(crackTexData.subarray(0, this.crackTexBuffer.length));
    this.crackDataTex.needsUpdate = true;

    const u = this.concreteMat.uniforms;
    u.uSegmentCount.value = telemetry.dispatchedCrackSegments;
    u.uIsShearFailed.value = telemetry.isShearFailed ? 1.0 : 0.0;
    u.uIsConcreteCrushed.value = (telemetry.isConcreteCrushed || telemetry.isUltimateCrushed) ? 1.0 : 0.0;
    u.uPreCrushProgress.value = telemetry.preCrushProgress;
    u.uCrushCenter.value.set(telemetry.crushCenter[0], telemetry.crushCenter[1], telemetry.crushCenter[2]);
    u.uShearCenter.value.set(telemetry.shearCenter[0], telemetry.shearCenter[1], telemetry.shearCenter[2]);

    const visualDropM = (telemetry.targetDispMm * 0.001) * deformationScale;
    this.upperRigGroup.position.y = this.upperRigBaseY - visualDropM;

    // 梁の端部たわみ角に合わせて左右支承プレート・載荷パッドを回転追従（浮き・食い込み解消）
    const shearSpan = BEAM_GEOMETRY.spanLength / 3.0;
    const endSlope = Math.min(0.40, Math.atan2(visualDropM, shearSpan) * 1.02);
    if (this.leftSupportPlatePivot) this.leftSupportPlatePivot.rotation.x = endSlope;
    if (this.rightSupportPlatePivot) this.rightSupportPlatePivot.rotation.x = -endSlope;
    if (this.leftLoadPadPivot) this.leftLoadPadPivot.rotation.x = endSlope * 0.45;
    if (this.rightLoadPadPivot) this.rightLoadPadPivot.rotation.x = -endSlope * 0.45;
  }

  setVisualOptions(opts) {
    const u = this.concreteMat.uniforms;
    if (opts.showContour !== undefined) {
      u.uShowContour.value = opts.showContour ? 1.0 : 0.0;
      this.rebarMat.uniforms.uContourBlend.value = opts.showContour ? 0.90 : 0.0;
      this.rebarMat.uniforms.uYieldGlow.value = opts.showContour ? 0.80 : 0.0;
    }
    if (opts.showCracks !== undefined) u.uEnableCracks.value = opts.showCracks ? 1.0 : 0.0;
    if (opts.xRayAlpha !== undefined) {
      u.uXRayAlpha.value = opts.xRayAlpha;
      this.concreteMat.depthWrite = opts.xRayAlpha > 0.65;
      // [2026-12-31] 追加: X-Ray透過時はFrontSideへ切替えて背面二重加算による白濁を軽減（不透明時はDoubleSide維持）
      this.concreteMat.side = opts.xRayAlpha > 0.65 ? THREE.DoubleSide : THREE.FrontSide;
    }
  }

  setCameraPreset(preset) {
    this.controls.target.set(0, 0.01, 0);
    if (preset === 'iso') {
      this.camera.position.set(-1.35, 0.42, 0.72);
    } else if (preset === 'front') {
      this.camera.position.set(-1.55, 0.06, 0.0);
    } else if (preset === 'bottom') {
      this.camera.position.set(-1.05, -0.58, 0.55);
    } else if (preset === 'closeup') {
      this.camera.position.set(-0.75, 0.12, 0.15);
    }
    this.controls.update();
  }

  handleResize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  animate() {
    this.animFrameId = requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    cancelAnimationFrame(this.animFrameId);
    window.removeEventListener('resize', this.handleResize);
    this.renderer.dispose();
  }
}
