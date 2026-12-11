import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// Pipe feature: a round rod or, with a wall thickness, a tube along a path. The profile is not drawn, it is a circle
// (and a second one for the bore) at the start of the path. The cases are taken from the unit tests of the ClassCAD
// part API (PartAPITest_v1).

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

const xzPlane = (api: Api, part: ObjectID) =>
  keep(api.part.workPlane({ id: part, position: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } }))

// testPipe: the path is in the XZ plane: 20 up, around a bend with a radius of 30 and 30 to the right.
// Its length is 20 + PI * 15 + 30 = 97.12. The pipe is a rod with a diameter of 16.
const bentRod = async (api: Api, part: ObjectID) => {
  const q = Math.sqrt(0.5)
  const pathPlane = await xzPlane(api, part)
  const path = await keep(api.part.sketch({ id: part, planeId: pathPlane, name: 'Path' }))
  await api.sketch.line({ id: path, startPos: xz(0, 0), endPos: xz(0, 20) })
  await api.sketch.arcBy3Points({
    id: path,
    startPos: xz(0, 20),
    midPos: xz(30 - 30 * q, 20 + 30 * q),
    endPos: xz(30, 50),
  })
  await api.sketch.line({ id: path, startPos: xz(30, 50), endPos: xz(60, 50) })
  const pipe = await keep(api.part.pipe({ id: part, path: [path], diameter: 16 }))
  return { pipe, pathPlane }
}

// testPipe: the path of the pipe is replaced by two lines with a corner, which results in a mitred tube with a
// diameter of 20 and a wall of 2
const mitredTube = async (api: Api, part: ObjectID) => {
  const { pipe, pathPlane } = await bentRod(api, part)
  const path2 = await keep(api.part.sketch({ id: part, planeId: pathPlane, name: 'Path2' }))
  await api.sketch.line({ id: path2, startPos: xz(100, 0), endPos: xz(100, 40) })
  await api.sketch.line({ id: path2, startPos: xz(100, 40), endPos: xz(140, 40) })
  await api.part.openFeature({ id: pipe })
  await api.part.updatePipe({ id: pipe, path: [path2], diameter: 20, thickness: 2 })
  await api.part.closeFeature({ id: pipe })
  return pipe
}

