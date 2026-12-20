import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// The impeller of a radial compressor, in 18 features. Its base (back plate, hub, boss and bore) is one revolve of a
// sketch whose hub line is a spline. A blade is a thin loft: its profiles are open spline curves on four planes of
// constant height, each one running from within the hub to the tip contour of the wheel, and the loft gives them a
// wall. From one plane to the next the curve is turned about the axis, which wraps the blade around the hub. The
// splitter blade is the same loft through the lower three planes; its curves are in the sketches of the blade. One
// circular pattern repeats both about the axis, and one union joins them with the base. The blades and the plate are
// made larger than the wheel, and a last revolve cuts away what is outside its contour, like turning it on a lathe:
// this is what makes the tips of the blades flush with the rim.

type Api = BuerliCadFacade['api']['v1']

// Everything the last build has created. It is deleted before the impeller is built again.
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

type Size = {
  radius: number
  height: number
  blades: number
  thickness: number
  wrap: number
  backsweep: number
  splitters: boolean
}

const build = async (api: Api, part: ObjectID, size: Size) => {
  const { radius, height, blades, thickness } = size
  // What follows from the size of the wheel
  const plate = 0.07 * radius
  const hubTop = 0.2 * radius
  const bore = 0.08 * radius
  const boss = 0.14 * height
  const over = 0.06 * radius // what the plate and the blades are larger by, before the contour is cut
  const inlet = 0.64 * radius // the radius of the blades at their top
  const outlet = 0.1 * radius // the height of the blades at the rim
  const bladeTop = 0.92 * height

  // The contour of the hub and the contour of the tips of the blades, as the radius at a height: quarters of
  // ellipses. The hub is flat at the rim and upright at its top, the tips are upright at the rim.
  const quarter = (t: number) => Math.sqrt(Math.max(0, 1 - (1 - t) ** 2))
  const hubRadius = (z: number) => (z <= 0 ? radius : radius - (radius - hubTop) * quarter(z / height))
  const tipRadius = (z: number) =>
    z <= outlet ? radius : radius - (radius - inlet) * quarter((z - outlet) / (bladeTop - outlet))

  const axis = await keep(
    api.part.workAxis({ id: part, position: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } }),
  )

  // The base: half of its section, revolved about the axis. The sketch is on the YZ plane; its x is the height and
  // its y the radius.
  const basePlane = await keep(
    api.part.workPlane({ id: part, position: { x: 0, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }),
  )
  const baseSketch = await keep(api.part.sketch({ id: part, planeId: basePlane, name: 'BaseSketch' }))
  const at = (z: number, r: number) => ({ x: z, y: r, z: 0 })
  const line = (from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) =>
    api.sketch.line({ id: baseSketch, startPos: from, endPos: to })
  await line(at(-plate, bore), at(-plate, radius + over))
  await line(at(-plate, radius + over), at(0, radius + over))
  await line(at(0, radius + over), at(0, radius))
  const hubLine = []
  const hubSteps = 8
  for (let i = 0; i <= hubSteps; i++) {
    // (closer to each other where the hub is flat)
    const z = height * (1 - Math.cos(((i / hubSteps) * Math.PI) / 2))
    hubLine.push(at(z, hubRadius(z)))
  }
  await api.sketch.interpolationSpline({ id: baseSketch, points: hubLine })
  await line(at(height, hubTop), at(height + boss, hubTop))
  await line(at(height + boss, hubTop), at(height + boss, bore))
  await line(at(height + boss, bore), at(-plate, bore))
  const base = await keep(api.part.revolve({ id: part, name: 'Base', references: [baseSketch], axisIds: [axis] }))

  // The middle surface of a blade: the angle about the axis of its point at the radius r and the height z. The blade
  // is wrapped around the hub towards its top and swept back towards the rim.
  const toRad = Math.PI / 180
  const pitch = (2 * Math.PI) / blades
  const angleAt = (r: number, z: number, offset: number) =>
    offset + (size.wrap * (Math.max(z, 0) / bladeTop) - size.backsweep * (r / radius) ** 2) * toRad

  // The profiles: one sketch for each height, with the curve of the blade and, but for the top one, the curve of the
  // splitter half a pitch further. A curve starts within the hub and the lowest ones are within the plate, so the
  // blades and the base overlap.
  const heights = [-plate / 2, 0.25 * bladeTop, 0.55 * bladeTop, bladeTop]
  const bladeProfiles: ObjectID[][] = []
  const splitterProfiles: ObjectID[][] = []
  for (const [i, z] of heights.entries()) {
    const plane = await keep(
      api.part.workPlane({ id: part, position: { x: 0, y: 0, z }, normal: { x: 0, y: 0, z: 1 } }),
    )
    const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name: 'Section' + i }))
    const curve = async (offset: number) => {
      const from = Math.max(hubRadius(z) - 0.08 * radius, bore + 1)
      const to = tipRadius(z) + over / 2
      const points = [0, 0.5, 1].map(u => {
        const r = from + (to - from) * u
        const angle = angleAt(r, z, offset)
        return { x: r * Math.cos(angle), y: r * Math.sin(angle), z: 0 }
      })
      return [await api.sketch.interpolationSpline({ id: sketch, points })].flat() as ObjectID[]
    }
    bladeProfiles.push(await curve(0))
    if (size.splitters && i < heights.length - 1) {
      splitterProfiles.push(await curve(pitch / 2))
    }
  }

  // The blades as thin lofts, one pattern for both, and one union with the base
  const thinLoft = (name: string, profiles: ObjectID[][]) =>
    keep(
      api.part.loft({
        id: part,
        name,
        profiles,
        // (not in the types of the client before the release that has the thin loft)
        ...({ thickness1: thickness / 2, thickness2: thickness / 2 } as object),
      }),
    )
  const targets = [{ id: await thinLoft('Blade', bladeProfiles) }]
  if (size.splitters) {
    targets.push({ id: await thinLoft('Splitter', splitterProfiles) })
  }
  const pattern = await keep(
    api.part.circularPattern({
      id: part,
      name: 'Blades',
      targets,
      references: [axis],
      angle: pitch,
      count: blades,
      merged: false,
    }),
  )
  const wheel = await keep(api.part.boolean({ id: part, name: 'Wheel', type: 'UNION', target: base, tools: [pattern] }))

  // The contour: what is outside the rim and outside the line of the tips is cut away
  const turnSketch = await keep(api.part.sketch({ id: part, planeId: basePlane, name: 'ContourSketch' }))
  const cut = (from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) =>
    api.sketch.line({ id: turnSketch, startPos: from, endPos: to })
  const far = radius + 2 * over
  const tipLine = []
  for (let i = 0; i <= hubSteps; i++) {
    const z = outlet + (bladeTop - outlet) * (1 - Math.cos(((i / hubSteps) * Math.PI) / 2))
    tipLine.push(at(z, tipRadius(z)))
  }
  await cut(at(-plate - 1, radius), at(outlet, radius))
  await api.sketch.interpolationSpline({ id: turnSketch, points: tipLine })
  await cut(at(bladeTop, inlet), at(bladeTop + 2, inlet))
  await cut(at(bladeTop + 2, inlet), at(bladeTop + 2, far))
  await cut(at(bladeTop + 2, far), at(-plate - 1, far))
  await cut(at(-plate - 1, far), at(-plate - 1, radius))
  await keep(
    api.part.revolve({
      id: part,
      name: 'Impeller',
      references: [turnSketch],
      axisIds: [axis],
      boolean: { targets: [wheel], type: 'SUBTRACTION' },
    }),
  )
}

