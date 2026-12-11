import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// Sweep feature: a profile is moved along a path. The cases are taken from the unit tests of the ClassCAD part API
// (PartAPITest_v1). In most of them the profile is drawn in the XY plane and the path in the XZ plane.

type Api = BuerliCadFacade['api']['v1']
type Build = (api: Api, part: ObjectID) => Promise<void>

// Everything the current option has created. It is deleted when another option is chosen.
let created: ObjectID[] = []
let createdExpressions: string[] = []

const keep = async (feature: Promise<ObjectID>) => {
  const id = await feature
  created.push(id)
  return id
}

const removeCreated = async (api: Api, part: ObjectID) => {
  const ids = created.filter(id => id).reverse()
  created = []
  for (const id of ids) {
    await api.part.deleteFeature({ ids: [id] })
  }
  if (createdExpressions.length > 0) {
    await api.part.deleteExpression({ id: part, toDelete: createdExpressions })
    createdExpressions = []
  }
}

// Position in a sketch on the XZ plane (work plane with the normal {0, 1, 0}) which corresponds to the global
// position {x, 0, z}: the x-axis of such a sketch is the global x-axis, its y-axis the negative global z-axis.
const xz = (x: number, z: number) => ({ x, y: -z, z: 0 })

const xyPlane = (api: Api, part: ObjectID) =>
  keep(api.part.workPlane({ id: part, position: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 } }))

const xzPlane = (api: Api, part: ObjectID) =>
  keep(api.part.workPlane({ id: part, position: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } }))

// A sketch with a circle around the origin
const circleSketch = async (api: Api, part: ObjectID, plane: ObjectID, radius: number, name = 'Profile') => {
  const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name }))
  await api.sketch.circle({ id: sketch, centerPos: { x: 0, y: 0, z: 0 }, radius })
  return sketch
}

// A path with a corner: 40 up and 40 to the right
const cornerPath = async (api: Api, part: ObjectID, plane: ObjectID) => {
  const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name: 'Path' }))
  await api.sketch.line({ id: sketch, startPos: xz(0, 0), endPos: xz(0, 40) })
  await api.sketch.line({ id: sketch, startPos: xz(0, 40), endPos: xz(40, 40) })
  return sketch
}

// testSweep: a circle is swept along a path with a corner, which results in a mitred rod
const mitredRod = async (api: Api, part: ObjectID) => {
  const profilePlane = await xyPlane(api, part)
  const pathPlane = await xzPlane(api, part)
  const profile = await circleSketch(api, part, profilePlane, 5)
  const path = await cornerPath(api, part, pathPlane)
  const sweep = await keep(api.part.sweep({ id: part, profile: [profile], path: [path] }))
  return { sweep, pathPlane }
}

// testSweepThin: an L of two sketch lines, swept along a line of 50
const angleSection = async (api: Api, part: ObjectID) => {
  const profilePlane = await xyPlane(api, part)
  const pathPlane = await xzPlane(api, part)
  const profile = await keep(api.part.sketch({ id: part, planeId: profilePlane, name: 'Profile' }))
  await api.sketch.line({ id: profile, startPos: { x: 0, y: 0, z: 0 }, endPos: { x: 20, y: 0, z: 0 } })
  await api.sketch.line({ id: profile, startPos: { x: 20, y: 0, z: 0 }, endPos: { x: 20, y: 10, z: 0 } })
  const path = await keep(api.part.sketch({ id: part, planeId: pathPlane, name: 'Path' }))
  await api.sketch.line({ id: path, startPos: xz(0, 0), endPos: xz(0, 50) })
  // A wall of 2 on the inside of the L. Seen from above, thickness1 is on the left of the profile.
  // The thickness may be an expression.
  return keep(api.part.sweep({ id: part, name: 'Angle', profile: [profile], path: [path], thickness1: '1 + 1' }))
}

// testSweepTwistAndScale: a rectangle of 10 x 6, swept along a line of 40 and twisted by 90 degrees
const twistedBar = async (api: Api, part: ObjectID) => {
  const profilePlane = await xyPlane(api, part)
  const pathPlane = await xzPlane(api, part)
  const profile = await keep(api.part.sketch({ id: part, planeId: profilePlane, name: 'Profile' }))
  const lines = await api.sketch.rectangle({
    id: profile,
    startPos: { x: -5, y: -3, z: 0 },
    endPos: { x: 5, y: 3, z: 0 },
  })
  const path = await keep(api.part.sketch({ id: part, planeId: pathPlane, name: 'Path' }))
  const pathLine = (await api.sketch.line({ id: path, startPos: xz(0, 0), endPos: xz(0, 40) })) as ObjectID
  return keep(api.part.sweep({ id: part, name: 'Bar', profile: lines, path: [pathLine], twistAngle: Math.PI / 2 }))
}