const builds: Record<string, Build> = {
  // testPipe: a rod, 3 faces along the path and the faces at its two ends, volume = PI * 8^2 * 97.12 = 19528
  'Rod along a path with a bend': async (api, part) => {
    await bentRod(api, part)
  },

  // testPipe: a tube whose wall thickness is controlled by an expression. With a wall of 1 the volume is
  // PI * (8^2 - 7^2) * 97.12 = 4577, after the update of the expression to 2 it is PI * (8^2 - 6^2) * 97.12 = 8543
  'Tube, wall thickness by an expression': async (api, part) => {
    const { pipe } = await bentRod(api, part)
    await api.part.expression({ id: part, toCreate: [{ name: 'wall', value: 1 }] })
    createdExpressions = ['wall']
    await api.part.openFeature({ id: pipe })
    await api.part.updatePipe({ id: pipe, name: 'Tube', thickness: '@expr.wall' })
    await api.part.closeFeature({ id: pipe })
    await api.part.updateExpression({ id: part, toUpdate: [{ name: 'wall', value: 2 }] })
  },

  // testPipe: another diameter, volume = PI * (10^2 - 8^2) * 97.12 = 10984
  'Tube with a diameter of 20 and a wall of 2': async (api, part) => {
    const { pipe } = await bentRod(api, part)
    await api.part.openFeature({ id: pipe })
    await api.part.updatePipe({ id: pipe, diameter: 20, thickness: 2 })
    await api.part.closeFeature({ id: pipe })
  },

  // testPipe: another path, two lines with a corner: volume = PI * (10^2 - 8^2) * 80 = 9048
  'Mitred tube (path with a corner)': async (api, part) => {
    await mitredTube(api, part)
  },

  // testPipe: back to a rod by a thickness of 0, volume = PI * 10^2 * 80 = 25133
  'Mitred rod (thickness 0)': async (api, part) => {
    const pipe = await mitredTube(api, part)
    await api.part.openFeature({ id: pipe })
    await api.part.updatePipe({ id: pipe, thickness: 0 })
    await api.part.closeFeature({ id: pipe })
  },

  // testPipe: a ring-shaped tube, a pipe along a circle. The bore is a cavity, the tube has an outer and an inner face
  // only. Volume = PI * (5^2 - 3^2) * 2 * PI * 30 = 9475
  'Ring-shaped tube (closed path)': async (api, part) => {
    const plane = await keep(
      api.part.workPlane({ id: part, position: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 } }),
    )
    const ring = await keep(api.part.sketch({ id: part, planeId: plane, name: 'Ring' }))
    await api.sketch.circle({ id: ring, centerPos: { x: 200, y: 0, z: 0 }, radius: 30 })
    await keep(api.part.pipe({ id: part, name: 'Hoop', path: [ring], diameter: 10, thickness: 2 }))
  },

  // testPipeReferences: a tube (diameter 10, wall 1.5) along two of the three lines of a sketch. The curves are passed
  // against the direction of the path, but the tube starts at the line which was created first. Two fillets of radius
  // 0.5 round the outer and the inner edge of the ring at the end of the path. Then the diameter changes to 14 and
  // the path gets the third line at its start: the edges move, the fillets stay at them.
  // Volume of the tube = PI * (7^2 - 5.5^2) * 110 = 6480, the fillets remove about 4
  'Tube with fillets at its end, diameter and path changed': async (api, part) => {
    const pathPlane = await xzPlane(api, part)
    const path = await keep(api.part.sketch({ id: part, planeId: pathPlane, name: 'Path' }))
    const pathPre = (await api.sketch.line({ id: path, startPos: xz(-30, 0), endPos: xz(0, 0) })) as ObjectID
    const pathUp = (await api.sketch.line({ id: path, startPos: xz(0, 0), endPos: xz(0, 40) })) as ObjectID
    const pathRight = (await api.sketch.line({ id: path, startPos: xz(0, 40), endPos: xz(40, 40) })) as ObjectID

    const pipe = await keep(
      api.part.pipe({ id: part, name: 'Tube', path: [pathRight, pathUp], diameter: 10, thickness: 1.5 }),
    )
    const outer = await api.part.getGeometryIds({ id: part, circles: [{ pos: { x: 40, y: 0, z: 45 } }] })
    await keep(api.part.fillet({ id: part, name: 'OuterRim', references: [outer.circles[0]], radius: 0.5 }))
    const inner = await api.part.getGeometryIds({ id: part, circles: [{ pos: { x: 40, y: 0, z: 43.5 } }] })
    await keep(api.part.fillet({ id: part, name: 'InnerRim', references: [inner.circles[0]], radius: 0.5 }))

    await api.part.openFeature({ id: pipe })
    await api.part.updatePipe({ id: pipe, path: [pathRight, pathUp], diameter: 14 })
    await api.part.closeFeature({ id: pipe })
    await api.part.openFeature({ id: pipe })
    await api.part.updatePipe({ id: pipe, path: [pathUp, pathRight, pathPre], diameter: 14 })
    await api.part.closeFeature({ id: pipe })
  },

  // testCurveFeaturesAsRailAndPath: the path is a 3d polyline with a rounded corner (30 straight, a quarter circle of
  // radius 10, 30 straight), referenced by a composite curve. Volume = PI * 3^2 * (60 + PI / 2 * 10) = 2140.6
  'Along a 3d polyline with a rounded corner': async (api, part) => {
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
    await keep(api.part.pipe({ id: part, path: [path], diameter: 6 }))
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
