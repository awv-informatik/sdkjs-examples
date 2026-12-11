import { BuerliCadFacade } from '@classcad/client'
import { ObjectID } from '@classcad/sdkjs'
import { Create, Param, ParamType, Update } from '../../store'

// Loft feature: a body through profiles, optionally along rails, with conditions at its first and last profile
// (tangent to faces, normal or tangent to the plane of the profile, curvature continuous) or running into a point.
// The cases are taken from the unit tests of the ClassCAD part API (PartAPITest_v1).

type Api = BuerliCadFacade['api']['v1']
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

// Position in a sketch on the XZ plane (work plane with the normal {0, 1, 0}) which corresponds to the global
// position {x, 0, z}: the x-axis of such a sketch is the global x-axis, its y-axis the negative global z-axis.
const xz = (x: number, z: number) => ({ x, y: -z, z: 0 })

// The same for a sketch on the YZ plane (normal {1, 0, 0}) and the global position {0, y, z}: the x-axis of such a
// sketch is the global z-axis, its y-axis the negative global y-axis.
const yz = (y: number, z: number) => ({ x: z, y: -y, z: 0 })

// A work plane parallel to the XY plane at the height z
const planeAt = (api: Api, part: ObjectID, z: number) =>
  keep(api.part.workPlane({ id: part, position: { x: 0, y: 0, z }, normal: { x: 0, y: 0, z: 1 } }))

const xzPlane = (api: Api, part: ObjectID) =>
  keep(api.part.workPlane({ id: part, position: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } }))

const yzPlane = (api: Api, part: ObjectID) =>
  keep(api.part.workPlane({ id: part, position: { x: 0, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }))

// A sketch with a circle around the z-axis at the height z
const circleAt = async (api: Api, part: ObjectID, z: number, radius: number, name: string) => {
  const plane = await planeAt(api, part, z)
  const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name }))
  await api.sketch.circle({ id: sketch, centerPos: { x: 0, y: 0, z: 0 }, radius })
  return sketch
}

// A sketch with a square of the given size around the z-axis at the height z
const squareAt = async (api: Api, part: ObjectID, z: number, size: number, name: string) => {
  const plane = await planeAt(api, part, z)
  const sketch = await keep(api.part.sketch({ id: part, planeId: plane, name }))
  const lines = await api.sketch.rectangle({
    id: sketch,
    startPos: { x: 0, y: 0, z: 0 },
    endPos: { x: size / 2, y: size / 2, z: 0 },
    isCentered: true,
  })
  return { plane, sketch, lines }
}

// testLoft: a square of 40 x 40 at z = 0 and one of 20 x 20 at z = 50. A profile is either a sketch or an array of
// sketch curves.
const frustumOfPyramid = async (api: Api, part: ObjectID) => {
  const { sketch: sketch1 } = await squareAt(api, part, 0, 40, 'Profile1')
  const { sketch: sketch2, lines: lines2 } = await squareAt(api, part, 50, 20, 'Profile2')
  const loft = await keep(api.part.loft({ id: part, profiles: [sketch1, lines2] }))
  return { loft, sketch1, sketch2 }
}

// testLoftRails: two equal circles of radius 10 at z = 0 and z = 40 and four rails, each an arc from the first to
// the last circle which bulges outwards by 4
const barrel = async (api: Api, part: ObjectID) => {
  const sketch1 = await circleAt(api, part, 0, 10, 'Profile1')
  const sketch2 = await circleAt(api, part, 40, 10, 'Profile2')
  const rails: ObjectID[] = []
  const railsXZ = await keep(api.part.sketch({ id: part, planeId: await xzPlane(api, part), name: 'RailsXZ' }))
  for (const sign of [1, -1]) {
    rails.push(
      (await api.sketch.arcBy3Points({
        id: railsXZ,
        startPos: xz(sign * 10, 0),
        midPos: xz(sign * 14, 20),
        endPos: xz(sign * 10, 40),
      })) as ObjectID,
    )
  }
  const railsYZ = await keep(api.part.sketch({ id: part, planeId: await yzPlane(api, part), name: 'RailsYZ' }))
  for (const sign of [1, -1]) {
    rails.push(
      (await api.sketch.arcBy3Points({
        id: railsYZ,
        startPos: yz(sign * 10, 0),
        midPos: yz(sign * 14, 20),
        endPos: yz(sign * 10, 40),
      })) as ObjectID,
    )
  }
  const loft = await keep(api.part.loft({ id: part, profiles: [sketch1, sketch2], rails }))
  return { loft, rails }
}

