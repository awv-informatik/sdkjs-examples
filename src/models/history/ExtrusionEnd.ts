import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// End conditions of an extrusion (param.end): up to a face and through all, plain and with a boolean.
// Model: a box of 100 x 100 x h with its min corner at the origin and a rectangle of 30 x 20 in a sketch plane 30
// below it, extruded upwards. The cases are taken from the unit tests of the ClassCAD part API (PartAPITest_v1).

type Api = BuerliCadFacade['api']['v1']
type Point = { x: number; y: number; z: number }
type Build = (api: Api, part: ObjectID) => Promise<void>

// Everything the current option has created. It is deleted when another option is chosen.
let created: ObjectID[] = []

const keep = async (feature: Promise<ObjectID>) => {
  const id = await feature
  created.push(id)
  return id
}

const removeCreated = async (api: Api) => {
  const ids = created.filter(id => id).reverse()
  created = []
  for (const id of ids) {
    await api.part.deleteFeature({ ids: [id] })
  }
}

// The box and the rectangle below it
const base = async (api: Api, part: ObjectID, height: number) => {
  const box = await keep(api.part.box({ id: part, length: 100, width: 100, height }))
  const plane = await keep(
    api.part.workPlane({ id: part, position: { x: 0, y: 0, z: -30 }, normal: { x: 0, y: 0, z: 1 } }),
  )
  const sketch = await keep(api.sketch.create({ id: part, planeId: plane }))
  const rectangle = await api.sketch.rectangle({
    id: sketch,
    startPos: { x: 10, y: 10, z: 0 },
    endPos: { x: 40, y: 30, z: 0 },
  })
  return { box, rectangle }
}

// The planar face of the part at a position
const faceAt = async (api: Api, part: ObjectID, pos: Point) => {
  const { planes } = await api.part.getGeometryIds({ id: part, planes: [{ positions: [pos] }] })
  return planes[0]
}

