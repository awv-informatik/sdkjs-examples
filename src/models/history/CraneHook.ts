import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// A crane hook. Its body is one loft: from a circle under the collar through ellipses on planes which turn around
// the throat of the hook, to a small circle near the tip, and from there into a point (endPoint), which closes the
// tip. The profiles are widest where the hook carries the load. A collar and a shank with a cross hole sit on top.

type Api = BuerliCadFacade['api']['v1']

// Everything the last build has created. It is deleted before the hook is built again.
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

// A profile of the hook in the XZ plane: its centre, the direction the hook runs in there, and its half axes,
// a in the XZ plane and b along y (a >= b)
type Section = { p: [number, number]; t: [number, number]; a: number; b: number }

// The profiles of the hook for a throat of the given radius around the origin. The hook comes down from the collar
// at z = collarZ, runs clockwise around the throat (seen from -y) and leaves it at the tip.
const hookSections = (radius: number, collarZ: number): Section[] => {
  // A profile at the given angle around the throat. Its inner side touches the throat.
  const around = (degrees: number, a: number, b: number): Section => {
    const angle = (degrees * Math.PI) / 180
    const r = radius + a
    return { p: [r * Math.cos(angle), r * Math.sin(angle)], t: [Math.sin(angle), -Math.cos(angle)], a, b }
  }
  const f = radius / 60
  return [
    { p: [0, collarZ], t: [0, -1], a: 30, b: 30 },
    { p: [0, collarZ - 40], t: [0, -1], a: 30, b: 30 },
    { p: [40 * f, 100 * f], t: [0.75, -0.66], a: 36, b: 30 },
    around(20, 47, 33),
    around(-20, 49, 33),
    around(-60, 46, 32),
    around(-100, 41, 30),
    around(-140, 34, 27),
    around(-170, 26, 23),
    { p: [-(radius + 37), 30 * f], t: [-0.42, 0.91], a: 17, b: 17 },
  ]
}

// A sketch with the ellipse of a profile, on a plane normal to the direction of the hook.
// The origin of a sketch is the point of its plane which is closest to the global origin. On a plane whose normal
// lies in the XZ plane, the x-axis of the sketch lies in the XZ plane too and points to positive x (to positive z
// if it has no x). The ellipses of all profiles have to start on the same side of the hook, or the loft would be
// twisted: so the major axis is given the direction which points outwards, away from the throat.
const sectionSketch = async (api: Api, part: ObjectID, name: string, s: Section) => {
  const length = Math.hypot(s.t[0], s.t[1])
  const n = [s.t[0] / length, s.t[1] / length]
  const outwards = [-n[1], n[0]]
  let xAxis = [-n[1], n[0]]
  if (xAxis[0] < -1e-9 || (Math.abs(xAxis[0]) < 1e-9 && xAxis[1] < 0)) {
    xAxis = [-xAxis[0], -xAxis[1]]
  }
  const sign = outwards[0] * xAxis[0] + outwards[1] * xAxis[1] >= 0 ? 1 : -1
  const plane = await keep(
    api.part.workPlane({ id: part, position: { x: s.p[0], y: 0, z: s.p[1] }, normal: { x: n[0], y: 0, z: n[1] } }),
  )
  const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name }))
  await api.sketch.ellipse({
    id: sketch,
    centerPos: { x: s.p[0] * xAxis[0] + s.p[1] * xAxis[1], y: 0, z: 0 },
    majorAxis: { x: sign, y: 0, z: 0 },
    majorRadius: s.a,
    minorRadius: s.b,
  })
  return sketch
}

// A cylinder around the z-axis from the height z upwards
const cylinderAt = async (api: Api, part: ObjectID, name: string, z: number, radius: number, height: number) => {
  const plane = await keep(api.part.workPlane({ id: part, position: { x: 0, y: 0, z }, normal: { x: 0, y: 0, z: 1 } }))
  const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name: name + 'Sketch' }))
  await api.sketch.circle({ id: sketch, centerPos: { x: 0, y: 0, z: 0 }, radius })
  return keep(api.part.extrusion({ id: part, name, references: [sketch], limit2: height }))
}

const build = async (api: Api, part: ObjectID, radius: number, shankLength: number) => {
  const collarZ = (190 * radius) / 60
  const collarHeight = 20

  // The hook: a loft through the profiles which ends in a point at the tip
  const sections = hookSections(radius, collarZ)
  const profiles: ObjectID[] = []
  for (const [i, s] of sections.entries()) {
    profiles.push(await sectionSketch(api, part, 'Section' + i, s))
  }
  const last = sections[sections.length - 1]
  const tip = await keep(
    api.part.workPoint({ id: part, name: 'Tip', position: { x: last.p[0] - 9, y: 0, z: last.p[1] + 20 } }),
  )
  const hook = await keep(api.part.loft({ id: part, name: 'Hook', profiles, endPoint: [tip] }))

  // Collar and shank
  const collar = await cylinderAt(api, part, 'Collar', collarZ, 37.5, collarHeight)
  const shank = await cylinderAt(api, part, 'Shank', collarZ + collarHeight, 26, shankLength)
  const body = await keep(
    api.part.boolean({ id: part, name: 'Body', type: 'UNION', target: hook, tools: [collar, shank] }),
  )

  // The cross hole through the shank, 39 below its top. On a sketch in the XZ plane (normal {0, 1, 0}) the x-axis
  // is the global x-axis and the y-axis the negative global z-axis.
  const holePlane = await keep(
    api.part.workPlane({ id: part, position: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } }),
  )
  const holeSketch = await keep(api.part.sketch({ id: part, planeId: holePlane, name: 'HoleSketch' }))
  const holeZ = collarZ + collarHeight + shankLength - 39
  await api.sketch.circle({ id: holeSketch, centerPos: { x: 0, y: -holeZ, z: 0 }, radius: 3 })
  const hole = await keep(
    api.part.extrusion({ id: part, name: 'Hole', references: [holeSketch], type: 'CUSTOM', limit1: -40, limit2: 40 }),
  )
  await keep(api.part.boolean({ id: part, name: 'CrossHole', type: 'SUBTRACTION', target: body, tools: [hole] }))
}

export const paramsMap: Param[] = [
  { index: 0, name: 'Throat Radius', type: ParamType.Slider, value: 60, step: 5, values: [50, 80] },
  { index: 1, name: 'Shank Length', type: ParamType.Slider, value: 130, step: 10, values: [80, 200] },
].sort((a, b) => a.index - b.index)

export const create: Create = async (model, params) => {
  const { part: partApi } = model.api.v1

  // The global module variables might be set from a previous run --> reset them
  created = []

  const part = await partApi.create({ name: 'CraneHook' })
  await update(model, part, { lastUpdatedParam: undefined, values: params.values })
  return part
}

export const update: Update = async (model, productId, params) => {
  if (Array.isArray(productId)) {
    throw new Error('Calling update does not support multiple product ids. Use a single product id only.')
  }
  // Every parameter moves the planes of the profiles, so the hook is built again
  await removeCreated(model.api.v1)
  const [radius, shankLength] = params.values
  await build(model.api.v1, productId, radius, shankLength)
  return productId
}

export default { create, update, paramsMap }
