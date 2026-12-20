import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// A watering can. Its spout is a loft through five profiles on planes which turn along the spout: a wide ellipse
// at the body and circles which get smaller towards the tip. A second, thinner loft through the same planes is
// the bore of the spout. The body is an extruded ellipse with three rings, hollowed by an extrusion in its inside
// and opened by one through its top.

type Api = BuerliCadFacade['api']['v1']

// Everything the last build has created. It is deleted before the can is built again.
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

// Half axes of the body in x and y, start of the spout on the body and its rise from there to the tip
const bodyA = 60
const bodyB = 45
const spoutStart = { x: -52, z: 42 }
const spoutRise = 93

// The profiles of the spout: where the centre of a profile is on the way from the body (0) to the tip (1), along x
// (u) and z (v), the direction of its plane as dz / dx of the centre line, and the half axes of the profile, the
// first one upright.
const spoutProfiles = [
  { u: 0, v: 0, slope: 0, a: 32, b: 24 },
  { u: 0.21, v: 0.04, slope: 0.15, a: 20, b: 17 },
  { u: 0.44, v: 0.19, slope: 0.6, a: 13, b: 13 },
  { u: 0.7, v: 0.54, slope: 1, a: 10.5, b: 10.5 },
  { u: 1, v: 1, slope: 1.1, a: 9, b: 9 },
]

// A sketch with an ellipse on a plane parallel to the XY plane at the height z, its centre at {cx, 0, z}
const ellipseAt = async (api: Api, part: ObjectID, name: string, z: number, a: number, b: number, cx = 0) => {
  const plane = await keep(api.part.workPlane({ id: part, position: { x: 0, y: 0, z }, normal: { x: 0, y: 0, z: 1 } }))
  const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name }))
  await api.sketch.ellipse({
    id: sketch,
    centerPos: { x: cx, y: 0, z: 0 },
    majorAxis: { x: 1, y: 0, z: 0 },
    majorRadius: a,
    minorRadius: b,
  })
  return sketch
}

// A profile of the spout: a sketch with an ellipse around {x, 0, z} on a plane with the normal {nx, 0, nz}.
// The origin of a sketch is the point of its plane which is closest to the global origin, and on such a plane the
// x-axis of the sketch is {-nz, 0, nx}. So the centre has to be given in these coordinates.
const spoutProfile = async (
  api: Api,
  part: ObjectID,
  name: string,
  centre: { x: number; z: number },
  slope: number,
  a: number,
  b: number,
) => {
  const length = Math.hypot(1, slope)
  const nx = 1 / length
  const nz = -slope / length
  const plane = await keep(
    api.part.workPlane({ id: part, position: { x: centre.x, y: 0, z: centre.z }, normal: { x: nx, y: 0, z: nz } }),
  )
  const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name }))
  await api.sketch.ellipse({
    id: sketch,
    centerPos: { x: -nz * centre.x + nx * centre.z, y: 0, z: 0 },
    majorAxis: { x: 1, y: 0, z: 0 },
    majorRadius: a,
    minorRadius: b,
  })
  return sketch
}

