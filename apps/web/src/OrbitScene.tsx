import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { useWebsiteLanguage } from "./language";

export default function OrbitScene() {
  const { t } = useWebsiteLanguage();
  const host = useRef(null);
  useEffect(() => {
    const element = host.current;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: "low-power",
      });
    } catch {
      const image = element.querySelector("img[data-src]");
      if (image) image.src = image.dataset.src;
      element.dataset.fallback = "true";
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.45));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50);
    camera.position.set(0, 0, 8.8);
    const core = new THREE.Group();
    scene.add(core);
    let disposed = false;
    let mascot;
    let greetingArm;
    let wandTip;
    let eyes = [];
    let expression = -1;
    let expressionStart = -10;
    const gaze = new THREE.Vector2();
    const expressions = ["wink", "happy", "surprised"];
    const surfaceZ = (x, y) =>
      -0.035 + 0.46 * Math.sqrt(Math.max(0.04, 1 - (x / 0.655) ** 2 - ((y - 0.93) / 0.815) ** 2));
    let animationTime = 0;
    const disposeModel = (model) => {
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      const textures = new Set<THREE.Texture>();
      model.traverse((object) => {
        if (object.geometry) geometries.add(object.geometry);
        const list = Array.isArray(object.material) ? object.material : [object.material];
        list.filter(Boolean).forEach((material) => {
          materials.add(material);
          Object.values(material).forEach((value) => {
            if (value instanceof THREE.Texture) textures.add(value);
          });
        });
      });
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      textures.forEach((texture) => texture.dispose());
    };
    new GLTFLoader().load(
      "/mascot/lumo.glb",
      (gltf) => {
        if (disposed) {
          disposeModel(gltf.scene);
          return;
        }
        mascot = gltf.scene;
        // The source mascot is shallow (body depth / width ≈ 0.70).
        // Expand the complete character together to keep every feature attached.
        // Fit the display and its rim onto the body's ellipsoid before thickening.
        mascot.updateMatrixWorld(true);
        mascot.traverse((object) => {
          if (!object.isMesh || !/^(Display|Face|Cheek)/.test(object.name)) return;
          if (object.name.startsWith("Display")) {
            const isRim = object.name.startsWith("Display · fine");
            const width = isRim ? 1.046 : 0.98;
            const height = isRim ? 0.666 : 0.602;
            const geometry = new THREE.PlaneGeometry(2, 2, 64, 48);
            const position = geometry.attributes.position;
            for (let i = 0; i < position.count; i++) {
              const u = position.getX(i),
                v = position.getY(i);
              const x = (width / 2) * u * Math.sqrt(1 - 0.18 * v ** 8);
              const y = (height / 2) * v * Math.sqrt(1 - 0.18 * u ** 8);
              position.setXYZ(
                i,
                x,
                y,
                surfaceZ(x, y + object.position.y) + (isRim ? 0.009 : 0.021),
              );
            }
            geometry.computeVertexNormals();
            geometry.computeBoundingSphere();
            object.geometry.dispose();
            object.geometry = geometry;
            const previousMaterials = Array.isArray(object.material)
              ? object.material
              : [object.material];
            previousMaterials.forEach((material) => material.dispose());
            object.material = isRim
              ? new THREE.MeshStandardMaterial({
                  color: "#c4cdd4",
                  metalness: 0.15,
                  roughness: 0.48,
                })
              : new THREE.MeshPhysicalMaterial({
                  color: "#071b2c",
                  metalness: 0.05,
                  roughness: 0.5,
                  clearcoat: 0.25,
                  clearcoatRoughness: 0.4,
                  transmission: 0,
                });
            return;
          }
          object.geometry = object.geometry.clone();
          const positions = object.geometry.attributes.position;
          const toRoot = new THREE.Matrix4()
            .copy(mascot.matrixWorld)
            .invert()
            .multiply(object.matrixWorld);
          const toLocal = toRoot.clone().invert();
          const point = new THREE.Vector3();
          object.geometry.computeBoundingBox();
          const faceCenter = object.geometry.boundingBox
            .getCenter(new THREE.Vector3())
            .applyMatrix4(toRoot);
          const offset = object.name.startsWith("Display · fine")
            ? 0.009
            : object.name.startsWith("Display")
              ? 0.017
              : 0.031;
          for (let i = 0; i < positions.count; i++) {
            point.fromBufferAttribute(positions, i).applyMatrix4(toRoot);
            point.z = surfaceZ(point.x, point.y) + offset + (point.z - faceCenter.z) * 0.5;
            point.applyMatrix4(toLocal);
            positions.setXYZ(i, point.x, point.y, point.z);
          }
          positions.needsUpdate = true;
          object.geometry.computeVertexNormals();
          object.geometry.computeBoundingSphere();
        });
        eyes = ["EyeLeft", "EyeRight"].map((name) => {
          const object = mascot.getObjectByName(name);
          return { object, origin: object.position.clone() };
        });
        const depthScale = 1.42;
        mascot.scale.z = depthScale;
        const bounds = new THREE.Box3().setFromObject(mascot);
        const center = bounds.getCenter(new THREE.Vector3());
        const size = bounds.getSize(new THREE.Vector3());
        const scale = 3.85 / Math.max(size.x, size.y);
        mascot.scale.set(scale, scale, scale * depthScale);
        mascot.position.copy(center).multiplyScalar(-scale);
        greetingArm = mascot.getObjectByName("ArmLeftPivot");
        wandTip = mascot.getObjectByName("WandCore");
        core.add(mascot);
        staticRendered = false;
        element.dataset.ready = "true";
      },
      undefined,
      () => {
        if (!disposed) {
          const image = element.querySelector(".scene-fallback img");
          if (image instanceof HTMLImageElement && !image.src) {
            image.src = image.dataset.src || "";
          }
          element.dataset.fallback = "true";
        }
      },
    );
    scene.add(new THREE.HemisphereLight(0xffffff, 0x65518c, 3));
    [
      [0xffffff, 65, -3, 4, 5],
      [0xcab0ff, 45, 4, 1, 3],
      [0xffffff, 40, 1, -3, 2],
    ].forEach(([color, intensity, x, y, z]) => {
      const light = new THREE.PointLight(color, intensity);
      light.position.set(x, y, z);
      scene.add(light);
    });
    const timer = new THREE.Timer();
    timer.connect(document);
    const rotation = new THREE.Vector2();
    const lastPointer = new THREE.Vector2();
    let dragId = null;
    let dragDistance = 0;
    const raycaster = new THREE.Raycaster();
    const hitPointer = new THREE.Vector2();
    const react = () => {
      expression = (expression + 1) % expressions.length;
      expressionStart = animationTime;
      element.dataset.expression = expressions[expression];
      staticRendered = false;
    };
    const look = (event) => {
      if (event.pointerType === "touch" || !visible) return;
      const bounds = element.getBoundingClientRect();
      gaze.set(
        THREE.MathUtils.clamp(
          (event.clientX - bounds.left - bounds.width / 2) / bounds.width,
          -1,
          1,
        ),
        THREE.MathUtils.clamp(
          -(event.clientY - bounds.top - bounds.height / 2) / bounds.height,
          -1,
          1,
        ),
      );
      staticRendered = false;
    };
    const resetGaze = () => {
      gaze.set(0, 0);
      staticRendered = false;
    };
    // A fixed particle pool keeps the wand effect allocation-free per frame.
    const count = 110;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const alphas = new Float32Array(count);
    const seeds = Array.from({ length: count }, (_, i) => ({
      phase: i / count,
      angle: i * 2.39996,
      speed: 0.35 + Math.random() * 0.65,
      depth: (Math.random() - 0.5) * 0.65,
    }));
    const palette = [
      new THREE.Color("#ffce78"),
      new THREE.Color("#b9fff0"),
      new THREE.Color("#d2a5ff"),
    ];
    seeds.forEach((_, i) => palette[i % 3].toArray(colors, i * 3));
    const sparkGeometry = new THREE.BufferGeometry();
    sparkGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    sparkGeometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    sparkGeometry.setAttribute("alpha", new THREE.BufferAttribute(alphas, 1));
    const sparkMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute vec3 color;
        attribute float alpha;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = color; vAlpha = alpha;
          vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewPosition;
          gl_PointSize = (3.0 + alpha * 7.0) * (8.8 / -viewPosition.z);
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float glow = exp(-dot(uv, uv) * 22.0);
          float crossGlow = exp(-abs(uv.x * uv.y) * 180.0);
          float edge = 1.0 - smoothstep(0.25, 0.5, length(uv));
          gl_FragColor = vec4(vColor, (glow + crossGlow * 0.4) * edge * vAlpha);
        }
      `,
    });
    const sparks = new THREE.Points(sparkGeometry, sparkMaterial);
    sparks.frustumCulled = false;
    sparks.visible = false;
    core.add(sparks);
    const tipPosition = new THREE.Vector3();
    const updateSparks = () => {
      if (!wandTip) return;
      core.updateWorldMatrix(true, true);
      wandTip.getWorldPosition(tipPosition);
      core.worldToLocal(tipPosition);
      sparks.visible = true;
      seeds.forEach((seed, i) => {
        const life = (animationTime * 0.7 + seed.phase) % 1;
        const radius = life * seed.speed * 0.78;
        positions[i * 3] = tipPosition.x + Math.cos(seed.angle) * radius;
        positions[i * 3 + 1] = tipPosition.y + Math.sin(seed.angle) * radius - life * life * 0.38;
        positions[i * 3 + 2] = tipPosition.z + seed.depth * life;
        alphas[i] = Math.pow(1 - life, 1.6) * (0.65 + 0.35 * Math.sin(animationTime * 16 + i));
      });
      sparkGeometry.attributes.position.needsUpdate = true;
      sparkGeometry.attributes.alpha.needsUpdate = true;
    };
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    let staticRendered = false;
    const resize = () => {
      staticRendered = false;
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const down = (event) => {
      if (dragId !== null || !event.isPrimary || event.button !== 0) return;
      dragId = event.pointerId;
      dragDistance = 0;
      lastPointer.set(event.clientX, event.clientY);
      element.setPointerCapture(dragId);
      element.dataset.dragging = "true";
    };
    const move = (event) => {
      if (event.pointerId !== dragId) return;
      dragDistance += Math.hypot(event.clientX - lastPointer.x, event.clientY - lastPointer.y);
      rotation.x += (event.clientX - lastPointer.x) * 0.012;
      rotation.y = THREE.MathUtils.clamp(
        rotation.y + (event.clientY - lastPointer.y) * 0.008,
        -0.65,
        0.65,
      );
      lastPointer.set(event.clientX, event.clientY);
      staticRendered = false;
    };
    const up = (event) => {
      if (event.pointerId !== dragId) return;
      if (event.type === "pointerup" && dragDistance < 6 && mascot) {
        const bounds = element.getBoundingClientRect();
        hitPointer.set(
          ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
          (-(event.clientY - bounds.top) / bounds.height) * 2 + 1,
        );
        raycaster.setFromCamera(hitPointer, camera);
        if (raycaster.intersectObject(mascot, true).length) react();
      }
      const releasedId = dragId;
      dragId = null;
      if (element.hasPointerCapture(releasedId)) element.releasePointerCapture(releasedId);
      delete element.dataset.dragging;
    };
    const render = () => {
      timer.update();
      if (!visible || document.hidden) return;
      const still = media.matches;
      if (still && staticRendered) return;
      const delta = Math.min(timer.getDelta(), 0.05);
      if (!media.matches) {
        animationTime += delta;
        core.position.y = Math.sin(animationTime * 1.1) * 0.08;
        core.rotation.z = Math.sin(animationTime * 0.7) * 0.025;
        if (greetingArm) {
          greetingArm.rotation.z = Math.sin(animationTime * 2) * 0.12;
        }
      }
      const reactionAge = animationTime - expressionStart;
      const reacting = expression >= 0 && (media.matches || reactionAge < 1.6);
      const strength = reacting
        ? media.matches
          ? 1
          : Math.sin(Math.min(reactionAge / 1.6, 1) * Math.PI)
        : 0;
      eyes.forEach(({ object, origin }, index) => {
        object.position.x = origin.x + gaze.x * 0.055;
        object.position.y = origin.y + gaze.y * 0.04;
        object.position.z = surfaceZ(object.position.x, object.position.y) + 0.035;
        object.rotation.y = Math.atan2(
          object.position.x / 0.655 ** 2,
          (object.position.z + 0.035) / 0.46 ** 2,
        );
        object.scale.set(1, 1, 1);
        if (expression === 0 && index === 0) object.scale.y = 1 - strength * 0.9;
        if (expression === 1) {
          object.scale.y = 1 - strength * 0.65;
          object.rotation.z = (index ? -1 : 1) * strength * 0.18;
        } else object.rotation.z = 0;
        if (expression === 2) object.scale.set(1 + strength * 0.3, 1 + strength * 0.25, 1);
      });
      if (!reacting) delete element.dataset.expression;
      if (!media.matches && reacting) {
        core.position.y += Math.sin((reactionAge / 1.6) * Math.PI) * 0.18;
        if (greetingArm) greetingArm.rotation.z += Math.sin(reactionAge * 14) * strength * 0.24;
      }
      core.rotation.y = rotation.x;
      core.rotation.x = rotation.y;
      updateSparks();
      renderer.render(scene, camera);
      staticRendered = still;
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting;
      renderer.setAnimationLoop(visible ? render : null);
    });
    const sizeObserver = new ResizeObserver(resize);
    sizeObserver.observe(element);
    observer.observe(element);
    window.addEventListener("pointermove", look, { passive: true });
    window.addEventListener("blur", resetGaze);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", up);
    element.addEventListener("lostpointercapture", up);
    resize();
    renderer.setAnimationLoop(render);
    return () => {
      disposed = true;
      observer.disconnect();
      sizeObserver.disconnect();
      window.removeEventListener("pointermove", look);
      window.removeEventListener("blur", resetGaze);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", up);
      element.removeEventListener("lostpointercapture", up);
      sparkGeometry.dispose();
      sparkMaterial.dispose();
      renderer.setAnimationLoop(null);
      timer.dispose();
      if (mascot) disposeModel(mascot);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);
  return (
    <div
      ref={host}
      className="lumo-scene"
      role="group"
      aria-label={t(
        "Lumo 3D 模型，可拖动旋转，轻点切换表情",
        "Lumo 3D model. Drag to rotate, or tap to change the expression.",
      )}
    >
      <div className="scene-fallback">
        <div
          className="scene-loader"
          role="status"
          aria-label={t("正在加载 Lumo 模型", "Loading the Lumo model")}
        >
          <span />
        </div>
        <img data-src="/mascot/lumo.png" alt="" width="1100" height="1100" loading="lazy" />
      </div>
    </div>
  );
}
