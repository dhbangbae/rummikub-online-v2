'use strict';

/**
 * RummiThreeBoard
 * - Three.js(WebGL) 기반 3D 입체 테이블 · 두꺼운 3D 타일 · 3D 나무 랙 렌더러
 * - 기존 2D DOM 히트박스와 1:1 화면 좌표를 일치시켜 드래그/자석스냅 정확도 100% 유지
 */
window.RummiThreeBoard = (() => {
  let enabled = false;
  let initialized = false;
  let webglFailed = false;

  let canvas = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let tableGroup = null;
  let tilesGroup = null;
  let rackGroup = null;
  let poolGroup = null;

  let tableFeltMesh = null;
  let tableRails = [];
  let rackBaseMesh = null;
  let rackShelfMesh = null;

  let tileGeometry = null;
  let sideMaterial = null;
  const faceMaterialCache = new Map();

  const boardTileMeshes = new Map(); // key -> Mesh
  const rackTileMeshes = new Map();
  const dragTileMeshes = new Map();

  let rafId = null;
  let needsRender = false;
  let viewW = 1;
  let viewH = 1;

  // 카메라: 수직에 가까운 약한 원근(fov 32)으로 2D 히트박스와 정합성 유지 + 입체감 확보
  const CAM_FOV = 32;
  const CAM_Z = 1000;

  function isSupported() {
    return typeof window.THREE !== 'undefined';
  }

  function createRoundedTileGeometry() {
    const THREE = window.THREE;
    // 단위 크기 1x1x1 (실제 배치 시 scale로 w, h, thickness 적용)
    const geo = new THREE.BoxGeometry(1, 1, 1);
    return geo;
  }

  function getFaceColorHex(color) {
    if (color === 'red') return '#c81912';
    if (color === 'blue') return '#0b47e6';
    if (color === 'black') return '#111827';
    if (color === 'orange') return '#f59e0b';
    return '#1e293b';
  }

  function createTileFaceTexture(color, num, isJoker) {
    const THREE = window.THREE;
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 352;
    const ctx = c.getContext('2d');

    // 아이보리 아크릴 그라데이션
    const bgGrad = ctx.createLinearGradient(0, 0, 0, c.height);
    bgGrad.addColorStop(0, '#fffdf7');
    bgGrad.addColorStop(0.68, '#f4eee0');
    bgGrad.addColorStop(1, '#e4dccb');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, c.width, c.height);

    // 외곽 미세 베벨 테두리
    ctx.strokeStyle = 'rgba(180, 170, 150, 0.55)';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, c.width - 6, c.height - 6);

    // 중앙 원형 음각
    const cx = c.width / 2;
    const cy = c.height * 0.48;
    const rad = c.width * 0.38;
    const circleGrad = ctx.createRadialGradient(cx - 18, cy - 22, 10, cx, cy, rad);
    circleGrad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
    circleGrad.addColorStop(0.72, 'rgba(210, 202, 184, 0.28)');
    circleGrad.addColorStop(1, 'rgba(176, 166, 146, 0.46)');
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = circleGrad;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(140, 130, 110, 0.28)';
    ctx.stroke();

    if (isJoker) {
      ctx.fillStyle = '#d97706';
      ctx.font = '900 132px "Pretendard Variable", Pretendard, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🤡', cx, cy + 4);
    } else {
      ctx.fillStyle = getFaceColorHex(color);
      ctx.font = '900 156px "Pretendard Variable", Pretendard, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(num), cx, cy + 4);
    }

    // 하단 Rummikub 각인
    ctx.fillStyle = 'rgba(128, 118, 100, 0.45)';
    ctx.font = '700 28px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Rummikub', cx, c.height - 14);

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function getTileMaterials(color, num, isJoker, highlightType = 'none') {
    const THREE = window.THREE;
    const key = `${isJoker ? 'joker' : `${color}_${num}`}_${highlightType}`;
    if (faceMaterialCache.has(key)) return faceMaterialCache.get(key);

    const faceTex = createTileFaceTexture(color, num, isJoker);
    const faceMat = new THREE.MeshStandardMaterial({
      map: faceTex,
      roughness: 0.28,
      metalness: 0.04,
      emissive: highlightType === 'lifted'
        ? new THREE.Color('#facc15')
        : highlightType === 'turn'
          ? new THREE.Color('#fb923c')
          : new THREE.Color('#000000'),
      emissiveIntensity: highlightType === 'lifted' ? 0.22 : (highlightType === 'turn' ? 0.14 : 0),
    });

    const sideColor = highlightType === 'lifted'
      ? '#e5b94c'
      : highlightType === 'turn'
        ? '#d9904a'
        : '#d7cebb';
    const curSideMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(sideColor),
      roughness: 0.42,
      metalness: 0.05,
    });

    // BoxGeometry face order: +x, -x, +y, -y, +z(front), -z(back)
    const mats = [curSideMat, curSideMat, curSideMat, curSideMat, faceMat, curSideMat];
    faceMaterialCache.set(key, mats);
    return mats;
  }

  function createFeltTexture() {
    const THREE = window.THREE;
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d');

    const grad = ctx.createRadialGradient(256, 230, 30, 256, 256, 360);
    grad.addColorStop(0, '#1d5aa8');
    grad.addColorStop(0.58, '#113c7d');
    grad.addColorStop(1, '#071c45');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);

    // 펠트 미세 텍스처
    for (let i = 0; i < 4500; i++) {
      const x = Math.random() * 512;
      const y = Math.random() * 512;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.05)';
      ctx.fillRect(x, y, 2, 2);
    }

    // 중앙 워터마크
    ctx.fillStyle = 'rgba(4, 16, 44, 0.38)';
    ctx.textAlign = 'center';
    ctx.font = '700 24px Georgia, serif';
    ctx.fillText('The Original', 256, 218);
    ctx.font = '900 76px Georgia, serif';
    ctx.fillText('Rummikub', 256, 286);

    const tex = new THREE.CanvasTexture(c);
    if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function init() {
    if (initialized || webglFailed) return initialized;
    if (!isSupported()) return false;
    canvas = document.getElementById('three3dCanvas');
    if (!canvas) return false;

    try {
      const THREE = window.THREE;
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;

      scene = new THREE.Scene();

      viewW = Math.max(1, window.innerWidth);
      viewH = Math.max(1, window.innerHeight);
      camera = new THREE.PerspectiveCamera(CAM_FOV, viewW / viewH, 10, 4000);
      camera.position.set(0, -140, CAM_Z);
      camera.lookAt(0, 0, 0);

      // 조명 세팅 (입체감 + 그림자)
      const amb = new THREE.AmbientLight('#dbeafe', 0.78);
      scene.add(amb);

      const dirLight = new THREE.DirectionalLight('#fffbeb', 0.92);
      dirLight.position.set(-180, 320, 780);
      dirLight.castShadow = true;
      dirLight.shadow.mapSize.width = 1024;
      dirLight.shadow.mapSize.height = 1024;
      dirLight.shadow.camera.near = 100;
      dirLight.shadow.camera.far = 2000;
      dirLight.shadow.camera.left = -900;
      dirLight.shadow.camera.right = 900;
      dirLight.shadow.camera.top = 600;
      dirLight.shadow.camera.bottom = -600;
      dirLight.shadow.bias = -0.0005;
      scene.add(dirLight);

      const rimLight = new THREE.DirectionalLight('#93c5fd', 0.35);
      rimLight.position.set(280, -240, 420);
      scene.add(rimLight);

      tableGroup = new THREE.Group();
      rackGroup = new THREE.Group();
      tilesGroup = new THREE.Group();
      poolGroup = new THREE.Group();
      scene.add(tableGroup, rackGroup, tilesGroup, poolGroup);

      // 3D 테이블 펠트 & 나무 레일
      const feltMat = new THREE.MeshStandardMaterial({
        map: createFeltTexture(),
        roughness: 0.88,
        metalness: 0.04,
      });
      tableFeltMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), feltMat);
      tableFeltMesh.receiveShadow = true;
      tableFeltMesh.position.z = -1;
      tableGroup.add(tableFeltMesh);

      const woodMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#6b3f1d'),
        roughness: 0.55,
        metalness: 0.08,
      });
      for (let i = 0; i < 4; i++) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), woodMat);
        rail.castShadow = true;
        rail.receiveShadow = true;
        tableRails.push(rail);
        tableGroup.add(rail);
      }

      // 3D 나무 랙
      const rackWoodMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#c58c52'),
        roughness: 0.48,
        metalness: 0.05,
      });
      const rackShelfMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#8f5a2a'),
        roughness: 0.55,
        metalness: 0.05,
      });
      rackBaseMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), rackWoodMat);
      rackBaseMesh.receiveShadow = true;
      rackBaseMesh.castShadow = true;
      rackShelfMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), rackShelfMat);
      rackShelfMesh.receiveShadow = true;
      rackGroup.add(rackBaseMesh, rackShelfMesh);

      tileGeometry = createRoundedTileGeometry();
      sideMaterial = new THREE.MeshStandardMaterial({ color: '#d7cebb', roughness: 0.42 });

      updateCameraProjection();
      initialized = true;
      return true;
    } catch (err) {
      console.warn('[Three3DInitFailed]', err);
      webglFailed = true;
      return false;
    }
  }

  function updateCameraProjection() {
    if (!renderer || !camera) return;
    viewW = Math.max(1, window.innerWidth);
    viewH = Math.max(1, window.innerHeight);
    renderer.setSize(viewW, viewH, false);
    camera.aspect = viewW / viewH;
    // z = 0 평면이 정확히 화면 픽셀(viewW x viewH)과 1:1 매칭되도록 카메라 Z 거리 계산
    const halfFovRad = (CAM_FOV * Math.PI) / 360;
    const distZ = (viewH / 2) / Math.tan(halfFovRad);
    camera.position.set(0, -viewH * 0.045, distZ);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  }

  // 화면 픽셀 (px, py) -> z = 0 평면의 3D 월드 좌표 (wx, wy)
  function screenToWorld(px, py) {
    return {
      x: px - viewW / 2,
      y: -(py - viewH / 2),
    };
  }

  function layoutTableAndRack() {
    if (!initialized) return;
    const vp = document.getElementById('boardViewport');
    if (vp && vp.offsetWidth > 0 && vp.offsetHeight > 0) {
      const r = vp.getBoundingClientRect();
      const center = screenToWorld(r.left + r.width / 2, r.top + r.height / 2);
      const padX = 16;
      const padY = 12;
      const w = Math.max(100, r.width - padX);
      const h = Math.max(80, r.height - padY);
      tableFeltMesh.position.set(center.x, center.y, -2);
      tableFeltMesh.scale.set(w, h, 1);

      const railThick = Math.max(10, Math.min(18, Math.round(viewW * 0.014)));
      const railDepth = 22;
      // Top, Bottom, Left, Right rails
      tableRails[0].position.set(center.x, center.y + h / 2 + railThick / 2 - 2, railDepth / 2 - 2);
      tableRails[0].scale.set(w + railThick * 2, railThick, railDepth);

      tableRails[1].position.set(center.x, center.y - h / 2 - railThick / 2 + 2, railDepth / 2 - 2);
      tableRails[1].scale.set(w + railThick * 2, railThick, railDepth);

      tableRails[2].position.set(center.x - w / 2 - railThick / 2 + 2, center.y, railDepth / 2 - 2);
      tableRails[2].scale.set(railThick, h, railDepth);

      tableRails[3].position.set(center.x + w / 2 + railThick / 2 - 2, center.y, railDepth / 2 - 2);
      tableRails[3].scale.set(railThick, h, railDepth);
      tableGroup.visible = true;
    } else {
      tableGroup.visible = false;
    }

    const rackEl = document.getElementById('woodRack');
    if (rackEl && rackEl.offsetWidth > 0 && rackEl.offsetHeight > 0 && !rackEl.classList.contains('hidden')) {
      const rr = rackEl.getBoundingClientRect();
      const rc = screenToWorld(rr.left + rr.width / 2, rr.top + rr.height / 2);
      rackBaseMesh.position.set(rc.x, rc.y, -4);
      rackBaseMesh.scale.set(rr.width, rr.height, 14);
      rackShelfMesh.position.set(rc.x, rc.y, 4);
      rackShelfMesh.scale.set(rr.width - 8, 6, 12);
      rackGroup.visible = true;
    } else {
      rackGroup.visible = false;
    }
  }

  function syncDomTilesToMeshes(selector, meshMap, parentGroup, baseZ = 8) {
    const THREE = window.THREE;
    const seen = new Set();
    const els = document.querySelectorAll(selector);
    els.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;
      const tileId = el.dataset.tileId || `${Math.round(rect.left)}_${Math.round(rect.top)}`;
      seen.add(tileId);

      const isHidden = el.classList.contains('deal-waiting') || el.classList.contains('dragging-source');
      const isLifted = el.classList.contains('lifted-selected') || el.classList.contains('hold-preview-full');
      const isTurnHighlight = el.classList.contains('from-rack-this-turn') || el.classList.contains('ai-placed-turn');
      const hlType = isLifted ? 'lifted' : (isTurnHighlight ? 'turn' : 'none');

      const color = el.dataset.tileColor || 'black';
      const num = parseInt(el.dataset.tileNum || '0', 10);
      const isJoker = el.dataset.tileJoker === '1';

      let mesh = meshMap.get(tileId);
      const mats = getTileMaterials(color, num, isJoker, hlType);
      if (!mesh) {
        mesh = new THREE.Mesh(tileGeometry, mats);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        meshMap.set(tileId, mesh);
        parentGroup.add(mesh);
      } else if (mesh.material !== mats) {
        mesh.material = mats;
      }

      mesh.visible = !isHidden;
      const world = screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const thickness = Math.max(8, Math.round(rect.width * 0.32));
      const zLift = isLifted ? baseZ + 18 : baseZ;
      mesh.position.set(world.x, world.y, zLift + thickness / 2);
      mesh.scale.set(rect.width, rect.height, thickness);
      mesh.rotation.x = isLifted ? -0.14 : 0;
    });

    for (const [id, mesh] of meshMap.entries()) {
      if (!seen.has(id)) {
        parentGroup.remove(mesh);
        meshMap.delete(id);
      }
    }
  }

  function syncScene() {
    if (!enabled || !initialized) return;
    layoutTableAndRack();
    syncDomTilesToMeshes('#boardGrid .rk-tile', boardTileMeshes, tilesGroup, 4);
    syncDomTilesToMeshes('#woodRack .rk-tile', rackTileMeshes, tilesGroup, 10);
    const dragVisible = document.getElementById('dragLayer')?.style.display !== 'none';
    if (dragVisible) {
      syncDomTilesToMeshes('#dragLayer .rk-tile', dragTileMeshes, tilesGroup, 36);
    } else {
      for (const [id, mesh] of dragTileMeshes.entries()) {
        tilesGroup.remove(mesh);
        dragTileMeshes.delete(id);
      }
    }
    requestRender();
  }

  function requestRender() {
    if (!enabled || !initialized || needsRender) return;
    needsRender = true;
    rafId = requestAnimationFrame(() => {
      needsRender = false;
      if (enabled && renderer && scene && camera) {
        renderer.render(scene, camera);
      }
    });
  }

  function setEnabled(next) {
    const want = Boolean(next);
    if (want) {
      if (!init()) {
        enabled = false;
        document.body.classList.remove('mode-three3d');
        return false;
      }
      enabled = true;
      document.body.classList.add('mode-three3d');
      if (canvas) canvas.classList.remove('hidden');
      updateCameraProjection();
      syncScene();
      return true;
    }
    enabled = false;
    document.body.classList.remove('mode-three3d');
    if (canvas) canvas.classList.add('hidden');
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
      needsRender = false;
    }
    return true;
  }

  function onResize() {
    if (!enabled || !initialized) return;
    updateCameraProjection();
    syncScene();
  }

  return {
    isSupported,
    isEnabled: () => enabled,
    setEnabled,
    syncScene,
    onResize,
  };
})();
