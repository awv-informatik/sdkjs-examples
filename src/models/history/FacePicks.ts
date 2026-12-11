import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// Faces and edges of bodies picked directly as profile, path or rail of extrusion, revolve, twist, sweep, pipe and
// loft: no sketch, no work plane and no composite curve in between. A face stands for the edges of its loops, an edge
// for its curve. The features follow the bodies when they change.
// The cases are taken from the unit tests of the ClassCAD part API (PartAPITest_v1.testBrepPick*).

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

// A sketch on a plane parallel to the XY plane at the height z
const sketchAt = async (api: Api, part: ObjectID, z: number, name: string) => {
  const plane = await keep(api.part.workPlane({ id: part, position: pt([0, 0, z]), normal: pt([0, 0, 1]) }))
  return keep(api.part.sketch({ id: part, planeId: plane, name }))
}

// The lines of a closed polygon in a sketch
const polygon = async (api: Api, sketch: ObjectID, corners: [number, number][]) => {
  for (let i = 0; i < corners.length; i++) {
    const [a, b] = [corners[i], corners[(i + 1) % corners.length]]
    await api.sketch.line({ id: sketch, startPos: pt([a[0], a[1], 0]), endPos: pt([b[0], b[1], 0]) })
  }
}

// A block from (x0, y0, z0) to (x1, y1, z0 + height): a sketch with a rectangle which is extruded
const block = async (
  api: Api,
  part: ObjectID,
  name: string,
  [x0, y0, z0]: P,
  [x1, y1]: [number, number],
  height: number,
) => {
  const sketch = await sketchAt(api, part, z0, name + ' sketch')
  await polygon(api, sketch, [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ])
  return keep(api.part.extrusion({ id: part, name, references: [sketch], limit1: 0, limit2: height }))
}

// The planar face / the straight edge of a body at a position
const faceAt = async (api: Api, part: ObjectID, position: P) => {
  const { planes } = await api.part.getGeometryIds({ id: part, planes: [{ positions: [pt(position)] }] })
  return planes[0] as ObjectID
}
const edgeAt = async (api: Api, part: ObjectID, position: P) => {
  const { lines } = await api.part.getGeometryIds({ id: part, lines: [{ pos: pt(position) }] })
  return lines[0] as ObjectID
}

// A block 20 x 20 x 10 on the XY plane and a plate 60 x 60 x 8 which is 50 above it
const blockAndPlate = async (api: Api, part: ObjectID, shift: [number, number] = [0, 0]) => {
  const small = await block(api, part, 'Block', [-10, -10, 0], [10, 10], 10)
  const [dx, dy] = shift
  const big = await block(api, part, 'Plate', [-30 + dx, -30 + dy, 60], [30 + dx, 30 + dy], 8)
  return { small, big }
}

