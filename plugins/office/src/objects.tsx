import React, { useMemo, useEffect } from "react";
import { extend, type ThreeElement } from "@react-three/fiber";
declare module "@react-three/fiber" {
  interface ThreeElements {
    roundedBoxGeometry: ThreeElement<typeof RoundedBoxGeometry>;
  }
}
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { CanvasTexture, SRGBColorSpace } from "three";
extend({ RoundedBoxGeometry });
const ink = "#514b45",
  cream = "#fff5e4",
  wood = "#ddbc97";
export function Box({ size = [1, 1, 1], color = cream, radius = 0.08, ...props }: any) {
  return (
    <mesh castShadow receiveShadow {...props}>
      <roundedBoxGeometry
        args={[size[0], size[1], size[2], 3, Math.min(radius, ...size.map((v) => v / 2))]}
      />
      <meshStandardMaterial color={color} roughness={0.85} />
    </mesh>
  );
}
export function Ball({ size = [1, 1, 1], color, ...props }: any) {
  return (
    <mesh castShadow {...props} scale={size}>
      <sphereGeometry args={[1, 20, 14]} />
      <meshStandardMaterial color={color} roughness={0.85} />
    </mesh>
  );
}
export function Cylinder({ radius = 0.15, height = 0.3, color, ...props }: any) {
  return (
    <mesh castShadow receiveShadow {...props}>
      <cylinderGeometry args={[radius, radius * 0.85, height, 20]} />
      <meshStandardMaterial color={color} roughness={0.85} />
    </mesh>
  );
}
export function Sign({ text, position, small = false, color = ink, bg = "#fffbf2" }: any) {
  const texture = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = small ? 96 : 128;
    const x = c.getContext("2d");
    x.fillStyle = bg;
    x.beginPath();
    x.roundRect(0, 0, c.width, c.height, 32);
    x.fill();
    x.fillStyle = color;
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.font = `600 ${small ? 30 : 32}px -apple-system, sans-serif`;
    x.fillText(text.length > 19 ? text.slice(0, 18) + "…" : text, 256, c.height / 2, 470);
    const t = new CanvasTexture(c);
    t.colorSpace = SRGBColorSpace;
    return t;
  }, [text, small, color, bg]);
  useEffect(() => () => texture.dispose(), [texture]);
  return (
    <sprite position={position} scale={[small ? 1.9 : 2.35, small ? 0.36 : 0.58, 1]}>
      <spriteMaterial map={texture} transparent depthTest={false} toneMapped={false} />
    </sprite>
  );
}
export function Plant({ position, scale = 1 }: any) {
  return (
    <group position={position} scale={scale}>
      <Cylinder radius={0.27} height={0.43} position={[0, 0.22, 0]} color="#dbb191" />
      <Cylinder radius={0.22} height={0.04} position={[0, 0.44, 0]} color="#75634b" />
      <Cylinder radius={0.035} height={0.7} position={[0, 0.75, 0]} color="#7f9a70" />
      {[0, 1, 2, 3, 4].map((i) => (
        <Ball
          key={i}
          size={[0.19, 0.35, 0.11]}
          color={i % 2 ? "#a1b99a" : "#7f9e7b"}
          position={[Math.sin(i * 2) * 0.22, 0.8 + i * 0.11, Math.cos(i * 2) * 0.2]}
          rotation={[0.2, i * 2, 0.6]}
        />
      ))}
    </group>
  );
}
export function Desk({ position, color, working }: any) {
  return (
    <group position={position}>
      <Box position={[0, 0.8, 0]} size={[2.15, 0.17, 1.05]} color={wood} radius={0.1} />
      {[-0.85, 0.85].flatMap((x) =>
        [-0.34, 0.34].map((z) => (
          <Box
            key={x + ":" + z}
            position={[x, 0.37, z]}
            size={[0.11, 0.75, 0.11]}
            color="#c3a486"
          />
        )),
      )}
      <Box position={[0, 1.22, -0.25]} size={[0.8, 0.56, 0.1]} color="#f9f2e8" radius={0.07} />
      <Box
        position={[0, 1.23, -0.18]}
        size={[0.68, 0.43, 0.025]}
        color={working ? "#8aada6" : "#adb4b2"}
        radius={0.04}
      />
      {[0, 1, 2].map((i) => (
        <Box
          key={i}
          position={[-0.11, 1.32 - i * 0.08, -0.16]}
          size={[0.31 - i * 0.06, 0.025, 0.01]}
          color={working ? "#e0ece1" : "#c8d2ce"}
        />
      ))}
      <Box position={[0, 0.96, -0.25]} size={[0.08, 0.2, 0.08]} color="#ebe2d6" />
      <Box position={[0, 0.9, -0.22]} size={[0.34, 0.045, 0.21]} color="#f5ece0" />
      <Box position={[0, 0.91, 0.2]} size={[0.6, 0.045, 0.24]} color="#f9f0df" />
      <Cylinder position={[0.77, 0.98, 0.12]} radius={0.1} height={0.2} color={color} />
      <mesh position={[0.88, 0.99, 0.12]} rotation={[0, Math.PI / 2, 0]}>
        <torusGeometry args={[0.07, 0.025, 8, 18]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <Box position={[-0.77, 0.92, 0.03]} size={[0.26, 0.06, 0.34]} color="#a9bba5" />

      <Box position={[0, 0.4, 0.88]} size={[0.62, 0.13, 0.55]} color={color} />
      <Box position={[0, 0.8, 1.1]} size={[0.65, 0.65, 0.14]} color={color} radius={0.14} />
      <Cylinder radius={0.06} height={0.37} position={[0, 0.17, 0.88]} color="#b7a79a" />
    </group>
  );
}
