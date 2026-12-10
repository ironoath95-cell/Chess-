import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Board, Move } from '../chess/engine';
import { pieceColor } from '../chess/engine';

export type CameraPreset = 'seated' | 'overhead';

export interface SceneRenderState {
  board: Board;
  selectedSquare: number | null;
  legalTargets: number[];
  lastMove: Move | null;
  losses: number;
}

interface SlideAnim {
  pieceGroup: THREE.Group;
  hand: THREE.Group | null;
  rest: THREE.Vector3;
  pts: Array<[number, number]>;
  segments: number;
  x0: number;
  z0: number;
  xEnd: number;
  zEnd: number;
  approachMs: number;
  stepMs: number;
  startTime: number;
  topY: number;
  isAi: boolean;
}

interface WobbleAnim {
  group: THREE.Group;
  startSec: number;
}

const PROFILES: Record<string, Array<[number, number]>> = {
  p: [
    [0.34, 0],
    [0.34, 0.1],
    [0.22, 0.16],
    [0.13, 0.5],
    [0.22, 0.55],
    [0.13, 0.6],
    [0.2, 0.68],
    [0.22, 0.78],
    [0.16, 0.9],
    [0, 0.94],
  ],
  r: [
    [0.38, 0],
    [0.38, 0.12],
    [0.26, 0.2],
    [0.22, 0.75],
    [0.3, 0.8],
    [0.3, 1.0],
    [0.22, 1.0],
    [0.22, 0.92],
    [0, 0.92],
  ],
  b: [
    [0.36, 0],
    [0.36, 0.1],
    [0.22, 0.18],
    [0.13, 0.75],
    [0.24, 0.8],
    [0.13, 0.85],
    [0.2, 1.0],
    [0.16, 1.15],
    [0.06, 1.22],
    [0.08, 1.26],
    [0, 1.3],
  ],
  q: [
    [0.4, 0],
    [0.4, 0.12],
    [0.26, 0.2],
    [0.15, 0.95],
    [0.28, 1.0],
    [0.16, 1.05],
    [0.28, 1.3],
    [0.2, 1.36],
    [0.08, 1.4],
    [0, 1.46],
  ],
  k: [
    [0.4, 0],
    [0.4, 0.12],
    [0.26, 0.2],
    [0.16, 1.0],
    [0.28, 1.05],
    [0.16, 1.1],
    [0.25, 1.35],
    [0, 1.38],
  ],
  n: [
    [0.38, 0],
    [0.38, 0.12],
    [0.25, 0.2],
    [0.22, 0.4],
    [0, 0.4],
  ],
};

const PIECE_TOP_OFFSET: Record<string, number> = {
  p: 0.94,
  r: 1.0,
  b: 1.3,
  q: 1.46,
  k: 1.67,
  n: 1.05,
};

