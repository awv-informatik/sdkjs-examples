import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// Complicated sweeps, most of them along 3d polylines. They show the ways to get a profile to the start of a path:
// - draw it anywhere and let the sweep move it (moveProfileToPath), with an up direction for profiles which are not round
// - a work point as the start of the polyline and a work plane through it, for a profile which is not centred on the path
// - no profile at all: a pipe

type Api = BuerliCadFacade['api']['v1']
type Build = (api: Api, part: ObjectID) => Promise<void>
type P = [number, number, number]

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

const pt = (p: P) => ({ x: p[0], y: p[1], z: p[2] })

// A sketch on the XY plane. With moveProfileToPath a profile may be drawn there, wherever the path is.
const xySketch = async (api: Api, part: ObjectID, name: string) => {
  const plane = await keep(api.part.workPlane({ id: part, position: pt([0, 0, 0]), normal: pt([0, 0, 1]) }))
  return keep(api.part.sketch({ id: part, planeId: plane, name }))
}

const rectangle = (api: Api, sketch: ObjectID, width: number, height: number) =>
  api.sketch.rectangle({
    id: sketch,
    startPos: pt([0, 0, 0]),
    endPos: pt([width / 2, height / 2, 0]),
    isCentered: true,
  })

const polyline = (api: Api, part: ObjectID, name: string, pld: object[], close = false) =>
  keep(api.part.advancedPolyline3d({ id: part, name, pld, close } as any))

