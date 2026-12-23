import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildCurveBoundedAnalyticFixture } from '../helpers/curve-bounded-analytic-fixture.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { buildDegenerateSharedConeFixture } from '../helpers/degenerate-shared-cone-fixture.mjs'
import { buildExplicitConicalSeamFixture } from '../helpers/explicit-conical-seam-fixture.mjs'
import { buildLineRevolutionTrimFixture } from '../helpers/line-revolution-trim-fixture.mjs'
import { buildCircularRevolutionTrimFixture } from '../helpers/circular-revolution-trim-fixture.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { buildPeriodicLatitudeBandFixture, buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { buildClosedSphericalCircleFixture } from '../helpers/closed-spherical-circle-fixture.mjs'
import { buildClosedSphericalSplineFixture } from '../helpers/closed-spherical-spline-fixture.mjs'
import { buildMixedSphericalTrimStep } from '../helpers/mixed-spherical-trim-fixture.mjs'
import { buildPolarSphericalTrimFixture } from '../helpers/polar-spherical-trim-fixture.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { buildSharedCirclePlanarCylinderFixture } from '../helpers/shared-circle-planar-cylinder-fixture.mjs'
import { buildSteppedSleeveFixture } from '../helpers/stepped-sleeve-fixture.mjs'
import { buildSplitAnnulusOwnerFixture } from '../helpers/split-annulus-owner-fixture.mjs'
import { buildSplitEllipseOwnerFixture } from '../helpers/split-ellipse-owner-fixture.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { encodePhysicalExtrusionBounds } from '../helpers/physical-extrusion-bounds.mjs'
import { buildNearClosedSplineSupportFixture } from '../helpers/near-closed-spline-support-fixture.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { buildSplitPeriodicBsplineBandFixture } from '../helpers/split-periodic-bspline-band-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { buildStepFaceSubsetFixture } from '../helpers/step-face-subset-fixture.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { buildPairedArcHoleFixture } from '../helpers/paired-arc-hole-fixture.mjs'
import { buildPeriodicBsplineAnnulusFixture } from '../helpers/periodic-bspline-annulus-fixture.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { createTrimmedPlanarSplineFixture } from '../helpers/trimmed-planar-spline-fixture.mjs'

