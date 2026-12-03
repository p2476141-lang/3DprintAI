declare module 'draco3d' {
  export interface DracoDecoderModule {
    DecoderBuffer: new () => {
      Init(data: Int8Array, length: number): void
    }
    Decoder: new () => {
      DecodeBufferToMesh(buffer: unknown, mesh: unknown): { ok(): boolean; error_msg(): string }
      GetAttributeByUniqueId(mesh: unknown, id: number): unknown
      GetAttributeFloatForAllPoints(mesh: unknown, attribute: unknown, values: unknown): void
      GetFaceFromMesh(mesh: unknown, index: number, face: unknown): void
    }
    Mesh: new () => { num_points(): number; num_faces(): number }
    DracoFloat32Array: new () => { GetValue(index: number): number }
    DracoInt32Array: new () => { GetValue(index: number): number }
  }

  export function createDecoderModule(options?: Record<string, unknown>): Promise<DracoDecoderModule>
}