// Pre-allocated scratch math helpers (zero GC inside animation loop)
const _up = new THREE.Vector3(0, 1, 0);
const _wristPos = new THREE.Vector3();
const _shoulderLocal = new THREE.Vector3(1.25, 1.45, 0);
const _shoulderPos = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _perp = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _wristClamped = new THREE.Vector3();
const _segMid = new THREE.Vector3();
const _segDir = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _camPosTarget = new THREE.Vector3();
const _camLookTarget = new THREE.Vector3();
const _camLookCurrent = new THREE.Vector3(0, 1.6, -2.2);
const _rayOrigin = new THREE.Vector2();
const _planeHit = new THREE.Vector3();
const _boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function buildMovePath(from: number, to: number): Array<[number, number]> {
  const df = (to & 7) - (from & 7);
  const dr = (to >> 3) - (from >> 3);
  const sf = Math.sign(df);
  const sr = Math.sign(dr);
  const ad = Math.abs(df);
  const ar = Math.abs(dr);
  const pts: Array<[number, number]> = [[0, 0]];

  if (ad && ar && ad !== ar) {
    if (ar === 2) {
      pts.push([0, sr], [0, 2 * sr], [df, dr]);
    } else {
      pts.push([sf, 0], [2 * sf, 0], [df, dr]);
    }
  } else {
    const steps = Math.max(ad, ar);
    for (let k = 1; k <= steps; k++) {
      pts.push([k * sf, k * sr]);
    }
  }
  return pts;
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(u: number): number {
  return u * u * (3 - 2 * u);
}

export class GrudgeChessScene {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private isSoftwareGl: boolean;
  private pmremEnv: THREE.WebGLRenderTarget;

  private boardCanvas: HTMLCanvasElement;
  private boardTex: THREE.CanvasTexture;
  private grainCanvas: HTMLCanvasElement;

  private pieces: Array<THREE.Group | null> = new Array(64).fill(null);
  private pieceGeos: Record<string, THREE.BufferGeometry> = {};
  private sharedGeos: THREE.BufferGeometry[] = [];
  private sharedMats: THREE.Material[] = [];
  private matWhite: THREE.MeshPhysicalMaterial;
  private matBlack: THREE.MeshPhysicalMaterial;
  private matCollar: THREE.MeshStandardMaterial;

  private opponentGroup: THREE.Group;
  private opponentHead: THREE.Group;
  private leftBrow: THREE.Mesh;
  private rightBrow: THREE.Mesh;
  private armMeshes: THREE.Mesh[] = [];
  private hands: { w: THREE.Group; b: THREE.Group };
  private handRest: { w: THREE.Vector3; b: THREE.Vector3 };
  private handFingers: { w: THREE.Mesh[]; b: THREE.Mesh[] };

  private lookPoint = new THREE.Vector3(0, 0, 0);
  private leanTarget = 0;
  private leanCurrent = 0;
  private opponentTilt = 0;
  private lossesCount = 0;

  private activeSlides: SlideAnim[] = [];
  private activeWobble: WobbleAnim | null = null;
  private cameraPreset: CameraPreset = 'seated';

  private raycaster = new THREE.Raycaster();
  private resizeObserver: ResizeObserver | null = null;
  private frameId = 0;
  private disposed = false;
  private lastTickTime = performance.now();
  private reducedMotion = false;

  private onSquareTap: (squareIndex: number) => void;
  private onContextLost?: () => void;
  private onContextRestored?: () => void;

  private lastState: SceneRenderState | null = null;

  constructor(
    container: HTMLElement,
    options: {
      onSquareTap: (squareIndex: number) => void;
      onContextLost?: () => void;
      onContextRestored?: () => void;
    },
  ) {
    this.container = container;
    this.onSquareTap = options.onSquareTap;
    this.onContextLost = options.onContextLost;
    this.onContextRestored = options.onContextRestored;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.isSoftwareGl = detectSoftwareWebGL();
    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 360);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.outline = 'none';
    canvas.style.touchAction = 'manipulation';
    container.appendChild(canvas);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1b120b);
    this.scene.fog = new THREE.Fog(0x1b120b, 20, 44);

    // Studio environment reflection via RoomEnvironment
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmremEnv = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.pmremEnv.texture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 100);
    this.camera.position.set(0, 7.8, 12.4);
    _camLookCurrent.set(0, 1.6, -2.2);
    this.camera.lookAt(_camLookCurrent);

    // 3-point balanced studio lighting
    const hemi = new THREE.HemisphereLight(0xfff4e0, 0x2c1e14, 0.72);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff5e4, 0.92);
    keyLight.position.set(-4.5, 11, 4.5);
    keyLight.castShadow = !this.isSoftwareGl;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.left = -12;
    keyLight.shadow.camera.right = 12;
    keyLight.shadow.camera.top = 12;
    keyLight.shadow.camera.bottom = -12;
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 35;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    this.scene.add(keyLight);

    const rimLight = new THREE.PointLight(0xffc98a, 0.42, 35, 1.4);
    rimLight.position.set(5.5, 4.8, 6.2);
    this.scene.add(rimLight);

    // Procedural wood grain overlay canvas
    this.grainCanvas = this.createWoodGrainCanvas();

    // Procedural chessboard texture
    this.boardCanvas = document.createElement('canvas');
    this.boardCanvas.width = 1024;
    this.boardCanvas.height = 1024;
    this.boardTex = new THREE.CanvasTexture(this.boardCanvas);
    this.boardTex.colorSpace = THREE.SRGBColorSpace;
    this.boardTex.anisotropy = Math.min(
      8,
      this.renderer.capabilities.getMaxAnisotropy(),
    );

    // Materials
    this.matWhite = new THREE.MeshPhysicalMaterial({
      color: 0xf2e6cf,
      roughness: 0.28,
      metalness: 0.03,
      clearcoat: 0.35,
      clearcoatRoughness: 0.25,
    });
    this.matBlack = new THREE.MeshPhysicalMaterial({
      color: 0x1c1917,
      roughness: 0.22,
      metalness: 0.05,
      clearcoat: 0.45,
      clearcoatRoughness: 0.2,
    });
    this.matCollar = new THREE.MeshStandardMaterial({
      color: 0xb88b3a,
      roughness: 0.32,
      metalness: 0.78,
    });
    this.sharedMats.push(this.matWhite, this.matBlack, this.matCollar);

    // Build table + chessboard
    this.buildBoardAndTable();

    // Build opponent character + IK arm + hands
    const opResult = this.buildOpponent();
    this.opponentGroup = opResult.group;
    this.opponentHead = opResult.head;
    this.leftBrow = opResult.leftBrow;
    this.rightBrow = opResult.rightBrow;
    this.armMeshes = this.buildOpponentArm();

    const wHand = this.buildHand(0x6b2a2a, 0);
    const bHand = this.buildHand(0, Math.PI);
    this.hands = { w: wHand.group, b: bHand.group };
    this.handFingers = { w: wHand.fingers, b: bHand.fingers };
    this.handRest = {
      w: new THREE.Vector3(4, 2, 13),
      b: new THREE.Vector3(2.6, 0.6, -5.1),
    };
    this.hands.w.scale.setScalar(2.5);
    this.hands.w.position.copy(this.handRest.w);
    this.hands.b.scale.setScalar(2.5);
    this.hands.b.position.copy(this.handRest.b);
    this.scene.add(this.hands.w, this.hands.b);

    // Pre-warm shaders on GPU devices
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Input & Resize
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    window.addEventListener('resize', this.handleResize);

    this.scheduleNextFrame();
  }

  private createWoodGrainCanvas(): HTMLCanvasElement {
    const gc = document.createElement('canvas');
    gc.width = 1024;
    gc.height = 1024;
    const gx = gc.getContext('2d');
    if (!gx) return gc;
    for (let k = 0; k < 700; k++) {
      gx.strokeStyle = `rgba(${Math.random() < 0.5 ? '60,30,10' : '255,240,220'},${Math.random() * 0.075})`;
      gx.lineWidth = 1 + Math.random() * 2;
      gx.beginPath();
      const y = Math.random() * 1024;
      gx.moveTo(0, y);
      for (let u = 0; u <= 1024; u += 64) {
        gx.lineTo(u, y + Math.sin(u / 90 + k) * 4);
      }
      gx.stroke();
    }
    return gc;
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.sharedGeos.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.sharedMats.push(m);
    return m;
  }

  private buildBoardAndTable(): void {
    const woodSideMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x523118, roughness: 0.58 }),
    );
    const boardTopMat = this.trackMat(
      new THREE.MeshStandardMaterial({ map: this.boardTex, roughness: 0.45 }),
    );
    const boardGeo = this.trackGeo(new THREE.BoxGeometry(8.8, 0.4, 8.8));
    const boardMesh = new THREE.Mesh(boardGeo, [
      woodSideMat,
      woodSideMat,
      boardTopMat,
      woodSideMat,
      woodSideMat,
      woodSideMat,
    ]);
    boardMesh.position.y = -0.2;
    boardMesh.receiveShadow = true;
    boardMesh.castShadow = true;
    this.scene.add(boardMesh);

    // Brass corner trims on board frame
    const cornerGeo = this.trackGeo(new THREE.BoxGeometry(0.32, 0.42, 0.32));
    for (const sx of [-4.26, 4.26]) {
      for (const sz of [-4.26, 4.26]) {
        const corner = new THREE.Mesh(cornerGeo, this.matCollar);
        corner.position.set(sx, -0.2, sz);
        corner.receiveShadow = true;
        this.scene.add(corner);
      }
    }

    // Table surface
    const tableGeo = this.trackGeo(new THREE.PlaneGeometry(46, 46));
    const tableMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x352012, roughness: 0.74 }),
    );
    const tableMesh = new THREE.Mesh(tableGeo, tableMat);
    tableMesh.rotation.x = -Math.PI / 2;
    tableMesh.position.y = -0.4;
    tableMesh.receiveShadow = true;
    this.scene.add(tableMesh);

    // Subtle contact grounding shadow around the board
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = 256;
    shadowCanvas.height = 256;
    const sctx = shadowCanvas.getContext('2d');
    if (sctx) {
      const grad = sctx.createRadialGradient(128, 128, 45, 128, 128, 125);
      grad.addColorStop(0, 'rgba(0,0,0,0.65)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, 256, 256);
    }
    const contactTex = new THREE.CanvasTexture(shadowCanvas);
    const contactMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: contactTex,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    );
    const contactPlane = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(11.6, 11.6)),
      contactMat,
    );
    contactPlane.rotation.x = -Math.PI / 2;
    contactPlane.position.y = -0.38;
    this.scene.add(contactPlane);
  }

  private buildOpponent(): {
    group: THREE.Group;
    head: THREE.Group;
    leftBrow: THREE.Mesh;
    rightBrow: THREE.Mesh;
  } {
    const op = new THREE.Group();
    const sweater = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x2a4261, roughness: 0.92 }),
    );
    const skin = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xc98f6a, roughness: 0.55 }),
    );
    const hair = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x1e130c, roughness: 0.82 }),
    );
    const eyeMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.18 }),
    );
    const mouthMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x844435, roughness: 0.6 }),
    );

    const addPart = (
      parent: THREE.Object3D,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      scale?: [number, number, number],
      rx?: number,
    ): THREE.Mesh => {
      const m = new THREE.Mesh(this.trackGeo(geo), mat);
      m.position.set(x, y, z);
      if (scale) m.scale.set(scale[0], scale[1], scale[2]);
      if (rx) m.rotation.x = rx;
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    const addLimb = (
      a: [number, number, number],
      b: [number, number, number],
      r: number,
      mat: THREE.Material,
    ) => {
      const va = new THREE.Vector3(...a);
      const vb = new THREE.Vector3(...b);
      const dist = va.distanceTo(vb);
      const mesh = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(r, r * 1.1, dist, 16)),
        mat,
      );
      mesh.position.copy(va).add(vb).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(_up, vb.clone().sub(va).normalize());
      mesh.castShadow = true;
      op.add(mesh);
    };

    // Torso & neck
    addPart(
      op,
      new THREE.LatheGeometry(
        [
          [0, -1],
          [1.05, -1],
          [1.1, 0],
          [1, 0.9],
          [1.15, 1.45],
          [0.9, 1.85],
          [0.35, 2.05],
          [0, 2.08],
        ].map((p) => new THREE.Vector2(p[0], p[1])),
        32,
      ),
      sweater,
      0,
      0,
      0,
      [1.15, 1, 0.7],
    );
    addPart(op, new THREE.CylinderGeometry(0.2, 0.24, 0.4, 16), skin, 0, 2.2, 0);

    // Head
    const head = new THREE.Group();
    head.position.set(0, 2.75, 0);
    op.add(head);

    addPart(
      head,
      new THREE.SphereGeometry(0.5, 32, 24),
      skin,
      0,
      0,
      0,
      [0.9, 1.15, 1],
    );
    addPart(
      head,
      new THREE.SphereGeometry(0.53, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.4),
      hair,
      0,
      0.08,
      -0.04,
      [0.92, 1.1, 1.02],
    );

    const leftEye = addPart(
      head,
      new THREE.SphereGeometry(0.055, 12, 8),
      eyeMat,
      -0.17,
      0.08,
      0.43,
    );
    const rightEye = addPart(
      head,
      new THREE.SphereGeometry(0.055, 12, 8),
      eyeMat,
      0.17,
      0.08,
      0.43,
    );
    void leftEye;
    void rightEye;

    const leftBrow = addPart(
      head,
      new THREE.BoxGeometry(0.16, 0.032, 0.04),
      hair,
      -0.17,
      0.2,
      0.42,
    );
    const rightBrow = addPart(
      head,
      new THREE.BoxGeometry(0.16, 0.032, 0.04),
      hair,
      0.17,
      0.2,
      0.42,
    );

    for (const sx of [-1, 1]) {
      addPart(
        head,
        new THREE.SphereGeometry(0.1, 12, 8),
        skin,
        sx * 0.46,
        0,
        0,
        [0.5, 1, 0.8],
      );
    }

    addPart(
      head,
      new THREE.ConeGeometry(0.07, 0.2, 12),
      skin,
      0,
      -0.02,
      0.52,
      undefined,
      Math.PI / 2,
    );
    addPart(
      head,
      new THREE.BoxGeometry(0.18, 0.025, 0.03),
      mouthMat,
      0,
      -0.22,
      0.44,
    );

    // Resting left arm & hand
    addLimb([-1.25, 1.45, 0], [-1.7, 0.2, 0.3], 0.24, sweater);
    addLimb([-1.7, 0.2, 0.3], [-1.3, -0.05, 1.2], 0.21, sweater);
    addPart(op, new THREE.SphereGeometry(0.24, 16, 12), sweater, -1.7, 0.2, 0.3);
    addPart(
      op,
      new THREE.SphereGeometry(0.2, 16, 12),
      skin,
      -1.2,
      -0.1,
      1.35,
      [1, 0.6, 1.3],
    );

    op.position.set(0, 0, -8.2);
    op.scale.setScalar(2.5);
    this.scene.add(op);

    return { group: op, head, leftBrow, rightBrow };
  }

  private buildOpponentArm(): THREE.Mesh[] {
    const armMat = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0x2a4261, roughness: 0.92 }),
    );
    const geos = [
      new THREE.CylinderGeometry(0.55, 0.6, 1, 16),
      new THREE.CylinderGeometry(0.4, 0.52, 1, 16),
      new THREE.SphereGeometry(0.55, 16, 12),
      new THREE.SphereGeometry(0.62, 16, 12),
    ];
    return geos.map((g) => {
      const m = new THREE.Mesh(this.trackGeo(g), armMat);
      m.castShadow = true;
      this.scene.add(m);
      return m;
    });
  }

  private buildHand(
    sleeveColor: number,
    dirY: number,
  ): { group: THREE.Group; fingers: THREE.Mesh[] } {
    const hand = new THREE.Group();
    const skin = this.trackMat(
      new THREE.MeshStandardMaterial({ color: 0xc98f6a, roughness: 0.55 }),
    );
    const sleeve = this.trackMat(
      new THREE.MeshStandardMaterial({ color: sleeveColor, roughness: 0.85 }),
    );
    const fingers: THREE.Mesh[] = [];

    const add = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      rx = 0,
    ): THREE.Mesh => {
      const m = new THREE.Mesh(this.trackGeo(geo), mat);
      m.position.set(x, y, z);
      m.rotation.x = rx;
      m.castShadow = true;
      hand.add(m);
      return m;
    };

    add(new THREE.BoxGeometry(0.5, 0.16, 0.55), skin, 0, 0.15, 0.35);
    for (let k = 0; k < 4; k++) {
      fingers.push(
        add(
          new THREE.CylinderGeometry(0.055, 0.05, 0.42, 8),
          skin,
          -0.18 + k * 0.12,
          -0.05,
          -0.02,
          0.5,
        ),
      );
    }
    add(new THREE.CylinderGeometry(0.06, 0.055, 0.35, 8), skin, 0.3, 0, 0.25, 0.3);
    if (sleeveColor) {
      add(
        new THREE.CylinderGeometry(0.17, 0.2, 3, 12),
        sleeve,
        0,
        0.4,
        2.1,
        Math.PI / 2 - 0.25,
      );
    }
    hand.rotation.y = dirY;
    return { group: hand, fingers };
  }

  private createPieceMesh(type: string, isWhite: boolean): THREE.Group {
    const group = new THREE.Group();
    const mat = isWhite ? this.matWhite : this.matBlack;

    if (!this.pieceGeos[type]) {
      const lathe = new THREE.LatheGeometry(
        PROFILES[type].map((p) => new THREE.Vector2(p[0], p[1])),
        24,
      );
      this.pieceGeos[type] = this.trackGeo(lathe);
    }

    const add = (
      geo: THREE.BufferGeometry,
      material: THREE.Material,
      x: number,
      y: number,
      z: number,
      rx = 0,
    ) => {
      const m = new THREE.Mesh(geo, material);
      m.position.set(x, y, z);
      m.rotation.x = rx;
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    };

    add(this.pieceGeos[type], mat, 0, 0, 0);

    // Subtle brass base ring accent on every piece for material richness
    if (!this.pieceGeos.collar) {
      this.pieceGeos.collar = this.trackGeo(
        new THREE.CylinderGeometry(0.35, 0.36, 0.028, 24),
      );
    }
    add(this.pieceGeos.collar, this.matCollar, 0, 0.015, 0);

    if (type === 'n') {
      if (!this.pieceGeos.nk) {
        this.pieceGeos.nk = this.trackGeo(new THREE.BoxGeometry(0.32, 0.62, 0.42));
      }
      if (!this.pieceGeos.ns) {
        this.pieceGeos.ns = this.trackGeo(new THREE.BoxGeometry(0.28, 0.24, 0.5));
      }
      if (!this.pieceGeos.ne) {
        this.pieceGeos.ne = this.trackGeo(new THREE.ConeGeometry(0.065, 0.16, 8));
      }
      add(this.pieceGeos.nk, mat, 0, 0.68, 0.04, -0.3);
      add(this.pieceGeos.ns, mat, 0, 0.86, -0.2, 0.25);
      add(this.pieceGeos.ne, mat, -0.08, 1.05, -0.02, -0.15);
      add(this.pieceGeos.ne, mat, 0.08, 1.05, -0.02, -0.15);
    }

    if (type === 'k') {
      if (!this.pieceGeos.kv) {
        this.pieceGeos.kv = this.trackGeo(new THREE.BoxGeometry(0.09, 0.34, 0.09));
      }
      if (!this.pieceGeos.kh) {
        this.pieceGeos.kh = this.trackGeo(new THREE.BoxGeometry(0.26, 0.09, 0.09));
      }
      add(this.pieceGeos.kv, mat, 0, 1.5, 0);
      add(this.pieceGeos.kh, mat, 0, 1.52, 0);
    }

    if (type === 'q') {
      if (!this.pieceGeos.qb) {
        this.pieceGeos.qb = this.trackGeo(new THREE.SphereGeometry(0.075, 12, 8));
      }
      add(this.pieceGeos.qb, this.matCollar, 0, 1.5, 0);
    }

    group.rotation.y = isWhite ? 0 : Math.PI;
    return group;
  }

  private drawBoardTexture(state: SceneRenderState): void {
    const ctx = this.boardCanvas.getContext('2d');
    if (!ctx) return;
    const sqSize = 1024 / 8.8;
    const margin = 0.4 * sqSize;

    ctx.fillStyle = '#523118';
    ctx.fillRect(0, 0, 1024, 1024);

    for (let i = 0; i < 64; i++) {
      const x = margin + (i & 7) * sqSize;
      const y = margin + (i >> 3) * sqSize;
      const dark = ((i >> 3) + (i & 7)) % 2 === 1;
      const isHighlighted =
        i === state.selectedSquare ||
        (state.lastMove !== null &&
          (state.lastMove[0] === i || state.lastMove[1] === i));

      ctx.fillStyle = isHighlighted
        ? dark
          ? '#baca2b'
          : '#f6f669'
        : dark
          ? '#b58863'
          : '#f0d9b5';
      ctx.fillRect(x, y, sqSize, sqSize);

      if (state.legalTargets.includes(i)) {
        ctx.fillStyle = 'rgba(20, 16, 12, 0.28)';
        ctx.strokeStyle = 'rgba(20, 16, 12, 0.34)';
        ctx.beginPath();
        if (state.board[i] !== '.') {
          ctx.lineWidth = sqSize * 0.085;
          ctx.arc(x + sqSize / 2, y + sqSize / 2, sqSize * 0.41, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.arc(x + sqSize / 2, y + sqSize / 2, sqSize * 0.16, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.drawImage(this.grainCanvas, 0, 0);

    // Subtle inlaid inner border
    ctx.strokeStyle = 'rgba(224, 165, 38, 0.45)';
    ctx.lineWidth = 3;
    ctx.strokeRect(margin - 2, margin - 2, sqSize * 8 + 4, sqSize * 8 + 4);

    ctx.fillStyle = '#e8d7bc';
    ctx.font = `700 ${Math.round(sqSize * 0.28)}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let k = 0; k < 8; k++) {
      ctx.fillText('abcdefgh'[k], margin + k * sqSize + sqSize / 2, 1024 - margin / 2);
      ctx.fillText(String(8 - k), margin / 2, margin + k * sqSize + sqSize / 2);
    }

    this.boardTex.needsUpdate = true;
  }

  public setCameraPreset(preset: CameraPreset): void {
    this.cameraPreset = preset;
  }

  public renderState(state: SceneRenderState): void {
    this.lastState = state;
    this.lossesCount = state.losses;

    // Furrow opponent's brows more with every grudge loss!
    const anger = Math.min(state.losses, 5) * 0.07;
    this.leftBrow.rotation.z = -anger;
    this.rightBrow.rotation.z = anger;

    this.drawBoardTexture(state);

    // Clear active piece meshes & rebuild cleanly
    for (let i = 0; i < 64; i++) {
      const existing = this.pieces[i];
      if (existing) {
        this.scene.remove(existing);
        this.pieces[i] = null;
      }
    }
    this.activeSlides = [];
    this.activeWobble = null;

    for (let i = 0; i < 64; i++) {
      const c = state.board[i];
      if (c === '.') continue;
      const mesh = this.createPieceMesh(c.toLowerCase(), pieceColor(c) === 'w');
      mesh.position.set((i & 7) - 3.5, 0, (i >> 3) - 3.5);
      mesh.userData.squareIndex = i;
      this.scene.add(mesh);
      this.pieces[i] = mesh;
    }
  }

  public animateMove(
    from: number,
    to: number,
    movedPieceChar: string,
    useHand = true,
  ): void {
    const pieceGroup = this.pieces[to];
    if (!pieceGroup || this.reducedMotion) return;

    const pColor = pieceColor(movedPieceChar);
    const hand = useHand && pColor ? this.hands[pColor] : null;
    const rest = hand && pColor ? this.handRest[pColor] : new THREE.Vector3();
    const pts = buildMovePath(from, to);
    const segments = Math.max(1, pts.length - 1);
    const x0 = (from & 7) - 3.5;
    const z0 = (from >> 3) - 3.5;
    const xEnd = (to & 7) - 3.5;
    const zEnd = (to >> 3) - 3.5;
    const topY = (PIECE_TOP_OFFSET[movedPieceChar.toLowerCase()] ?? 1.0) + 0.55;

    pieceGroup.position.set(x0, 0, z0);

    this.activeSlides.push({
      pieceGroup,
      hand,
      rest,
      pts,
      segments,
      x0,
      z0,
      xEnd,
      zEnd,
      approachMs: hand ? 360 : 0,
      stepMs: 185,
      startTime: performance.now(),
      topY,
      isAi: hand === this.hands.b,
    });
  }

  private handlePointerDown = (e: PointerEvent): void => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    _rayOrigin.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(_rayOrigin, this.camera);

    let boardSq: number | null = null;
    if (this.raycaster.ray.intersectPlane(_boardPlane, _planeHit)) {
      const f = Math.floor(_planeHit.x + 4);
      const r = Math.floor(_planeHit.z + 4);
      if (f >= 0 && f < 8 && r >= 0 && r < 8) {
        boardSq = r * 8 + f;
      }
    }

    const activeMeshes = this.pieces.filter((p): p is THREE.Group => p !== null);
    const hits = this.raycaster.intersectObjects(activeMeshes, true);
    let pieceSq: number | null = null;
    if (hits.length > 0) {
      let obj: THREE.Object3D | null = hits[0].object;
      while (obj && obj.userData.squareIndex === undefined) {
        obj = obj.parent;
      }
      if (obj && typeof obj.userData.squareIndex === 'number') {
        pieceSq = obj.userData.squareIndex;
      }
    }

    const legal = this.lastState?.legalTargets || [];
    const chosen =
      boardSq !== null && legal.includes(boardSq)
        ? boardSq
        : pieceSq !== null
          ? pieceSq
          : boardSq;

    if (chosen !== null) {
      this.onSquareTap(chosen);
    }
  };

  private handleResize = (): void => {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 240);
    const height = Math.max(this.container.clientHeight, 260);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  };

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.onContextLost?.();
  };

  private handleContextRestored = (): void => {
    this.onContextRestored?.();
  };

  private scheduleNextFrame(): void {
    if (this.disposed) return;
    if (this.isSoftwareGl) {
      this.afterDraw(() => {
        if (!this.disposed) this.tick();
      });
    } else {
      this.frameId = requestAnimationFrame(() => this.tick());
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (status === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick(): void {
    if (this.disposed) return;
    const now = performance.now();
    const dt = Math.min((now - this.lastTickTime) / 1000, 0.1);
    this.lastTickTime = now;
    const t = now / 1000;

    // Update active piece/hand slide animations
    this.leanTarget = 0;
    for (let idx = this.activeSlides.length - 1; idx >= 0; idx--) {
      const anim = this.activeSlides[idx];
      const elapsed = now - anim.startTime;
      const totalMs = 2 * anim.approachMs + anim.segments * anim.stepMs;

      if (elapsed >= totalMs) {
        anim.pieceGroup.position.set(anim.xEnd, 0, anim.zEnd);
        this.activeWobble = { group: anim.pieceGroup, startSec: t };
        if (anim.hand) {
          anim.hand.position.copy(anim.rest);
          const fingers =
            anim.hand === this.hands.w ? this.handFingers.w : this.handFingers.b;
          for (const f of fingers) f.rotation.x = 0.5;
        }
        this.activeSlides.splice(idx, 1);
        continue;
      }

      let px = anim.x0;
      let py = 0;
      let pz = anim.z0;
      let hx = anim.rest.x;
      let hy = anim.rest.y;
      let hz = anim.rest.z;
      let grip = 1;

      if (elapsed < anim.approachMs) {
        const e = smoothstep(elapsed / anim.approachMs);
        grip = e;
        hx = lerpNum(anim.rest.x, anim.x0, e);
        hy = lerpNum(anim.rest.y, anim.topY, e) + Math.sin(e * Math.PI) * 0.8;
        hz = lerpNum(anim.rest.z, anim.z0, e);
      } else {
        const moveElapsed = elapsed - anim.approachMs;
        const stepPos = Math.min(moveElapsed / anim.stepMs, anim.segments);
        const k = Math.min(Math.floor(stepPos), anim.segments - 1);
        const u = stepPos - k;
        const a = anim.pts[k];
        const b = anim.pts[k + 1];
        const e = smoothstep(u);

        px = anim.x0 + a[0] + (b[0] - a[0]) * e;
        py = Math.sin(u * Math.PI) * 0.5;
        pz = anim.z0 + a[1] + (b[1] - a[1]) * e;

        if (anim.hand) {
          const releaseT = anim.approachMs
            ? Math.min(
                Math.max((elapsed - anim.approachMs - anim.segments * anim.stepMs) / anim.approachMs, 0),
                1,
              )
            : 1;
          const q = smoothstep(releaseT);
          grip = 1 - q;
          hx = lerpNum(px, anim.rest.x, q);
          hy = lerpNum(py + anim.topY, anim.rest.y, q) + Math.sin(q * Math.PI) * 0.8;
          hz = lerpNum(pz, anim.rest.z, q);
        }
      }

      anim.pieceGroup.position.set(px, py, pz);
      this.lookPoint.set(px, 0, pz);

      if (anim.hand) {
        anim.hand.position.set(hx, hy, hz);
        const fingers =
          anim.hand === this.hands.w ? this.handFingers.w : this.handFingers.b;
        for (const f of fingers) f.rotation.x = 0.5 + grip * 0.6;
        if (anim.isAi) this.leanTarget = grip;
      }
    }

    // Wobble landing piece
    if (this.activeWobble) {
      const d = t - this.activeWobble.startSec;
      if (d < 0.6) {
        this.activeWobble.group.rotation.z =
          Math.sin(d * 28) * 0.065 * Math.exp(-d * 7);
      } else {
        this.activeWobble.group.rotation.z = 0;
        this.activeWobble = null;
      }
    }

    // Smooth camera preset damping + subtle breathing sway
    const swayX = this.reducedMotion ? 0 : Math.sin(t * 0.25) * 0.22;
    if (this.cameraPreset === 'overhead') {
      _camPosTarget.set(swayX * 0.5, 13.4, 6.2);
      _camLookTarget.set(0, 0, -0.35);
    } else {
      _camPosTarget.set(swayX, 7.8, 12.4);
      _camLookTarget.set(0, 1.6, -2.2);
    }

    this.camera.position.x = THREE.MathUtils.damp(
      this.camera.position.x,
      _camPosTarget.x,
      5,
      dt,
    );
    this.camera.position.y = THREE.MathUtils.damp(
      this.camera.position.y,
      _camPosTarget.y,
      5,
      dt,
    );
    this.camera.position.z = THREE.MathUtils.damp(
      this.camera.position.z,
      _camPosTarget.z,
      5,
      dt,
    );
    _camLookCurrent.x = THREE.MathUtils.damp(
      _camLookCurrent.x,
      _camLookTarget.x,
      5,
      dt,
    );
    _camLookCurrent.y = THREE.MathUtils.damp(
      _camLookCurrent.y,
      _camLookTarget.y,
      5,
      dt,
    );
    _camLookCurrent.z = THREE.MathUtils.damp(
      _camLookCurrent.z,
      _camLookTarget.z,
      5,
      dt,
    );
    this.camera.lookAt(_camLookCurrent);

    // Opponent breathing & head tracking
    if (!this.reducedMotion) {
      this.opponentGroup.scale.y = 2.5 * (1 + Math.sin(t * 1.7) * 0.01);
    }
    this.leanCurrent = THREE.MathUtils.damp(this.leanCurrent, this.leanTarget, 8, dt);

    // Opponent arm inverse kinematics
    _wristPos.set(0, 0.375, -1.56).add(this.hands.b.position);
    _shoulderPos.copy(_shoulderLocal);
    this.opponentGroup.localToWorld(_shoulderPos);

    const armLen = 5.6;
    const rawDist = _shoulderPos.distanceTo(_wristPos);
    const grudgeLean = Math.min(this.lossesCount, 4) * 0.015;
    this.opponentTilt =
      Math.min(Math.max((rawDist - 9.6) / 5, 0), 0.35) +
      this.leanCurrent * 0.06 +
      grudgeLean;
    this.opponentGroup.rotation.x = THREE.MathUtils.damp(
      this.opponentGroup.rotation.x,
      this.opponentTilt,
      8,
      dt,
    );

    // Head tracking
    const headYaw = Math.atan2(this.lookPoint.x, this.lookPoint.z + 8.2) * 0.8 +
      (this.reducedMotion ? 0 : Math.sin(t * 0.4) * 0.06);
    const headPitch = 0.35 + (this.reducedMotion ? 0 : Math.sin(t * 0.9) * 0.02);
    this.opponentHead.rotation.y = THREE.MathUtils.damp(
      this.opponentHead.rotation.y,
      headYaw,
      5,
      dt,
    );
    this.opponentHead.rotation.x = THREE.MathUtils.damp(
      this.opponentHead.rotation.x,
      headPitch,
      5,
      dt,
    );

    const d = Math.min(rawDist, 2 * armLen - 0.01);
    _dir.copy(_wristPos).sub(_shoulderPos).normalize();
    _perp.set(1, -0.4, -0.5);
    _perp.sub(_lookTarget.copy(_dir).multiplyScalar(_perp.dot(_dir))).normalize();

    const elbowOffset = Math.sqrt(Math.max(0, armLen * armLen - (d * d) / 4));
    _elbow
      .copy(_shoulderPos)
      .addScaledVector(_dir, d / 2)
      .addScaledVector(_perp, elbowOffset);
    _wristClamped.copy(_shoulderPos).addScaledVector(_dir, d);

    const placeArmSeg = (
      mesh: THREE.Mesh,
      a: THREE.Vector3,
      b: THREE.Vector3,
    ) => {
      _segMid.copy(a).add(b).multiplyScalar(0.5);
      mesh.position.copy(_segMid);
      mesh.scale.set(1, a.distanceTo(b), 1);
      _segDir.copy(b).sub(a).normalize();
      mesh.quaternion.setFromUnitVectors(_up, _segDir);
    };

    placeArmSeg(this.armMeshes[0], _shoulderPos, _elbow);
    placeArmSeg(this.armMeshes[1], _elbow, _wristClamped);
    this.armMeshes[2].position.copy(_elbow);
    this.armMeshes[3].position.copy(_shoulderPos);

    this.renderer.render(this.scene, this.camera);
    this.scheduleNextFrame();
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);

    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.handleResize);

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.handlePointerDown);
    canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    for (const g of this.sharedGeos) g.dispose();
    for (const m of this.sharedMats) m.dispose();
    this.boardTex.dispose();
    this.pmremEnv.dispose();
    this.renderer.dispose();

    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
