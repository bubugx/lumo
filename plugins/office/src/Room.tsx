import React, { useMemo, useEffect } from "react";
import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from "three";
import { Box, Ball, Cylinder, Sign, Plant, Desk } from "./objects";
import { workstation, officeLayout } from "./layout.ts";
import { Decor, DeskDetails } from "./Decor";
import { colors, roleState } from "./model.ts";
function Sofa({ position, rotation = 0, color = "#a5b8a4" }: any) {
  return (
    <group position={position} rotation-y={rotation}>
      <Box position={[0, 0.37, 0]} size={[2.8, 0.5, 0.95]} color={color} radius={0.2} />
      <Box position={[0, 0.82, -0.4]} size={[2.8, 0.9, 0.25]} color={color} radius={0.16} />
      {[-1.35, 1.35].map((x) => (
        <Box key={x} position={[x, 0.66, 0]} size={[0.24, 0.65, 1]} color={color} />
      ))}
      {[-0.85, 0.85].map((x, i) => (
        <Box
          key={x}
          position={[x, 0.68, -0.17]}
          size={[0.5, 0.4, 0.18]}
          color={["#efcfaa", "#f7e9ce", "#c6d5c1"][i]}
          rotation-z={i * 0.15}
        />
      ))}
    </group>
  );
}
function Shelf({ position }: any) {
  return (
    <group position={position}>
      <Box size={[2.3, 2.3, 0.5]} position={[0, 1.2, 0]} color="#c7a582" />
      {[0.5, 1.2, 1.9].map((y, j) => (
        <group key={y}>
          <Box size={[2.1, 0.55, 0.48]} position={[0, y, 0.04]} color="#e9d7bc" />
          {Array.from({ length: 7 }, (_, i) => (
            <Box
              key={i}
              position={[-0.88 + i * 0.27, y, 0.17]}
              size={[0.16, 0.28 + (i % 3) * 0.06, 0.3]}
              color={colors[(i + j) % colors.length]}
              rotation-z={i === 5 ? 0.16 : 0}
            />
          ))}
        </group>
      ))}
    </group>
  );
}
function Floor() {
  const texture = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    const x = c.getContext("2d");
    x.fillStyle = "#f2e6d4";
    x.fillRect(0, 0, 256, 256);
    x.strokeStyle = "#e0ceb4";
    x.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      x.beginPath();
      x.moveTo(i * 64, 0);
      x.lineTo(i * 64, 256);
      x.stroke();
    }
    x.beginPath();
    x.moveTo(0, 128);
    x.lineTo(64, 128);
    x.moveTo(128, 64);
    x.lineTo(192, 64);
    x.stroke();
    const t = new CanvasTexture(c);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.repeat.set(45, 45);
    t.colorSpace = SRGBColorSpace;
    return t;
  }, []);
  useEffect(() => () => texture.dispose(), [texture]);
  return (
    <mesh receiveShadow rotation-x={-Math.PI / 2} position={[0, 0.02, 0]}>
      <planeGeometry args={[180, 180]} />
      <meshStandardMaterial map={texture} roughness={0.95} />
    </mesh>
  );
}
export function Room({ view }: any) {
  const { width: w, depth: d } = officeLayout(view.roles.length);
  return (
    <group>
      <Floor />
      <Decor depth={d} />
      {view.roles.map((r, i) => (
        <group key={r.id} position={workstation(i, view.roles.length)}>
          <Desk color={colors[i % colors.length]} working={roleState(view, r.id).working} />
          <DeskDetails color={colors[i % colors.length]} />
        </group>
      ))}
      {/* A lounge, open meeting area and pantry leave a continuous circulation aisle. */}
      <Box position={[-4, 0.065, 3.45]} size={[4.3, 0.04, 3.3]} color="#d1d9c6" radius={0.3} />
      <Sofa position={[-4, 0, 4.5]} rotation={Math.PI} />
      <Sofa position={[-5.4, 0, 3]} rotation={Math.PI / 2} color="#d9b3a0" />
      <Cylinder radius={0.75} height={0.14} position={[-3.8, 0.55, 2.9]} color="#f8e7cd" />
      {[-4.1, -3.5].map((x) => (
        <Box key={x} size={[0.1, 0.5, 0.1]} position={[x, 0.25, 2.9]} color="#b59a7d" />
      ))}
      <Box size={[0.38, 0.04, 0.32]} position={[-3.9, 0.65, 2.9]} color="#a3b2bc" />
      <Cylinder radius={0.09} height={0.16} position={[-3.5, 0.7, 3]} color="#d6ab7f" />
      <Box position={[2, 0.065, 3]} size={[4.3, 0.035, 3.7]} color="#ead9c2" radius={0.4} />
      <Cylinder position={[2, 0.85, 3.2]} radius={1.15} height={0.15} color="#e0bc91" />
      <Cylinder position={[2, 0.42, 3.2]} radius={0.3} height={0.8} color="#c6a17c" />
      {[0, 1, 2, 3].map((i) => (
        <group
          key={i}
          position={[
            2 + Math.sin((i * Math.PI) / 2) * 1.65,
            0,
            3.2 + Math.cos((i * Math.PI) / 2) * 1.65,
          ]}
          rotation-y={(i * Math.PI) / 2}
        >
          <Box position={[0, 0.45, 0]} size={[0.57, 0.13, 0.57]} color="#b9c8bd" />
          <Box position={[0, 0.8, 0.24]} size={[0.57, 0.6, 0.12]} color="#b9c8bd" />
          <Cylinder position={[0, 0.2, 0]} radius={0.06} height={0.4} color="#bdab94" />
        </group>
      ))}
      {[0, 1, 2].map((i) => (
        <Box
          key={i}
          position={[1.5 + i * 0.4, 0.96, 3]}
          size={[0.27, 0.035, 0.36]}
          color={colors[i]}
          rotation-y={i * 0.3}
        />
      ))}
      <group position={[4.7, 0, 4.8]} rotation-y={-0.3}>
        <Box size={[2.1, 1.3, 0.12]} position={[0, 1.6, 0]} color="#fcf7e9" />
        {[-0.8, 0.8].map((x) => (
          <Box key={x} size={[0.06, 1.8, 0.06]} position={[x, 0.9, 0]} color="#b1a38f" />
        ))}
        {[0, 1, 2, 3].map((i) => (
          <Box
            key={i}
            size={[0.32, 0.28, 0.02]}
            position={[-0.65 + (i % 2) * 0.65, 1.8 - Math.floor(i / 2) * 0.45, 0.08]}
            color={colors[i]}
            rotation-z={i * 0.07}
          />
        ))}
      </group>
      <group position={[-5.8, 0, -d / 2 + 0.5]}>
        <Shelf position={[0, 0, 0]} />
      </group>
      <group position={[5.3, 0, -d / 2 + 0.6]}>
        <Box position={[0, 0.55, 0]} size={[2.6, 1.1, 0.8]} color="#a6b5aa" />
        <Box position={[0, 1.13, 0]} size={[2.75, 0.12, 0.95]} color="#f8eedd" />
        <Box position={[-0.65, 1.5, 0]} size={[0.65, 0.65, 0.55]} color="#716a5e" />
        <Box position={[-0.65, 1.55, 0.29]} size={[0.45, 0.3, 0.03]} color="#babdaf" />
        <Cylinder radius={0.085} height={0.18} position={[-0.65, 1.3, 0.32]} color="#fff0d3" />
        {[0.2, 0.5, 0.8].map((x) => (
          <Cylinder key={x} radius={0.09} height={0.2} position={[x, 1.29, 0.13]} color="#ddba91" />
        ))}
      </group>
      <Plant position={[-6.65, 0, 0.4]} scale={1.3} />
      <Plant position={[6.5, 0, 5.1]} scale={1.4} />
      <Plant position={[0.1, 0, 5.3]} scale={0.9} />
      <Plant position={[6.5, 0, -d / 2 + 0.7]} scale={1.2} />
      <group position={[0, 0, 5.6]}>
        <Box size={[2.1, 0.08, 0.55]} position={[0, 0.09, 0]} color="#beac8c" />
        <Sign text="WELCOME HOME" small position={[0, 0.3, 0]} />
      </group>
    </group>
  );
}
