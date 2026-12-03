import { readFile, writeFile } from 'node:fs/promises'

export interface TemperatureBand {
  temperature: number
  layer: number
}

export async function applyTemperatureBands(
  inputPath: string,
  outputPath: string,
  startTemperature: number,
  endTemperature: number,
  step: number,
  layerHeight: number
): Promise<TemperatureBand[]> {
  const text = await readFile(inputPath, 'utf8')
  const lines = text.split(/\r?\n/)
  const layersPerBand = Math.max(1, Math.round(10 / layerHeight))
  const bands: TemperatureBand[] = []
  const out: string[] = []
  let currentLayer = 0
  for (const line of lines) {
    const layerMatch = /^; layer num\/total_layer_count: (\d+)\/(\d+)/.exec(line.trim())
    if (layerMatch) {
      currentLayer = Number(layerMatch[1])
      if (currentLayer === 1 || (currentLayer - 1) % layersPerBand === 0) {
        const band = Math.floor((currentLayer - 1) / layersPerBand)
        const temperature = Math.max(endTemperature, startTemperature - band * step)
        bands.push({ temperature, layer: currentLayer })
        out.push(`M104 S${temperature} ; 3dprintAI temperature tower`)
        out.push(`M109 S${temperature} ; 3dprintAI temperature tower`)
      }
    }
    out.push(line)
  }
  await writeFile(outputPath, out.join('\n'), 'utf8')
  return bands
}