// testSweep3: a box of 40 x 30 x 20 with its min corner at the origin. Three edges of its top face form the path: the
// edge at the front, at the right and at the back. The profile is one of two shapes of a sketch far away from the box,
// so it is moved to the path.
const alongBoxEdges = async (api: Api, part: ObjectID) => {
  const box = await keep(api.part.box({ id: part, length: 40, width: 30, height: 20 }))
  const { lines: edges } = await api.part.getGeometryIds({
    id: part,
    lines: [{ pos: { x: 20, y: 0, z: 20 } }, { pos: { x: 40, y: 15, z: 20 } }, { pos: { x: 20, y: 30, z: 20 } }],
  })
  const path = await keep(api.part.compositeCurve({ id: part, references: edges }))
  const plane = await xyPlane(api, part)
  const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name: 'Shapes' }))
  const circle = (await api.sketch.circle({ id: sketch, centerPos: { x: 200, y: -100, z: 0 }, radius: 2 })) as ObjectID
  const rectangle = await api.sketch.rectangle({
    id: sketch,
    startPos: { x: 210, y: -102, z: 0 },
    endPos: { x: 216, y: -98, z: 0 },
  })
  // The circle is moved to the path and turned perpendicular to it, so its center follows the edges of the box
  const sweep = await keep(
    api.part.sweep({ id: part, name: 'Pipe', profile: [circle], path: [path], moveProfileToPath: true }),
  )
  return { box, sweep, rectangle }
}

