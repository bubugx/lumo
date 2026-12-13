import React, { useEffect, useRef, useState, useCallback } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Vector3 } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Button } from "@lumo/ui";
import { Room } from "./Room";
import { Employee } from "./Employee";
import { officeLayout } from "./layout.ts";
function Controls({ count, reset }: any) {
  const { camera, gl, size, invalidate } = useThree(),
    controls = useRef<any>(null);
  useEffect(() => {
    const c = new OrbitControls(camera, gl.domElement);
    controls.current = c;
    c.target.set(0, 0.3, 0);
    c.enableDamping = true;
    c.dampingFactor = 0.09;
    c.minPolarAngle = 0.28;
    c.maxPolarAngle = Math.PI / 2.15;
    c.minZoom = 12;
    c.maxZoom = 130;
    c.screenSpacePanning = true;
    const changed = () => invalidate();
    c.addEventListener("change", changed);
    return () => {
      c.removeEventListener("change", changed);
      c.dispose();
    };
  }, [camera, gl, invalidate, reset]);
  useEffect(() => {
    const { depth } = officeLayout(count);
    const target = new Vector3(-0.1, 0.4, Math.min(0, 3 - depth / 3));
    camera.position.set(target.x + 8, 20, target.z + 12);
    camera.zoom = 1;
    camera.lookAt(target);
    camera.updateMatrixWorld();
    const corners = [
      [-7, 0, -depth / 2],
      [7, 0, -depth / 2],
      [-7, 0, 5.6],
      [7, 0, 5.6],
      [-7, 2.3, -depth / 2],
      [7, 2.3, -depth / 2],
    ].map((p) => new Vector3(...p).applyMatrix4(camera.matrixWorldInverse));
    const width = Math.max(...corners.map((p) => p.x)) - Math.min(...corners.map((p) => p.x));
    const height = Math.max(...corners.map((p) => p.y)) - Math.min(...corners.map((p) => p.y));
    camera.zoom = Math.min(size.width / (width + 0.35), size.height / (height + 0.65));
    camera.updateProjectionMatrix();
    controls.current?.target.copy(target);
    controls.current?.update();
    invalidate();
  }, [count, size.width, size.height, reset]);
  useFrame(() => controls.current?.update());
  return null;
}
export function Office({
  view,
  selected,
  onSelect,
  motion,
  visible,
  speed = 1,
  snap = false,
  onBusy = () => {},
}: any) {
  const [reset, setReset] = useState(0),
    [lost, setLost] = useState(false),
    animate = motion && visible;
  const busy = useRef(new Set());
  const [activities, setActivities] = useState<any>({});
  const reportActivity = useCallback(
    (id, state) => setActivities((old) => ({ ...old, [id]: state })),
    [],
  );
  const reportBusy = useCallback(
    (id, value) => {
      if (value) busy.current.add(id);
      else busy.current.delete(id);
      onBusy(busy.current.size > 0);
    },
    [onBusy],
  );
  useEffect(() => () => onBusy(false), [onBusy]);
  return (
    <div className="office-stage">
      {!lost ? (
        <Canvas
          orthographic
          shadows="percentage"
          dpr={[1, 1.5]}
          frameloop={animate ? "always" : "demand"}
          camera={{ position: [12, 16, 18], near: 0.1, far: 100 }}
          gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
          onCreated={({ gl }) =>
            gl.domElement.addEventListener("webglcontextlost", () => setLost(true), { once: true })
          }
        >
          <Controls count={view.roles.length} reset={reset} />
          <ambientLight intensity={0.85} />
          <hemisphereLight args={["#fff7e8", "#d3c8b5", 0.8]} />
          <directionalLight
            position={[-3, 12, 7]}
            intensity={2.5}
            castShadow
            shadow-mapSize={[1024, 1024]}
            shadow-camera-left={-15}
            shadow-camera-right={15}
            shadow-camera-top={15}
            shadow-camera-bottom={-15}
            shadow-normalBias={0.045}
          />
          <Room view={view} />
          {view.roles.map((role, index) => (
            <Employee
              key={(view.session.id || "") + ":" + (view.run?.id || "") + ":" + role.id}
              {...{
                role,
                index,
                view,
                selected: selected === role.id,
                onSelect,
                animate,
                snap,
                speed,
                onBusy: reportBusy,
                onActivity: reportActivity,
              }}
            />
          ))}
        </Canvas>
      ) : (
        <div className="empty">
          立体画面暂时不可用，可通过成员列表查看执行记录。
          <Button onClick={() => setLost(false)}>重新加载空间</Button>
        </div>
      )}
      <div className="scene-accessibility" aria-label="办公室动态">
        {view.roles.map((role) => {
          const state = activities[role.id];
          return (
            state && (
              <span
                key={role.id}
                data-employee={role.id}
                data-zone={state.zone}
                data-moving={String(state.walking)}
              >
                {role.name} · {state.walking ? "前往" : ""}
                {state.label}
              </span>
            )
          );
        })}
      </div>
      <div className="camera-controls glass">
        <span>拖动旋转 · 滚轮缩放 · 右键平移</span>
        <Button aria-label="还原视角" onClick={() => setReset((v) => v + 1)}>
          ⌂
        </Button>
      </div>
    </div>
  );
}
