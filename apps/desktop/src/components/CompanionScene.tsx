import { t as translate } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { isReducedMotion } from "@lumo/ui/motion";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { call, desktop } from "../lib/bridge";
import { companionPose, type CompanionState } from "../lib/companion-motion";
export function Companion({
  status = "idle",
  className = "",
  interactive = true,
  dragging = false,
  label,
}: {
  status?: CompanionState;
  className?: string;
  interactive?: boolean;
  dragging?: boolean;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const statusRef = useRef(status);
  statusRef.current = status;
  const [fallback, setFallback] = useState(false);
  const touched = useRef(0);
  const pointer = useRef({ x: 0, y: 0 });
  const draggingRef = useRef(dragging);
  draggingRef.current = dragging;
  useEffect(() => {
    if (!ref.current) return;
    let alive = true,
      assetFailed = false,
      frame = 0,
      model: THREE.Group | undefined;
    const element = ref.current;
    const report = (renderer: string, detail = "") => {
      if (desktop)
        void call("companion_diagnostic", {
          message: JSON.stringify({
            renderer,
            detail,
            root: getComputedStyle(document.documentElement).backgroundColor,
            body: getComputedStyle(document.body).backgroundColor,
            pet: document.documentElement.classList.contains("pet-root"),
          }),
        });
    };
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1.55, 1.55, 1.55, -1.55, 0.1, 100);
    camera.position.set(0.2, 1.85, 7);
    camera.lookAt(0.08, 1.23, 0);
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch (e) {
      report("fallback", String(e));
      setFallback(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    element.appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xfff6e5, 0x796858, 2.2));
    const light = new THREE.DirectionalLight(0xfff4e2, 3.2);
    light.position.set(-3, 5, 5);
    scene.add(light);
    const fill = new THREE.DirectionalLight(0xc5ebe0, 2);
    fill.position.set(4, 2, -3);
    scene.add(fill);
    let frameBounds: THREE.Box3 | undefined;
    const resize = () => {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      const aspect = width / height;
      if (frameBounds) {
        // Frame the complete silhouette with room for floating, waving and the folded hat.
        const center = frameBounds.getCenter(new THREE.Vector3());
        const extent = frameBounds.getSize(new THREE.Vector3());
        const halfHeight = Math.max(extent.y + 0.28, (extent.x + 0.32) / aspect) / 2;
        camera.left = center.x - halfHeight * aspect;
        camera.right = center.x + halfHeight * aspect;
        camera.top = center.y + halfHeight + 0.025;
        camera.bottom = center.y - halfHeight + 0.025;
      } else {
        camera.left = -1.55 * aspect;
        camera.right = 1.55 * aspect;
      }
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(element);
    resize();
    const loader = new GLTFLoader();
    const loaded = (g: import("three/addons/loaders/GLTFLoader.js").GLTF) => {
      if (!alive) {
        g.scene.traverse((o) => {
          if (o instanceof THREE.Mesh) o.geometry.dispose();
        });
        return;
      }
      model = g.scene;
      scene.add(model);
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      frameBounds = new THREE.Box3().setFromObject(model).applyMatrix4(camera.matrixWorldInverse);
      resize();
      report("webgl2");
    };
    const failed = (error: unknown) => {
      if (alive) {
        assetFailed = true;
        cancelAnimationFrame(frame);
        frame = 0;
        report("fallback-asset", String(error));
        setFallback(true);
      }
    };
    if (desktop) {
      void call<string>("load_companion")
        .then((data) => {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          if (alive) loader.parse(bytes.buffer, "", loaded, failed);
        })
        .catch(failed);
    } else loader.load("/mascot/lumo.glb", loaded, undefined, failed);
    const dust = new THREE.Group();
    scene.add(dust);
    const sparkMaterial = new THREE.MeshBasicMaterial({
      color: 0xb1ddcd,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
    });
    const sparkGeometry = new THREE.OctahedronGeometry(0.024);
    for (let i = 0; i < 18; i++) dust.add(new THREE.Mesh(sparkGeometry, sparkMaterial.clone()));
    let armRight: THREE.Object3D | undefined, armLeft: THREE.Object3D | undefined;
    let rightBase: THREE.Euler | undefined, leftBase: THREE.Euler | undefined;
    let rightPosition: THREE.Vector3 | undefined, leftPosition: THREE.Vector3 | undefined;
    let hat: THREE.Object3D | undefined,
      hatBase: THREE.Euler | undefined,
      smile: THREE.Object3D | undefined;
    let eyePositions: THREE.Vector3[] = [];
    const expression = new THREE.Group();
    const faceMaterial = new THREE.MeshBasicMaterial({ color: 0xb8eee0 });
    const symbolMaterial = new THREE.MeshBasicMaterial({
      color: 0xb5a7f3,
      transparent: true,
      opacity: 0.9,
    });
    const faceLine = (
      points: THREE.Vector3[],
      width = 0.008,
      material: THREE.MeshBasicMaterial = faceMaterial,
    ) =>
      new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 20, width, 6, false),
        material,
      );
    const browLeft = faceLine([
      new THREE.Vector3(-0.057, 0, 0),
      new THREE.Vector3(0, 0.013, 0),
      new THREE.Vector3(0.057, 0.002, 0),
    ]);
    const browRight = faceLine([
      new THREE.Vector3(-0.057, 0.002, 0),
      new THREE.Vector3(0, 0.013, 0),
      new THREE.Vector3(0.057, 0, 0),
    ]);
    browLeft.position.set(-0.225, 1.35, 0.5);
    browRight.position.set(0.225, 1.35, 0.5);
    const thinkingMouth = faceLine(
      [
        new THREE.Vector3(0.008, 1.075, 0.523),
        new THREE.Vector3(0.036, 1.078, 0.523),
        new THREE.Vector3(0.064, 1.073, 0.523),
      ],
      0.009,
    );
    const approvalMouth = new THREE.Mesh(
      new THREE.TorusGeometry(0.022, 0.007, 8, 24),
      faceMaterial,
    );
    approvalMouth.position.set(0.015, 1.085, 0.523);
    approvalMouth.scale.set(1.05, 1.45, 1);
    expression.add(browLeft, browRight, thinkingMouth, approvalMouth);
    const question = new THREE.Group();
    const questionLine = faceLine(
      [
        new THREE.Vector3(-0.035, 0.115, 0),
        new THREE.Vector3(0.0, 0.135, 0),
        new THREE.Vector3(0.04, 0.11, 0),
        new THREE.Vector3(0.03, 0.075, 0),
        new THREE.Vector3(0.0, 0.045, 0),
        new THREE.Vector3(0.0, 0.025, 0),
      ],
      0.01,
      symbolMaterial,
    );
    const questionDot = new THREE.Mesh(new THREE.SphereGeometry(0.012, 12, 8), symbolMaterial);
    questionDot.position.y = -0.012;
    question.add(questionLine, questionDot);
    scene.add(question);
    const thoughtTrail = new THREE.Group();
    const thoughtPositions = [
      [-0.62, 1.46, 0.54],
      [-0.76, 1.59, 0.54],
      [-0.89, 1.73, 0.54],
    ];
    thoughtPositions.forEach((position, i) => {
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.014 + i * 0.007, 16, 12),
        symbolMaterial.clone(),
      );
      dot.position.set(position[0], position[1], position[2]);
      thoughtTrail.add(dot);
    });
    scene.add(thoughtTrail);
    const footsteps = new THREE.Group();
    scene.add(footsteps);
    for (let i = 0; i < 5; i++) {
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 8), sparkMaterial.clone());
      p.scale.set(1.5, 0.35, 1);
      footsteps.add(p);
    }
    let eyes: THREE.Object3D[] = [];
    let bindingsReady = false;
    let wandCore: THREE.Object3D | undefined;
    const wandTip = new THREE.Vector3();
    const jadeMaterials = new Set<THREE.MeshStandardMaterial>();
    let inViewport = true;
    const updateVisibility = () => {
      if (!alive) return;
      if (!inViewport || document.hidden) {
        cancelAnimationFrame(frame);
        frame = 0;
      } else if (!frame) animate();
    };
    const intersection = new IntersectionObserver((entries) => {
      inViewport = entries[0]?.isIntersecting ?? false;
      updateVisibility();
    });
    intersection.observe(element);
    document.addEventListener("visibilitychange", updateVisibility);
    const start = performance.now();
    let previousStatus = statusRef.current;
    let statusChangedAt = start;
    function animate() {
      if (!alive || assetFailed || !inViewport || document.hidden) {
        frame = 0;
        return;
      }
      frame = requestAnimationFrame(animate);
      const reduced = isReducedMotion();
      const t = reduced ? 0 : (performance.now() - start) / 1000;
      if (previousStatus !== statusRef.current) {
        previousStatus = statusRef.current;
        statusChangedAt = performance.now();
      }
      const state =
        statusRef.current === "completed" && performance.now() - statusChangedAt > 2600
          ? "idle"
          : statusRef.current;
      if (model) {
        const greeting = Date.now() - touched.current < 2600;
        const idleWave = state === "idle" && t % 11 > 8.5;
        const tilt = draggingRef.current ? 0.14 : 0;
        const celebration = state === "completed" || greeting;
        const pose = companionPose(state, t, reduced);
        const blend = reduced ? 1 : 0.12;
        model.position.x = THREE.MathUtils.lerp(model.position.x, pose.x, blend);
        model.position.y = THREE.MathUtils.lerp(
          model.position.y,
          pose.y + (!reduced && greeting ? Math.abs(Math.sin(t * 6)) * 0.045 : 0),
          blend,
        );
        model.rotation.y = THREE.MathUtils.lerp(
          model.rotation.y,
          pose.ry + (reduced ? 0 : pointer.current.x * 0.06),
          blend,
        );
        model.rotation.z = THREE.MathUtils.lerp(
          model.rotation.z,
          pose.rz + tilt + (!reduced && celebration ? Math.sin(t * 4) * 0.035 : 0),
          blend,
        );
        model.rotation.x = THREE.MathUtils.lerp(
          model.rotation.x,
          pose.rx + (reduced ? 0 : pointer.current.y * 0.025),
          blend,
        );
        if (!bindingsReady) {
          bindingsReady = true;
          wandCore = model.getObjectByName("WandCore");
          model.traverse((node) => {
            if (!(node instanceof THREE.Mesh)) return;
            for (const material of Array.isArray(node.material) ? node.material : [node.material])
              if (material instanceof THREE.MeshStandardMaterial && material.name.includes("jade"))
                jadeMaterials.add(material);
          });
          armRight = model.getObjectByName("ArmRightPivot");
          armLeft = model.getObjectByName("ArmLeftPivot");
          rightBase = armRight?.rotation.clone();
          leftBase = armLeft?.rotation.clone();
          rightPosition = armRight?.position.clone();
          leftPosition = armLeft?.position.clone();
          hat = model.getObjectByName("HatPivot");
          hatBase = hat?.rotation.clone();
          // GLTFLoader sanitizes spaces in names, but preserves the original in userData.
          model.traverse((node) => {
            if (node.userData.name === "Face · quiet smile") smile = node;
          });
          eyes = [model.getObjectByName("EyeLeft"), model.getObjectByName("EyeRight")].filter(
            (e): e is THREE.Object3D => !!e,
          );
          eyePositions = eyes.map((eye) => eye.position.clone());
          (model.getObjectByName("LumoRoot") || model).add(expression);
        }
        // The wand is a child of the whole right arm, so hand and prop move together.
        if (armRight && rightBase && rightPosition) {
          armRight.rotation.z = THREE.MathUtils.lerp(
            armRight.rotation.z,
            rightBase.z + pose.right + (!reduced && celebration ? Math.sin(t * 5) * 0.34 : 0),
            blend,
          );
          armRight.rotation.x = THREE.MathUtils.lerp(
            armRight.rotation.x,
            rightBase.x + pose.rightX,
            blend,
          );
          armRight.position.z = THREE.MathUtils.lerp(
            armRight.position.z,
            rightPosition.z + pose.rightZ,
            blend,
          );
        }
        if (armLeft && leftBase && leftPosition) {
          armLeft.rotation.z = THREE.MathUtils.lerp(
            armLeft.rotation.z,
            leftBase.z +
              pose.left +
              (!reduced && (greeting || idleWave) ? Math.sin(t * 6) * 0.42 : 0),
            blend,
          );
          armLeft.rotation.x = THREE.MathUtils.lerp(
            armLeft.rotation.x,
            leftBase.x + pose.leftX,
            blend,
          );
          armLeft.position.z = THREE.MathUtils.lerp(
            armLeft.position.z,
            leftPosition.z + pose.leftZ,
            blend,
          );
          armLeft.position.y = THREE.MathUtils.lerp(
            armLeft.position.y,
            leftPosition.y + pose.leftY,
            blend,
          );
        }
        if (hat && hatBase)
          hat.rotation.z = THREE.MathUtils.lerp(hat.rotation.z, hatBase.z + pose.hat, blend);
        const blink =
          !reduced && t % 4.7 > 4.53 ? Math.max(0.12, Math.abs(((t % 4.7) - 4.615) / 0.085)) : 1;
        eyes.forEach((eye, i) => {
          eye.scale.y = THREE.MathUtils.lerp(
            eye.scale.y,
            blink * pose.eyeScale,
            reduced ? 1 : 0.35,
          );
          eye.position.x = THREE.MathUtils.lerp(
            eye.position.x,
            eyePositions[i].x + pose.eyeX + (reduced ? 0 : pointer.current.x * 0.008),
            blend,
          );
          eye.position.y = THREE.MathUtils.lerp(
            eye.position.y,
            eyePositions[i].y + pose.eyeY,
            blend,
          );
          eye.rotation.z = THREE.MathUtils.lerp(eye.rotation.z, (i ? -1 : 1) * pose.eyeTilt, blend);
        });
        expression.visible = state === "thinking" || state === "approval" || state === "error";
        thinkingMouth.visible = state === "thinking" || state === "error";
        approvalMouth.visible = state === "approval";
        browLeft.rotation.z = THREE.MathUtils.lerp(
          browLeft.rotation.z,
          state === "thinking" ? -0.2 : -0.12,
          blend,
        );
        browRight.rotation.z = THREE.MathUtils.lerp(
          browRight.rotation.z,
          state === "thinking" ? 0.12 : 0.12,
          blend,
        );
        browRight.position.y = THREE.MathUtils.lerp(
          browRight.position.y,
          state === "thinking" ? 1.395 : 1.35,
          blend,
        );
        if (smile) smile.visible = !expression.visible;
        faceMaterial.color.set(state === "approval" ? 0xf3cf8c : 0xb8eee0);
        question.visible = state === "approval" || state === "thinking";
        thoughtTrail.visible = state === "thinking";
        symbolMaterial.color.set(state === "approval" ? 0xf3cf8c : 0xb5a7f3);
        footsteps.visible = state === "running" && !reduced;
        dust.visible = !reduced && (state === "approval" || state === "running" || celebration);
        const tip = wandTip.set(1.05, 1.705, 0.54);
        if (wandCore) wandCore.getWorldPosition(tip);
        if (state === "thinking") {
          question.position.set(-0.98, 1.82 + (reduced ? 0 : Math.sin(t * 1.4) * 0.018), 0.56);
          question.scale.setScalar(1.18);
          symbolMaterial.opacity = reduced ? 0.9 : 0.65 + Math.sin(t * 1.4) * 0.25;
        } else {
          question.position.set(tip.x - 0.08, tip.y + 0.06, tip.z + 0.08);
          question.scale.setScalar(1);
          symbolMaterial.opacity = 0.9;
        }
        question.rotation.z = reduced ? 0 : Math.sin(t * 1.5) * 0.06;
        thoughtTrail.children.forEach((dot, i) => {
          const p = thoughtPositions[i];
          const pulse = reduced ? 1 : (Math.sin(t * 2.4 - i * 0.9) + 1) / 2;
          dot.position.y = p[1] + (reduced ? 0 : Math.sin(t * 1.4 - i * 0.6) * 0.012);
          (dot as THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>).material.opacity =
            0.3 + pulse * 0.6;
          dot.scale.setScalar(0.85 + pulse * 0.2);
        });
        footsteps.children.forEach((p, i) => {
          const phase = (t * 2.0 + i / 5) % 1;
          p.position.set(-phase * 0.7 + 0.16, 0.1 + Math.sin(phase * Math.PI) * 0.035, 0.32);
          (p as THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>).material.opacity =
            (1 - phase) * 0.45;
        });
        dust.children.forEach((p, i) => {
          const phase = (t * (celebration ? 0.5 : 0.25) + i / 18) % 1;
          const a = i * 2.4 + t * 0.8;
          const r =
            state === "thinking"
              ? 0.1 + phase * 0.13
              : celebration
                ? phase * 0.7
                : 0.08 + phase * 0.16;
          p.position.set(
            tip.x + Math.cos(a) * r,
            tip.y + Math.sin(a) * r + (celebration ? phase * 0.25 : phase * 0.16),
            tip.z + 0.04 + Math.sin(a * 0.7) * r * 0.3,
          );
          p.rotation.z = t + i;
          (p as THREE.Mesh).scale.setScalar(celebration ? 1.6 - phase : 0.8);
          const m = (p as THREE.Mesh).material as THREE.MeshBasicMaterial;
          m.opacity = (1 - phase) * 0.8;
          m.color.set(state === "approval" ? 0xe2c78a : celebration ? 0xe9d298 : 0xa5dbcb);
        });
        for (const material of jadeMaterials) {
          material.emissive.set(
            state === "approval" ? "#e4a951" : state === "error" ? "#d77769" : "#81d6b8",
          );
          material.emissiveIntensity = state === "thinking" ? 0.5 + Math.sin(t * 3) * 0.35 : 0.5;
        }
      }
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
    }
    animate();
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      ro.disconnect();
      intersection.disconnect();
      document.removeEventListener("visibilitychange", updateVisibility);
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  return (
    <div
      className={`companion-canvas ${className} ${fallback ? `companion-fallback ${status} ${dragging ? "dragging" : ""}` : ""}`}
      ref={ref}
      role={interactive ? "button" : "img"}
      tabIndex={interactive ? 0 : undefined}
      aria-label={
        label ||
        (interactive
          ? translate("和 Lumo 打个招呼", "Say hello to Lumo.")
          : translate("Lumo 形象", "Lumo Image"))
      }
      data-state={status}
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        pointer.current = {
          x: ((e.clientX - r.left) / r.width - 0.5) * 2,
          y: ((e.clientY - r.top) / r.height - 0.5) * 2,
        };
      }}
      onPointerLeave={() => {
        pointer.current = { x: 0, y: 0 };
      }}
      onClick={(e) => {
        if (interactive && !draggingRef.current) {
          touched.current = Date.now();
          e.currentTarget.classList.remove("greeting");
          void e.currentTarget.offsetWidth;
          e.currentTarget.classList.add("greeting");
        }
      }}
      onKeyDown={(e) => {
        if (interactive && !draggingRef.current && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          touched.current = Date.now();
          e.currentTarget.classList.remove("greeting");
          void e.currentTarget.offsetWidth;
          e.currentTarget.classList.add("greeting");
        }
      }}
    >
      {fallback && (
        <img
          draggable={false}
          src="/mascot/lumo.png"
          alt={translate("握着光之魔法棒的 Lumo", "CompanionScene Lumo holding the wand of light magic.")}
        />
      )}
    </div>
  );
}
