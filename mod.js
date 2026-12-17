
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

const glCanvas = document.getElementById('gl');
const pane = document.getElementById('pane3d');
const infoEl = document.getElementById('mInfo');
const editHint = document.getElementById('mEditHint');

let renderer = null, scene = null, camera = null, controls = null;
let fallback = null;   // 一开始转的方块
let current = null;    // 当前加载的模型
let baseScale = 1;     // 模型缩放到合适大小的基准倍数
let autoRotate = true;
let wireframe = false;
let spin = 0;          // 自转的角度累加
let spinSpeed = 0.011; // 自转速度
let spinAxis = 'Y';    // 自转轴：Y=左右转，X=上下转
let matOverride = false, metalVal = 50, roughVal = 50;
let lightLevel = 100;  // 灯光亮度百分比
const BGS = ['#0c0d11', '#1d1f27', '#f2f4f8', '#121a24', '#101820', '#2a1040'];
let lightAmbient = null, lightDir1 = null, lightDir2 = null, gridHelper = null;
let bgIndex = 0;          // 当前背景色序号（之前漏了这个变量，清背景图会报错）
let matPreset = 'orig';   // 材质预设：原样 / 金属 / 塑料 / 玻璃 / 发光 / 哑光 / 陶瓷
let explode = 0;          // 分解程度 0~1
let lastExplode = -1;     // 上一次应用的分解值，避免每帧都改
let selectedMesh = null;  // 当前选中的部件
let boxHelper = null;     // 选中部件的紫色方框
const partColors = new Map();   // 每个部件单独改的颜色
const partBase = new Map();     // 每个部件原来的位置 + 往外的方向
const partEdits = new Map();    // 每个部件自己的旋转/大小/位置
let partsDirty = true;          // 部件摆位变过，需要重算
let gestureMode = 'orbit';      // orbit=转视角  move=摆模型  zoom=看局部
let shapeKey = null;            // 当前是哪个内置形状（有参数可调）
let shapeMesh = null;           // 那个形状的 mesh
let shapeParams = {};           // 形状参数当前值
let creationOn = false;         // 是不是在「3D 创作」里
let creationGroup = null;       // 创作出来的那块内容
let modelShapeKey = null;       // 整个模型本身就是某个内置形状时记下来
let modelShapeMesh = null;      // 对应的那块 mesh
let modelLabel = '';            // 当前模型名字
const modelSize = [0, 0, 0];    // 当前模型原尺寸

const MAT_PRESETS = {
  orig:    null,
  metal:   { metalness: 1.0,  roughness: 0.20 },
  plastic: { metalness: 0.0,  roughness: 0.45 },
  glass:   { metalness: 0.0,  roughness: 0.04, opacity: 0.32 },
  glow:    { metalness: 0.1,  roughness: 0.55, emissive: 1.0 },
  matte:   { metalness: 0.0,  roughness: 1.0 },
  ceramic: { metalness: 0.06, roughness: 0.16 }
};

/* 编辑状态 */
const edit = { rotX: 0, rotY: 0, rotZ: 0, scale: 1, opacity: 100, color: 'original', posX: 0, posY: 0, posZ: 0, mirror: false };
let materialOrig = [];   // 记住每个材质原来的样子，方便还原

function rad(deg){ return deg * Math.PI / 180; }
function setInfo(msg){ infoEl.textContent = msg; }
function clamp(v, lo, hi){ return Math.max(lo, Math.min(hi, v)); }

/* 现在滑杆调的是谁：选了部件就调那个部件，没选就是整个模型 */
function getPartEdit(mesh){
  let pe = partEdits.get(mesh);
  if(!pe){
    pe = { rotX: 0, rotY: 0, rotZ: 0, scale: 1, posX: 0, posY: 0, posZ: 0 };
    partEdits.set(mesh, pe);
  }
  return pe;
}
function editTarget(){
  return selectedMesh ? getPartEdit(selectedMesh) : edit;
}

/* 数一下模型的部件/面/顶点 */
function countStats(obj){
  let meshes = 0, tris = 0, verts = 0;
  if(!obj) return { meshes: 0, tris: 0, verts: 0 };
  obj.traverse(o => {
    if(!o.isMesh) return;
    meshes++;
    const g = o.geometry;
    if(!g) return;
    verts += g.attributes.position ? g.attributes.position.count : 0;
    const c = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
    tris += c / 3;
  });
  return { meshes: meshes, tris: tris, verts: verts };
}

function refreshInfo(){
  if(!current) return;
  const st = countStats(current);
  setInfo(modelLabel + ' · ' + st.meshes + ' 个部件 · ' + Math.round(st.tris) + ' 个三角面 · ' + st.verts + ' 个顶点 · 原尺寸 '
    + modelSize[0].toFixed(2) + ' × ' + modelSize[1].toFixed(2) + ' × ' + modelSize[2].toFixed(2));
}

/* ---------------- 初始化 ---------------- */
function init(){
  if(renderer) return;
  renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  scene = new THREE.Scene();
  scene.background = new THREE.Color(BGS[0]);

  camera = new THREE.PerspectiveCamera(45, 1, 0.01, 500);
  camera.position.set(0, 1.4, 3.4);

  controls = new OrbitControls(camera, glCanvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.autoRotate = false;      // 自转由模型自己转，不再靠相机转
  controls.minDistance = 0.3;
  controls.maxDistance = 40;
  controls.target.set(0, 0, 0);
  applyGestureMode();

  lightAmbient = new THREE.AmbientLight(0xffffff, 0.55);
  scene.add(lightAmbient);
  lightDir1 = new THREE.DirectionalLight(0xffffff, 2.0);
  lightDir1.position.set(4, 6, 5);
  scene.add(lightDir1);
  lightDir2 = new THREE.DirectionalLight(0xff7a5b, 1.0);
  lightDir2.position.set(-5, -3, -4);
  scene.add(lightDir2);

  gridHelper = new THREE.GridHelper(6, 12, 0x4a5aa8, 0x222a44);
  gridHelper.position.y = -1.2;
  gridHelper.visible = false;
  scene.add(gridHelper);

  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  } catch (err) {
    /* 环境光贴图失败也不影响看模型 */
  }

  makeFallback();
  resize();
  animate();
}

function makeFallback(){
  if(fallback) return;
  const geo = new THREE.BoxGeometry(1.4, 1.4, 1.4);
  const mat = new THREE.MeshStandardMaterial({ color: 0x5b8cff, roughness: 0.35, metalness: 0.15 });
  fallback = new THREE.Mesh(geo, mat);
  fallback.rotation.x = 0.35;
  scene.add(fallback);
  setInfo('示例方块（还没选模型）');
}

/* ---------------- 材质的记忆与应用 ---------------- */
function collectMaterials(obj, append){
  if(!append) materialOrig = [];
  obj.traverse(o => {
    if(o.isMesh && o.material){
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(m => {
        if(!m) return;
        materialOrig.push({
          m: m,
          mesh: o,
          color: (m.color && m.color.getHex) ? m.color.getHex() : null,
          opacity: (typeof m.opacity === 'number') ? m.opacity : 1,
          transparent: !!m.transparent,
          metalness: (typeof m.metalness === 'number') ? m.metalness : null,
          roughness: (typeof m.roughness === 'number') ? m.roughness : null,
          emissive: (m.emissive && m.emissive.getHex) ? m.emissive.getHex() : null,
          emissiveIntensity: (typeof m.emissiveIntensity === 'number') ? m.emissiveIntensity : null
        });
      });
    }
  });
}

function applyMaterialLook(){
  if(!materialOrig.length) return;
  const op = Math.max(0, Math.min(1, edit.opacity / 100));
  const preset = MAT_PRESETS[matPreset] || null;
  materialOrig.forEach(item => {
    const m = item.m;
    if(m.color && item.color !== null){
      if(edit.color === 'original') m.color.setHex(item.color);
      else m.color.set(edit.color);
    }
    m.opacity = op;
    m.transparent = op < 0.999 || item.transparent;
    m.wireframe = wireframe;

    /* 金属度 / 粗糙度：默认用覆盖滑杆，选了材质预设就按预设来 */
    let mt = matOverride ? (metalVal / 100) : item.metalness;
    let rg = matOverride ? (roughVal / 100) : item.roughness;
    if(preset){
      if(preset.metalness !== undefined) mt = preset.metalness;
      if(preset.roughness !== undefined) rg = preset.roughness;
    }
    if(item.metalness !== null && mt !== null && mt !== undefined) m.metalness = mt;
    if(item.roughness !== null && rg !== null && rg !== undefined) m.roughness = rg;

    /* 玻璃：自己决定透明度，比整体不透明度更通透 */
    if(preset && preset.opacity !== undefined){
      m.opacity = preset.opacity;
      m.transparent = true;
    }

    /* 发光：拿模型本身的颜色当自发光，看着像通电 */
    if(m.emissive){
      if(preset && preset.emissive){
        if(m.color) m.emissive.copy(m.color);
        else m.emissive.setHex(item.emissive !== null ? item.emissive : 0xffffff);
        m.emissiveIntensity = preset.emissive;
      } else {
        m.emissive.setHex(item.emissive !== null ? item.emissive : 0x000000);
        if(item.emissiveIntensity !== null) m.emissiveIntensity = item.emissiveIntensity;
      }
    }
    m.needsUpdate = true;
  });

  /* 单独改过颜色的部件，最后再盖一遍，这样不会被整体颜色冲掉 */
  if(partColors.size){
    materialOrig.forEach(item => {
      if(!item.mesh || !item.m.color) return;
      const c = partColors.get(item.mesh);
      if(c) item.m.color.set(c);
    });
  }
}

function resetEdit(){
  edit.rotX = 0; edit.rotY = 0; edit.rotZ = 0;
  edit.scale = 1; edit.opacity = 100; edit.color = 'original';
  edit.posX = 0; edit.posY = 0; edit.posZ = 0; edit.mirror = false;
  explode = 0; lastExplode = -1;
  partColors.clear();
  partEdits.clear();
  clearPartSelection();
  partsDirty = true;
  syncEditUI();
  applyMaterialLook();
}