// Three circles with the radii 20, 10 and 20 at z = 0, 30 and 60
const hourglassProfiles = async (api: Api, part: ObjectID) => {
  const sketches: ObjectID[] = []
  for (const [i, radius] of [20, 10, 20].entries()) {
    sketches.push(await circleAt(api, part, 30 * i, radius, 'Profile' + i))
  }
  return sketches
}

// testLoftNormal, testLoftTangent: a circle of the radius r1 at z = 0 and one of the radius r2 at z = 30
const twoCircles = async (api: Api, part: ObjectID, r1: number, r2: number) => {
  const sketch1 = await circleAt(api, part, 0, r1, 'Profile1')
  const sketch2 = await circleAt(api, part, 30, r2, 'Profile2')
  return [sketch1, sketch2]
}

// testLoftMatchCurvature: a sphere of radius 20, and from its circle at z = 10 a loft to a circle of radius 8 at
// z = 40 which continues the sphere
const onSphere = async (api: Api, part: ObjectID, startMatchCurvature: boolean) => {
  await keep(api.part.sphere({ id: part, radius: 20 }))
  const { spheres } = await api.part.getGeometryIds({
    id: part,
    spheres: [{ positions: [{ x: 20 * Math.cos(1), y: 20 * Math.sin(1), z: 0 }] }],
  })
  const sketch1 = await circleAt(api, part, 10, Math.sqrt(300), 'Profile1')
  const sketch2 = await circleAt(api, part, 40, 8, 'Profile2')
  return keep(
    api.part.loft({ id: part, profiles: [sketch1, sketch2], startTangentFaces: spheres, startMatchCurvature }),
  )
}

// testLoftPoint: a circle of radius 20 and a work point above it result in a cone
const cone = async (api: Api, part: ObjectID) => {
  const sketch = await circleAt(api, part, 0, 20, 'Profile')
  const tip = await keep(api.part.workPoint({ id: part, position: { x: 0, y: 0, z: 30 }, name: 'Tip' }))
  const bottom = await keep(api.part.workPoint({ id: part, position: { x: 0, y: 0, z: -30 }, name: 'Bottom' }))
  const loft = await keep(api.part.loft({ id: part, profiles: [sketch], endPoint: [tip] }))
  // The loft follows its point
  await api.part.openFeature({ id: tip })
  await api.part.updateWorkPoint({ id: tip, position: { x: 0, y: 0, z: 60 } })
  await api.part.closeFeature({ id: tip })
  return { loft, bottom }
}

