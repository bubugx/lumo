// Fixed-size HyperLogLog (4096 registers). No installation identifiers or raw
// events are stored. Small cardinalities use linear-counting correction.
const SIZE = 4096;
export function mergeRegisters(sketches) {
  const merged = Buffer.alloc(SIZE);
  for (const sketch of sketches) {
    if (!sketch || sketch.length !== SIZE) throw new Error("Invalid cardinality sketch");
    for (let i = 0; i < SIZE; i++) merged[i] = Math.max(merged[i], sketch[i]);
  }
  return merged;
}
export function addRegister(existing, digest) {
  const bytes = Buffer.from(digest, "hex");
  const registers = existing ? Buffer.from(existing) : Buffer.alloc(SIZE);
  const index = (bytes[0] << 4) | (bytes[1] >> 4);
  let rank = 1;
  for (let bit = 12; bit < 256; bit++) {
    if (bytes[Math.floor(bit / 8)] & (1 << (7 - (bit % 8)))) break;
    rank++;
  }
  const changed = rank > registers[index];
  if (changed) registers[index] = rank;
  return { registers, changed };
}
export function estimate(registers) {
  if (!registers) return 0;
  let sum = 0,
    zeros = 0;
  for (const rank of registers) {
    sum += 2 ** -rank;
    if (rank === 0) zeros++;
  }
  let n = ((0.7213 / (1 + 1.079 / SIZE)) * SIZE * SIZE) / sum;
  if (n <= 2.5 * SIZE && zeros) n = SIZE * Math.log(SIZE / zeros);
  return Math.round(n);
}