function syncEditUI(){
  const tgt = editTarget();          // 选了部件就是部件的值，没选就是整个模型的
  document.getElementById('mRotX').value = tgt.rotX;
  document.getElementById('mRotY').value = tgt.rotY;
  document.getElementById('mRotZ').value = tgt.rotZ;
  document.getElementById('mScale').value = Math.round(tgt.scale * 100);
  document.getElementById('mOpacity').value = edit.opacity;
  document.getElementById('mPosX').value = tgt.posX;
  document.getElementById('mPosY').value = tgt.posY;
  document.getElementById('mPosZ').value = tgt.posZ;
  document.getElementById('vPosX').textContent = tgt.posX;
  document.getElementById('vPosY').textContent = tgt.posY;
  document.getElementById('vPosZ').textContent = tgt.posZ;
  const mb = document.getElementById('mMirror');
  if(mb){
    mb.textContent = '镜像：' + (edit.mirror ? '开' : '关');
    mb.classList.toggle('on', edit.mirror);
  }
  document.getElementById('vRotX').textContent = tgt.rotX + '°';
  document.getElementById('vRotY').textContent = tgt.rotY + '°';
  document.getElementById('vRotZ').textContent = tgt.rotZ + '°';
  document.getElementById('vScale').textContent = Math.round(tgt.scale * 100) + '%';
  const exEl = document.getElementById('mExplode');
  if(exEl) exEl.value = Math.round(explode * 100);
  const vExEl = document.getElementById('vExplode');
  if(vExEl) vExEl.textContent = Math.round(explode * 100) + '%';
  document.getElementById('vOpacity').textContent = edit.opacity + '%';
  document.querySelectorAll('#mColor button').forEach(b => {
    b.classList.toggle('on', b.dataset.color === edit.color);
  });
}

/* ---------------- 模型的加载与清理 ---------------- */
function clearCurrent(){
  if(!current) return;
  scene.remove(current);
  current.traverse(o => {
    if(o.geometry) o.geometry.dispose();
    if(o.material){
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(m => { if(m && m.dispose) m.dispose(); });
    }
  });
  current = null;
  materialOrig = [];
  partColors.clear();
  partBase.clear();
  partEdits.clear();
  clearPartSelection();
  lastExplode = -1;
  partsDirty = true;
  shapeKey = null; shapeMesh = null; shapeParams = {};
  modelShapeKey = null; modelShapeMesh = null;
  creationOn = false; creationGroup = null;
  editHint.textContent = '先选一个模型，这些滑杆才管用。';
}

function applyModel(obj, label){
  clearCurrent();
  if(fallback) fallback.visible = false;

  /* 换了模型，形状参数先清空（loadShape 会在下面重新填上） */
  shapeKey = null; shapeMesh = null; shapeParams = {};
  buildShapeParamUI();

  const box = new THREE.Box3().setFromObject(obj);
  const size = new THREE.Vector3();
  box.getSize(size);
  const center = new THREE.Vector3();
  box.getCenter(center);
  let maxDim = Math.max(size.x, size.y, size.z);
  if(!isFinite(maxDim) || maxDim <= 0.0001){
    /* 空模型（创作刚起步）：按默认大小来 */
    size.set(1, 1, 1);
    center.set(0, 0, 0);
    maxDim = 2.2;
  }

  obj.position.sub(center);          // 把模型摆到正中间

  const st = countStats(obj);

  collectMaterials(obj);

  const group = new THREE.Group();
  group.add(obj);
  baseScale = 2.2 / maxDim;
  group.scale.setScalar(baseScale);
  scene.add(group);
  current = group;

  recordParts();        // 记下每个部件原来的位置，分解时才能往外散开

  controls.target.set(0, 0, 0);
  controls.update();

  resetEdit();          // 换模型就把编辑状态清回默认
  applyMaterialLook();
  editHint.textContent = '调下面的滑杆就能改这个模型。';

  modelLabel = label;
  modelSize[0] = size.x; modelSize[1] = size.y; modelSize[2] = size.z;
  refreshInfo();
}

/* 记下每个部件原来的位置和「从中心往外」的方向，分解时用 */
function recordParts(){
  partBase.clear();
  if(!current) return;
  try {
    scene.updateMatrixWorld(true);
    const worldPos = new THREE.Vector3();
    const worldDir = new THREE.Vector3();
    const inv = new THREE.Matrix4();
    const normalMat = new THREE.Matrix3();
    current.traverse(o => {
      if(!o.isMesh) return;
      o.getWorldPosition(worldPos);
      worldDir.copy(worldPos);
      if(worldDir.lengthSq() < 1e-8) worldDir.set(0, 1, 0);
      worldDir.normalize();
      const parent = o.parent || current;
      inv.copy(parent.matrixWorld).invert();
      normalMat.getNormalMatrix(inv);
      const localDir = worldDir.clone().applyMatrix3(normalMat);
      if(localDir.lengthSq() < 1e-8) localDir.set(0, 1, 0);
      localDir.normalize();
      partBase.set(o, { pos: o.position.clone(), rot: o.rotation.clone(), scale: o.scale.clone(), dir: localDir });
    });
  } catch (err) { /* 记录失败就不做分解，不影响看模型 */ }
}

/* 按「原位 + 分解位移 + 部件自己的编辑」重新摆每个部件 */
function applyParts(){
  if(!current) return;
  const inv = 1 / (baseScale || 1);
  const d = explode * 0.9 * inv;
  partBase.forEach((rec, mesh) => {
    mesh.position.copy(rec.pos).addScaledVector(rec.dir, d);
    mesh.rotation.copy(rec.rot);
    mesh.scale.copy(rec.scale);
    const pe = partEdits.get(mesh);
    if(!pe) return;
    mesh.position.x += (pe.posX / 100) * inv;
    mesh.position.y += (-pe.posY / 100) * inv;
    mesh.position.z += (pe.posZ / 100) * inv;
    mesh.rotation.set(
      rec.rot.x + rad(pe.rotX),
      rec.rot.y + rad(pe.rotY),
      rec.rot.z + rad(pe.rotZ)
    );
    mesh.scale.set(rec.scale.x * pe.scale, rec.scale.y * pe.scale, rec.scale.z * pe.scale);
    mesh.updateMatrix();
  });
}

const loader = new GLTFLoader();

function loadFromFile(file){
  autoSaveCreation();
  setInfo('正在读取 ' + file.name + ' …');
  const url = URL.createObjectURL(file);
  loader.load(url, gltf => {
    applyModel(gltf.scene, file.name);
    URL.revokeObjectURL(url);
  }, undefined, err => {
    console.error(err);
    URL.revokeObjectURL(url);
    setInfo('这个文件读不了（支持 .glb）');
  });
}

/* ---------------- 每帧渲染 ---------------- */
function resize(){
  if(!renderer) return;
  const w = glCanvas.clientWidth || 1;
  const h = glCanvas.clientHeight || 1;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  fitBackground();
}

function animate(){
  requestAnimationFrame(animate);
  if(!renderer) return;
  if(!pane.classList.contains('on')) return;

  if(autoRotate) spin += spinSpeed;

  /* 公式用的时间 */
  const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  if(!_lastFrameMs) _lastFrameMs = nowMs;
  const dt = Math.min(0.1, (nowMs - _lastFrameMs) / 1000);
  _lastFrameMs = nowMs;
  if(formulaOn) formulaTime += dt * formulaSpeed;

  if(current){
    /* 模型自己转（按选的方向） */
    const sx = (spinAxis === 'X') ? spin : 0;
    const sy = (spinAxis === 'Y') ? spin : 0;

    let rx = edit.rotX, ry = edit.rotY, rz = edit.rotZ, scl = edit.scale;
    let px = edit.posX / 100, py = -edit.posY / 100, pz = edit.posZ / 100;

    /* 哪个填了公式，就用公式算出来的值 */
    const fx = formulaValues();
    if(fx){
      if(fx.rotX !== null) rx = fx.rotX;
      if(fx.rotY !== null) ry = fx.rotY;
      if(fx.rotZ !== null) rz = fx.rotZ;
      if(fx.scale !== null) scl = Math.max(0.01, fx.scale);
      if(fx.posX !== null) px = fx.posX;
      if(fx.posY !== null) py = fx.posY;
      if(fx.posZ !== null) pz = fx.posZ;
      /* 数字读数每 0.2 秒刷一次就行，别每帧都写页面 */
      if(nowMs - _lastFmlUi > 200){
        _lastFmlUi = nowMs;
        for(let k = 0; k < FORMULA_FIELDS.length; k++){
          const f = FORMULA_FIELDS[k];
          if(!f.valEl) continue;
          const v = fx[f.key];
          f.valEl.textContent = (v === null) ? '—' : (Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(2));
        }
      }
    }

    current.rotation.set(rad(rx) + sx, rad(ry) + sy, rad(rz));
    const sc = baseScale * scl;
    current.scale.set(edit.mirror ? -sc : sc, sc, sc);
    current.position.set(px, py, pz);

    /* 部件摆位：分解、或者某个部件被单独调过，才重新算 */
    if(explode !== lastExplode || partsDirty){
      applyParts();
      lastExplode = explode;
      partsDirty = false;
    }
  } else if(fallback && fallback.visible){
    fallback.rotation.x = 0.35;
    fallback.rotation.y = spin;
  }

  controls.update();
  if(boxHelper) boxHelper.update();
  renderer.render(scene, camera);
}

/* ---------------- 按钮：选模型 ---------------- */
document.getElementById('mPick').onclick = () => document.getElementById('mFile').click();
document.getElementById('mFile').onchange = e => {
  const f = e.target.files && e.target.files[0];
  if(f) loadFromFile(f);
  e.target.value = '';
};
document.getElementById('mReset').onclick = () => {
  if(autoSaveCreation()) flash3d('之前的作品已自动保存');
  clearCurrent();
  if(fallback) fallback.visible = true;
  setInfo('示例方块（还没选模型）');
};

