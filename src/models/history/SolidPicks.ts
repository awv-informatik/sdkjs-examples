import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// Loft, sweep and pipe of the solid API with faces and edges of solids as profile, path and rail. The faces and edges
// are found with the brep API (getFaces, getEdges with getInfo). A face stands for the edges of its loops.
// Nothing is referenced here: the solid API calculates once, there is no history to update.

type Api = BuerliCadFacade['api']['v1']
type Build = (api: Api, ei: ObjectID) => Promise<void>
type P = [number, number, number]
type FaceInfo = {
  id: ObjectID
  position: { x: number; y: number; z: number }
  normal: { x: number; y: number; z: number }
}
type EdgeInfo = { id: ObjectID; mid: { x: number; y: number; z: number } }

// Everything the current option has created. It is deleted when another option is chosen.
let created: ObjectID[] = []

const removeCreated = async (api: Api) => {
  const ids = created.filter(id => id).reverse()
  created = []
  for (const id of ids) {
    await api.part.deleteFeature({ ids: [id] })
  }
}

const dot = (a: { x: number; y: number; z: number }, b: P) => a.x * b[0] + a.y * b[1] + a.z * b[2]

// The face of a solid whose normal points in the given direction; of several the outermost one
const face = async (api: Api, solid: ObjectID, direction: P) => {
  const [faces] = (await api.brep.getFaces({ ids: [solid], getInfo: true })) as unknown as FaceInfo[][]
  const candidates = faces.filter(f => f.normal && dot(f.normal, direction) > 0.999)
  return candidates.reduce((best, f) => (dot(f.position, direction) > dot(best.position, direction) ? f : best)).id
}

// The edge of a solid whose mid point is closest to the given position
const edge = async (api: Api, solid: ObjectID, position: P) => {
  const [edges] = (await api.brep.getEdges({ ids: [solid], getInfo: true })) as unknown as EdgeInfo[][]
  const distance = (e: EdgeInfo) => Math.hypot(e.mid.x - position[0], e.mid.y - position[1], e.mid.z - position[2])
  return edges.filter(e => e.mid).reduce((best, e) => (distance(e) < distance(best) ? e : best)).id
}

// A box around the given center
const box = (api: Api, ei: ObjectID, size: P, center: P) =>
  api.solid.box({ id: ei, length: size[0], width: size[1], height: size[2], translation: center })

const blockAndPlate = async (api: Api, ei: ObjectID, shift: [number, number] = [0, 0]) => {
  const small = await box(api, ei, [20, 20, 10], [0, 0, 5])
  const big = await box(api, ei, [60, 60, 8], [shift[0], shift[1], 64])
  return { small, big }
}