const builds: Record<string, Build> = {
  // testSweep: two cylinders which are cut at the mitre plane of the corner, volume = PI * 5^2 * (40 + 40) = 6283.2
  'Circle along a path with a corner': async (api, part) => {
    await mitredRod(api, part)
  },

  // testSweep: without caps the result is a sheet of 2 faces (no volume)
  'Circle along a path with a corner, without caps (sheet)': async (api, part) => {
    const { sweep } = await mitredRod(api, part)
    await api.part.openFeature({ id: sweep })
    await api.part.updateSweep({ id: sweep, capEnds: false })
    await api.part.closeFeature({ id: sweep })
  },

  // testSweep: the path is replaced by a single line which is not perpendicular to the profile. The profile keeps its
  // angle to the path, so the result is an oblique cylinder: volume = PI * 5^2 * 30 = 2356.2
  'Circle along an oblique line (path replaced)': async (api, part) => {
    const { sweep, pathPlane } = await mitredRod(api, part)
    const path2 = await keep(api.part.sketch({ id: part, planeId: pathPlane, name: 'Path2' }))
    await api.sketch.line({ id: path2, startPos: xz(0, 0), endPos: xz(30, 30) })
    await api.part.openFeature({ id: sweep })
    await api.part.updateSweep({ id: sweep, path: [path2], capEnds: true })
    await api.part.closeFeature({ id: sweep })
  },

  // testSweepOpenProfile: an arc is swept along a path with a corner, which results in a sheet also with capped ends
  // (2 faces, no volume). With a closed profile the same feature is the solid of the first option.
  'Open profile (sheet)': async (api, part) => {
    const profilePlane = await xyPlane(api, part)
    const pathPlane = await xzPlane(api, part)
    const profile = await keep(api.part.sketch({ id: part, planeId: profilePlane, name: 'Profile' }))
    await api.sketch.arcBy3Points({
      id: profile,
      startPos: { x: -5, y: 0, z: 0 },
      midPos: { x: 0, y: 3, z: 0 },
      endPos: { x: 5, y: 0, z: 0 },
    })
    const path = await cornerPath(api, part, pathPlane)
    await keep(api.part.sweep({ id: part, profile: [profile], path: [path] }))
  },

  // testSweepThin: a wall of 2 on the inside of the L, volume = (20 * 2 + 8 * 2) * 50 = 2800
  'Thin sweep: wall on the inside (thickness1)': async (api, part) => {
    await angleSection(api, part)
  },

  // testSweepThin: a wall of 2 on the outside of the L, volume = (22 * 2 + 10 * 2) * 50 = 3200
  'Thin sweep: wall on the outside (thickness2)': async (api, part) => {
    const sweep = await angleSection(api, part)
    await api.part.openFeature({ id: sweep })
    await api.part.updateSweep({ id: sweep, thickness1: 0, thickness2: 2 })
    await api.part.closeFeature({ id: sweep })
  },

  // testSweepThin: a fillet of radius 1 at the inner edge of the wall, which runs in z-direction through {18, 2, 25}.
  // It is no edge of the profile but the track of the point where the offset curves of the two lines meet. A thicker
  // wall (3 inside, 1 outside) moves the edge to {17, 3}, the fillet stays at it.
  // Volume = (20 * 3 + 7 * 3 + 21 + 10) * 50 + (1 - PI / 4) * 50 = 5610.7
  'Thin sweep: fillet follows the wall thickness': async (api, part) => {
    const sweep = await angleSection(api, part)
    const { lines } = await api.part.getGeometryIds({ id: part, lines: [{ pos: { x: 18, y: 2, z: 25 } }] })
    await keep(api.part.fillet({ id: part, references: lines, radius: 1 }))
    await api.part.openFeature({ id: sweep })
    await api.part.updateSweep({ id: sweep, thickness1: 3, thickness2: 1 })
    await api.part.closeFeature({ id: sweep })
  },

  // testSweep2: a rectangle of 10 x 6 along the path with a corner (two prisms which are cut at the mitre plane) and
  // a fillet of radius 3 at the outer edge of the corner. Then the profile is moved down by 10: the sweep starts at
  // the profile, so it moves with it, and the fillet is still at the same edge.
  // Volume = 60 * 80 - (1 - PI / 4) * 3^2 * 6 = 4788.4
  'Rectangle along a corner, fillet, profile moved': async (api, part) => {
    const profilePlane = await xyPlane(api, part)
    const pathPlane = await xzPlane(api, part)
    const profile = await keep(api.part.sketch({ id: part, planeId: profilePlane, name: 'Profile' }))
    await api.sketch.rectangle({
      id: profile,
      startPos: { x: 0, y: 0, z: 0 },
      endPos: { x: 5, y: 3, z: 0 },
      isCentered: true,
    })
    const path = await cornerPath(api, part, pathPlane)
    await keep(api.part.sweep({ id: part, name: 'Rail', profile: [profile], path: [path] }))
    const { lines } = await api.part.getGeometryIds({ id: part, lines: [{ pos: { x: -5, y: 0, z: 45 } }] })
    await keep(api.part.fillet({ id: part, references: lines, radius: 3 }))
    await api.part.openFeature({ id: profilePlane })
    await api.part.updateWorkPlane({ id: profilePlane, position: { x: 0, y: 0, z: -10 } })
    await api.part.closeFeature({ id: profilePlane })
  },

  // testSweepReferences: only the referenced curves of the two sketches are used. First the rectangle is swept along
  // two of the three lines of the path (volume 60 * 80 = 4800) and the outer edge of the corner gets a fillet of
  // radius 3. Then the right side of the profile is replaced by a triangle and the path starts with the third line,
  // the curves are passed in another order as well. The path now runs through the profile, so the profile is swept
  // to both of its ends. The fillet stays at the outer edge of the corner.
  // Volume = 60 * 100 + 9 * (100 - 2 * 6) - (1 - PI / 4) * 3^2 * 6 = 6780.4
  'Selected curves of profile and path, changed with a fillet': async (api, part) => {
    const profilePlane = await xyPlane(api, part)
    const pathPlane = await xzPlane(api, part)
    const profile = await keep(api.part.sketch({ id: part, planeId: profilePlane, name: 'Profile' }))
    // The lines of the rectangle: bottom, right, top and left (at x = -5)
    const lines = await api.sketch.rectangle({
      id: profile,
      startPos: { x: -5, y: -3, z: 0 },
      endPos: { x: 5, y: 3, z: 0 },
    })
    // Two lines which replace the right side of the rectangle by a triangle
    const bump1 = (await api.sketch.line({
      id: profile,
      startPos: { x: 5, y: -3, z: 0 },
      endPos: { x: 8, y: 0, z: 0 },
    })) as ObjectID
    const bump2 = (await api.sketch.line({
      id: profile,
      startPos: { x: 8, y: 0, z: 0 },
      endPos: { x: 5, y: 3, z: 0 },
    })) as ObjectID
    const path = await keep(api.part.sketch({ id: part, planeId: pathPlane, name: 'Path' }))
    const pathPre = (await api.sketch.line({ id: path, startPos: xz(0, -20), endPos: xz(0, 0) })) as ObjectID
    const pathUp = (await api.sketch.line({ id: path, startPos: xz(0, 0), endPos: xz(0, 40) })) as ObjectID
    const pathRight = (await api.sketch.line({ id: path, startPos: xz(0, 40), endPos: xz(40, 40) })) as ObjectID

    const sweep = await keep(api.part.sweep({ id: part, name: 'Rail', profile: lines, path: [pathUp, pathRight] }))
    const { lines: edges } = await api.part.getGeometryIds({ id: part, lines: [{ pos: { x: -5, y: 0, z: 45 } }] })
    await keep(api.part.fillet({ id: part, references: edges, radius: 3 }))

    await api.part.openFeature({ id: sweep })
    await api.part.updateSweep({
      id: sweep,
      profile: [bump1, bump2, lines[2], lines[3], lines[0]],
      path: [pathRight, pathUp, pathPre],
    })
    await api.part.closeFeature({ id: sweep })
  },

  // testSweepTwistAndScale: a bar which is twisted by 90 degrees, volume = 60 * 40 = 2400
  'Twisted bar (twistAngle)': async (api, part) => {
    await twistedBar(api, part)
  },

  // testSweepTwistAndScale: the twist angle (PI) and the scale (0.5) are controlled by expressions,
  // volume = 60 * 40 * (1 + 0.5 + 0.5^2) / 3 = 1400
  'Twisted and tapered bar (twistAngle and scale by expressions)': async (api, part) => {
    const sweep = await twistedBar(api, part)
    await api.part.expression({
      id: part,
      toCreate: [
        { name: 'twist', value: Math.PI },
        { name: 'taper', value: 0.5 },
      ],
    })
    createdExpressions = ['twist', 'taper']
    await api.part.openFeature({ id: sweep })
    await api.part.updateSweep({ id: sweep, twistAngle: '@expr.twist', scale: '@expr.taper' })
    await api.part.closeFeature({ id: sweep })
  },

  // testSweepTwistAndScale: a fillet of radius 0.5 at the edge of the end face which originates from the right line
  // of the profile. With another twist angle (60 degrees) and another scale (0.8) the edge moves, the fillet stays at
  // it. Volume = 60 * 40 * (1 + 0.8 + 0.8^2) / 3 = 1952, less about (1 - PI / 4) * 0.5^2 * 6 * 0.8 = 0.26 of the fillet
  'Twisted and tapered bar, fillet follows the end face': async (api, part) => {
    const sweep = await twistedBar(api, part)
    await api.part.openFeature({ id: sweep })
    await api.part.updateSweep({ id: sweep, twistAngle: Math.PI, scale: 0.5 })
    await api.part.closeFeature({ id: sweep })
    // The right line of the profile (x = 5) ends up at x = -2.5 after half a turn and half as large
    const { lines } = await api.part.getGeometryIds({ id: part, lines: [{ pos: { x: -2.5, y: 0, z: 40 } }] })
    await keep(api.part.fillet({ id: part, name: 'EndFillet', references: lines, radius: 0.5 }))
    await api.part.openFeature({ id: sweep })
    await api.part.updateSweep({ id: sweep, twistAngle: Math.PI / 3, scale: 0.8 })
    await api.part.closeFeature({ id: sweep })
  },

  // testSweep3: a circle of radius 2 along three edges of a box, volume of the sweep = PI * 2^2 * (2 * 40 + 30) = 1382.3
  // (the part with the box of 24000: 25382.3)
  'Along the edges of a box (composite curve, moveProfileToPath)': async (api, part) => {
    await alongBoxEdges(api, part)
  },

  // testSweep3: the rectangle of 6 x 4 of the same sketch instead of the circle. Its plane is turned by the smallest
  // possible angle, so its side of length 4 stays horizontal. Then the box becomes longer, the path and the sweep
  // follow. Volume of the sweep = 24 * (2 * 60 + 30) = 3600 (the part with the box of 36000: 39600)
  'Along the edges of a box, other profile, box changed': async (api, part) => {
    const { box, sweep, rectangle } = await alongBoxEdges(api, part)
    await api.part.openFeature({ id: sweep })
    await api.part.updateSweep({ id: sweep, profile: rectangle })
    await api.part.closeFeature({ id: sweep })
    await api.part.openFeature({ id: box })
    await api.part.updateBox({ id: box, length: 60 })
    await api.part.closeFeature({ id: box })
  },

  // testCurveFeaturesAsRailAndPath: the path is a 3d polyline with a rounded corner (30 straight, a quarter circle of
  // radius 10, 30 straight), referenced by a composite curve. Volume = PI * 3^2 * (60 + PI / 2 * 10) = 2140.6
  'Along a 3d polyline with a rounded corner': async (api, part) => {
    const plane = await xyPlane(api, part)
    const profile = await circleSketch(api, part, plane, 3)
    const polyline = await keep(
      api.part.advancedPolyline3d({
        id: part,
        name: 'PathPolyline',
        pld: [
          { xa: 0, ya: 0, za: 0 },
          { xa: 0, ya: 0, za: 40, r: 10 },
          { xa: 40, ya: 0, za: 40 },
        ],
      }),
    )
    const path = await keep(api.part.compositeCurve({ id: part, name: 'Path', references: [polyline] }))
    await keep(api.part.sweep({ id: part, profile: [profile], path: [path] }))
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
  createdExpressions = []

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
    await removeCreated(model.api.v1, productId)
    await builds[params.values[0]]?.(model.api.v1, productId)
  }
  return productId
}

export default { create, update, paramsMap }