const builds: { [name: string]: Build } = {
  // testBrepPickLoft: the loft is the frustum of a pyramid, volume 50 / 3 * (400 + 3600 + 1200) = 86667.
  // A fillet on a side edge of the loft follows when the block changes.
  'Loft: between two faces': async (api, part) => {
    await blockAndPlate(api, part)
    await keep(
      api.part.loft({
        id: part,
        profiles: [[await faceAt(api, part, [0, 0, 10])], [await faceAt(api, part, [0, 0, 60])]],
      }),
    )
    await keep(api.part.fillet({ id: part, references: [await edgeAt(api, part, [20, 20, 35])], radius: 3 }))
  },

  // testBrepPickLoftTangent: the loft continues the side faces of both bodies tangentially with the magnitude 2
  'Loft: between two faces, tangent to the bodies': async (api, part) => {
    await blockAndPlate(api, part, [15, 10])
    const sides = async (positions: P[]) => Promise.all(positions.map(p => faceAt(api, part, p)))
    await keep(
      api.part.loft({
        id: part,
        profiles: [[await faceAt(api, part, [0, 0, 10])], [await faceAt(api, part, [15, 10, 60])]],
        startTangentFaces: await sides([
          [10, 0, 5],
          [0, 10, 5],
          [-10, 0, 5],
          [0, -10, 5],
        ]),
        endTangentFaces: await sides([
          [45, 10, 64],
          [15, 40, 64],
          [-15, 10, 64],
          [15, -20, 64],
        ]),
        startMagnitude: 2,
        endMagnitude: 2,
      }),
    )
  },

  // testBrepPickLoftTangent: a profile of sketch curves and a profile which is a face
  'Loft: from a sketch to a face': async (api, part) => {
    await block(api, part, 'Block', [-10, -10, 0], [10, 10], 10)
    const sketch = await sketchAt(api, part, -40, 'Circle')
    await api.sketch.circle({ id: sketch, centerPos: pt([0, 0, 0]), radius: 5 })
    await keep(api.part.loft({ id: part, profiles: [[sketch], [await faceAt(api, part, [0, 0, 0])]] }))
  },

  // testBrepPickCircle: the top face of a cylinder and the bottom face of a plate
  'Loft: from a round face to a square face': async (api, part) => {
    const sketch = await sketchAt(api, part, 0, 'Circle')
    await api.sketch.circle({ id: sketch, centerPos: pt([0, 0, 0]), radius: 8 })
    await keep(api.part.extrusion({ id: part, name: 'Cylinder', references: [sketch], limit1: 0, limit2: 10 }))
    await block(api, part, 'Plate', [-30, -30, 60], [30, 30], 8)
    await keep(
      api.part.loft({
        id: part,
        profiles: [[await faceAt(api, part, [0, 0, 10])], [await faceAt(api, part, [0, 0, 60])]],
      }),
    )
  },

  // testBrepPickRails: two vertical edges of the guide are the rails; the loft is the straight block, volume 20000
  'Loft: between two faces along edges (rails)': async (api, part) => {
    await block(api, part, 'A', [-10, -10, 0], [10, 10], 10)
    await block(api, part, 'B', [-10, -10, 60], [10, 10], 10)
    await block(api, part, 'Guide', [10, -10, 10], [30, 10], 50)
    await keep(
      api.part.loft({
        id: part,
        profiles: [[await faceAt(api, part, [0, 0, 10])], [await faceAt(api, part, [0, 0, 60])]],
        rails: [[await edgeAt(api, part, [10, -10, 35])], [await edgeAt(api, part, [10, 10, 35])]],
      }),
    )
  },

  // The twisted link: two lugs which are turned against each other by 90 degrees. The loft takes the end faces of the
  // lugs as profiles and four bridging curves between the edges of the lugs as rails. No profile sketch, no work
  // plane and no composite curve are needed: 2 sketches, 2 extrusions, 4 bridging curves, 1 loft.
  'Loft: twisted link (faces as profiles, bridging curves as rails)': async (api, part) => {
    // the flat lug: z = 0..6, x = -75..-20
    const sketchA = await sketchAt(api, part, 0, 'LugA sketch')
    await api.sketch.line({ id: sketchA, startPos: pt([-60, 15, 0]), endPos: pt([-20, 15, 0]) })
    await api.sketch.line({ id: sketchA, startPos: pt([-20, 15, 0]), endPos: pt([-20, -15, 0]) })
    await api.sketch.line({ id: sketchA, startPos: pt([-20, -15, 0]), endPos: pt([-60, -15, 0]) })
    await api.sketch.arcBy3Points({
      id: sketchA,
      startPos: pt([-60, -15, 0]),
      midPos: pt([-75, 0, 0]),
      endPos: pt([-60, 15, 0]),
    })
    await api.sketch.circle({ id: sketchA, centerPos: pt([-60, 0, 0]), radius: 8 })
    await keep(api.part.extrusion({ id: part, name: 'LugA', references: [sketchA], limit1: 0, limit2: 6 }))
    // the upright lug: y = -3..3, z = -12..18. In a sketch on a plane with the normal {0, 1, 0} the x-axis is the
    // global x-axis and the y-axis the negative global z-axis.
    const planeB = await keep(api.part.workPlane({ id: part, position: pt([0, -3, 0]), normal: pt([0, 1, 0]) }))
    const sketchB = await keep(api.part.sketch({ id: part, planeId: planeB, name: 'LugB sketch' }))
    await api.sketch.line({ id: sketchB, startPos: pt([60, -18, 0]), endPos: pt([20, -18, 0]) })
    await api.sketch.line({ id: sketchB, startPos: pt([20, -18, 0]), endPos: pt([20, 12, 0]) })
    await api.sketch.line({ id: sketchB, startPos: pt([20, 12, 0]), endPos: pt([60, 12, 0]) })
    await api.sketch.arcBy3Points({
      id: sketchB,
      startPos: pt([60, 12, 0]),
      midPos: pt([75, -3, 0]),
      endPos: pt([60, -18, 0]),
    })
    await api.sketch.circle({ id: sketchB, centerPos: pt([60, -3, 0]), radius: 8 })
    await keep(api.part.extrusion({ id: part, name: 'LugB', references: [sketchB], limit1: 0, limit2: 6 }))
    // Each long edge of the flat lug is bridged to the long edge of the upright lug which lies a quarter turn further
    const pairs: [P, P][] = [
      [
        [-40, 15, 6],
        [40, -3, 18],
      ],
      [
        [-40, 15, 0],
        [40, 3, 18],
      ],
      [
        [-40, -15, 6],
        [40, -3, -12],
      ],
      [
        [-40, -15, 0],
        [40, 3, -12],
      ],
    ]
    const rails: ObjectID[] = []
    for (const [i, [a, b]] of pairs.entries()) {
      const references = [await edgeAt(api, part, a), await edgeAt(api, part, b)]
      rails.push(
        await keep(
          api.part.bridgingCurve({
            id: part,
            name: 'Rail' + (i + 1),
            references,
            continuity1: 'G1',
            continuity2: 'G1',
          }),
        ),
      )
    }
    await keep(
      api.part.loft({
        id: part,
        name: 'Transition',
        profiles: [[await faceAt(api, part, [-20, 0, 3])], [await faceAt(api, part, [20, 0, 3])]],
        rails,
      }),
    )
  },

  // testBrepPickExtrusion: the top face of a block is extruded by 5 (away from the body), a fillet follows
  'Extrusion: of a face': async (api, part) => {
    await block(api, part, 'Block', [-10, -10, 0], [10, 10], 10)
    await keep(
      api.part.extrusion({
        id: part,
        name: 'Boss',
        references: [await faceAt(api, part, [0, 0, 10])],
        limit1: 0,
        limit2: 5,
      }),
    )
    await keep(api.part.fillet({ id: part, references: [await edgeAt(api, part, [10, 10, 12.5])], radius: 2 }))
  },

  // testBrepPickHole: the face has two loops, the extrusion keeps the hole
  'Extrusion: of a face with a hole': async (api, part) => {
    const sketch = await sketchAt(api, part, 0, 'Plate sketch')
    await polygon(api, sketch, [
      [-10, -10],
      [10, -10],
      [10, 10],
      [-10, 10],
    ])
    await api.sketch.circle({ id: sketch, centerPos: pt([0, 0, 0]), radius: 4 })
    await keep(api.part.extrusion({ id: part, name: 'Plate', references: [sketch], limit1: 0, limit2: 10 }))
    await keep(
      api.part.extrusion({
        id: part,
        name: 'Boss',
        references: [await faceAt(api, part, [8, 8, 10])],
        limit1: 0,
        limit2: 5,
      }),
    )
  },

  // testBrepPickBoolean: the extrusion of the face is united with the body of the face
  'Extrusion: of a face, united with its body': async (api, part) => {
    const small = await block(api, part, 'Block', [-10, -10, 0], [10, 10], 10)
    await keep(
      api.part.extrusion({
        id: part,
        name: 'Boss',
        references: [await faceAt(api, part, [10, 0, 5])],
        limit1: 0,
        limit2: 15,
        boolean: { targets: [small], type: 'UNION' },
      }),
    )
  },

  // testBrepPickExtrusion: four edges instead of the face
  'Extrusion: of four edges': async (api, part) => {
    await block(api, part, 'Block', [-10, -10, 0], [10, 10], 10)
    const references = [
      await edgeAt(api, part, [10, 0, 0]),
      await edgeAt(api, part, [0, 10, 0]),
      await edgeAt(api, part, [-10, 0, 0]),
      await edgeAt(api, part, [0, -10, 0]),
    ]
    await keep(api.part.extrusion({ id: part, name: 'Foot', references, limit1: 0, limit2: 5 }))
  },

  // testBrepPickChain: the top face of an extruded face is extruded again
  'Extrusion: chain of extruded faces': async (api, part) => {
    await block(api, part, 'Block', [-10, -10, 0], [10, 10], 10)
    await keep(
      api.part.extrusion({
        id: part,
        name: 'First',
        references: [await faceAt(api, part, [0, 0, 10])],
        limit1: 0,
        limit2: 6,
      }),
    )
    await keep(
      api.part.extrusion({
        id: part,
        name: 'Second',
        references: [await faceAt(api, part, [0, 0, 16])],
        limit1: 0,
        limit2: 4,
      }),
    )
    await keep(api.part.fillet({ id: part, references: [await edgeAt(api, part, [10, 10, 18])], radius: 2 }))
  },

  // testBrepPickRounded: the block has fillets on its vertical edges, its top face has eight edges
  'Extrusion and loft: of the face of a rounded block': async (api, part) => {
    await blockAndPlate(api, part)
    const corners: P[] = [
      [10, 10, 5],
      [-10, 10, 5],
      [-10, -10, 5],
      [10, -10, 5],
    ]
    const references = await Promise.all(corners.map(p => edgeAt(api, part, p)))
    await keep(api.part.fillet({ id: part, name: 'Corners', references, radius: 4 }))
    await keep(
      api.part.loft({
        id: part,
        profiles: [[await faceAt(api, part, [0, 0, 10])], [await faceAt(api, part, [0, 0, 60])]],
      }),
    )
    await keep(
      api.part.extrusion({
        id: part,
        name: 'Foot',
        references: [await faceAt(api, part, [0, 0, 0])],
        limit1: 0,
        limit2: 5,
      }),
    )
  },

  // testBrepPickRevolve: the side face (20 x 10) of a block is revolved around one of its own edges: a cylinder
  'Revolve: of a face around its edge': async (api, part) => {
    await block(api, part, 'Block', [-10, -10, 0], [10, 10], 10)
    await keep(
      api.part.revolve({
        id: part,
        references: [await faceAt(api, part, [10, 0, 5])],
        axisIds: [await edgeAt(api, part, [10, 10, 5])],
        endAngle: Math.PI,
      }),
    )
  },

  // testBrepPickTwist: the top face of a block is twisted by a quarter turn over 20
  'Twist: of a face': async (api, part) => {
    await block(api, part, 'Block', [-10, -10, 0], [10, 10], 10)
    await keep(
      api.part.twist({
        id: part,
        references: [await faceAt(api, part, [0, 0, 10])],
        limit2: 20,
        twistAngle: Math.PI / 2,
      }),
    )
  },

  // testBrepPickSweep: the top face of a block along the vertical edge of a column
  'Sweep: of a face along an edge': async (api, part) => {
    await block(api, part, 'Block', [-10, -10, 0], [10, 10], 10)
    await block(api, part, 'Column', [40, 0, 10], [50, 10], 50)
    await keep(
      api.part.sweep({
        id: part,
        profile: [await faceAt(api, part, [0, 0, 10])],
        path: [await edgeAt(api, part, [40, 0, 35])],
        moveProfileToPath: true,
      }),
    )
  },

  // testBrepPickPipe: a pipe along the vertical edge of a column
  'Pipe: along an edge': async (api, part) => {
    await block(api, part, 'Column', [40, 0, 10], [50, 10], 50)
    await keep(api.part.pipe({ id: part, path: [await edgeAt(api, part, [40, 0, 35])], diameter: 4 }))
  },

  // The path is a face: the pipe runs around the outline of the top face of a rounded plate
  'Pipe: around the outline of a face': async (api, part) => {
    await block(api, part, 'Plate', [-30, -20, 0], [30, 20], 6)
    const corners: P[] = [
      [30, 20, 3],
      [-30, 20, 3],
      [-30, -20, 3],
      [30, -20, 3],
    ]
    const references = await Promise.all(corners.map(p => edgeAt(api, part, p)))
    await keep(api.part.fillet({ id: part, name: 'Corners', references, radius: 8 }))
    await keep(api.part.pipe({ id: part, name: 'Rim', path: [await faceAt(api, part, [0, 0, 6])], diameter: 3 }))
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