/* ---------------- 编辑滑杆 ---------------- */
function bindEditSlider(id, labelId, key, suffix, percent){
  const input = document.getElementById(id);
  input.addEventListener('input', () => {
    const v = percent ? Number(input.value) / 100 : Number(input.value);
    document.getElementById(labelId).textContent = input.value + suffix;
    if(key === 'opacity'){
      edit.opacity = v;              // 不透明度是材质层面的，始终管整个模型
      applyMaterialLook();
      if(!current) editHint.textContent = '先选一个模型，这些滑杆才管用。';
      return;
    }
    editTarget()[key] = v;           // 选了部件就只改那个部件
    partsDirty = true;
    if(!current) editHint.textContent = '先选一个模型，这些滑杆才管用。';
  });
}
bindEditSlider('mRotX', 'vRotX', 'rotX', '°', false);
bindEditSlider('mRotY', 'vRotY', 'rotY', '°', false);
bindEditSlider('mRotZ', 'vRotZ', 'rotZ', '°', false);
bindEditSlider('mScale', 'vScale', 'scale', '%', true);
bindEditSlider('mOpacity', 'vOpacity', 'opacity', '%', false);
bindEditSlider('mPosX', 'vPosX', 'posX', '', false);
bindEditSlider('mPosY', 'vPosY', 'posY', '', false);
bindEditSlider('mPosZ', 'vPosZ', 'posZ', '', false);

/* 视野 */
document.getElementById('mFov').addEventListener('input', () => {
  const v = Number(document.getElementById('mFov').value);
  document.getElementById('vFov').textContent = v + '°';
  if(camera){ camera.fov = v; camera.updateProjectionMatrix(); }
});

document.getElementById('mMirror').onclick = () => {
  edit.mirror = !edit.mirror;
  syncEditUI();
  if(!current) editHint.textContent = '先选一个模型，这些滑杆才管用。';
};

/* 自动转速度 */
document.getElementById('mSpin').addEventListener('input', () => {
  const v = Number(document.getElementById('mSpin').value);
  spinSpeed = v / 1000;
  document.getElementById('vSpin').textContent = (v / 11).toFixed(1);
});

/* 灯光亮度 */
function applyLighting(){
  const k = lightLevel / 100;
  if(lightAmbient) lightAmbient.intensity = 0.55 * k;
  if(lightDir1) lightDir1.intensity = 2.0 * k;
  if(lightDir2) lightDir2.intensity = 1.0 * k;
  if(scene && 'environmentIntensity' in scene) scene.environmentIntensity = k;
}
document.getElementById('mLight').addEventListener('input', () => {
  lightLevel = Number(document.getElementById('mLight').value);
  document.getElementById('vLight').textContent = lightLevel + '%';
  applyLighting();
});

/* 网格 */
let gridOn = false;
document.getElementById('mGrid').onclick = () => {
  gridOn = !gridOn;
  const b = document.getElementById('mGrid');
  b.textContent = '网格：' + (gridOn ? '开' : '关');
  b.classList.toggle('on', gridOn);
  if(gridHelper) gridHelper.visible = gridOn;
};

/* 重置视角 */
document.getElementById('mViewReset').onclick = () => {
  if(!camera) return;
  camera.position.set(0, 1.4, 3.4);
  controls.target.set(0, 0, 0);
  controls.update();
  flash3d('视角已重置');
};

/* 存成图片 */
document.getElementById('mSaveShot').onclick = () => {
  if(!renderer){ flash3d('还没准备好'); return; }
  renderer.render(scene, camera);
  const c = document.createElement('canvas');
  c.width = glCanvas.width || 1;
  c.height = glCanvas.height || 1;
  const cx = c.getContext('2d');
  cx.fillStyle = '#000';
  cx.fillRect(0, 0, c.width, c.height);
  try { cx.drawImage(glCanvas, 0, 0); } catch (err) { flash3d('截图失败'); return; }
  c.toBlob(blob => {
    if(!blob){ flash3d('保存失败，再试一次'); return; }
    saveBlob(blob, 'Night sky-3D-' + Date.now() + '.png');
  }, 'image/png');
};

/* 背景色块 */
const bgColorWrap = document.getElementById('mBgColors');
if(bgColorWrap){
  BGS.forEach((c, idx) => {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.dataset.color = c;
    b.style.setProperty('--sw', c);
    b.onclick = () => {
      if(bgTexture){ bgTexture.dispose(); bgTexture = null; }
      bgIndex = idx;
      if(scene) scene.background = new THREE.Color(c);
      bgColorWrap.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', x === b));
    };
    bgColorWrap.appendChild(b);
    if(idx === 0) b.classList.add('on');
  });
}

document.getElementById('mEditReset').onclick = () => {
  resetEdit();
  if(!current) editHint.textContent = '先选一个模型，这些滑杆才管用。';
  else flash3d('已还原');
};

function flash3d(msg){
  const elx = document.getElementById('flash');
  if(!elx) return;
  elx.textContent = msg;
  elx.classList.add('show');
  setTimeout(() => elx.classList.remove('show'), 1200);
}

/* ---------------- 模型颜色 ---------------- */
const MODEL_COLORS = ['original', '#ffffff', '#ff5d5d', '#ff9f43', '#ffe066', '#3ecf8e', '#5b8cff', '#c084fc', '#ff7ab8'];
const colorWrap = document.getElementById('mColor');
MODEL_COLORS.forEach(c => {
  const b = document.createElement('button');
  b.className = 'swatch';
  b.dataset.color = c;
  if(c === 'original'){
    b.textContent = '原色';
    b.style.setProperty('--sw', 'rgba(255,255,255,.10)');
    b.style.color = 'var(--dim)';
    b.style.fontSize = '11px';
  } else {
    b.style.setProperty('--sw', c);
  }
  b.onclick = () => {
    /* 点过部件就只改那个部件 */
    if(selectedMesh){
      if(c === 'original') partColors.delete(selectedMesh);
      else partColors.set(selectedMesh, c);
      applyMaterialLook();
      flash3d('只改了选中的部件');
      return;
    }
    edit.color = c;
    syncEditUI();
    applyMaterialLook();
    if(!current) editHint.textContent = '先选一个模型，这些滑杆才管用。';
  };
  colorWrap.appendChild(b);
});

/* ---------------- 显示按钮 ---------------- */
const autoBtn = document.getElementById('mAuto');
autoBtn.onclick = () => {
  autoRotate = !autoRotate;
  autoBtn.textContent = '自动转：' + (autoRotate ? '开' : '关');
  autoBtn.classList.toggle('on', autoRotate);
};

const wireBtn = document.getElementById('mWire');
wireBtn.onclick = () => {
  wireframe = !wireframe;
  wireBtn.textContent = '线框：' + (wireframe ? '开' : '关');
  wireBtn.classList.toggle('on', wireframe);
  applyMaterialLook();
};

/* 背景：纯色 or 手机图片 */
let bgTexture = null;

function clearBackgroundImage(){
  if(bgTexture){ bgTexture.dispose(); bgTexture = null; }
  if(scene) scene.background = new THREE.Color(BGS[bgIndex]);
}

function fitBackground(){
  if(!bgTexture || !bgTexture.image) return;
  const img = bgTexture.image;
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const canvasAspect = (glCanvas.clientWidth || 1) / (glCanvas.clientHeight || 1);
  const imgAspect = iw / ih;
  if(imgAspect > canvasAspect){
    const r = canvasAspect / imgAspect;   // 图比屏幕宽，左右裁掉一点
    bgTexture.repeat.set(r, 1);
    bgTexture.offset.set((1 - r) / 2, 0);
  } else {
    const r = imgAspect / canvasAspect;   // 图比屏幕高，上下裁掉一点
    bgTexture.repeat.set(1, r);
    bgTexture.offset.set(0, (1 - r) / 2);
  }
  bgTexture.needsUpdate = true;
}