export const paramsMap: Param[] = [
  { index: 0, name: 'Diameter', type: ParamType.Slider, value: 120, step: 10, values: [80, 160] },
  { index: 1, name: 'Height', type: ParamType.Slider, value: 50, step: 5, values: [35, 70] },
  { index: 2, name: 'Blades', type: ParamType.Slider, value: 7, step: 1, values: [5, 10] },
  { index: 3, name: 'Blade Thickness', type: ParamType.Slider, value: 1.6, step: 0.2, values: [1, 3] },
  { index: 4, name: 'Wrap Angle', type: ParamType.Slider, value: 55, step: 5, values: [20, 80] },
  { index: 5, name: 'Backsweep', type: ParamType.Slider, value: 30, step: 5, values: [0, 45] },
  { index: 6, name: 'Splitter Blades', type: ParamType.Checkbox, value: true },
].sort((a, b) => a.index - b.index)

export const create: Create = async (model, params) => {
  const { part: partApi } = model.api.v1

  // The global module variables might be set from a previous run --> reset them
  created = []

  const part = await partApi.create({ name: 'Impeller' })
  await update(model, part, { lastUpdatedParam: undefined, values: params.values })
  return part
}

export const update: Update = async (model, productId, params) => {
  if (Array.isArray(productId)) {
    throw new Error('Calling update does not support multiple product ids. Use a single product id only.')
  }
  // Every parameter changes the planes or the profiles, so the impeller is built again
  await removeCreated(model.api.v1)
  const [diameter, height, blades, thickness, wrap, backsweep, splitters] = params.values
  await build(model.api.v1, productId, {
    radius: diameter / 2,
    height,
    blades,
    thickness,
    wrap,
    backsweep,
    splitters: Boolean(splitters),
  })
  return productId
}

export default { create, update, paramsMap }
