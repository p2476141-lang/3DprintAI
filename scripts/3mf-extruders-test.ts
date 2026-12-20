import { strict as assert } from 'node:assert'
import { strToU8, zipSync } from 'fflate'
import { parse3MFMaterialInfo, parse3MFWithExtruders } from '../src/main/services/threeMF'

// Minimal Bambu Studio style 3MF: one build object (id 8) made of two
// component parts (object_1.model ids 1 and 2). The extruder of every part
// lives in Metadata/model_settings.config, not in the geometry files.
const main = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="8" type="model">
   <components>
    <component objectid="1" path="/3D/Objects/object_1.model"/>
    <component objectid="2" path="/3D/Objects/object_1.model"/>
   </components>
  </object>
 </resources>
 <build><item objectid="8"/></build>
</model>`

const objects = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
  <object id="1" type="model"><mesh>
   <vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
   <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
  </mesh></object>
  <object id="2" type="model"><mesh>
   <vertices><vertex x="0" y="0" z="1"/><vertex x="1" y="0" z="1"/><vertex x="0" y="1" z="1"/></vertices>
   <triangles><triangle v1="0" v2="1" v3="2"/></triangles>
  </mesh></object>
 </resources>
</model>`

const settings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
 <object id="8">
  <metadata key="name" value="Two-colour test"/>
  <metadata key="extruder" value="1"/>
  <part id="1" subtype="normal_part"><metadata key="extruder" value="1"/></part>
  <part id="2" subtype="normal_part"><metadata key="extruder" value="2"/></part>
 </object>
</config>`

const buffer = Buffer.from(zipSync({
  '3D/3dmodel.model': strToU8(main),
  '3D/Objects/object_1.model': strToU8(objects),
  'Metadata/model_settings.config': strToU8(settings),
  'Metadata/project_settings.config': strToU8(JSON.stringify({ filament_colour: ['#FEFEFE', '#175223'] }))
}))

const parsed = parse3MFWithExtruders(buffer)
assert.equal(parsed.positions.length, 18, 'two triangles = 18 position floats')
assert.ok(parsed.extruders, 'per-triangle extruders must be present')
assert.deepEqual(Array.from(parsed.extruders!), [1, 2], 'part 1 → extruder 1, part 2 → extruder 2')

const info = parse3MFMaterialInfo(buffer)
assert.equal(info?.maxExtruder, 2)
assert.deepEqual(info?.colors, ['#FEFEFE', '#175223'])

// A 3MF with no extruder assignments must stay single-colour (extruders null).
const plain = Buffer.from(zipSync({
  '3D/3dmodel.model': strToU8(main.replace(/<components>[\s\S]*?<\/components>/, '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh>')),
  '3D/Objects/object_1.model': strToU8(objects)
}))
const plainParsed = parse3MFWithExtruders(plain)
assert.equal(plainParsed.extruders, null, 'no extruder metadata → no colour map')

console.log('3mf-extruders=ok')
