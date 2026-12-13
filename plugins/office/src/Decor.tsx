import React from "react";
import { Box, Ball, Cylinder, Plant } from "./objects";
const sage = "#a6b9a5",
  peach = "#ddb5a1",
  cream = "#fcf1dc";
export function DeskDetails({ color }: any) {
  return (
    <group>
      <Cylinder position={[-0.82, 0.92, -0.32]} radius={0.14} height={0.04} color={sage} />
      <Cylinder position={[-0.82, 1.1, -0.32]} radius={0.025} height={0.36} color="#af9d83" />
      <Ball position={[-0.76, 1.31, -0.28]} size={[0.2, 0.09, 0.16]} color={sage} />
      <Cylinder position={[0.83, 0.99, -0.32]} radius={0.075} height={0.18} color={cream} />
      {[-0.035, 0.025].map((x, i) => (
        <Box
          key={i}
          position={[0.83 + x, 1.15, -0.32]}
          size={[0.023, 0.2, 0.023]}
          color={i ? color : "#7c8f9d"}
          rotation-z={i ? 0.15 : -0.12}
        />
      ))}
      <Box
        position={[-0.47, 0.91, 0.2]}
        size={[0.2, 0.035, 0.26]}
        color={color}
        rotation-y={-0.13}
      />
      <Box position={[-0.47, 0.93, 0.2]} size={[0.14, 0.008, 0.21]} color="#fff2d9" />
    </group>
  );
}
function Lamp({ position }: any) {
  return (
    <group position={position}>
      <Cylinder radius={0.3} height={0.06} position={[0, 0.05, 0]} color="#bda589" />
      <Cylinder radius={0.035} height={1.9} position={[0, 1, 0]} color="#bda589" />
      <Ball position={[0, 2, 0]} size={[0.45, 0.23, 0.45]} color="#f2d6a3" />
      <Ball position={[0, 1.88, 0]} size={[0.32, 0.04, 0.32]} color="#fff3cf" />
    </group>
  );
}
function Clock({ position }: any) {
  return (
    <group position={position}>
      <Cylinder position={[0, 0.09, 0]} radius={0.22} height={0.08} color={peach} />
      <mesh position={[0, 0.34, 0]} rotation-x={Math.PI / 2}>
        <cylinderGeometry args={[0.28, 0.28, 0.08, 24]} />
        <meshStandardMaterial color={cream} />
      </mesh>
      <Box position={[0, 0.4, 0.05]} size={[0.025, 0.14, 0.02]} color="#97816b" />
      <Box position={[0.055, 0.34, 0.05]} size={[0.13, 0.025, 0.02]} color="#97816b" />
    </group>
  );
}
function CatBasket() {
  return (
    <group position={[-5.4, 0, 5.7]} rotation-y={0.25}>
      <Cylinder position={[0, 0.12, 0]} radius={0.55} height={0.22} color="#d8ba93" />
      <Ball position={[0, 0.27, 0]} size={[0.46, 0.12, 0.43]} color="#d7cbb6" />
      <Ball position={[0.02, 0.37, 0]} size={[0.36, 0.2, 0.28]} color="#ecd3b2" />
      <Ball position={[0.21, 0.4, 0.11]} size={[0.22, 0.19, 0.18]} color="#ecd3b2" />
      {[-1, 1].map((s) => (
        <Ball
          key={s}
          position={[0.21 + s * 0.13, 0.55, 0.09]}
          size={[0.07, 0.12, 0.075]}
          color="#ecd3b2"
          rotation-z={s * 0.2}
        />
      ))}
      {[0.13, 0.29].map((x) => (
        <Box
          key={x}
          position={[x, 0.41, 0.28]}
          size={[0.06, 0.012, 0.01]}
          color="#93795f"
          rotation-z={x > 0.2 ? -0.15 : 0.15}
        />
      ))}
      <mesh position={[-0.19, 0.4, 0.08]} rotation-x={Math.PI / 2}>
        <torusGeometry args={[0.2, 0.065, 8, 20, Math.PI * 1.6]} />
        <meshStandardMaterial color="#d8b78d" />
      </mesh>
    </group>
  );
}
export function Decor({ depth }: any) {
  return (
    <group name="office-details">
      {/* Back-of-office storage and an idea board form a useful shared station. */}
      <group position={[0, 0, -depth / 2 - 0.2]}>
        <Box size={[5, 0.8, 0.65]} position={[0, 0.43, 0]} color="#cfb495" />
        <Box size={[5.15, 0.09, 0.8]} position={[0, 0.88, 0]} color={cream} />
        {[-1.65, -0.55, 0.55, 1.65].map((x, i) => (
          <group key={x}>
            <Box
              size={[1, 0.61, 0.035]}
              position={[x, 0.45, 0.35]}
              color={["#b9c6ae", "#e3c5aa", "#c8bdd1", "#b7c9cb"][i]}
            />
            <Box size={[0.13, 0.025, 0.03]} position={[x, 0.63, 0.38]} color="#f9ecd4" />
          </group>
        ))}
        <Box size={[2.5, 1.15, 0.1]} position={[0, 1.62, -0.08]} color="#f7eacb" />
        {[-1, 1].map((x) => (
          <Box key={x} size={[0.045, 1.3, 0.06]} position={[x, 1.35, -0.12]} color="#b29b7b" />
        ))}
        {Array.from({ length: 6 }, (_, i) => (
          <Box
            key={i}
            size={[0.42, 0.29, 0.02]}
            position={[-0.73 + (i % 3) * 0.7, 1.82 - Math.floor(i / 3) * 0.45, -0.015]}
            color={[sage, peach, "#b4c6cf"][i % 3]}
            rotation-z={((i % 3) - 1) * 0.08}
          />
        ))}
        <Plant position={[-2, 0.92, 0]} scale={0.48} />
        <Clock position={[2, 0.94, 0.04]} />
      </group>
      {/* Narrow print station remains west of the work pods and their chair routes. */}
      <group position={[-6.8, 0, -2.6]}>
        <Box size={[0.75, 0.85, 1.65]} position={[0, 0.44, 0]} color="#b8c2b6" />
        <Box size={[0.85, 0.08, 1.8]} position={[0, 0.91, 0]} color={cream} />
        <Box size={[0.65, 0.4, 0.67]} position={[0, 1.15, -0.3]} color="#e5ded1" />
        <Box size={[0.52, 0.08, 0.4]} position={[0, 1.38, -0.3]} color="#bbb6aa" />
        <Box
          size={[0.43, 0.02, 0.36]}
          position={[0, 1.43, -0.2]}
          color="#fff9ed"
          rotation-x={-0.1}
        />
        <Box size={[0.48, 0.07, 0.3]} position={[0, 0.99, 0.48]} color={peach} />
        <Box size={[0.42, 0.04, 0.27]} position={[0, 1.04, 0.48]} color={cream} />
      </group>
      <Lamp position={[-6.5, 0, 4.8]} />
      <CatBasket />
      <Cylinder position={[-3, 0.28, 5.55]} radius={0.45} height={0.5} color={peach} />
      <Cylinder position={[-3, 0.55, 5.55]} radius={0.46} height={0.12} color="#ecd0bb" />
      {/* A compact supply trolley belongs behind the presentation board. */}
      <group position={[5.3, 0, 5.65]}>
        {[0.25, 0.85].map((y) => (
          <Box key={y} position={[0, y, 0]} size={[1.4, 0.08, 0.7]} color="#c3b198" />
        ))}
        {[-0.58, 0.58].map((x) => (
          <group key={x}>
            <Box position={[x, 0.55, 0]} size={[0.055, 0.75, 0.55]} color="#baa68c" />
            {[-0.23, 0.23].map((z) => (
              <Ball key={z} position={[x, 0.12, z]} size={[0.08, 0.09, 0.06]} color="#8a8171" />
            ))}
          </group>
        ))}
        {[-0.4, 0, 0.4].map((x, i) => (
          <group key={x}>
            <Cylinder
              position={[x, 1.03, 0]}
              radius={0.13}
              height={0.3}
              color={["#b9c9b4", "#ead1aa", "#d4bbce"][i]}
            />
            <Cylinder position={[x, 1.2, 0]} radius={0.14} height={0.045} color="#bda78b" />
          </group>
        ))}
        <Box size={[0.75, 0.22, 0.5]} position={[-0.15, 0.4, 0]} color="#f0debf" />
      </group>
      <Plant position={[-7.1, 0, -0.7]} scale={0.7} />
      <Plant position={[3.2, 0, -depth / 2 - 0.5]} scale={0.85} />
      {/* Flat carpet marks enrich the zones without creating navigation obstacles. */}
      {[-0.9, -0.3, 0.3, 0.9].map((x) => (
        <Box
          key={x}
          position={[2 + x, 0.094, 4.55]}
          size={[0.23, 0.012, 0.08]}
          color="#d1bda3"
          radius={0.02}
        />
      ))}
    </group>
  );
}