const builds: Record<string, Build> = {
  // testLoft: two squares on parallel planes result in the frustum of a pyramid,
  // volume = 50 / 3 * (1600 + 400 + 800) = 46667
  'Two squares': async (api, part) => {
    await frustumOfPyramid(api, part)
  },

  // testLoft: without caps the result is a sheet of 4 faces (no volume)
  'Two squares, without caps (sheet)': async (api, part) => {
    const { loft } = await frustumOfPyramid(api, part)
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({ id: loft, capEnds: false })
    await api.part.closeFeature({ id: loft })
  },

  // testLoft: a third profile (a circle of radius 10 at z = 80) is added and the profiles are connected by ruled
  // surfaces. The part between the second and the third profile is bigger than the inscribed cylinder and smaller
  // than the prism: 46667 + 9425 < volume < 46667 + 12000
  'Three profiles, ruled': async (api, part) => {
    const { loft, sketch1, sketch2 } = await frustumOfPyramid(api, part)
    const sketch3 = await circleAt(api, part, 80, 10, 'Profile3')
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({ id: loft, profiles: [sketch1, sketch2, sketch3], capEnds: true, ruled: true })
    await api.part.closeFeature({ id: loft })
  },

  // testLoftRails: two equal circles and four bulged rails result in a barrel with one side face. The body of
  // revolution of a rail has the volume PI * 6495.2 = 20405, between the rails the loft is slightly inside of it.
  'Rails: four arcs (barrel)': async (api, part) => {
    await barrel(api, part)
  },

  // testLoftRails: two of the four rails and no caps result in a sheet with one face (no volume).
  // Without any rails (rails: []) the loft is the cylinder through the two circles.
  'Rails: two arcs, without caps (sheet)': async (api, part) => {
    const { loft, rails } = await barrel(api, part)
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({ id: loft, rails: [rails[0], rails[1]] })
    await api.part.closeFeature({ id: loft })
    // An update of another parameter keeps the rails
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({ id: loft, capEnds: false })
    await api.part.closeFeature({ id: loft })
  },

  // testLoftRailCorners: three circles and two rails with a corner (each a sketch of two lines which meet on the
  // second circle) result in two frustums of a cone with a crease along the second circle,
  // volume = 2 * PI * 30 / 3 * 700 = 43982
  'Rails with a corner (sketches of two lines)': async (api, part) => {
    const sketches = await hourglassProfiles(api, part)
    const plane = await xzPlane(api, part)
    const rails: ObjectID[] = []
    for (const [i, sign] of [1, -1].entries()) {
      const rail = await keep(api.part.sketch({ id: part, planeId: plane, name: 'Rail' + i }))
      await api.sketch.line({ id: rail, startPos: xz(sign * 20, 0), endPos: xz(sign * 10, 30) })
      await api.sketch.line({ id: rail, startPos: xz(sign * 10, 30), endPos: xz(sign * 20, 60) })
      rails.push(rail)
    }
    await keep(api.part.loft({ id: part, profiles: sketches, rails }))
  },

  // testCurveFeaturesAsRailAndPath: the same loft along two 3d polylines with a corner on the second circle. Each
  // polyline is referenced by a composite curve, which is the rail. Volume = 2 * PI * 30 / 3 * 700 = 43982
  'Rails: 3d polylines with a corner': async (api, part) => {
    const sketches = await hourglassProfiles(api, part)
    const rails: ObjectID[] = []
    for (const [i, sign] of [1, -1].entries()) {
      const polyline = await keep(
        api.part.advancedPolyline3d({
          id: part,
          name: 'RailPolyline' + i,
          pld: [
            { xa: sign * 20, ya: 0, za: 0 },
            { xa: sign * 10, ya: 0, za: 30 },
            { xa: sign * 20, ya: 0, za: 60 },
          ],
        }),
      )
      rails.push(await keep(api.part.compositeCurve({ id: part, name: 'Rail' + i, references: [polyline] })))
    }
    await keep(api.part.loft({ id: part, profiles: sketches, rails }))
  },

  // testCurveFeaturesAsRailAndPath: two circles of radius 10 at z = 0 and z = 40 and two bridging curves which bulge
  // outwards. On each side two lines lead to the circles from below and to above them, the bridge between them is
  // tangent to both. The loft follows the bridging curves, so it is bigger than the cylinder through the circles:
  // volume > PI * 10^2 * 40 * 1.01 = 12692
  'Rails: bridging curves': async (api, part) => {
    const sketch1 = await circleAt(api, part, 0, 10, 'Profile0')
    const sketch2 = await circleAt(api, part, 40, 10, 'Profile1')
    const sides = await keep(api.part.sketch({ id: part, planeId: await xzPlane(api, part), name: 'BridgeSides' }))
    const rails: ObjectID[] = []
    for (const [i, sign] of [1, -1].entries()) {
      const line1 = (await api.sketch.line({
        id: sides,
        startPos: xz(sign * 6, -10),
        endPos: xz(sign * 10, 0),
      })) as ObjectID
      const line2 = (await api.sketch.line({
        id: sides,
        startPos: xz(sign * 10, 40),
        endPos: xz(sign * 6, 50),
      })) as ObjectID
      const bridge = await keep(
        api.part.bridgingCurve({ id: part, references: [line1, line2], continuity1: 'G1', continuity2: 'G1' }),
      )
      rails.push(await keep(api.part.compositeCurve({ id: part, name: 'Rail' + i, references: [bridge] })))
    }
    await keep(api.part.loft({ id: part, profiles: [sketch1, sketch2], rails }))
  },

  // testLoftTangentFaces: a cylinder (radius 10, z = 0..30) and on top of it a loft to a circle of radius 5 at z = 60
  // which continues the side face of the cylinder tangentially. The loft is bigger than the frustum of a cone:
  // volume of the loft > PI * 30 / 3 * 175 * 1.05 = 5773 (the part with the cylinder of 9425: > 15198)
  'Tangent to a face (startTangentFaces)': async (api, part) => {
    const base = await circleAt(api, part, 0, 10, 'Base')
    await keep(api.part.extrusion({ id: part, references: [base], limit1: 0, limit2: 30 }))
    const { cylinders } = await api.part.getGeometryIds({
      id: part,
      cylinders: [{ positions: [{ x: 10 * Math.cos(1), y: 10 * Math.sin(1), z: 15 }] }],
    })
    // The profiles: the upper edge of the cylinder and a circle of radius 5 at z = 60
    const sketch1 = await circleAt(api, part, 30, 10, 'Profile1')
    const sketch2 = await circleAt(api, part, 60, 5, 'Profile2')
    await keep(api.part.loft({ id: part, profiles: [sketch1, sketch2], startTangentFaces: cylinders }))
  },

  // testLoftNormal: the loft leaves its first profile normally to the plane of the profile. Without a condition the
  // loft would be the frustum of a cone with the volume PI * 30 / 3 * 175 = 5498.
  'Normal to the first profile (startNormal)': async (api, part) => {
    const profiles = await twoCircles(api, part, 10, 5)
    await keep(api.part.loft({ id: part, profiles, startNormal: true }))
  },

  // testLoftNormal: an update of the other end keeps the condition of the first profile
  'Normal to both profiles (startNormal, endNormal)': async (api, part) => {
    const profiles = await twoCircles(api, part, 10, 5)
    const loft = await keep(api.part.loft({ id: part, profiles, startNormal: true }))
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({ id: loft, endNormal: true })
    await api.part.closeFeature({ id: loft })
  },

  // testLoftNormal: with the magnitude 2 (given as an expression) the loft keeps the normal direction at its first
  // profile longer, so it becomes bigger than with the magnitude 1 (by more than 1 %)
  'Normal to both profiles, startMagnitude 2': async (api, part) => {
    const profiles = await twoCircles(api, part, 10, 5)
    const loft = await keep(api.part.loft({ id: part, profiles, startNormal: true, endNormal: true }))
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({ id: loft, startMagnitude: '1 + 1' })
    await api.part.closeFeature({ id: loft })
  },

  // testLoftTangent: a circle of radius 20 and one of radius 10. The loft leaves its first profile tangentially to
  // the plane of the profile: it starts inwards within the plane, so it is smaller than the frustum of a cone:
  // volume < PI * 30 / 3 * 700 * 0.9 = 19792
  'Tangent to the plane of the first profile (startTangent)': async (api, part) => {
    const profiles = await twoCircles(api, part, 20, 10)
    await keep(api.part.loft({ id: part, profiles, startTangent: true }))
  },

  // testLoftTangent: with a bigger magnitude the loft stays longer in the plane, so it is smaller again (by more
  // than 5 %)
  'Tangent to the plane of the first profile, startMagnitude 2': async (api, part) => {
    const profiles = await twoCircles(api, part, 20, 10)
    const loft = await keep(api.part.loft({ id: part, profiles, startTangent: true }))
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({ id: loft, startMagnitude: 2 })
    await api.part.closeFeature({ id: loft })
  },

  // testLoftMatchCurvature: the loft continues the sphere with its curvature too (G2), so it follows the sphere
  // beyond its first profile
  'Curvature continuous to a sphere (startMatchCurvature)': async (api, part) => {
    await onSphere(api, part, true)
  },

  // testLoftMatchCurvature: a loft which is only tangent to the sphere (G1) does not follow the sphere
  'Tangent to a sphere (for comparison)': async (api, part) => {
    await onSphere(api, part, false)
  },

  // testLoftPoint: a loft which ends in a point. The cone follows the work point, which is moved from z = 30 to
  // z = 60: volume = 2 * PI * 400 * 30 / 3 = 25133
  'Into a point (endPoint)': async (api, part) => {
    await cone(api, part)
  },

  // testLoftPoint: a second work point as start point results in a double cone, the update keeps the end point.
  // Volume = 3 * PI * 400 * 30 / 3 = 37699
  'Between two points, ruled (startPoint, endPoint)': async (api, part) => {
    const { loft, bottom } = await cone(api, part)
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({ id: loft, startPoint: [bottom], ruled: true })
    await api.part.closeFeature({ id: loft })
  },

  // testLoft2: one of the edges of the upper cap of the loft gets a fillet of radius 3. Then the second profile is
  // moved from z = 50 to z = 80: the loft and the fillet follow.
  // Volume of the loft = 80 / 3 * 2800 = 74667, less the material the fillet removes
  'Fillet on the upper cap, profile moved': async (api, part) => {
    const { sketch: sketch1 } = await squareAt(api, part, 0, 40, 'Profile1')
    const { sketch: sketch2, plane: plane2 } = await squareAt(api, part, 50, 20, 'Profile2')
    await keep(api.part.loft({ id: part, profiles: [sketch1, sketch2] }))
    const { lines } = await api.part.getGeometryIds({ id: part, lines: [{ pos: { x: 0, y: -10, z: 50 } }] })
    await keep(api.part.fillet({ id: part, references: lines, radius: 3 }))
    await api.part.openFeature({ id: plane2 })
    await api.part.updateWorkPlane({ id: plane2, position: { x: 0, y: 0, z: 80 } })
    await api.part.closeFeature({ id: plane2 })
  },

  // testLoftReferences: a loft between the lines of two rectangles (frustum of a pyramid, 50 / 3 * 2800 = 46667) and a
  // fillet of radius 3 at the edge between the profiles at x > 0 and y < 0. The curves of the profiles are passed in
  // another order and a profile is added in between, which makes the side faces bulge: the fillet stays at its edge
  // and the volume is bigger than 46667. A second loft "Transition" connects the first rectangle with a circle of the
  // second sketch: the circle is split where the corners of the rectangle are connected to it.
  'Curves of the profiles reordered, profile added, fillet stays': async (api, part) => {
    const plane1 = await planeAt(api, part, 0)
    const plane2 = await planeAt(api, part, 50)
    const plane3 = await planeAt(api, part, 25)
    // The lines of a rectangle: bottom (at y < 0), right, top and left
    const sketch1 = await keep(api.part.sketch({ id: part, planeId: plane1, name: 'Profile1' }))
    const lines1 = await api.sketch.rectangle({
      id: sketch1,
      startPos: { x: -20, y: -20, z: 0 },
      endPos: { x: 20, y: 20, z: 0 },
    })
    // The second sketch contains a rectangle and a circle, only one of them is used at a time
    const sketch2 = await keep(api.part.sketch({ id: part, planeId: plane2, name: 'Profile2' }))
    const lines2 = await api.sketch.rectangle({
      id: sketch2,
      startPos: { x: -10, y: -10, z: 0 },
      endPos: { x: 10, y: 10, z: 0 },
    })
    const circle = (await api.sketch.circle({ id: sketch2, centerPos: { x: 0, y: 0, z: 0 }, radius: 12 })) as ObjectID
    const sketch3 = await keep(api.part.sketch({ id: part, planeId: plane3, name: 'Profile3' }))
    const lines3 = await api.sketch.rectangle({
      id: sketch3,
      startPos: { x: -18, y: -18, z: 0 },
      endPos: { x: 18, y: 18, z: 0 },
    })

    const loft = await keep(api.part.loft({ id: part, profiles: [lines1, lines2] }))
    const { lines: edges } = await api.part.getGeometryIds({ id: part, lines: [{ pos: { x: 15, y: -15, z: 25 } }] })
    await keep(api.part.fillet({ id: part, references: edges, radius: 3 }))

    // The curves of the profiles in another order
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({
      id: loft,
      profiles: [
        [lines1[2], lines1[3], lines1[0], lines1[1]],
        [lines2[1], lines2[0], lines2[3], lines2[2]],
      ],
    })
    await api.part.closeFeature({ id: loft })
    // A profile in between
    await api.part.openFeature({ id: loft })
    await api.part.updateLoft({ id: loft, profiles: [lines1, lines3, lines2] })
    await api.part.closeFeature({ id: loft })

    // A loft between a rectangle and a circle
    await keep(api.part.loft({ id: part, name: 'Transition', profiles: [lines1, [circle]] }))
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
