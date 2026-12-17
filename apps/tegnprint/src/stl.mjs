/** Export the exact preview geometry as a binary STL in millimetres. */
export function exportSTL(model) {
  const xyz = model?.triangles;
  if (!xyz?.length) throw new Error('Tegn en figur, før du gemmer en STL-fil.');
  const faceCount = xyz.length / 9;
  const bytes = new ArrayBuffer(84 + faceCount * 50);
  new Uint8Array(bytes).set(new TextEncoder().encode('Makervaerkstedet - Tegn og print - mm'));
  const stl = new DataView(bytes);
  stl.setUint32(80, faceCount, true);
  for (let face = 0; face < faceCount; face++) {
    const i = face * 9, offset = 84 + face * 50;
    const ax = xyz[i + 3] - xyz[i], ay = xyz[i + 4] - xyz[i + 1], az = xyz[i + 5] - xyz[i + 2];
    const bx = xyz[i + 6] - xyz[i], by = xyz[i + 7] - xyz[i + 1], bz = xyz[i + 8] - xyz[i + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const length = Math.hypot(nx, ny, nz) || 1;
    stl.setFloat32(offset, nx / length, true);
    stl.setFloat32(offset + 4, ny / length, true);
    stl.setFloat32(offset + 8, nz / length, true);
    for (let value = 0; value < 9; value++) stl.setFloat32(offset + 12 + value * 4, xyz[i + value], true);
  }
  return bytes;
}