const builds: { [name: string]: Build } = {
  // The frustum of a pyramid between the top face of the block and the bottom face of the plate:
  // 50 / 3 * (400 + 3600 + 1200) = 86667
  'Loft: between two faces': async (api, ei) => {
    const { small, big } = await blockAndPlate(api, ei)
    await api.solid.loft({
      id: ei,
      profiles: [await face(api, small, [0, 0, 1]), await face(api, big, [0, 0, -1])],
    })
  },

  // The loft continues the side faces of both solids tangentially. This is the case which needs the faces as
  // profiles: the profile has to lie on the edges of the tangent faces.
  'Loft: between two faces, tangent to the solids': async (api, ei) => {
    const { small, big } = await blockAndPlate(api, ei, [15, 10])
    const sides: P[] = [
      [1, 0, 0],
      [0, 1, 0],
      [-1, 0, 0],
      [0, -1, 0],
    ]
    await api.solid.loft({
      id: ei,
      profiles: [await face(api, small, [0, 0, 1]), await face(api, big, [0, 0, -1])],
      startTangentFaces: await Promise.all(sides.map(d => face(api, small, d))),
      endTangentFaces: await Promise.all(sides.map(d => face(api, big, d))),
      startMagnitude: 2,
      endMagnitude: 2,
    })
  },

  // A profile of the curve API and a profile which is a face
  'Loft: from a circle (curve API) to a face': async (api, ei) => {
    const small = await box(api, ei, [20, 20, 10], [0, 0, 5])
    const shape = await api.curve.shape({ id: ei })
    await api.curve.circle({ id: shape, centerPos: [0, 0, -40], radius: 5 })
    await api.solid.loft({ id: ei, profiles: [shape, await face(api, small, [0, 0, -1])] })
  },

  'Loft: from a round face to a square face': async (api, ei) => {
    const cylinder = await api.solid.cylinder({ id: ei, height: 10, diameter: 16, translation: [0, 0, 5] })
    const big = await box(api, ei, [60, 60, 8], [0, 0, 64])
    await api.solid.loft({
      id: ei,
      profiles: [await face(api, cylinder, [0, 0, 1]), await face(api, big, [0, 0, -1])],
    })
  },

  // Two vertical edges of the guide are the rails: the loft is the straight block, 20 * 20 * 50 = 20000
  'Loft: between two faces along edges (rails)': async (api, ei) => {
    const a = await box(api, ei, [20, 20, 10], [0, 0, 5])
    const b = await box(api, ei, [20, 20, 10], [0, 0, 65])
    const guide = await box(api, ei, [20, 20, 50], [20, 0, 35])
    await api.solid.loft({
      id: ei,
      profiles: [await face(api, a, [0, 0, 1]), await face(api, b, [0, 0, -1])],
      rails: [await edge(api, guide, [10, -10, 35]), await edge(api, guide, [10, 10, 35])],
    })
  },

  // A profile given by its four edges instead of the face
  'Loft: profile of four edges to a face': async (api, ei) => {
    const { small, big } = await blockAndPlate(api, ei)
    const edges = await Promise.all(
      (
        [
          [10, 0, 10],
          [0, 10, 10],
          [-10, 0, 10],
          [0, -10, 10],
        ] as P[]
      ).map(p => edge(api, small, p)),
    )
    // (the types of the installed API package do not know a profile of several ids yet)
    await api.solid.loft({ id: ei, profiles: [edges, await face(api, big, [0, 0, -1])] as any })
  },

  // Two lugs which are turned against each other by 90 degrees; the transition continues both tangentially
  'Loft: twisted link between two lugs, tangent': async (api, ei) => {
    const flat = await box(api, ei, [40, 30, 6], [-40, 0, 0])
    const upright = await box(api, ei, [40, 6, 30], [40, 0, 0])
    const around = async (solid: ObjectID) =>
      Promise.all(
        (
          [
            [0, 1, 0],
            [0, 0, 1],
            [0, -1, 0],
            [0, 0, -1],
          ] as P[]
        ).map(d => face(api, solid, d)),
      )
    await api.solid.loft({
      id: ei,
      profiles: [await face(api, flat, [1, 0, 0]), await face(api, upright, [-1, 0, 0])],
      startTangentFaces: await around(flat),
      endTangentFaces: await around(upright),
    })
  },

  // The block has fillets on its vertical edges: its top face has eight edges
  'Loft: from the face of a rounded block': async (api, ei) => {
    const { small, big } = await blockAndPlate(api, ei)
    const corners: P[] = [
      [10, 10, 5],
      [-10, 10, 5],
      [-10, -10, 5],
      [10, -10, 5],
    ]
    const geomIds = await Promise.all(corners.map(p => edge(api, small, p)))
    // the fillet changes the solid itself
    await api.solid.fillet({ id: ei, radius: 4, geomIds })
    await api.solid.loft({
      id: ei,
      profiles: [await face(api, small, [0, 0, 1]), await face(api, big, [0, 0, -1])],
    })
  },

  // The top face of a block along the vertical edge of a column
  'Sweep: of a face along an edge': async (api, ei) => {
    const small = await box(api, ei, [20, 20, 10], [0, 0, 5])
    const column = await box(api, ei, [10, 10, 50], [45, 5, 35])
    await api.solid.sweep({
      id: ei,
      profile: await face(api, small, [0, 0, 1]),
      path: await edge(api, column, [40, 0, 35]),
      moveProfileToPath: true,
    })
  },

  'Sweep: of a round face along an edge': async (api, ei) => {
    const cylinder = await api.solid.cylinder({ id: ei, height: 10, diameter: 16, translation: [0, 0, 5] })
    const column = await box(api, ei, [10, 10, 50], [45, 5, 35])
    await api.solid.sweep({
      id: ei,
      profile: await face(api, cylinder, [0, 0, 1]),
      path: await edge(api, column, [40, 0, 35]),
      moveProfileToPath: true,
    })
  },

  // A profile of the curve API along the outline of a face, then subtracted: a rebate around the rim of the plate
  'Sweep: profile around the outline of a face, subtracted (rebate)': async (api, ei) => {
    const plate = await box(api, ei, [160, 100, 12], [0, 0, 6])
    const corners: P[] = [
      [80, 50, 6],
      [-80, 50, 6],
      [-80, -50, 6],
      [80, -50, 6],
    ]
    const geomIds = await Promise.all(corners.map(p => edge(api, plate, p)))
    await api.solid.fillet({ id: ei, radius: 20, geomIds })
    const shape = await api.curve.shape({ id: ei })
    await api.curve.advancedPolyline({
      id: shape,
      pld: [
        { xa: -4, ya: -3 },
        { xa: 4, ya: -3 },
        { xa: 4, ya: 3 },
        { xa: -4, ya: 3 },
      ],
      close: true,
    } as any)
    const seal = await api.solid.sweep({
      id: ei,
      profile: shape,
      path: await face(api, plate, [0, 0, 1]),
      moveProfileToPath: true,
    })
    await api.solid.subtraction({ id: ei, target: plate, tools: [seal as unknown as ObjectID] })
  },

  'Pipe: along an edge': async (api, ei) => {
    const column = await box(api, ei, [10, 10, 50], [45, 5, 35])
    await api.solid.pipe({ id: ei, path: await edge(api, column, [40, 0, 35]), diameter: 4 })
  },

  // The path is a face: the pipe runs around the outline of the top face of a rounded plate
  'Pipe: around the outline of a face': async (api, ei) => {
    const plate = await box(api, ei, [60, 40, 6], [0, 0, 3])
    const corners: P[] = [
      [30, 20, 3],
      [-30, 20, 3],
      [-30, -20, 3],
      [30, -20, 3],
    ]
    const geomIds = await Promise.all(corners.map(p => edge(api, plate, p)))
    await api.solid.fillet({ id: ei, radius: 8, geomIds })
    await api.solid.pipe({ id: ei, path: await face(api, plate, [0, 0, 1]), diameter: 3 })
  },

  // The paths are 3d polylines of the curve API. One solid with a clean bore: the union of three rods with the outer
  // diameter minus the union of three rods with the inner diameter.
  'Pipe: manifold along 3d polylines (curve API), one solid with a clean bore': async (api, ei) => {
    const outer: ObjectID[] = []
    const inner: ObjectID[] = []
    for (const y of [-80, 0, 80]) {
      const shape = await api.curve.shape({ id: ei })
      await api.curve.advancedPolyline3d({
        id: shape,
        pld: [
          { xa: 0, ya: y, za: 0 },
          { zr: -60, r: 30 },
          { xr: 150, r: 30 },
          { xa: 220, ya: 0, za: -120, r: 30 },
          { xr: 80 },
        ],
      } as any)
      outer.push((await api.solid.pipe({ id: ei, path: shape, diameter: 32 })) as unknown as ObjectID)
      inner.push((await api.solid.pipe({ id: ei, path: shape, diameter: 28 })) as unknown as ObjectID)
    }
    const body = await api.solid.union({ id: ei, target: outer[0], tools: outer.slice(1) })
    const bore = await api.solid.union({ id: ei, target: inner[0], tools: inner.slice(1) })
    await api.solid.subtraction({ id: ei, target: body as unknown as ObjectID, tools: [bore as unknown as ObjectID] })
  },

  // A profile of the curve API moved to the start of a 3d polyline of the curve API
  'Sweep: tube frame along a 3d polyline (curve API)': async (api, ei) => {
    const path = await api.curve.shape({ id: ei })
    await api.curve.advancedPolyline3d({
      id: path,
      pld: [
        { xa: 100, ya: 40, za: 0 },
        { zr: 300, r: 60 },
        { xr: 200, zr: 80, r: 60 },
        { yr: 250, r: 60 },
        { xr: -200, zr: -80, r: 60 },
        { zr: -300 },
      ],
    } as any)
    const profile = await api.curve.shape({ id: ei })
    await api.curve.circle({ id: profile, centerPos: [0, 0, 0], radius: 12 })
    await api.curve.circle({ id: profile, centerPos: [0, 0, 0], radius: 10 })
    await api.solid.sweep({ id: ei, profile, path, moveProfileToPath: true })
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
    const ei = await model.api.v1.part.entityInjection({ id: productId, name: 'Solids' })
    created.push(ei)
    await builds[params.values[0]]?.(model.api.v1, ei)
  }
  return productId
}

export default { create, update, paramsMap }
