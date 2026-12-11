import { useEffect, useRef } from 'react';
import {
  AnimationMixer,
  Box3,
  Clock,
  DirectionalLight,
  Group,
  HemisphereLight,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type AnimationAction,
  type AnimationClip,
  type Mesh,
  type Object3D,
  type Texture,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { Pose } from './sequence';

/**
 * The 3D companion: a rigged GLB/GLTF character, rendered with three.js onto a transparent canvas.
 *
 * This file is only ever reached through `React.lazy`, so three.js is a separate chunk that is
 * fetched the first time a reminder fires with a model configured — never on page load, and never
 * at all for someone who has the character turned off.
 *
 * ── What the model needs ──
 * One file with a skinned character and these animation clips. Names are matched loosely — case,
 * spaces, dashes and underscores are ignored, and a clip only has to contain one of the words:
 *   walking  → "Walk"
 *   waving   → "Wave"
 *   drinking → "Drink"
 *   cheering → "ThumbsUp" / "Cheer"
 *   (any missing one) → "Idle", else the first clip in the file
 * The model should face +Z (the glTF convention, towards the camera) with its feet at the origin;
 * size does not matter — the camera frames whatever it loads. Compress with gltfpack (meshopt),
 * which this loader decodes with no extra files; keep textures at 1024px or less.
 */
export type GlbCompanionProps = {
  src: string;
  pose: Pose;
  /** WebGL is unavailable, or the model failed to load: the caller falls back to the drawn walker. */
  onFail: () => void;
};

const CLIP_WORDS: Record<Pose, readonly string[]> = {
  walking: ['walk'],
  waving: ['wave', 'greet', 'hello'],
  drinking: ['drink', 'sip'],
  cheering: ['thumbsup', 'thumb', 'cheer', 'celebrate'],
};
const IDLE_WORDS = ['idle', 'stand', 'breath'];

/** Seconds a pose takes to blend into the next. */
const FADE_S = 0.35;
/** Turned to walk to the right; square to the camera for everything else. */
const FACE_WALKING = Math.PI / 2;
const FACE_VIEWER = 0;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function findClip(clips: AnimationClip[], words: readonly string[]): AnimationClip | undefined {
  return clips.find((c) => words.some((w) => norm(c.name).includes(w)));
}

function disposeTree(root: Object3D): void {
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (!m) continue;
      for (const v of Object.values(m)) if ((v as Texture | null)?.isTexture) (v as Texture).dispose();
      m.dispose();
    }
  });
}

export default function GlbCompanion({ src, pose, onFail }: GlbCompanionProps) {
  const host = useRef<HTMLDivElement>(null);
  const poseRef = useRef<Pose>(pose);
  const applyPose = useRef<(p: Pose) => void>(() => undefined);
  const failRef = useRef(onFail);
  failRef.current = onFail;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let alive = true;

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
    } catch {
      failRef.current();
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);

    const scene = new Scene();
    scene.add(new HemisphereLight(0xffffff, 0x8a94a6, 2.2));
    const key = new DirectionalLight(0xffffff, 2.4);
    key.position.set(2, 4, 3);
    scene.add(key);

    const camera = new PerspectiveCamera(28, 1, 0.01, 100);
    const size = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);

    /** Turns the character to face its direction of travel; the model itself sits inside. */
    let pivot: Group | null = null;
    let root: Object3D | null = null;
    let mixer: AnimationMixer | null = null;
    let current: AnimationAction | null = null;
    let faceTarget = FACE_WALKING;
    const clock = new Clock();

    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    loader.load(
      src,
      (gltf) => {
        if (!alive) {
          disposeTree(gltf.scene);
          return;
        }
        root = gltf.scene;
        // Feet on the ground at the origin, then frame the full height with a little headroom.
        const box = new Box3().setFromObject(root);
        const dims = box.getSize(new Vector3());
        const centre = box.getCenter(new Vector3());
        root.position.set(-centre.x, -box.min.y, -centre.z);
        pivot = new Group();
        pivot.add(root);
        scene.add(pivot);
        const half = (dims.y / 2) * 1.12;
        const dist = half / Math.tan((camera.fov * Math.PI) / 360);
        camera.position.set(0, dims.y / 2, dist);
        camera.lookAt(0, dims.y / 2, 0);

        mixer = new AnimationMixer(root);
        const clips = gltf.animations;
        const fallback = findClip(clips, IDLE_WORDS) ?? clips[0];
        const actions = new Map<Pose, AnimationAction>();
        if (fallback) {
          for (const p of Object.keys(CLIP_WORDS) as Pose[]) {
            actions.set(p, mixer.clipAction(findClip(clips, CLIP_WORDS[p]) ?? fallback));
          }
        }
        applyPose.current = (p: Pose) => {
          faceTarget = p === 'walking' ? FACE_WALKING : FACE_VIEWER;
          const next = actions.get(p);
          if (!next || next === current) return;
          next.reset().setEffectiveWeight(1).fadeIn(FADE_S).play();
          current?.fadeOut(FADE_S);
          current = next;
        };
        applyPose.current(poseRef.current);
        pivot.rotation.y = faceTarget;
      },
      undefined,
      () => {
        if (alive) failRef.current();
      },
    );

    // `setAnimationLoop` rides requestAnimationFrame, so it stops by itself in a hidden tab.
    renderer.setAnimationLoop(() => {
      const dt = Math.min(clock.getDelta(), 0.1);
      mixer?.update(dt);
      if (pivot) pivot.rotation.y += (faceTarget - pivot.rotation.y) * Math.min(1, dt * 7);
      renderer.render(scene, camera);
    });

    return () => {
      alive = false;
      renderer.setAnimationLoop(null);
      ro.disconnect();
      if (mixer) {
        mixer.stopAllAction();
        if (root) mixer.uncacheRoot(root);
      }
      disposeTree(scene);
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      applyPose.current = () => undefined;
    };
  }, [src]);

  useEffect(() => {
    poseRef.current = pose;
    applyPose.current(pose);
  }, [pose]);

  return <div ref={host} className="wc-mate wc-glb" aria-hidden="true" />;
}