function applyBackgroundImage(img){
  clearBackgroundImage();
  const tex = new THREE.Texture(img);
  if(THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  bgTexture = tex;
  if(scene) scene.background = tex;
  fitBackground();
}

document.getElementById('mBgImg').onclick = () => document.getElementById('mBgFile').click();
document.getElementById('mBgFile').onchange = e => {
  const f = e.target.files && e.target.files[0];
  if(!f) return;
  const url = URL.createObjectURL(f);
  const img = new Image();
  img.onload = () => {
    applyBackgroundImage(img);
    flash3d('背景图已换上');
    URL.revokeObjectURL(url);
  };
  img.onerror = () => {
    flash3d('这张图打不开');
    URL.revokeObjectURL(url);
  };
  img.src = url;
  e.target.value = '';
};

document.getElementById('mBgClear').onclick = () => {
  if(!bgTexture){ flash3d('现在没有背景图'); return; }
  clearBackgroundImage();
  flash3d('背景图已清掉');
};

/* ---- 自己拼几个平面形状，再挤出厚度（都能传参数） ---- */
function F(label, key, min, max, step, def){
  return { label: label, key: key, min: min, max: max, step: step, def: def };
}

function starGeometry(p){
  const sh = new THREE.Shape();
  const spikes = Math.max(3, Math.round(p.spikes || 5));
  const R = p.R || 1.0, r = Math.min(p.r || 0.45, (p.R || 1.0) * 0.99);
  for(let i = 0; i < spikes * 2; i++){
    const a = (Math.PI / spikes) * i - Math.PI / 2;
    const rr = (i % 2 === 0) ? R : r;
    const x = Math.cos(a) * rr, y = Math.sin(a) * rr;
    if(i === 0) sh.moveTo(x, y); else sh.lineTo(x, y);
  }
  sh.closePath();
  const g = new THREE.ExtrudeGeometry(sh, {
    depth: p.depth || 0.32, bevelEnabled: true, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 2, curveSegments: 4
  });
  g.center();
  return g;
}

function heartGeometry(p){
  const k = p.size || 1;
  const sh = new THREE.Shape();
  sh.moveTo(0, -0.85 * k);
  sh.bezierCurveTo(0.1 * k, -0.45 * k, 1.05 * k, 0.05 * k, 0.68 * k, 0.62 * k);
  sh.bezierCurveTo(0.45 * k, 0.98 * k, 0.02 * k, 0.9 * k, 0, 0.5 * k);
  sh.bezierCurveTo(-0.02 * k, 0.9 * k, -0.45 * k, 0.98 * k, -0.68 * k, 0.62 * k);
  sh.bezierCurveTo(-1.05 * k, 0.05 * k, -0.1 * k, -0.45 * k, 0, -0.85 * k);
  const g = new THREE.ExtrudeGeometry(sh, {
    depth: p.depth || 0.36, bevelEnabled: true, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 2, curveSegments: 20
  });
  g.center();
  return g;
}

function gearGeometry(p){
  const sh = new THREE.Shape();
  const teeth = Math.max(4, Math.round(p.teeth || 12));
  const R = p.R || 1.0;
  const r = Math.min(p.r || 0.78, R * 0.98);
  for(let i = 0; i < teeth; i++){
    const step = (Math.PI * 2) / teeth;
    const a0 = step * i;
    const pts = [[a0, r], [a0 + step * 0.28, r], [a0 + step * 0.52, R], [a0 + step * 0.80, R]];
    pts.forEach((q, k) => {
      const x = Math.cos(q[0]) * q[1], y = Math.sin(q[0]) * q[1];
      if(i === 0 && k === 0) sh.moveTo(x, y); else sh.lineTo(x, y);
    });
  }
  sh.closePath();
  const hole = (p.hole === undefined) ? 0.3 : p.hole;
  if(hole > 0.02 && hole < r * 0.9){
    const hp = new THREE.Path();
    hp.absarc(0, 0, hole, 0, Math.PI * 2, true);
    sh.holes.push(hp);
  }
  const g = new THREE.ExtrudeGeometry(sh, {
    depth: p.depth || 0.34, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.04, bevelSegments: 2, curveSegments: 8
  });
  g.center();
  return g;
}

function springGeometry(p){
  const pts = [];
  const turns = Math.max(1, Math.round(p.turns || 4));
  const N = Math.round(turns * 30);
  const R = p.R || 0.55, h = p.height || 1.6;
  for(let i = 0; i <= N; i++){
    const t = i / N;
    const a = t * Math.PI * 2 * turns;
    pts.push(new THREE.Vector3(Math.cos(a) * R, (t - 0.5) * h, Math.sin(a) * R));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const g = new THREE.TubeGeometry(curve, Math.max(80, N * 2), p.t || 0.085, 10, false);
  g.center();
  return g;
}

/* 内置形状：每个都带可以拖的尺寸参数 */
const SHAPES = {
  box:      { name: '方块',     fields: [F('长','w',0.2,4,0.1,1.4), F('高','h',0.2,4,0.1,1.4), F('宽','d',0.2,4,0.1,1.4)],
              make: p => new THREE.BoxGeometry(p.w, p.h, p.d) },
  block:    { name: '长方体',   fields: [F('长','w',0.2,5,0.1,2.0), F('高','h',0.2,5,0.1,1.0), F('宽','d',0.2,5,0.1,1.0)],
              make: p => new THREE.BoxGeometry(p.w, p.h, p.d) },
  cylinder: { name: '圆柱',     fields: [F('上半径','r1',0.05,3,0.05,0.7), F('下半径','r2',0.05,3,0.05,0.7), F('高','h',0.1,6,0.1,1.6), F('边数','seg',3,64,1,40)],
              make: p => new THREE.CylinderGeometry(p.r1, p.r2, p.h, Math.round(p.seg)) },
  cone:     { name: '圆锥',     fields: [F('半径','r',0.05,3,0.05,0.8), F('高','h',0.1,6,0.1,1.6), F('边数','seg',3,64,1,40)],
              make: p => new THREE.ConeGeometry(p.r, p.h, Math.round(p.seg)) },
  prism:    { name: '六棱柱',   fields: [F('半径','r',0.05,3,0.05,0.8), F('高','h',0.1,6,0.1,1.5), F('边数','seg',3,24,1,6)],
              make: p => new THREE.CylinderGeometry(p.r, p.r, p.h, Math.round(p.seg)) },
  sphere:   { name: '球',       fields: [F('半径','r',0.05,3,0.05,0.8), F('经线数','seg',3,64,1,40), F('纬线数','rings',2,48,1,28)],
              make: p => new THREE.SphereGeometry(p.r, Math.round(p.seg), Math.round(p.rings)) },
  torus:    { name: '圆环',     fields: [F('半径','R',0.1,3,0.05,0.7), F('管粗','t',0.02,1.2,0.02,0.28), F('分段','seg',3,160,1,60)],
              make: p => new THREE.TorusGeometry(p.R, p.t, 16, Math.round(p.seg)) },
  capsule:  { name: '胶囊',     fields: [F('半径','r',0.05,3,0.05,0.5), F('中间长度','len',0,5,0.1,1.0), F('分段','seg',2,48,1,12)],
              make: p => new THREE.CapsuleGeometry(p.r, p.len, Math.round(p.seg), 24) },
  frustum:  { name: '圆台',     fields: [F('上半径','r1',0.05,3,0.05,0.45), F('下半径','r2',0.05,3,0.05,0.85), F('高','h',0.1,6,0.1,1.5), F('边数','seg',3,64,1,40)],
              make: p => new THREE.CylinderGeometry(p.r1, p.r2, p.h, Math.round(p.seg)) },
  dodeca:   { name: '十二面体', fields: [F('半径','r',0.1,3,0.05,0.9), F('细分','detail',0,3,1,0)],
              make: p => new THREE.DodecahedronGeometry(p.r, Math.round(p.detail)) },
  octa:     { name: '八面体',   fields: [F('半径','r',0.1,3,0.05,1.0), F('细分','detail',0,3,1,0)],
              make: p => new THREE.OctahedronGeometry(p.r, Math.round(p.detail)) },
  icosa:    { name: '二十面体', fields: [F('半径','r',0.1,3,0.05,0.95), F('细分','detail',0,3,1,0)],
              make: p => new THREE.IcosahedronGeometry(p.r, Math.round(p.detail)) },
  tetra:    { name: '四面体',   fields: [F('半径','r',0.1,3,0.05,1.1), F('细分','detail',0,3,1,0)],
              make: p => new THREE.TetrahedronGeometry(p.r, Math.round(p.detail)) },
  knot:     { name: '圆环结',   fields: [F('半径','R',0.1,3,0.05,0.62), F('管粗','t',0.02,1,0.02,0.2), F('环数','p',1,9,1,2), F('绕数','q',1,9,1,3), F('分段','seg',16,320,8,160)],
              make: p => new THREE.TorusKnotGeometry(p.R, p.t, Math.round(p.seg), 24, Math.round(p.p), Math.round(p.q)) },
  star:     { name: '星星',     fields: [F('尖角数','spikes',3,14,1,5), F('半径','R',0.2,2,0.05,1.0), F('内半径','r',0.05,2,0.05,0.45), F('厚度','depth',0.05,1.5,0.05,0.32)],
              make: starGeometry },
  heart:    { name: '爱心',     fields: [F('大小','size',0.3,2.5,0.05,1.0), F('厚度','depth',0.05,1.5,0.05,0.36)],
              make: heartGeometry },
  gear:     { name: '齿轮',     fields: [F('齿数','teeth',4,30,1,12), F('半径','R',0.2,2.5,0.05,1.0), F('内半径','r',0.1,2.5,0.05,0.78), F('厚度','depth',0.05,1.5,0.05,0.34), F('孔半径','hole',0,1,0.05,0.3)],
              make: gearGeometry },
  spring:   { name: '弹簧',     fields: [F('圈数','turns',1,16,1,4), F('半径','R',0.1,2,0.05,0.55), F('管粗','t',0.02,0.4,0.01,0.085), F('高度','height',0.2,5,0.1,1.6)],
              make: springGeometry },
  disc:     { name: '圆盘',     fields: [F('半径','r',0.1,3,0.05,1.0), F('厚度','h',0.02,1,0.02,0.16), F('边数','seg',3,96,1,56)],
              make: p => new THREE.CylinderGeometry(p.r, p.r, p.h, Math.round(p.seg)) }
};

function loadShape(key){
  const def = SHAPES[key];
  if(!def) return;
  if(!scene){ flash3d('先切到 3D 页'); return; }
  if(autoSaveCreation()) flash3d('之前的作品已自动保存');
  try {
    shapeParams = defaultsOf(key);
    const geo = def.make(shapeParams);
    const mat = new THREE.MeshStandardMaterial({ color: 0x5b8cff, roughness: 0.45, metalness: 0.15 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.shape = key;
    mesh.userData.params = shapeParams;
    applyModel(mesh, def.name);
    shapeKey = key;                  // 记住是哪个形状，好显示它的参数
    shapeMesh = mesh;
    modelShapeKey = key;
    modelShapeMesh = mesh;
    buildShapeParamUI();
    document.querySelectorAll('#mShapeRow .chip').forEach(x => x.classList.toggle('on', x.dataset.shape === key));
    document.querySelectorAll('#mComboRow .chip').forEach(x => x.classList.remove('on'));
  } catch (err) {
    flash3d('生成形状失败');
  }
}

document.querySelectorAll('#mShapeRow .chip').forEach(b => {
  b.onclick = () => loadShape(b.dataset.shape);
});

/* 视角预设 */
function setView(pos){
  if(!camera || !controls) return;
  camera.position.set(pos[0], pos[1], pos[2]);
  controls.target.set(0, 0, 0);
  controls.update();
}
document.getElementById('mViewFront').onclick = () => { setView([0, 0, 3.6]); flash3d('正面'); };
document.getElementById('mViewSide').onclick  = () => { setView([3.6, 0, 0]); flash3d('侧面'); };
document.getElementById('mViewTop').onclick   = () => { setView([0, 3.6, 0.1]); flash3d('俯视'); };
document.getElementById('mView45').onclick    = () => { setView([2.4, 1.8, 3.2]); flash3d('斜 45°'); };

/* 材质覆盖 */
const matBtn = document.getElementById('mMatOverride');
if(matBtn){
  matBtn.onclick = () => {
    matOverride = !matOverride;
    matBtn.textContent = '覆盖材质：' + (matOverride ? '开' : '关');
    matBtn.classList.toggle('on', matOverride);
    applyMaterialLook();
    if(!current) editHint.textContent = '先选一个模型，这些滑杆才管用。';
  };
}
const mMetal = document.getElementById('mMetal');
if(mMetal){
  mMetal.addEventListener('input', () => {
    metalVal = Number(mMetal.value);
    document.getElementById('vMetal').textContent = metalVal + '%';
    if(matOverride) applyMaterialLook();
  });
}
const mRough = document.getElementById('mRough');
if(mRough){
  mRough.addEventListener('input', () => {
    roughVal = Number(mRough.value);
    document.getElementById('vRough').textContent = roughVal + '%';
    if(matOverride) applyMaterialLook();
  });
}

/* 自转方向 */
document.querySelectorAll('[data-spin]').forEach(b => {
  b.onclick = () => {
    spinAxis = b.dataset.spin;
    document.querySelectorAll('[data-spin]').forEach(x => x.classList.toggle('on', x === b));
  };
});

/* ---------------- 组合模型 ---------------- */
function part(geo, color, x, y, z){
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: color, roughness: 0.55, metalness: 0.06 }));
  m.position.set(x || 0, y || 0, z || 0);
  return m;
}

const COMBOS = {
  house: {
    name: '小房子',
    make: () => {
      const g = new THREE.Group();
      g.add(part(new THREE.BoxGeometry(1.6, 1.1, 1.4), 0xf2e6d8, 0, 0.55, 0));
      g.add(part(new THREE.ConeGeometry(1.32, 0.95, 4, 1, false, Math.PI / 4), 0xb8514a, 0, 1.58, 0));
      g.add(part(new THREE.BoxGeometry(0.42, 0.7, 0.08), 0x6b4a2f, 0, 0.35, 0.71));
      g.add(part(new THREE.BoxGeometry(0.34, 0.34, 0.08), 0x8fd3ff, -0.5, 0.85, 0.71));
      g.add(part(new THREE.BoxGeometry(0.34, 0.34, 0.08), 0x8fd3ff, 0.5, 0.85, 0.71));
      g.add(part(new THREE.BoxGeometry(0.22, 0.62, 0.22), 0x8c5a3c, 0.55, 1.66, -0.32));
      return g;
    }
  },
  robot: {
    name: '机器人',
    make: () => {
      const g = new THREE.Group();
      const steel = 0xb9c3d6, blue = 0x5b8cff;
      g.add(part(new THREE.BoxGeometry(0.9, 1.1, 0.6), steel, 0, 0, 0));
      g.add(part(new THREE.BoxGeometry(0.72, 0.62, 0.56), steel, 0, 0.92, 0));
      g.add(part(new THREE.SphereGeometry(0.1, 20, 16), 0x1b1f2a, -0.18, 0.98, 0.29));
      g.add(part(new THREE.SphereGeometry(0.1, 20, 16), 0x1b1f2a, 0.18, 0.98, 0.29));
      g.add(part(new THREE.CylinderGeometry(0.03, 0.03, 0.4, 12), blue, 0, 1.42, 0));
      g.add(part(new THREE.SphereGeometry(0.08, 16, 12), 0xff5d5d, 0, 1.64, 0));
      const armL = part(new THREE.CylinderGeometry(0.13, 0.13, 0.9, 16), blue, -0.62, 0, 0);
      armL.rotation.z = 0.3;
      g.add(armL);
      const armR = part(new THREE.CylinderGeometry(0.13, 0.13, 0.9, 16), blue, 0.62, 0, 0);
      armR.rotation.z = -0.3;
      g.add(armR);
      g.add(part(new THREE.CylinderGeometry(0.16, 0.16, 0.8, 16), 0x2a3350, -0.26, -0.95, 0));
      g.add(part(new THREE.CylinderGeometry(0.16, 0.16, 0.8, 16), 0x2a3350, 0.26, -0.95, 0));
      return g;
    }
  },
  rocket: {
    name: '火箭',
    make: () => {
      const g = new THREE.Group();
      g.add(part(new THREE.CylinderGeometry(0.34, 0.34, 1.5, 28), 0xeef2f8, 0, 0.1, 0));
      g.add(part(new THREE.ConeGeometry(0.34, 0.72, 28), 0xff5d5d, 0, 1.2, 0));
      g.add(part(new THREE.CylinderGeometry(0.22, 0.3, 0.3, 24), 0x8a93a6, 0, -0.8, 0));
      [0, 2.094, 4.188].forEach(a => {
        const fin = part(new THREE.BoxGeometry(0.12, 0.6, 0.42), 0xff9f43, Math.cos(a) * 0.38, -0.52, Math.sin(a) * 0.38);
        fin.rotation.y = -a;
        g.add(fin);
      });
      g.add(part(new THREE.SphereGeometry(0.14, 20, 14), 0x8fd3ff, 0, 0.55, 0.32));
      g.add(part(new THREE.CylinderGeometry(0.1, 0.16, 0.42, 20), 0xffb072, 0, -1.15, 0));
      return g;
    }
  },
  pyramid: {
    name: '金字塔',
    make: () => {
      const g = new THREE.Group();
      const col = 0xe8c98a;
      const sizes = [2.0, 1.5, 1.1, 0.7];
      const h = 0.45;
      let y = -0.9;
      sizes.forEach(sz => {
        g.add(part(new THREE.BoxGeometry(sz, h, sz), col, 0, y + h / 2, 0));
        y += h;
      });
      g.add(part(new THREE.ConeGeometry(0.4, 0.45, 4, 1, false, Math.PI / 4), 0xffd76a, 0, y + 0.22, 0));
      return g;
    }
  },
  solar: {
    name: '太阳系',
    make: () => {
      const g = new THREE.Group();
      g.add(part(new THREE.SphereGeometry(0.42, 32, 24), 0xffcf4d, 0, 0, 0));
      const orbits = [[0.75, 0.13, 0x5b8cff], [1.1, 0.17, 0xff7ab8], [1.5, 0.15, 0x7ff0b0]];
      orbits.forEach((o, i) => {
        const R = o[0], r = o[1], c = o[2];
        const ring = part(new THREE.TorusGeometry(R, 0.012, 8, 80), 0x4a5aa8, 0, 0, 0);
        ring.rotation.x = Math.PI / 2;
        g.add(ring);
        const a = i * 2.1 + 0.6;
        g.add(part(new THREE.SphereGeometry(r, 24, 18), c, Math.cos(a) * R, 0, Math.sin(a) * R));
      });
      return g;
    }
  }
};

const comboRow = document.getElementById('mComboRow');
if(comboRow){
  comboRow.querySelectorAll('.chip').forEach(b => {
    b.onclick = () => {
      const def = COMBOS[b.dataset.combo];
      if(!def) return;
      if(!scene){ flash3d('先切到 3D 页'); return; }
      autoSaveCreation();
      try {
        applyModel(def.make(), def.name);
        document.querySelectorAll('#mShapeRow .chip').forEach(x => x.classList.remove('on'));
        comboRow.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
      } catch (err) { flash3d('生成模型失败'); }
    };
  });
}

/* ---------------- 选中部件 ---------------- */
function dropBoxHelper(){
  if(boxHelper){
    scene.remove(boxHelper);
    if(boxHelper.geometry) boxHelper.geometry.dispose();
    if(boxHelper.material) boxHelper.material.dispose();
    boxHelper = null;
  }
}

function clearPartSelection(){
  const had = !!selectedMesh;
  selectedMesh = null;
  dropBoxHelper();
  const b = document.getElementById('mPartClear');
  if(b) b.classList.remove('on');
  if(had){
    editHint.textContent = current ? '调下面的滑杆就能改这个模型。' : '先选一个模型，这些滑杆才管用。';
    /* 形状参数卡回到「整个模型」那一个 */
    if(modelShapeKey && modelShapeMesh){
      shapeKey = modelShapeKey;
      shapeMesh = modelShapeMesh;
      shapeParams = Object.assign(defaultsOf(shapeKey), modelShapeMesh.userData.params || {});
    } else {
      shapeKey = null; shapeMesh = null; shapeParams = {};
    }
    buildShapeParamUI();
    try { syncEditUI(); } catch (err) { /* 还没初始化完就算了 */ }
  }
}

function selectPart(mesh){
  selectedMesh = mesh;
  dropBoxHelper();
  try {
    boxHelper = new THREE.BoxHelper(mesh, 0xa78bfa);
    scene.add(boxHelper);
  } catch (err) { boxHelper = null; }
  const b = document.getElementById('mPartClear');
  if(b) b.classList.add('on');
  editHint.textContent = '已选中一个部件：滑杆和手势现在只调它。';
  partsDirty = true;
  /* 如果这块是自己搭的部件，形状参数卡就改成调它 */
  if(mesh && mesh.userData && mesh.userData.shape && SHAPES[mesh.userData.shape]){
    shapeKey = mesh.userData.shape;
    shapeMesh = mesh;
    shapeParams = Object.assign(defaultsOf(shapeKey), mesh.userData.params || {});
    buildShapeParamUI();
  }
  syncEditUI();
  flash3d('已选中一个部件');
}

const partClearBtn = document.getElementById('mPartClear');
if(partClearBtn){
  partClearBtn.onclick = () => {
    if(!selectedMesh){ flash3d('现在没选中部件'); return; }
    clearPartSelection();
    flash3d('已取消选择');
  };
}

const _ray = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
let _downX = 0, _downY = 0, _downT = 0;

/* 手指状态：摆模型模式下用 */
const _gpts = new Map();
let _moveFrom = null, _pinch = null;
let _syncQueued = false;

function syncEditSoon(){
  if(_syncQueued) return;
  _syncQueued = true;
  requestAnimationFrame(() => { _syncQueued = false; syncEditUI(); });
}

glCanvas.addEventListener('pointerdown', e => {
  _downX = e.clientX; _downY = e.clientY; _downT = Date.now();
  _gpts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if(gestureMode !== 'move' || !current) return;
  if(_gpts.size === 1){
    const t = editTarget();
    _moveFrom = { x: e.clientX, y: e.clientY, px: t.posX, py: t.posY };
    _pinch = null;
  } else if(_gpts.size === 2){
    _moveFrom = null;
    const arr = Array.from(_gpts.values());
    const t = editTarget();
    _pinch = {
      dist: Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y) || 1,
      ang: Math.atan2(arr[1].y - arr[0].y, arr[1].x - arr[0].x),
      scale: t.scale,
      rotZ: t.rotZ
    };
  }
});