const builds: Record<string, Build> = {
  // testExtrusionEnd (1): 30 high, volume = 100*100*20 + 30*20*30 = 218000
  'Up to face: lower face of the box': async (api, part) => {
    const { rectangle } = await base(api, part, 20)
    const face = await faceAt(api, part, { x: 50, y: 50, z: 0 })
    await keep(api.part.extrusion({ id: part, references: rectangle, end: { type: 'UP_TO_FACE', reference: face } }))
  },

  // testExtrusionEnd (2): only the face changes by an update, 50 high, volume = 100*100*20 + 30*20*50 = 230000
  'Up to face: changed to the upper face': async (api, part) => {
    const { rectangle } = await base(api, part, 20)
    const lower = await faceAt(api, part, { x: 50, y: 50, z: 0 })
    const extrusion = await keep(
      api.part.extrusion({ id: part, references: rectangle, end: { type: 'UP_TO_FACE', reference: lower } }),
    )
    const upper = await faceAt(api, part, { x: 50, y: 50, z: 20 })
    await api.part.openFeature({ id: extrusion })
    await api.part.updateExtrusion({ id: extrusion, end: { reference: upper } })
    await api.part.closeFeature({ id: extrusion })
  },

  // testExtrusionEnd (3): the box grows to a height of 40, the extrusion follows its upper face, 70 high,
  // volume = 100*100*40 + 30*20*70 = 442000
  'Up to face: follows the growing box': async (api, part) => {
    const { box, rectangle } = await base(api, part, 20)
    const upper = await faceAt(api, part, { x: 50, y: 50, z: 20 })
    await keep(api.part.extrusion({ id: part, references: rectangle, end: { type: 'UP_TO_FACE', reference: upper } }))
    await api.part.openFeature({ id: box })
    await api.part.updateBox({ id: box, height: 40 })
    await api.part.closeFeature({ id: box })
  },

  // testExtrusionEnd (4): back to a distance, volume = 100*100*40 + 30*20*10 = 406000
  'Distance: changed back from up to face': async (api, part) => {
    const { rectangle } = await base(api, part, 40)
    const upper = await faceAt(api, part, { x: 50, y: 50, z: 40 })
    const extrusion = await keep(
      api.part.extrusion({ id: part, references: rectangle, end: { type: 'UP_TO_FACE', reference: upper } }),
    )
    await api.part.openFeature({ id: extrusion })
    await api.part.updateExtrusion({ id: extrusion, end: { type: 'DISTANCE' }, limit2: 10 })
    await api.part.closeFeature({ id: extrusion })
  },

  // testExtrusionEnd (5): through all without a boolean, beyond the box whose range is 30..70 above the sketch plane.
  // The margin is 5 % of that range, at least 1, so the extrusion is 72 high: volume = 100*100*40 + 30*20*72 = 443200
  'Through all': async (api, part) => {
    const { rectangle } = await base(api, part, 40)
    await keep(api.part.extrusion({ id: part, references: rectangle, end: { type: 'THROUGH_ALL' } }))
  },

  // testExtrusionEnd (6): through all as a cut, the box loses 30 x 20 x 40: volume = 100*100*40 - 30*20*40 = 376000
  'Through all: cut': async (api, part) => {
    const { box, rectangle } = await base(api, part, 40)
    await keep(
      api.part.extrusion({
        id: part,
        references: rectangle,
        end: { type: 'THROUGH_ALL' },
        boolean: { targets: [box], type: 'SUBTRACTION' },
      }),
    )
  },

  // testExtrusionEnd (7): up to a face of the body the same feature is united with,
  // volume = 100*100*40 + 30*20*30 = 418000
  'Up to face: united with the box': async (api, part) => {
    const { box, rectangle } = await base(api, part, 40)
    const lower = await faceAt(api, part, { x: 50, y: 50, z: 0 })
    await keep(
      api.part.extrusion({
        id: part,
        references: rectangle,
        end: { type: 'UP_TO_FACE', reference: lower },
        boolean: { targets: [box], type: 'UNION' },
      }),
    )
  },

  // testExtrusionUpToFaceReferences: a fillet of radius 2 on the 30 long edge of the end face at y = 10 removes
  // (1 - PI/4) * 2^2 * 30. The box grows to 40: the extrusion ends at its upper face again and the fillet is still on
  // the edge of the end face. Volume = 100*100*40 + 30*20*70 - 25.75 = 441974.25
  'Up to face: fillet on the end face, box grows': async (api, part) => {
    const { box, rectangle } = await base(api, part, 20)
    const upper = await faceAt(api, part, { x: 50, y: 50, z: 20 })
    await keep(api.part.extrusion({ id: part, references: rectangle, end: { type: 'UP_TO_FACE', reference: upper } }))
    const { lines } = await api.part.getGeometryIds({ id: part, lines: [{ pos: { x: 25, y: 10, z: 20 } }] })
    await keep(api.part.fillet({ id: part, references: lines, radius: 2 }))
    await api.part.openFeature({ id: box })
    await api.part.updateBox({ id: box, height: 40 })
    await api.part.closeFeature({ id: box })
  },
}

export const paramsMap: Param[] = [
  {
    index: 0,
    name: 'Options',
    type: ParamType.Dropdown,
    value: Object.keys(builds)[0],
    values: Object.keys(builds),
  },
].sort((a, b) => a.index - b.index)

export const create: Create = async (model, params) => {
  const { part: partApi } = model.api.v1

  // The global module variables might be set from a previous run --> reset them
  created = []

  const part = await partApi.create({ name: 'Part' })
  await update(model, part, { lastUpdatedParam: undefined, values: params.values })
  return part
}

export const update: Update = async (model, productId, params) => {
  if (Array.isArray(productId)) {
    throw new Error('Calling update does not support multiple product ids. Use a single product id only.')
  }
  const updatedParamIndex = params.lastUpdatedParam
  const check = (param: Param) => typeof updatedParamIndex === 'undefined' || param.index === updatedParamIndex

  if (check(paramsMap[0])) {
    // Remove what the previous option has built and build the new one
    await removeCreated(model.api.v1)
    await builds[params.values[0]]?.(model.api.v1, productId)
  }
  return productId
}

export default { create, update, paramsMap }