const builds: { [name: string]: Build } = {
  // The usual case: the profile is drawn on the XY plane around the origin, the path is somewhere else. The sweep
  // moves the profile to the start of the polyline and turns it perpendicular to the first segment. No work plane.
  'Tube frame: hollow profile, moved to the start of a 3d polyline': async (api, part) => {
    const path = await polyline(api, part, 'Frame', [
      { xa: 100, ya: 40, za: 0 },
      { zr: 300, r: 60 },
      { xr: 200, zr: 80, r: 60 },
      { yr: 250, r: 60 },
      { xr: -200, zr: -80, r: 60 },
      { zr: -300 },
    ])
    const sketch = await xySketch(api, part, 'Tube section')
    await api.sketch.circle({ id: sketch, centerPos: pt([0, 0, 0]), radius: 12 })
    await api.sketch.circle({ id: sketch, centerPos: pt([0, 0, 0]), radius: 10 })
    await keep(api.part.sweep({ id: part, profile: [sketch], path: [path], moveProfileToPath: true }))
  },

  // A profile which is not round needs a rule for its turn around the path: the up direction. The flat side of the
  // handrail stays horizontal on the way up, around the landing and up again.
  'Handrail: flat profile with an up direction along a rising 3d polyline': async (api, part) => {
    const path = await polyline(api, part, 'Rail', [
      { xa: 0, ya: 0, za: 900 },
      { xr: 300, r: 80 },
      { xr: 1200, zr: 800, r: 80 },
      { xr: 300, r: 150 },
      { yr: 600, r: 150 },
      { xr: -300, r: 80 },
      { xr: -1200, zr: 800, r: 80 },
      { xr: -300 },
    ])
    const sketch = await xySketch(api, part, 'Rail section')
    await rectangle(api, sketch, 60, 25)
    const sweep = await keep(
      api.part.sweep({
        id: part,
        profile: [sketch],
        path: [path],
        moveProfileToPath: true,
        upDirection: pt([0, 0, 1]),
      }),
    )
    return void sweep
  },

  // A sketch plane at the start of the polyline: a work point is the start, the polyline begins with a reference to
  // it and the work plane goes through the same point, perpendicular to the first segment. The profile is drawn
  // exactly where it is swept, so it need not be centred on the path: here the path runs along the inner corner of
  // an angle section.
  'Angle section: sketch plane at the start of the polyline (work point + work plane)': async (api, part) => {
    const start: P = [50, 30, 20]
    const point = await keep(api.part.workPoint({ id: part, name: 'Start', position: pt(start) }))
    const path = await polyline(api, part, 'Edge', [
      { reference: point },
      { xr: 300, r: 90 },
      { yr: 250, r: 90 },
      { xr: 150, yr: 150 },
    ])
    // The first segment runs in x, so the normal of the plane is the x-axis
    const plane = await keep(
      api.part.workPlane({ id: part, name: 'Start plane', position: pt(start), normal: pt([1, 0, 0]) }),
    )
    const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name: 'Angle section' }))
    const corners: [number, number][] = [
      [0, 0],
      [40, 0],
      [40, 5],
      [5, 5],
      [5, 40],
      [0, 40],
    ]
    for (let i = 0; i < corners.length; i++) {
      const [a, b] = [corners[i], corners[(i + 1) % corners.length]]
      await api.sketch.line({ id: sketch, startPos: pt([a[0], a[1], 0]), endPos: pt([b[0], b[1], 0]) })
    }
    await keep(api.part.sweep({ id: part, profile: [sketch], path: [path], upDirection: pt([0, 0, 1]) }))
  },

  // No radii in the polyline: every corner becomes a mitre. A thin sweep makes the rectangle a duct with a wall.
  'Duct: thin rectangle along a 3d polyline with mitre corners': async (api, part) => {
    const path = await polyline(api, part, 'Duct axis', [
      { xa: 0, ya: 0, za: 0 },
      { zr: 400 },
      { xr: 600 },
      { yr: 500 },
      { zr: -250 },
    ])
    const sketch = await xySketch(api, part, 'Duct section')
    await rectangle(api, sketch, 200, 120)
    await keep(api.part.sweep({ id: part, profile: [sketch], path: [path], moveProfileToPath: true, thickness2: 3 }))
  },

  // A closed 3d polyline which is not planar: a frame with two raised sides
  'Closed frame: profile along a closed, non-planar 3d polyline': async (api, part) => {
    const path = await polyline(
      api,
      part,
      'Frame',
      [
        // it starts in the middle of a straight side, so that every corner can have a radius
        { xa: 200, ya: 0, za: 0 },
        { xr: 200, r: 50 },
        { yr: 150, zr: 120, r: 50 },
        { yr: 150, zr: -120, r: 50 },
        { xr: -400, r: 50 },
        { yr: -150, zr: 120, r: 50 },
        { yr: -150, zr: -120, r: 50 },
      ],
      true,
    )
    const sketch = await xySketch(api, part, 'Section')
    await api.sketch.circle({ id: sketch, centerPos: pt([0, 0, 0]), radius: 14 })
    await keep(api.part.sweep({ id: part, profile: [sketch], path: [path], moveProfileToPath: true }))
  },

  // Twist and scale need a path without corners: every point of the polyline has a radius
  'Horn: square profile, twisted and tapered along a smooth 3d polyline': async (api, part) => {
    const path = await polyline(api, part, 'Axis', [
      { xa: 0, ya: 0, za: 0 },
      { zr: 200, r: 90 },
      { xr: 200, zr: 100, r: 90 },
      { yr: 250, r: 90 },
      { zr: 200 },
    ])
    const sketch = await xySketch(api, part, 'Section')
    await rectangle(api, sketch, 60, 60)
    await keep(
      api.part.sweep({
        id: part,
        profile: [sketch],
        path: [path],
        moveProfileToPath: true,
        twistAngle: Math.PI,
        scale: 0.3,
      }),
    )
  },

  // A planar polyline with arcs (bulge) as the path of a pipe: a paper clip
  'Paper clip: pipe along a polyline with arcs': async (api, part) => {
    const path = await polyline(api, part, 'Wire', [
      { xa: 0, ya: 0, za: 0 },
      // the bulge of a point bends the segment which follows it: 1 is a half circle
      { xr: 60, b: 1 },
      { yr: 16 },
      { xr: -75, b: 1 },
      { yr: -22 },
      { xr: 85, b: 1 },
      { yr: 28 },
      { xr: -70 },
    ])
    await keep(api.part.pipe({ id: part, path: [path], diameter: 1.6 }))
  },

  // Three tubes start at work points on a manifold and run into a common collector: each polyline begins with a
  // reference to its work point, so the tubes follow when a work point moves.
  // The result is one solid with a clean bore: first three solid rods with the outer diameter are united, then three
  // rods with the inner diameter along the same paths are united and subtracted. Three tubes with a wall, simply
  // united, would leave the walls of each tube inside the others.
  'Manifold: three tubes from work points to a collector, one solid with a clean bore': async (api, part) => {
    const outer: ObjectID[] = []
    const inner: ObjectID[] = []
    for (const [i, y] of [-80, 0, 80].entries()) {
      const point = await keep(api.part.workPoint({ id: part, name: 'Port' + (i + 1), position: pt([0, y, 0]) }))
      const path = await polyline(api, part, 'Runner' + (i + 1), [
        { reference: point },
        { zr: -60, r: 30 },
        { xr: 150, r: 30 },
        { xa: 220, ya: 0, za: -120, r: 30 },
        { xr: 80 },
      ])
      outer.push(await keep(api.part.pipe({ id: part, name: 'Outer' + (i + 1), path: [path], diameter: 32 })))
      inner.push(await keep(api.part.pipe({ id: part, name: 'Bore' + (i + 1), path: [path], diameter: 28 })))
    }
    const body = await keep(
      api.part.boolean({ id: part, name: 'Body', type: 'UNION', target: outer[0], tools: outer.slice(1) }),
    )
    const bore = await keep(
      api.part.boolean({ id: part, name: 'Bore', type: 'UNION', target: inner[0], tools: inner.slice(1) }),
    )
    await keep(api.part.boolean({ id: part, name: 'Manifold', type: 'SUBTRACTION', target: body, tools: [bore] }))
  },

  // The path is picked on a body: the outline of the top face of a rounded plate. The profile of the seal is drawn
  // on the XY plane and moved to the path. The sweep is then cut out of the plate: a rebate around its rim.
  'Rebate: profile swept around the outline of a face and subtracted': async (api, part) => {
    const plane = await keep(api.part.workPlane({ id: part, position: pt([0, 0, 0]), normal: pt([0, 0, 1]) }))
    const base = await keep(api.part.sketch({ id: part, planeId: plane, name: 'Plate sketch' }))
    await api.sketch.rectangle({ id: base, startPos: pt([0, 0, 0]), endPos: pt([80, 50, 0]), isCentered: true })
    const plate = await keep(api.part.extrusion({ id: part, name: 'Plate', references: [base], limit1: 0, limit2: 12 }))
    const corners: P[] = [
      [80, 50, 6],
      [-80, 50, 6],
      [-80, -50, 6],
      [80, -50, 6],
    ]
    const edges: ObjectID[] = []
    for (const p of corners) {
      const { lines } = await api.part.getGeometryIds({ id: part, lines: [{ pos: pt(p) }] })
      edges.push(lines[0] as ObjectID)
    }
    const rounded = await keep(api.part.fillet({ id: part, name: 'Corners', references: edges, radius: 20 }))
    const { planes } = await api.part.getGeometryIds({ id: part, planes: [{ positions: [pt([0, 0, 12])] }] })
    const sketch = await xySketch(api, part, 'Rebate section')
    await rectangle(api, sketch, 8, 6)
    const sweep = await keep(
      api.part.sweep({
        id: part,
        name: 'Seal',
        profile: [sketch],
        path: [planes[0] as ObjectID],
        moveProfileToPath: true,
      }),
    )
    await keep(
      api.part.boolean({ id: part, name: 'Rebate', type: 'SUBTRACTION', target: rounded || plate, tools: [sweep] }),
    )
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