const reader = createRequire(import.meta.url)(REFERENCE_MODULE)({ print() {}, printErr() {} })
const placements = [
    { origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
    { origin: [4.1, 7.3, -1.6], zAxis: [1, 0, 0], xAxis: [0, 1, 0] }
]
const shifted = { permutation: [2, 0, 1], translation: [2.4, -4.7, 0.3] }
const units = [null, { linearUnit: 'centimeter' }, { linearUnit: 'meter' }, { linearUnit: 'inch' }, { linearUnit: 'foot' }]
const relative = { linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.25 }
const absolute = { linearDeflectionType: 'absolute_value', linearDeflection: 0.035, angularDeflection: 0.41 }
const settings = [...units, absolute, relative]

/**
 * Retains a connected collection of generated faces and changes its frame and transfer units.
 * @param {Uint8Array} model One synthetic surface model.
 * @param {{permutation?: number[], translation?: number[]}} [placement={}] Proper axis permutation and translation.
 * @param {{lengthPrecision?: number, lengthUnit?: 'millimeter'|'inch', planeAngleFactor?: number}} [representation={}] Source length unit and uncertainty.
 * @returns {Uint8Array} Repositioned STEP shell with the same shared entities.
 */
function transfer(model, placement = {}, representation = {}) {
    const source = new TextDecoder().decode(model)
    const faces = Array.from(source.matchAll(/#(\d+)=ADVANCED_FACE/g), (match) => Number(match[1]))
    assert.ok(faces.length > 0)
    return buildStepFaceSubsetFixture(source, faces, placement, representation)
}

/**
 * Compares full imports, including mesh order, every coordinate and normal, unused nodes,
 * signed zero, oriented triangle indices, hierarchy, face ranges and colors.
 * @param {string} description Feature under test.
 * @param {Uint8Array|string} model Generated STEP data in memory.
 * @param {{parameters?: (object|null)[], clone?: boolean, extrusion?: boolean, minFaces?: number, occurrences?: number}} [options={}]
 * Import settings, optional worker round trip and geometry requirements.
 * @returns {void}
 */
function checkSurface(description, model, { parameters = settings, clone = false, extrusion = false, minFaces = 1, occurrences = 1 } = {}) {
    const bytes = typeof model === 'string' ? new TextEncoder().encode(model) : model
    test(description, { timeout: 180000 }, async () => {
        const reference = await reader
        for (const options of parameters) {
            const comparisonInput = extrusion ? encodePhysicalExtrusionBounds(bytes, options) : bytes
            const expected = reference.ReadStepFile(comparisonInput, options)
            assert.equal(expected.success, true)
            assert.equal(expected.meshes.length, occurrences, 'Unexpected number of connected components or occurrences')
            assert.ok(
                expected.meshes.every((mesh) => mesh.index.array.length > 0),
                'Each mesh must contain geometry'
            )
            assert.ok(
                expected.meshes.every((mesh) => mesh.brep_faces.length >= minFaces),
                'A participating face was lost'
            )
            let copied = 0
            const parallelMesh = {
                /**
                 * Exercises both serialization boundaries while leaving the topology and job order intact.
                 * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs in occurrence order.
                 * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Executes each job.
                 * @returns {Promise<object[]>} Mesh results in the same order.
                 */
                async runMeshJobs(jobs, run) {
                    copied += jobs.length
                    return Promise.all(jobs.map(async (job) => structuredClone(await run(structuredClone(job)))))
                }
            }
            for (const worker of clone ? [false, true] : [false]) {
                const actual = await ReadStepFile(bytes, options, worker ? { parallelMesh } : null)
                assert.equal(actual.success, true)
                if (!isDeepStrictEqual(actual, expected)) {
                    const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: true })
                    assert.fail(JSON.stringify({ options, worker, comparison }).slice(0, 1800))
                }
            }
            if (clone) {
                assert.ok(copied > 0, 'No mesh job crossed the serialization boundary')
            }
        }
    })
}

for (const rotated of [false, true]) {
    const frame = rotated ? shifted : {}
    const orientation = rotated ? 'permuted' : 'axial'
    const sense = !rotated
    const radius = rotated ? 3.8 : 2.45
    const phase = rotated ? 1.21 : 0.37
    const cylinder = { radius, rotated, firstAngle: phase, secondAngle: 2.35, faceSameSense: sense }
    const cone = { ...cylinder, coneContinuation: true, coneSharedEdgeSense: sense }
    const ellipse = {
        firstAngle: 0.31,
        secondAngle: 2.1,
        rotated,
        scale: 10,
        secondRailTilt: rotated ? 0.53 : 0.41,
        intersectingCylinder: { length: 3.4, meridian: -0.82, vertexAngle: 0.83 }
    }
    const holes = [
        { startAngle: 0.69, endAngle: 1.12, lower: 0.5, upper: 2.4, splineRails: rotated },
        { startAngle: 2.61, endAngle: 3.35, lower: 2.7, upper: 4.7, splineRails: !rotated }
    ]
    const tube = buildSeparateCircularCylinderFixture({ ...cylinder, holes })
    const sleeve = buildSteppedSleeveFixture({
        sections: [
            [4.7, 1.2],
            [3.1, 4],
            [4.5, 1.4]
        ],
        bore: 1.1,
        phase,
        placement: frame
    })

    checkSurface(`${orientation} stepped bore shares circular seam splits across annular shoulders`, sleeve, { minFaces: 8, clone: true })
    checkSurface(`${orientation} mixed arc and spline windows keep the cylinder classifier and seam vertices`, tube, { clone: true })
    checkSurface(`${orientation} shared ellipse preserves both cylindrical pcurve domains`, buildSeparateCircularCylinderFixture(ellipse), {
        clone: true,
        minFaces: 2
    })
    checkSurface(
        `${orientation} cone and cylinder owners share interval copies and final tolerances`,
        buildSeparateCircularCylinderFixture(cone),
        {
            clone: true,
            minFaces: 2
        }
    )
    checkSurface(
        `${orientation} nearly collapsed conical latitude retains its planar owner`,
        buildDegenerateSharedConeFixture({
            rotated,
            scale: rotated ? 25.4 : 10
        })
    )
    checkSurface(
        `${orientation} planar hole and cylinder share the same sampled seam polygons`,
        transfer(buildSharedCirclePlanarCylinderFixture(radius), frame),
        { minFaces: 2 }
    )

    for (const angle of [0, 0.19]) {
        const strip = buildCurveBoundedAnalyticFixture({
            ...frame,
            angle,
            radius,
            reverse: rotated,
            phase,
            holes: angle === 0 ? [{ u0: 0.62, u1: 1.07, v0: 1.2, v1: 2.2 }] : []
        })
        checkSurface(`${orientation} composite curve set preserves segment order and transferred units at taper ${angle}`, strip, {
            clone: true,
            parameters: [...settings, { ...absolute, linearDeflection: 0.13, angularDeflection: 0.37 }]
        })
    }

    const tilted = buildExplicitConicalSeamFixture({
        radius,
        rotated,
        faceSameSense: sense,
        reversedFirst: rotated,
        upperPhase: 0,
        tilt: [0.23, -0.37]
    })
    checkSurface(`${orientation} tilted conical seam keeps projected endpoints at a slant-distance trim`, tilted)
    checkSurface(
        `${orientation} cone latitudes join before gap repair and range subdivision`,
        buildConicalLatitudeFixture({ radius, phase, rotated, upperFirst: rotated, faceSameSense: sense, upperPhase: phase + 1.35 })
    )
    const revolved = buildLineRevolutionTrimFixture({ radius, rotated, splitRail: true, splineBasis: rotated, startAngle: phase })
    checkSurface(`${orientation} split revolution rails preserve wire order and endpoint projection history`, revolved, { clone: true })
    checkSurface(
        `${orientation} cone with a spline rail preserves stored UV and the support deflection`,
        buildLineRevolutionTrimFixture({ radius, rotated, directCone: true, splitRail: true, splineLowerRail: true, startAngle: 0.23 })
    )
    checkSurface(
        `${orientation} circular revolution preserves bounded projection roots`,
        buildCircularRevolutionTrimFixture({ radius: radius + 1.8, phase: 0.19, rotated, faceSameSense: sense, boundSameSense: sense })
    )

    const torus = buildSplitMeridianTorusFixture({
        splitAngle: phase,
        rotated,
        reversed: true,
        capFirstMeridian: true,
        splitWireFirst: rotated
    })
    checkSurface(`${orientation} torus meridian split carries original and support-created vertices to the cap`, torus, {
        minFaces: 2,
        clone: true
    })
    checkSurface(
        `${orientation} notched torus shifts its periodic wire before allocating shared latitude polygons`,
        buildPeriodicNotchedTorusFixture({ seam: phase, lowerSeam: phase + 0.47, lowerFirst: rotated, laterSharedFacePhase: 1.52 }),
        { minFaces: 2 }
    )
    checkSurface(
        `${orientation} torus projects straight pcurve chords and heals quadrant endpoints`,
        buildToroidalRectangleFixture({ ...frame, phase, linearEdges: true, u0: Math.PI / 2 - 1e-10, u1: 2.65 })
    )
    checkSurface(
        `${orientation} toroidal and cylindrical trims share a subdivided spline rail`,
        buildToroidalRectangleFixture({ ...frame, phase, sharedSplineSegments: 4 }),
        { minFaces: 2 }
    )

    checkSurface(
        `${orientation} spherical cap classifies the pole seam before inserting interior nodes`,
        buildClosedSphericalCircleFixture({ ...frame, radius, phase, latitude: 0.31, sameSense: sense, singleEdge: true })
    )
    checkSurface(
        `${orientation} closed spherical spline trims respect their periodic endpoints`,
        buildClosedSphericalSplineFixture({ ...frame, radius, phase, sameSense: sense })
    )
    checkSurface(
        `${orientation} spherical lune preserves its mixed rational and circular projections`,
        buildMixedSphericalTrimStep(rotated, { radius })
    )
    checkSurface(
        `${orientation} meridian endpoint repair retains the circular trim across a split`,
        buildCircularSphericalTrimFixture({ ...frame, radius, splitArc: true, sameSense: sense, firstAngle: 0.08 })
    )
    checkSurface(
        `${orientation} spherical and cylindrical trims retain their common edge tolerance`,
        buildSharedSphereCylinderFixture({ placement: frame, radius, firstAngle: -0.28, splitArc: rotated }),
        { minFaces: 2 }
    )
    checkSurface(
        `${orientation} polar cap keeps its cyclic classifier order`,
        buildPolarSphericalTrimFixture({ radius, latitude: -1.1, wireRotation: rotated ? 2 : 1 })
    )

    const split = buildSplitEllipseOwnerFixture({ radius: radius + 1.6, rotated, phase, reverse: rotated, ratio: 0.71, upperPhase: 0.19 })
    checkSurface(`${orientation} trimmed ellipse shares copied ranges with the planar annulus`, split, { minFaces: 2, clone: true })
    checkSurface(
        `${orientation} narrow annulus retains its neighboring cylinder and parametric owners`,
        buildSplitAnnulusOwnerFixture({ phase, rotated, parametric: true, gap: 0.14, reverse: rotated }),
        { minFaces: 3 }
    )
    checkSurface(
        `${orientation} periodic extrusion retains seam intersections and a curved notch`,
        buildPeriodicNotchedExtrusionFixture({ seam: phase, curvedTrim: true, closedCompanion: rotated })
    )
    for (const hyperbola of [false, true]) {
        const support = buildConicTrimmedBsplineFixture({ hyperbola, swapped: rotated, reverse: rotated, splineRails: !rotated })
        checkSurface(
            `${orientation} ${hyperbola ? 'hyperbola' : 'parabola'} trim preserves working parameters and support bounds`,
            support,
            {
                clone: true
            }
        )
    }

    const band = buildSplitPeriodicBsplineBandFixture({
        railSplits: [[1, 2], []],
        quarterTurns: [1, 0],
        uvSwapped: rotated,
        reverseFace: rotated
    })
    checkSurface(`${orientation} periodic spline and planar owners retain shared trims during control refinement`, band, {
        minFaces: 3,
        clone: true
    })
    checkSurface(
        `${orientation} geometric closure survives length transfer with open STEP flags`,
        buildNearClosedSplineSupportFixture({ gap: 0, transpose: rotated, trimRange: [0.1, 0.81] })
    )
    for (const interiorPoleOffset of [0, 0.001]) {
        const stored = buildPeriodicBsplineStoredPcurvesFixture({
            uvSwapped: rotated,
            reverseFace: rotated,
            interiorPoleOffset,
            readUncertainty: 0.001
        })
        checkSurface(`${orientation} stored spline pcurves preserve projection precision at pole offset ${interiorPoleOffset}`, stored)
    }

    const assembly = buildRepeatedStepInstanceFixture(tube, placements)
    checkSurface(`${orientation} repeated cylinder occurrences keep local face budgets and worker provenance`, assembly, {
        clone: true,
        occurrences: 2
    })
    const bandAssembly = buildRepeatedStepInstanceFixture(
        buildPeriodicLatitudeBandFixture({ seam: phase, lowerSeam: phase, upper: 0.35, lower: -0.71 }),
        placements
    )
    checkSurface(`${orientation} torus assembly retains each occurrence and its circular support bounds`, bandAssembly, {
        clone: true,
        occurrences: 2
    })
}
for (const basis of ['circle', 'ellipse', 'bspline', 'rational-bspline']) {
    const metric = new TextDecoder()
        .decode(buildFiniteExtrusionFixture(false, basis))
        .replace('SI_UNIT(.MILLI.,.METRE.)', 'SI_UNIT(.CENTI.,.METRE.)')
    for (const [unit, model] of [
        ['centimetres', metric],
        ['inches', buildFiniteExtrusionFixture(true, basis)]
    ]) {
        checkSurface(`finite ${basis} extrusion controls survive physical unit conversion from ${unit}`, model, {
            extrusion: true,
            parameters: [...settings, { ...relative, linearUnit: 'meter' }]
        })
    }
}

for (const rotated of [false, true]) {
    const orientation = rotated ? 'transformed' : 'axial'
    const phase = rotated ? 0.96 : 0.41
    const radius = rotated ? 6.5 : 4.2
    const offset = rotated ? [3.1, -1.7, 2.4] : [0, 0, 0]
    const profile = [
        [0, 0],
        [10, 0],
        [12, 3],
        [10, 8],
        [6, 7],
        [3, 9],
        [0, 6]
    ]
    const holes = [
        [2, 3],
        [4, 3],
        [6, 2],
        [6, 4],
        [8, 4],
        [8, 2]
    ]
    const vertices = [...profile, ...holes].map(([x, y]) => [x + offset[0], y + offset[1], offset[2]])
    const outer = [0, 1, 2, 3, 4, 5, 6]
    const settings2d = {
        millimetersPerUnit: rotated ? 25.4 : 1,
        lengthUnitName: rotated ? 'inch' : 'millimeter',
        faceSameSense: !rotated,
        boundSameSense: !rotated
    }
    const arc = { type: 'circle', radius: 1, center: [3 + offset[0], 3 + offset[1], offset[2]], zAxis: [0, 0, -1] }
    const varied = [
        ...settings,
        { ...absolute, linearDeflection: 0.06, angularDeflection: 0.4 },
        { ...absolute, linearDeflection: 0.08, angularDeflection: 0.45 }
    ]
    const trim = { ...settings2d, edgeCurves: { 7: arc, 8: arc } }
    const loops = [outer, [7, 8], [9, 10, 11, 12]]
    for (const providedPlanePcurves of [false, true]) {
        checkSurface(
            `${orientation} split arc and second hole keep winding and connectivity with supplied pcurves ${providedPlanePcurves}`,
            createPlanarWireFixture(vertices, loops, { ...trim, providedPlanePcurves }).bytes,
            { parameters: varied }
        )
    }
    for (const companionFirst of [false, true]) {
        const assembly = createPlanarWireFixture(vertices, loops, {
            ...trim,
            lengthUncertainty: 0.00001,
            otherRepresentationUncertainty: 0.008,
            sharedEdgeCompanion: { loopIndex: 0, edgeIndex: 0, offset: [0, 0, 2] },
            companionFirst
        }).bytes
        checkSurface(
            `${orientation} neighboring planar wires retain representation tolerances with companion first ${companionFirst}`,
            assembly,
            { minFaces: 2, clone: true, parameters: varied }
        )
    }
    checkSurface(
        `${orientation} faceted concave profile preserves the polygon pivot angle`,
        createPlanarWireFixture(vertices, [outer], { ...settings2d, faceted: true }).bytes
    )
    checkSurface(
        `${orientation} open profile heals the terminal gap before triangulation`,
        createPlanarWireFixture(vertices, [outer], { ...settings2d, openLoops: [0] }).bytes
    )
    checkSurface(
        `${orientation} offset line support keeps projected trim order after reversal`,
        createPlanarWireFixture(vertices, [outer], {
            ...settings2d,
            lineParameterOffset: 1.75,
            lineVectorMagnitude: 2.4,
            reverseLineCurves: true,
            providedPlanePcurves: true
        }).bytes
    )
    checkSurface(
        `${orientation} crossing wire retains both face fragments at the shared cut`,
        createPlanarWireFixture(
            [
                [0, 0, 0],
                [4, 4, 0],
                [0, 4, 0],
                [4, 0, 0]
            ],
            [[0, 1, 2, 3]],
            settings2d
        ).bytes,
        { occurrences: 2, clone: true }
    )
    checkSurface(
        `${orientation} paired semicircles preserve the clearance between the circular wires`,
        buildPairedArcHoleFixture({ outer: radius, inner: 1.8, clearance: 0.035, phase, rotated }),
        { parameters: varied }
    )
    checkSurface(
        `${orientation} neighboring planar annulus retains all inner boundary vertices`,
        buildNarrowPlanarAnnulusFixture({ radius, gap: 0.017, phase, rotated, fillHole: true }),
        { minFaces: 3 }
    )
    checkSurface(
        `${orientation} rational closed trims preserve containment at disjoint seams`,
        buildPeriodicBsplineAnnulusFixture({ radius, gap: 0.11, phase, rotated, seamQuarterTurns: 1 }),
        { minFaces: 2 }
    )
    checkSurface(
        `${orientation} planar neighbor and curved extrusion retain shared spline parameters`,
        buildBsplineExtrusionWireFixture({ degree: 3, rational: rotated, cap: { returnSegments: 4 } }).bytes,
        { minFaces: 2, clone: true }
    )
    checkSurface(
        `${orientation} independently trimmed spline keeps interior knots after support transfer`,
        createTrimmedPlanarSplineFixture(rotated ? 3 : 2, [0.19, 0.82], rotated ? 25.4 : 1)
    )
}

/**
 * Restarts the entity numbering of a generated model above the preceding one.
 * @param {string} first STEP fragment already in use.
 * @param {string} next New STEP input with a separate reference namespace.
 * @returns {string} Renumbered data records without another STEP wrapper.
 */
function independentRecords(first, next) {
    const start = Math.max(...Array.from(first.matchAll(/#(\d+)=/g), (match) => Number(match[1])))
    return next
        .split('DATA;')[1]
        .split('ENDSEC;')[0]
        .replace(/#(\d+)/g, (_, id) => `#${start + Number(id)}`)
}

/**
 * Joins two independently bounded patches on one tapered support at their common meridian.
 * The two faces retain different surface parameterizations and reference the same seam vertices.
 * @param {boolean} rotated Rotates both parts into the same second frame.
 * @param {boolean} coneFirst Whether the cone is encountered before the revolution.
 * @param {boolean} merge Whether the neighboring faces share an edge in addition to vertices.
 * @returns {Uint8Array} Generated tapered patches.
 */
function neighboringPatches(rotated, coneFirst, merge) {
    const options = { rotated, scale: 3, angle: 0.9, splitRail: true }
    const first = buildLineRevolutionTrimFixture({ ...options, startAngle: 0.3 })
    const next = buildLineRevolutionTrimFixture({ ...options, startAngle: 0.3 + options.angle, directCone: true })
    let second = independentRecords(first, next)
    // Only the two meridian endpoints are coincident. The shared VERTEX_POINT references
    // connect both owner components even though each face has an independent meridian.
    const corners = new Map()
    let shared = 0
    for (const fragment of [first, second]) {
        const points = new Map(Array.from(fragment.matchAll(/#(\d+)=CARTESIAN_POINT\('',\(([^)]+)\)\)/g), (match) => [match[1], match[2]]))
        for (const [_, vertex, location] of fragment.matchAll(/#(\d+)=VERTEX_POINT\('',#(\d+)\)/g)) {
            const position = points.get(location)
            const existing = corners.get(position)
            if (existing === undefined) {
                corners.set(position, vertex)
            } else {
                second = second.replace(new RegExp(`#${vertex}(?=[,)])`, 'g'), `#${existing}`)
                shared++
            }
        }
    }
    assert.equal(shared, 2)
    if (merge) {
        const meridian = Array.from(first.matchAll(/#(\d+)=EDGE_CURVE\('',#(\d+),#(\d+),/g)).find(([, , a, b]) =>
            second.includes(`EDGE_CURVE('',#${b},#${a},`)
        )
        assert.ok(meridian)
        const [, edge, from, to] = meridian
        const adjacent = second.match(new RegExp(`#(\\d+)=EDGE_CURVE\\('',#${to},#${from},`))
        assert.ok(adjacent)
        second = second.replace(`*,*,#${adjacent[1]},.T.`, `*,*,#${edge},.F.`)
    }
    const source = first.replace('ENDSEC;END-ISO-10303-21;', `${second}\nENDSEC;END-ISO-10303-21;`)
    const ids = Array.from(source.matchAll(/#(\d+)=ADVANCED_FACE/g), (match) => Number(match[1]))
    assert.equal(ids.length, 2)
    return buildStepFaceSubsetFixture(source, coneFirst ? ids.toReversed() : ids, {}, { lengthPrecision: 0.00002 })
}

/**
 * Builds two independent product representations with distinct declared uncertainties.
 * @param {boolean} swapped Whether the second product appears first in transfer order.
 * @returns {string} Complete STEP document with both product definitions.
 */
function pairedPrecisions(swapped) {
    const bore = buildSeparateCircularCylinderFixture({ firstAngle: 0.81, secondAngle: 1.94 })
    const cone = buildConicalLatitudeFixture({ phase: 0.71, upperPhase: 1.84 })
    const geometries = [transfer(bore, {}, { lengthPrecision: 0.00001 }), transfer(cone, shifted, { lengthPrecision: 0.0004 })].map(
        (model) => new TextDecoder().decode(model)
    )
    const [first, next] = swapped ? geometries.toReversed() : geometries
    return first.replace('ENDSEC;\nEND-ISO-10303-21;', `${independentRecords(first, next)}\nENDSEC;\nEND-ISO-10303-21;`)
}

for (const rotated of [false, true]) {
    const orientation = rotated ? 'permuted' : 'axial'
    const parameters = [
        ...settings,
        { ...absolute, linearDeflection: 0.003, angularDeflection: 0.8 },
        { ...relative, linearDeflection: 0.0032, angularDeflection: 0.03 }
    ]
    for (const coneFirst of [false, true]) {
        for (const merge of [false, true]) {
            const shared = merge ? 'a meridian' : 'two vertices'
            checkSurface(
                `${orientation} adjacent revolution and cone share ${shared} with cone first ${coneFirst}`,
                neighboringPatches(rotated, coneFirst, merge),
                { minFaces: merge ? 2 : 1, occurrences: merge ? 1 : 2, clone: true, parameters }
            )
        }
    }
    checkSurface(`product-specific tolerances survive reversed representation order ${rotated}`, pairedPrecisions(rotated), {
        occurrences: 2,
        clone: true
    })
    const strip = buildConicTrimmedBsplineFixture({ hyperbola: true, reverse: rotated })
    const plane = new TextDecoder().decode(strip).replace(/#72=B_SPLINE_SURFACE_WITH_KNOTS[^;]*;/, "#72=PLANE('',#38);")
    const placement = rotated ? shifted : {}
    const repr = { lengthPrecision: 0.03, planeAngleFactor: Math.PI / 180 }
    checkSurface(
        `${orientation} planar hyperbolic trims retain bounds in degree-based angular contexts`,
        buildStepFaceSubsetFixture(plane, 80, placement, repr),
        { clone: true }
    )
}

for (const rotated of [false, true]) {
    const placement = rotated ? shifted : {}
    const orientation = rotated ? 'rotated' : 'axial'
    const degreeUnit = { lengthPrecision: 0.03, planeAngleFactor: Math.PI / 180 }
    const parameters = [...settings, { ...absolute, linearDeflection: 0.03, angularDeflection: 0.6 }]
    const cylinder = buildSeparateCircularCylinderFixture({
        firstAngle: 0.49,
        secondAngle: 1.75,
        holes: [{ startAngle: 0.65, endAngle: 0.93 }]
    })
    const torus = buildToroidalRectangleFixture({ u0: 0.54, u1: 1.73, linearEdges: true })
    const band = buildSplitPeriodicBsplineBandFixture({ railSplits: [[1, 2], []], quarterTurns: [1, 0] })
    const assembly = buildRepeatedStepInstanceFixture(transfer(band, placement), placements)
    checkSurface(
        `${orientation} inch-based cylinder retains seam intersections and working tolerances`,
        transfer(cylinder, placement, { lengthUnit: 'inch' }),
        { parameters, clone: true }
    )
    checkSurface(
        `${orientation} inch-based torus retains working-unit projected endpoints`,
        transfer(torus, placement, { lengthUnit: 'inch' }),
        { parameters }
    )
    checkSurface(`${orientation} periodic spline seam survives degree-based angular units`, transfer(band, placement, degreeUnit), {
        parameters,
        minFaces: 3
    })
    checkSurface(`${orientation} repeated spline occurrences keep independent control batches and compacted nodes`, assembly, {
        minFaces: 3,
        clone: true,
        occurrences: 2
    })
}

/**
 * Adds independent 2D straight trims to the four analytic rails of a periodic rectangle.
 * @param {'torus'|'cylinder'} type Support geometry. Cylinder V is a length, torus V is an angle.
 * @param {boolean} rotated Rotates the support and all trims together.
 * @param {number} offset Shift of the lower stored latitude relative to its spatial curve.
 * @returns {Uint8Array} Bounded analytic face with four STEP surface curves.
 */
function storedRectangle(type, rotated, offset) {
    const torus = type === 'torus'
    const u0 = torus ? 0 : 0.2
    const u1 = torus ? u0 + Math.PI / 2 : 1.6
    const v0 = torus ? 0 : 0.3
    const v1 = torus ? Math.PI / 2 : 1.1
    const base = torus
        ? buildToroidalRectangleFixture({ u0, u1, v0, v1, major: 4, minor: 1, phase: 0, ...(rotated ? shifted : {}) })
        : buildSeparateCircularCylinderFixture({
              rotated,
              includeCircularBounds: false,
              holes: [{ startAngle: u0, endAngle: u1, lower: v0, upper: v1 }]
          })
    let source = new TextDecoder().decode(base)
    let next = Math.max(...Array.from(source.matchAll(/#(\d+)=/g), (match) => Number(match[1])))
    const rows = []
    /**
     * Registers an independent 2D entity in this surface model.
     * @param {string} record Entity constructor.
     * @returns {string} STEP entity reference.
     */
    function add(record) {
        const id = `#${++next}`
        rows.push(`${id}=${record};`)
        return id
    }
    const context = add("(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('',''))")
    const support = source.match(/(#\d+)=(?:CYLINDRICAL|TOROIDAL)_SURFACE\(/)[1]
    // The upper circle has reversed edge sense. The cylinder's last axial line
    // starts at the top and the toroidal meridian runs in the positive V direction.
    const rails = [
        [0, v0 + offset, 1, 0],
        [u1, torus ? 0 : v0, 0, 1],
        [0, v1, 1, 0],
        [u0, torus ? 0 : v1, 0, torus ? 1 : -1]
    ]
    const ids = torus ? [29, 31, 33, 35] : [230, 231, 232, 233]
    for (const [index, id] of ids.entries()) {
        const [u, v, du, dv] = rails[index]
        const origin = add(`CARTESIAN_POINT('',(${u || '0.'},${v || '0.'}))`)
        const direction = add(`DIRECTION('',(${du}.,${dv}.))`)
        const vector = add(`VECTOR('',${direction},1.)`)
        const line = add(`LINE('',${origin},${vector})`)
        const definition = add(`DEFINITIONAL_REPRESENTATION('',(${line}),${context})`)
        const pcurve = add(`PCURVE('',${support},${definition})`)
        const record = new RegExp(`(#${id}=EDGE_CURVE\\('',#\\d+,#\\d+,)(#\\d+)`)
        assert.match(source, record)
        source = source.replace(record, (_, prefix, curve) => prefix + add(`SURFACE_CURVE('',${curve},(${pcurve}),.CURVE_3D.)`))
    }
    source = source.replace(/ENDSEC;\s*END-ISO-10303-21;/, `${rows.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    assert.equal(source.match(/=PCURVE\(/g)?.length, 4)
    return new TextEncoder().encode(source)
}

for (const type of ['torus', 'cylinder']) {
    for (const rotated of [false, true]) {
        for (const offset of [0, 0.00002]) {
            checkSurface(
                `${type} validates four supplied pcurves with rotated frame ${rotated} and latitude offset ${offset}`,
                storedRectangle(type, rotated, offset),
                {
                    clone: true,
                    parameters: [
                        ...settings,
                        { ...absolute, linearDeflection: 0.02, angularDeflection: 0.7 },
                        { ...absolute, linearDeflection: 0.009, angularDeflection: 0.37 }
                    ]
                }
            )
        }
    }
}