glCanvas.addEventListener('pointermove', e => {
  if(!_gpts.has(e.pointerId)) return;
  _gpts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if(gestureMode !== 'move' || !current) return;
  const t = editTarget();
  if(_gpts.size === 1 && _moveFrom){
    /* 单指：拖着模型走 */
    t.posX = clamp(Math.round(_moveFrom.px + (e.clientX - _moveFrom.x) * 0.55), -150, 150);
    t.posY = clamp(Math.round(_moveFrom.py + (e.clientY - _moveFrom.y) * 0.55), -150, 150);
    partsDirty = true;
    syncEditSoon();
  } else if(_gpts.size === 2 && _pinch){
    /* 两指：捏合缩放 + 转着转（画面内旋转） */
    const arr = Array.from(_gpts.values());
    const d = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y) || 1;
    const a = Math.atan2(arr[1].y - arr[0].y, arr[1].x - arr[0].x);
    t.scale = clamp(_pinch.scale * (d / _pinch.dist), 0.2, 3);
    let rz = _pinch.rotZ + (a - _pinch.ang) * 180 / Math.PI;
    rz = ((rz % 360) + 360) % 360;
    t.rotZ = Math.round(rz);
    partsDirty = true;
    syncEditSoon();
  }
});

function endPointer(e){
  _gpts.delete(e.pointerId);
  if(_gpts.size < 2) _pinch = null;
  if(_gpts.size === 0) _moveFrom = null;
}
glCanvas.addEventListener('pointerup', endPointer);
glCanvas.addEventListener('pointercancel', endPointer);

