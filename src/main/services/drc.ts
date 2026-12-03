import { readFile, writeFile } from 'node:fs/promises'
import * as draco3d from 'draco3d'

export interface DrcMesh {
  vertices: Float32Array
  indices: Uint32Array
}

export async function readDrc(path: string): Promise<DrcMesh> {
  const decoderModule = await draco3d.createDecoderModule({})
  const data = await readFile(path)
  const buffer = new decoderModule.DecoderBuffer()
  buffer.Init(new Int8Array(data.buffer, data.byteOffset, data.byteLength), data.byteLength)
  const decoder = new decoderModule.Decoder()
  const mesh = new decoderModule.Mesh()
  const status = decoder.DecodeBufferToMesh(buffer, mesh)
  if (!status.ok()) throw new Error(`Не удалось прочитать DRC: ${status.error_msg()}`)
  const attribute = decoder.GetAttributeByUniqueId(mesh, 0)
  const positions = new decoderModule.DracoFloat32Array()
  decoder.GetAttributeFloatForAllPoints(mesh, attribute, positions)
  const vertices = new Float32Array(mesh.num_points() * 3)
  for (let index = 0; index < mesh.num_points(); index += 1) {
    vertices[index * 3] = positions.GetValue(index * 3)
    vertices[index * 3 + 1] = positions.GetValue(index * 3 + 1)
    vertices[index * 3 + 2] = positions.GetValue(index * 3 + 2)
  }
  const indices = new Uint32Array(mesh.num_faces() * 3)
  const face = new decoderModule.DracoInt32Array()
  for (let index = 0; index < mesh.num_faces(); index += 1) {
    decoder.GetFaceFromMesh(mesh, index, face)
    indices[index * 3] = face.GetValue(0)
    indices[index * 3 + 1] = face.GetValue(1)
    indices[index * 3 + 2] = face.GetValue(2)
  }
  return { vertices, indices }
}

export async function writeStl(path: string, mesh: DrcMesh, transform: (x: number, y: number, z: number) => [number, number, number], maxZ?: number): Promise<void> {
  const triangles = mesh.indices.length / 3
  const buffer = Buffer.alloc(84 + triangles * 50)
  buffer.write('3dprintAI calibration', 0, 'ascii')
  let count = 0
  let offset = 84
  const a: [number, number, number] = [0, 0, 0]
  const b: [number, number, number] = [0, 0, 0]
  const c: [number, number, number] = [0, 0, 0]
  for (let triangle = 0; triangle < triangles; triangle += 1) {
    const ia = mesh.indices[triangle * 3]
    const ib = mesh.indices[triangle * 3 + 1]
    const ic = mesh.indices[triangle * 3 + 2]
    a[0] = mesh.vertices[ia * 3]; a[1] = mesh.vertices[ia * 3 + 1]; a[2] = mesh.vertices[ia * 3 + 2]
    b[0] = mesh.vertices[ib * 3]; b[1] = mesh.vertices[ib * 3 + 1]; b[2] = mesh.vertices[ib * 3 + 2]
    c[0] = mesh.vertices[ic * 3]; c[1] = mesh.vertices[ic * 3 + 1]; c[2] = mesh.vertices[ic * 3 + 2]
    if (maxZ !== undefined && (a[2] > maxZ || b[2] > maxZ || c[2] > maxZ)) continue
    const pa = transform(a[0], a[1], a[2])
    const pb = transform(b[0], b[1], b[2])
    const pc = transform(c[0], c[1], c[2])
    const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2]
    const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const length = Math.hypot(nx, ny, nz) || 1
    buffer.writeFloatLE(nx / length, offset); buffer.writeFloatLE(ny / length, offset + 4); buffer.writeFloatLE(nz / length, offset + 8)
    buffer.writeFloatLE(pa[0], offset + 12); buffer.writeFloatLE(pa[1], offset + 16); buffer.writeFloatLE(pa[2], offset + 20)
    buffer.writeFloatLE(pb[0], offset + 24); buffer.writeFloatLE(pb[1], offset + 28); buffer.writeFloatLE(pb[2], offset + 32)
    buffer.writeFloatLE(pc[0], offset + 36); buffer.writeFloatLE(pc[1], offset + 40); buffer.writeFloatLE(pc[2], offset + 44)
    buffer.writeUInt16LE(0, offset + 48)
    offset += 50
    count += 1
  }
  buffer.writeUInt32LE(count, 80)
  await writeFile(path, buffer.subarray(0, offset))
}