const build = async (api: Api, part: ObjectID, height: number, reach: number, wall: number) => {
  // The body with rounded edges at its bottom and its top. A face stands for the edges around it.
  const bodySketch = await ellipseAt(api, part, 'BodySketch', 0, bodyA, bodyB)
  await keep(api.part.extrusion({ id: part, name: 'Body', references: [bodySketch], limit2: height }))
  const { planes: caps } = await api.part.getGeometryIds({
    id: part,
    planes: [{ positions: [{ x: 0, y: 0, z: 0 }] }, { positions: [{ x: 0, y: 0, z: height }] }],
  })
  const body = await keep(api.part.fillet({ id: part, name: 'BodyFillet', references: caps, radius: 5 }))

  // Three rings around the body
  const rings: ObjectID[] = []
  for (const [i, fraction] of [0.1, 0.48, 0.86].entries()) {
    const sketch = await ellipseAt(api, part, 'RingSketch' + i, fraction * height, bodyA + 2.5, bodyB + 2.5)
    rings.push(await keep(api.part.extrusion({ id: part, name: 'Ring' + i, references: [sketch], limit2: 6 })))
  }

  // The spout: a loft through the profiles from the body to the tip
  const centre = (p: { u: number; v: number }) => ({
    x: spoutStart.x - p.u * reach,
    z: spoutStart.z + p.v * spoutRise,
  })
  const outer: ObjectID[] = []
  for (const [i, p] of spoutProfiles.entries()) {
    outer.push(await spoutProfile(api, part, 'Spout' + i, centre(p), p.slope, p.a, p.b))
  }
  const spout = await keep(api.part.loft({ id: part, name: 'Spout', profiles: outer }))

  const can = await keep(
    api.part.boolean({ id: part, name: 'Can', type: 'UNION', target: body, tools: [...rings, spout] }),
  )

  // What is taken away: the inside of the body, the opening in its top and the bore of the spout. The bore is a
  // loft through the same planes with smaller profiles. It gets one more profile behind the tip so that it leaves
  // the spout.
  const inside = await keep(
    api.part.extrusion({
      id: part,
      name: 'Inside',
      references: [await ellipseAt(api, part, 'InsideSketch', wall, bodyA - wall, bodyB - wall)],
      limit2: height - 2 * wall,
    }),
  )
  const opening = await keep(
    api.part.extrusion({
      id: part,
      name: 'Opening',
      references: [await ellipseAt(api, part, 'OpeningSketch', height - 2 * wall, 24, 20, 22)],
      limit2: 4 * wall,
    }),
  )
  const inner: ObjectID[] = []
  for (const [i, p] of spoutProfiles.entries()) {
    inner.push(await spoutProfile(api, part, 'Bore' + i, centre(p), p.slope, p.a - wall, p.b - wall))
  }
  const tip = spoutProfiles[spoutProfiles.length - 1]
  const tipCentre = centre(tip)
  const tipLength = Math.hypot(1, tip.slope)
  const behindTip = { x: tipCentre.x - 12 / tipLength, z: tipCentre.z + (12 * tip.slope) / tipLength }
  inner.push(await spoutProfile(api, part, 'BoreEnd', behindTip, tip.slope, tip.a - wall, tip.b - wall))
  const bore = await keep(api.part.loft({ id: part, name: 'Bore', profiles: inner }))

  await keep(
    api.part.boolean({ id: part, name: 'Hollow', type: 'SUBTRACTION', target: can, tools: [inside, opening, bore] }),
  )
}

export const paramsMap: Param[] = [
  { index: 0, name: 'Height', type: ParamType.Slider, value: 140, step: 5, values: [100, 200] },
  { index: 1, name: 'Spout Reach', type: ParamType.Slider, value: 135, step: 5, values: [100, 180] },
  { index: 2, name: 'Wall Thickness', type: ParamType.Slider, value: 3, step: 0.5, values: [2, 4] },
].sort((a, b) => a.index - b.index)

export const create: Create = async (model, params) => {
  const { part: partApi } = model.api.v1

  // The global module variables might be set from a previous run --> reset them
  created = []

  const part = await partApi.create({ name: 'WateringCan' })
  await update(model, part, { lastUpdatedParam: undefined, values: params.values })
  return part
}

export const update: Update = async (model, productId, params) => {
  if (Array.isArray(productId)) {
    throw new Error('Calling update does not support multiple product ids. Use a single product id only.')
  }
  // Every parameter changes the planes or the profiles, so the can is built again
  await removeCreated(model.api.v1)
  const [height, reach, wall] = params.values
  await build(model.api.v1, productId, height, reach, wall)
  return productId
}

export default { create, update, paramsMap }