glCanvas.addEventListener('pointerup', e => {
  if(!current || !camera) return;
  if(Math.abs(e.clientX - _downX) > 10 || Math.abs(e.clientY - _downY) > 10) return;  // 拖动旋转不算点选
  if(Date.now() - _downT > 700) return;                                                // 长按也不算
  const r = glCanvas.getBoundingClientRect();
  if(!r.width || !r.height) return;
  _ndc.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  _ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
  _ray.setFromCamera(_ndc, camera);
  const hits = _ray.intersectObjects(current.children, true);
  if(!hits.length || !hits[0].object || !hits[0].object.isMesh){ flash3d('这里没有模型'); return; }
  selectPart(hits[0].object);
});

/* ---------------- 分解滑杆 ---------------- */
const explodeEl = document.getElementById('mExplode');
if(explodeEl){
  explodeEl.addEventListener('input', () => {
    explode = Number(explodeEl.value) / 100;
    const lab = document.getElementById('vExplode');
    if(lab) lab.textContent = Math.round(explode * 100) + '%';
  });
}

/* ---------------- 材质预设 ---------------- */
document.querySelectorAll('#mMatPreset .chip').forEach(b => {
  b.onclick = () => {
    matPreset = b.dataset.matpreset || 'orig';
    document.querySelectorAll('#mMatPreset .chip').forEach(x => x.classList.toggle('on', x === b));
    applyMaterialLook();
    flash3d('材质：' + b.textContent);
  };
});

/* ---------------- 灯光颜色 / 主灯方向 ---------------- */
const LIGHT_COLORS = ['#ffffff', '#ffb072', '#8fc4ff', '#ff7ab8', '#a78bfa', '#7ff0b0'];

function buildLightSwatches(wrapId, apply){
  const wrap = document.getElementById(wrapId);
  if(!wrap) return;
  LIGHT_COLORS.forEach((c, i) => {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.style.setProperty('--sw', c);
    b.onclick = () => {
      wrap.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', x === b));
      apply(c);
    };
    wrap.appendChild(b);
    if(i === 0) b.classList.add('on');
  });
}

buildLightSwatches('mLightColors', c => { if(lightDir1) lightDir1.color.set(c); });
buildLightSwatches('mBackColors', c => { if(lightDir2) lightDir2.color.set(c); });

const lightAngEl = document.getElementById('mLightAng');
if(lightAngEl){
  lightAngEl.addEventListener('input', () => {
    const a = Number(lightAngEl.value);
    const lab = document.getElementById('vLightAng');
    if(lab) lab.textContent = a + '°';
    if(lightDir1){
      const r = 8;
      lightDir1.position.set(Math.cos(rad(a)) * r, 6, Math.sin(rad(a)) * r);
    }
  });
}

/* ---------------- 画质 ---------------- */
document.querySelectorAll('#mQualityRow .chip').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#mQualityRow .chip').forEach(x => x.classList.toggle('on', x === b));
    const dpr = window.devicePixelRatio || 1;
    const pr = (b.dataset.q === 'low') ? 0.7 : (b.dataset.q === 'mid') ? 1 : Math.min(dpr, 2);
    if(renderer){ renderer.setPixelRatio(pr); resize(); }
    flash3d('画质：' + b.textContent);
  };
});

/* ---------------- 导出 .glb ---------------- */
async function save3dFile(blob, filename){
  if(window.YF && window.YF.saveImage){
    try {
      const b64 = await new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(String(fr.result));
        fr.onerror = () => rej(new Error('read failed'));
        fr.readAsDataURL(blob);
      });
      window.YF.saveImage(b64, filename);
      flash3d('模型已存进「Night sky」文件夹');
      return;
    } catch (err) { /* 失败就往下走 */ }
  }
  const a = document.createElement('a');
  a.download = filename;
  a.href = URL.createObjectURL(blob);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  flash3d('模型已下载到「下载」文件夹');
}

const exportBtn = document.getElementById('mExport');
if(exportBtn){
  exportBtn.onclick = () => {
    if(!current){ flash3d('先选一个模型'); return; }
    try {
      current.updateMatrixWorld(true);
      new GLTFExporter().parse(current, result => {
        const blob = new Blob([result], { type: 'model/gltf-binary' });
        save3dFile(blob, 'Night sky-3D-' + Date.now() + '.glb');
      }, err => {
        console.error(err);
        flash3d('导出失败');
      }, { binary: true, onlyVisible: false });
    } catch (err) {
      console.error(err);
      flash3d('导出失败');
    }
  };
}

/* ---------------- 手势模式 ---------------- */
function applyGestureMode(){
  if(controls){
    if(gestureMode === 'move'){
      controls.enabled = false;          // 摆模型时相机钉住不动
    } else {
      controls.enabled = true;
      if(THREE.TOUCH){
        if(gestureMode === 'zoom'){
          controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
        } else {
          controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
        }
      }
    }
  }
  const hint = document.getElementById('mGestureHint');
  if(hint){
    hint.textContent = (gestureMode === 'move')
      ? '摆模型：单指拖动移动，两指捏合缩放，两指转动旋转。'
      : (gestureMode === 'zoom')
        ? '看局部：单指拖动平移画面，两指捏合放大缩小。'
        : '转视角：单指拖动转着看，两指捏合放大缩小。';
  }
}

document.querySelectorAll('#mGestureRow .chip').forEach(b => {
  b.onclick = () => {
    gestureMode = b.dataset.gesture || 'orbit';
    document.querySelectorAll('#mGestureRow .chip').forEach(x => x.classList.toggle('on', x === b));
    applyGestureMode();
    flash3d('手势：' + b.textContent);
  };
});

/* ---------------- 预览比例 ---------------- */
function setPreviewRatio(r){
  const box = glCanvas.parentElement;
  if(!box) return;
  if(!r || r === 'auto'){
    box.style.aspectRatio = '';
    box.style.flex = '';
    box.style.height = '';
    box.style.width = '';
  } else {
    box.style.flex = 'none';
    box.style.aspectRatio = r;
    box.style.height = '100%';
    box.style.width = 'auto';
  }
  requestAnimationFrame(() => { resize(); });
  setTimeout(resize, 80);
}

document.querySelectorAll('#mRatioRow .chip').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('#mRatioRow .chip').forEach(x => x.classList.toggle('on', x === b));
    setPreviewRatio(b.dataset.ratio);
    flash3d('比例：' + b.textContent);
  };
});

/* ---------------- 形状参数 ---------------- */
function defaultsOf(key){
  const def = SHAPES[key];
  const p = {};
  if(def && def.fields) def.fields.forEach(f => { p[f.key] = f.def; });
  return p;
}

function fmtNum(v){
  const r = Math.round(v * 100) / 100;
  return (Math.abs(r - Math.round(r)) < 1e-6) ? String(Math.round(r)) : String(r);
}

function buildShapeParamUI(){
  const wrap = document.getElementById('mShapeParam');
  if(!wrap) return;
  wrap.innerHTML = '';
  const hint = document.getElementById('mShapeParamHint');
  const def = shapeKey ? SHAPES[shapeKey] : null;
  if(!def || !def.fields || !def.fields.length){
    if(hint) hint.textContent = '选一个内置形状，这里就能改它的长宽、粗细、边数。';
    return;
  }
  if(hint) hint.textContent = '拖一下就变，形状立刻跟着改。';
  def.fields.forEach(f => {
    const row = document.createElement('div');
    row.className = 'slider';
    const head = document.createElement('div');
    head.className = 'slider-head';
    const sp = document.createElement('span');
    sp.textContent = f.label;
    const val = document.createElement('b');
    val.textContent = fmtNum(shapeParams[f.key]);
    head.appendChild(sp);
    head.appendChild(val);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = f.min; input.max = f.max; input.step = f.step;
    input.value = shapeParams[f.key];
    input.addEventListener('input', () => {
      shapeParams[f.key] = Number(input.value);
      val.textContent = fmtNum(shapeParams[f.key]);
      rebuildShape();
    });
    row.appendChild(head);
    row.appendChild(input);
    wrap.appendChild(row);
  });
  try {
    if(typeof translateDom === 'function') translateDom(typeof curLang === 'string' ? curLang : 'zh');
  } catch (err) { /* 翻译失败不影响用 */ }
}

function rebuildShape(){
  if(!shapeKey || !shapeMesh) return;
  const def = SHAPES[shapeKey];
  if(!def) return;
  try {
    const geo = def.make(shapeParams);
    const oldGeo = shapeMesh.geometry;
    shapeMesh.geometry = geo;
    if(oldGeo && oldGeo.dispose) oldGeo.dispose();
    geo.computeBoundingBox();
    const c = new THREE.Vector3();
    const sz = new THREE.Vector3();
    geo.boundingBox.getCenter(c);
    geo.boundingBox.getSize(sz);
    shapeMesh.position.set(-c.x, -c.y, -c.z);   // 换了几何体，重新摆正到中间
    shapeMesh.userData.params = Object.assign({}, shapeParams);
    modelSize[0] = sz.x; modelSize[1] = sz.y; modelSize[2] = sz.z;
    refreshInfo();
  } catch (err) {
    flash3d('这个参数不行，换个值');
  }
  recordParts();
  partsDirty = true;
}

/* ---------------- 3D 创作：一块一块搭 ---------------- */
const CREATION_KEY = 'yf_creation_v1';
const PART_COLORS = [0x5b8cff, 0xff7ab8, 0xffb072, 0x7ff0b0, 0xc084fc, 0xffd76a, 0x8fd3ff, 0xff5d5d];
let partColorIdx = 0;

function nextPartColor(){
  const c = PART_COLORS[partColorIdx % PART_COLORS.length];
  partColorIdx++;
  return c;
}

function countCreationParts(){
  let n = 0;
  if(creationGroup) creationGroup.traverse(o => { if(o.isMesh) n++; });
  return n;
}

function creationBounds(){
  const box = new THREE.Box3();
  if(!creationGroup) return box;
  const tmp = new THREE.Box3();
  creationGroup.children.forEach(m => {
    if(!m.isMesh || !m.geometry) return;
    m.geometry.computeBoundingBox();
    tmp.copy(m.geometry.boundingBox).translate(m.position);
    box.union(tmp);
  });
  return box;
}

function setCreationInfo(){
  const elx = document.getElementById('mCreateInfo');
  if(!elx) return;
  if(!creationOn || !creationGroup){ elx.textContent = '还没开始创作。'; return; }
  elx.textContent = '现在作品里有 ' + countCreationParts() + ' 块。选中的那块能单独调。';
}

function startCreation(){
  if(!scene){ flash3d('先切到 3D 页'); return; }
  autoSaveCreation();                 // 手上没存的作品先存住
  const g = new THREE.Group();
  applyModel(g, '我的创作');
  creationOn = true;
  creationGroup = g;
  setCreationInfo();
  flash3d('新作品建好了，点下面的形状开始搭');
}

function addCreationPart(key){
  const def = SHAPES[key];
  if(!def || !scene){ flash3d('先切到 3D 页'); return; }
  if(!creationOn || !current || !creationGroup) startCreation();
  if(!creationGroup) return;
  let mesh = null;
  try {
    const params = defaultsOf(key);
    const geo = def.make(params);
    const mat = new THREE.MeshStandardMaterial({ color: nextPartColor(), roughness: 0.45, metalness: 0.12 });
    mesh = new THREE.Mesh(geo, mat);
    mesh.userData.shape = key;
    mesh.userData.params = params;
  } catch (err) {
    flash3d('这块生成失败');
    return;
  }
  /* 按顺序摆个位置，别全堆在一块 */
  const n = countCreationParts();
  const col = n % 3, row = Math.floor(n / 3) % 3;
  mesh.position.set((col - 1) * 1.3, 0, (row - 1) * 1.3);
  creationGroup.add(mesh);
  collectMaterials(mesh, true);
  if(fallback) fallback.visible = false;
  recordParts();
  partsDirty = true;
  const b = creationBounds();
  if(!b.isEmpty()){
    const sz = new THREE.Vector3();
    b.getSize(sz);
    modelSize[0] = sz.x; modelSize[1] = sz.y; modelSize[2] = sz.z;
  }
  refreshInfo();
  selectPart(mesh);
  setCreationInfo();
}

function dupSelectedPart(){
  if(!creationOn || !creationGroup){ flash3d('先点「新建作品」'); return; }
  if(!selectedMesh || !selectedMesh.isMesh){ flash3d('先选中一块'); return; }
  const src = selectedMesh;
  let copy = null;
  try {
    const geo = src.geometry.clone();
    const srcMat = src.material;
    const mat = Array.isArray(srcMat) ? srcMat.map(m => m.clone()) : srcMat.clone();
    copy = new THREE.Mesh(geo, mat);
  } catch (err) {
    flash3d('复制失败');
    return;
  }
  copy.userData.shape = src.userData.shape;
  copy.userData.params = Object.assign({}, src.userData.params || {});
  const rec = partBase.get(src);
  copy.position.copy(rec ? rec.pos : src.position);
  copy.position.x += 0.55;
  creationGroup.add(copy);
  const pe = partEdits.get(src);
  if(pe) partEdits.set(copy, Object.assign({}, pe));
  const pc = partColors.get(src);
  if(pc) partColors.set(copy, pc);
  collectMaterials(copy, true);
  /* 复制出来的那份，颜色也要跟原件一样 */
  if(pc && copy.material && copy.material.color) copy.material.color.set(pc);
  recordParts();
  partsDirty = true;
  refreshInfo();
  selectPart(copy);
  setCreationInfo();
  flash3d('复制了一块');
}

function delSelectedPart(){
  const mesh = selectedMesh;
  if(!creationOn || !mesh || !mesh.isMesh){ flash3d('先选中要删的那块'); return; }
  const parent = mesh.parent;
  if(parent) parent.remove(mesh);
  partBase.delete(mesh);
  partEdits.delete(mesh);
  partColors.delete(mesh);
  materialOrig = materialOrig.filter(it => it.mesh !== mesh);
  try {
    if(mesh.geometry && mesh.geometry.dispose) mesh.geometry.dispose();
    const ms = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    ms.forEach(m => { if(m && m.dispose) m.dispose(); });
  } catch (err) { /* 删不掉就留着，不影响 */ }
  clearPartSelection();
  partsDirty = true;
  refreshInfo();
  setCreationInfo();
  flash3d('删掉一块');
}

function clearCreationParts(){
  if(!creationOn || !creationGroup){ flash3d('还没有作品'); return; }
  const kids = creationGroup.children.slice();
  kids.forEach(m => {
    creationGroup.remove(m);
    partBase.delete(m);
    partEdits.delete(m);
    partColors.delete(m);
    try {
      if(m.geometry && m.geometry.dispose) m.geometry.dispose();
      const ms = Array.isArray(m.material) ? m.material : [m.material];
      ms.forEach(x => { if(x && x.dispose) x.dispose(); });
    } catch (err) { /* 忽略 */ }
  });
  materialOrig = [];
  clearPartSelection();
  partsDirty = true;
  refreshInfo();
  setCreationInfo();
  flash3d('作品清空了');
}

function saveCreation(quiet){
  if(!creationOn || !creationGroup || !current){ if(!quiet) flash3d('先点「新建作品」'); return; }
  const parts = [];
  creationGroup.children.forEach(mesh => {
    if(!mesh.isMesh) return;
    const rec = partBase.get(mesh);
    const pe = partEdits.get(mesh) || {};
    parts.push({
      shape: mesh.userData.shape || 'box',
      params: mesh.userData.params || {},
      base: rec ? [rec.pos.x, rec.pos.y, rec.pos.z] : [mesh.position.x, mesh.position.y, mesh.position.z],
      edit: {
        rotX: pe.rotX || 0, rotY: pe.rotY || 0, rotZ: pe.rotZ || 0,
        scale: (pe.scale === undefined ? 1 : pe.scale),
        posX: pe.posX || 0, posY: pe.posY || 0, posZ: pe.posZ || 0
      },
      color: partColors.get(mesh) || null,
      matColor: (mesh.material && mesh.material.color) ? ('#' + mesh.material.color.getHexString()) : null
    });
  });
  if(!parts.length){ if(!quiet) flash3d('作品还是空的'); return; }
  try {
    localStorage.setItem(CREATION_KEY, JSON.stringify({ v: 1, parts: parts }));
    if(!quiet) flash3d('存好了，一共 ' + parts.length + ' 块');
  } catch (err) {
    if(!quiet) flash3d('存不下，东西太多了');
  }
}

/* 换模型、换形状之前，先把正在搭的作品悄悄存一下，免得白干 */
function autoSaveCreation(){
  if(creationOn && creationGroup && countCreationParts() > 0){
    saveCreation(true);
    return true;
  }
  return false;
}

function openCreation(){
  let data = null;
  try { data = JSON.parse(localStorage.getItem(CREATION_KEY) || 'null'); } catch (err) { data = null; }
  if(!data || !data.parts || !data.parts.length){ flash3d('还没存过作品'); return; }
  const g = new THREE.Group();
  const pending = [];
  try {
    data.parts.forEach(p => {
      const key = (p.shape && SHAPES[p.shape]) ? p.shape : 'box';
      const params = Object.assign(defaultsOf(key), p.params || {});
      const mat = new THREE.MeshStandardMaterial({ color: 0x5b8cff, roughness: 0.45, metalness: 0.12 });
      if(p.matColor){ try { mat.color.set(p.matColor); } catch (e) {} }
      const mesh = new THREE.Mesh(SHAPES[key].make(params), mat);
      mesh.userData.shape = key;
      mesh.userData.params = params;
      if(p.base) mesh.position.set(p.base[0], p.base[1], p.base[2]);
      g.add(mesh);
      pending.push({ mesh: mesh, edit: p.edit, color: p.color });
    });
  } catch (err) {
    flash3d('这个作品读不了');
    return;
  }
  applyModel(g, '我的作品');
  creationOn = true;
  creationGroup = g;
  pending.forEach(item => {
    if(item.edit){
      partEdits.set(item.mesh, Object.assign(
        { rotX: 0, rotY: 0, rotZ: 0, scale: 1, posX: 0, posY: 0, posZ: 0 }, item.edit));
    }
    if(item.color) partColors.set(item.mesh, item.color);
  });
  partsDirty = true;
  applyMaterialLook();
  syncEditUI();
  setCreationInfo();
  flash3d('作品打开了，一共 ' + pending.length + ' 块');
}

/* 创作卡片的按钮 */
(function(){
  const newBtn = document.getElementById('mCreateNew');
  if(newBtn) newBtn.onclick = startCreation;
  const saveBtn = document.getElementById('mCreateSave');
  if(saveBtn) saveBtn.onclick = saveCreation;
  const openBtn = document.getElementById('mCreateOpen');
  if(openBtn) openBtn.onclick = openCreation;
  const clearBtn = document.getElementById('mCreateClear');
  if(clearBtn) clearBtn.onclick = clearCreationParts;
  const dupBtn = document.getElementById('mPartDup');
  if(dupBtn) dupBtn.onclick = dupSelectedPart;
  const delBtn = document.getElementById('mPartDel');
  if(delBtn) delBtn.onclick = delSelectedPart;
  document.querySelectorAll('#mAddRow .chip').forEach(b => {
    b.onclick = () => addCreationPart(b.dataset.add);
  });
  setCreationInfo();
})();

/* ---------------- 函数驱动：写公式控制模型 ---------------- */
const FORMULA_FUNCS = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
  asin: Math.asin, acos: Math.acos, atan: Math.atan,
  abs: Math.abs, sqrt: Math.sqrt, log: Math.log, exp: Math.exp,
  floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign,
  min: Math.min, max: Math.max, pow: Math.pow
};
const FORMULA_CONSTS = { pi: Math.PI, e: Math.E };

/* 自己解析公式，不用 eval */
function parseFormula(src){
  const s = String(src == null ? '' : src).replace(/\s+/g, '').toLowerCase();
  if(!s) return null;
  let i = 0;
  function parseExpr(){
    let node = parseTerm();
    while(i < s.length && (s[i] === '+' || s[i] === '-')){
      const op = s[i++];
      node = ['op', op, node, parseTerm()];
    }
    return node;
  }
  function parseTerm(){
    let node = parseUnary();
    while(i < s.length && (s[i] === '*' || s[i] === '/' || s[i] === '%')){
      const op = s[i++];
      node = ['op', op, node, parseUnary()];
    }
    return node;
  }
  function parseUnary(){
    if(s[i] === '-'){ i++; return ['neg', parseUnary()]; }
    if(s[i] === '+'){ i++; return parseUnary(); }
    return parsePower();
  }
  function parsePower(){
    const base = parseAtom();
    if(s[i] === '^'){ i++; return ['op', '^', base, parseUnary()]; }
    return base;
  }
  function parseAtom(){
    if(s[i] === '('){
      i++;
      const node = parseExpr();
      if(s[i] !== ')') throw new Error('括号没配对');
      i++;
      return node;
    }
    const num = /^\d+(\.\d+)?/.exec(s.slice(i));
    if(num){ i += num[0].length; return ['num', Number(num[0])]; }
    const name = /^[a-z_][a-z0-9_]*/.exec(s.slice(i));
    if(name){
      const nm = name[0];
      i += nm.length;
      if(s[i] === '('){
        i++;
        const args = [];
        if(s[i] !== ')'){
          args.push(parseExpr());
          while(s[i] === ','){ i++; args.push(parseExpr()); }
        }
        if(s[i] !== ')') throw new Error('括号没配对');
        i++;
        if(!FORMULA_FUNCS[nm]) throw new Error('没有这个函数：' + nm);
        return ['call', nm, args];
      }
      if(nm !== 't' && !(nm in FORMULA_CONSTS)) throw new Error('不认识：' + nm);
      return ['var', nm];
    }
    throw new Error('这里有写错：' + (s.slice(i, i + 6) || '空'));
  }
  const ast = parseExpr();
  if(i < s.length) throw new Error('后面多出来了：' + s.slice(i, i + 6));
  return ast;
}

function runFormula(ast, vars){
  if(!ast) return null;
  switch(ast[0]){
    case 'num': return ast[1];
    case 'var': {
      const nm = ast[1];
      if(Object.prototype.hasOwnProperty.call(vars, nm)) return vars[nm];
      if(nm in FORMULA_CONSTS) return FORMULA_CONSTS[nm];
      throw new Error('不认识：' + nm);
    }
    case 'neg': return -runFormula(ast[1], vars);
    case 'op': {
      const a = runFormula(ast[2], vars);
      const b = runFormula(ast[3], vars);
      if(ast[1] === '+') return a + b;
      if(ast[1] === '-') return a - b;
      if(ast[1] === '*') return a * b;
      if(ast[1] === '/') return a / b;
      if(ast[1] === '%') return a % b;
      return Math.pow(a, b);
    }
    case 'call': {
      const f = FORMULA_FUNCS[ast[1]];
      if(!f) throw new Error('没有这个函数：' + ast[1]);
      const args = ast[2].map(a => runFormula(a, vars));
      return f.apply(null, args);
    }
  }
  throw new Error('算不出来');
}

const FORMULA_FIELDS = [
  { key:'rotX',  label:'旋转 X（度）',        ph:'0' },
  { key:'rotY',  label:'旋转 Y（度）',        ph:'t*60' },
  { key:'rotZ',  label:'旋转 Z（度）',        ph:'0' },
  { key:'scale', label:'缩放（倍）',          ph:'1 + 0.2*sin(t*2.2)' },
  { key:'posX',  label:'左右（-1.5 ~ 1.5）',  ph:'sin(t)*0.9' },
  { key:'posY',  label:'上下（-1.5 ~ 1.5）',  ph:'sin(t)*0.5' },
  { key:'posZ',  label:'前后（-1.5 ~ 1.5）',  ph:'0' }
];

let formulaAsts = null;
let formulaTime = 0;
let formulaSpeed = 1;
let formulaOn = true;
let _lastFrameMs = 0;
let _lastFmlUi = 0;

function buildFormulaUI(){
  const wrap = document.getElementById('mFormulaList');
  if(!wrap) return;
  wrap.innerHTML = '';
  FORMULA_FIELDS.forEach(f => {
    const row = document.createElement('div');
    row.className = 'slider';
    const head = document.createElement('div');
    head.className = 'slider-head';
    const sp = document.createElement('span');
    sp.textContent = f.label;
    const val = document.createElement('b');
    val.textContent = '—';
    head.appendChild(sp);
    head.appendChild(val);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'fml';
    input.placeholder = f.ph || '0';
    input.addEventListener('input', () => compileFormulas());
    row.appendChild(head);
    row.appendChild(input);
    wrap.appendChild(row);
    f.input = input;
    f.valEl = val;
  });
}

function compileFormulas(){
  formulaAsts = {};
  let firstErr = '';
  FORMULA_FIELDS.forEach(f => {
    const src = f.input ? f.input.value.trim() : '';
    if(f.valEl) f.valEl.textContent = '—';
    if(!src){
      if(f.input) f.input.classList.remove('bad');
      return;
    }
    try {
      formulaAsts[f.key] = parseFormula(src);
      if(f.input) f.input.classList.remove('bad');
    } catch (err) {
      if(f.input) f.input.classList.add('bad');
      if(f.valEl) f.valEl.textContent = '写错了';
      if(!firstErr) firstErr = f.label + ' ' + err.message;
    }
  });
  if(firstErr) flash3d('公式写错了：' + firstErr);
}

function formulaValues(){
  if(!formulaAsts) return null;
  const vars = { t: formulaTime };
  let any = false;
  const out = {};
  for(let k = 0; k < FORMULA_FIELDS.length; k++){
    const f = FORMULA_FIELDS[k];
    const ast = formulaAsts[f.key];
    if(!ast){ out[f.key] = null; continue; }
    any = true;
    let v = 0;
    try { v = runFormula(ast, vars); } catch (err) { v = NaN; }
    if(typeof v !== 'number' || !isFinite(v)) v = 0;
    out[f.key] = v;
  }
  return any ? out : null;
}

(function(){
  buildFormulaUI();
  const runBtn = document.getElementById('mFormulaRun');
  if(runBtn) runBtn.onclick = () => {
    formulaOn = !formulaOn;
    runBtn.textContent = '运行：' + (formulaOn ? '开' : '关');
    runBtn.classList.toggle('on', formulaOn);
    flash3d(formulaOn ? '公式跑起来了' : '公式暂停了');
  };
  const clrBtn = document.getElementById('mFormulaClear');
  if(clrBtn) clrBtn.onclick = () => {
    FORMULA_FIELDS.forEach(f => { if(f.input) f.input.value = ''; });
    compileFormulas();
    flash3d('公式清空了');
  };
  const sp = document.getElementById('mFormulaSpeed');
  if(sp){
    formulaSpeed = Number(sp.value) / 10;
    sp.addEventListener('input', () => {
      formulaSpeed = Number(sp.value) / 10;
      const lab = document.getElementById('vFormulaSpeed');
      if(lab) lab.textContent = formulaSpeed.toFixed(1) + '×';
    });
  }
  const demos = {
    spin: { rotY: 't*60' },
    float: { posY: 'sin(t)*0.5' },
    breathe: { scale: '1 + 0.15*sin(t*2.2)' },
    wave: { posX: 'sin(t*1.5)*0.9' }
  };
  document.querySelectorAll('#mFormulaDemo .chip').forEach(b => {
    b.onclick = () => {
      const d = demos[b.dataset.demo];
      if(!d) return;
      FORMULA_FIELDS.forEach(f => { if(f.input) f.input.value = d[f.key] || ''; });
      compileFormulas();
      flash3d('已填入「' + b.textContent + '」');
    };
  });
  compileFormulas();
})();

/* ---------------- 对外接口 ---------------- */
window.init3d = init;
window.resize3d = resize;
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));

syncEditUI();
if(pane.classList.contains('on')) init();

