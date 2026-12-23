import assert from 'node:assert/strict'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { buildCircularSphericalTrimFixture } from '../helpers/circular-spherical-trim-fixture.mjs'
import { buildClosedSphericalSplineFixture } from '../helpers/closed-spherical-spline-fixture.mjs'
import { buildConicalLatitudeFixture } from '../helpers/conical-latitude-fixture.mjs'
import { buildConicTrimmedBsplineFixture } from '../helpers/conic-trimmed-bspline-fixture.mjs'
import { buildDegenerateSharedConeFixture } from '../helpers/degenerate-shared-cone-fixture.mjs'
import { buildEmptyPlanarFaceFixture } from '../helpers/empty-planar-face-fixture.mjs'
import { buildExplicitConicalSeamFixture } from '../helpers/explicit-conical-seam-fixture.mjs'
import { buildFiniteExtrusionFixture } from '../helpers/finite-extrusion-fixture.mjs'
import { buildMixedSphericalTrimStep } from '../helpers/mixed-spherical-trim-fixture.mjs'
import { buildMultiFaceFixture } from '../helpers/multi-face-bspline-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildNarrowPlanarAnnulusFixture } from '../helpers/narrow-planar-annulus-fixture.mjs'
import { buildNaturalBsplineSurfaceFixture } from '../helpers/natural-bspline-surface-fixture.mjs'
import { buildPeriodicBsplineCircleBandFixture } from '../helpers/periodic-bspline-circle-band-fixture.mjs'
import { buildPeriodicBsplineInnerWiresFixture } from '../helpers/periodic-bspline-inner-wires-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { buildPeriodicNotchedTorusFixture } from '../helpers/periodic-notched-torus-fixture.mjs'
import { buildPolarSphericalTrimFixture } from '../helpers/polar-spherical-trim-fixture.mjs'
import { buildArcBsplineFixture, buildPlanarArcFixture, buildPlanarSplineFixture } from '../helpers/reference-trim-variants-fixture.mjs'
import { buildRepeatedStepInstanceFixture } from '../helpers/repeated-step-instance-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { buildSharedCirclePlanarCylinderFixture } from '../helpers/shared-circle-planar-cylinder-fixture.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { buildSharedVertexFixture } from '../helpers/shared-vertex-bspline-fixture.mjs'
import { buildSplitAnnulusOwnerFixture } from '../helpers/split-annulus-owner-fixture.mjs'
import { buildSplitEllipseOwnerFixture } from '../helpers/split-ellipse-owner-fixture.mjs'
import { buildSplitMeridianTorusFixture } from '../helpers/split-meridian-torus-fixture.mjs'
import { buildSteppedSleeveFixture } from '../helpers/stepped-sleeve-fixture.mjs'
import { buildToroidalRectangleFixture } from '../helpers/toroidal-rectangle-fixture.mjs'
import { buildTrimmedBsplineBoundaryFixture } from '../helpers/trimmed-bspline-boundary-fixture.mjs'
import { meshingReaders, sharedArcCap } from './reference-meshing-trace-parity.helpers.mjs'

const { stock } = await meshingReaders()
const placement = { permutation: [1, 2, 0], translation: [9.3, -1.7, 0.25] }
const placements = [
    { origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] },
    { origin: [6.5, -8.25, 4.1], zAxis: [1, 0, 0], xAxis: [0, 1, 0] },
    { origin: [-4.1, 2.4, 1.3], zAxis: [0, -1, 0], xAxis: [0, 0, 1] }
]

/**
 * Checks the hierarchy, ordered face spans and complete attribute tables. The ranges
 * deliberately include empty faces, and unused nodes remain part of the comparison.
 * @param {object} result Public importer result.
 * @param {object} expected Independently meshed geometry in the same output units.
 * @returns {void}
 */
function checkMeshes(result, expected) {
    assert.equal(result.success, true)
    assert.deepEqual(result.root, expected.root)
    assert.equal(result.meshes.length, expected.meshes.length)
    for (const [index, mesh] of result.meshes.entries()) {
        const original = expected.meshes[index]
        assert.ok(mesh.brep_faces.length > 0)
        assert.deepEqual(mesh.brep_faces, original.brep_faces, 'face order, colors and triangle counts')
        assert.ok(isDeepStrictEqual(mesh.attributes.position, original.attributes.position), 'vertex order and retained boundary points')
        assert.ok(isDeepStrictEqual(mesh.attributes.normal, original.attributes.normal), 'per-vertex normals')
        assert.ok(isDeepStrictEqual(mesh.index, original.index), 'oriented triangle order')
        let next = 0
        for (const span of mesh.brep_faces) {
            assert.equal(span.first, next)
            assert.ok(span.last >= span.first - 1)
            next = span.last + 1
        }
        assert.equal(3 * next, mesh.index.array.length)
    }
    assert.ok(isDeepStrictEqual(result, expected), 'complete render payload')
}

const clonedJobs = {
    /**
     * Forces independent job graphs so adjacent faces cannot rely on shared mutable samplers.
     * @param {import('../../../src/mesh/jobs/types.mjs').MeshJob[]} jobs Jobs in document order.
     * @param {import('../../../src/mesh/jobs/types.mjs').RunMeshJob} run Normal per-job mesher.
     * @returns {Promise<object[]>} Completed jobs in reverse dispatch order.
     */
    async runMeshJobs(jobs, run) {
        return await Promise.all(jobs.toReversed().map(async (job) => structuredClone(await run(structuredClone(job)))))
    }
}

for (const [family, bytes] of [
    ['empty circular trim before a bounded plane', buildEmptyPlanarFaceFixture({ includeBoundedFace: true })],
    ['annular ring with sub-deflection width', buildNarrowPlanarAnnulusFixture({ gap: 0.013, rotated: true })],
    ['planar reverse traversal and split line support', buildPlanarArcFixture({ lineCount: 11, reverseWire: true, reversed: true })],
    ['short analytic chain beside cubic edges', buildPlanarSplineFixture({ lineCount: 3, oneArc: true })],
    ['long line chain beside cubic edges', buildPlanarSplineFixture({ lineCount: 16, reverseWire: true })],
    ['planar hole with alternating arc and line segments', buildSharedCirclePlanarCylinderFixture()],
    ['semicircle shared by a planar return and a cylinder', sharedArcCap(8, 1.23).bytes],
    [
        'annular shoulders and reversed bore',
        buildSteppedSleeveFixture({
            sections: [
                [2.1, 1.1],
                [4.3, 1.4],
                [2.65, 7.3],
                [5.3, 0.9]
            ],
            bore: 1.5,
            placement
        })
    ],
    ['diametric cylinder with displaced seam', buildSeparateCircularCylinderFixture({ firstAngle: 0.15, secondAngle: Math.PI + 0.15 })],
    [
        'rotated cylinder with two unrelated inner rails',
        buildSeparateCircularCylinderFixture({
            rotated: true,
            holes: [
                { startAngle: 0.65, endAngle: 1.75, lower: 0.7, upper: 2.1 },
                { startAngle: 2.7, endAngle: 4.15, lower: 2.7, upper: 4.3, splineRails: true }
            ]
        })
    ],
    [
        'short cylindrical patch below a quarter turn',
        buildSeparateCircularCylinderFixture({ includeCircularBounds: false, holes: [{ startAngle: 0.63, endAngle: 1.31 }] })
    ],
    [
        'long cylindrical patch with reversed spline rails',
        buildSeparateCircularCylinderFixture({
            includeCircularBounds: false,
            faceSameSense: true,
            holes: [{ startAngle: 0.12, endAngle: 2.97, splineRails: true }]
        })
    ],
    [
        'conical seam with reversed first occurrence',
        buildExplicitConicalSeamFixture({ rotated: true, reversedFirst: true, faceSameSense: false })
    ],
    ['two conical latitudes across a periodic seam', buildConicalLatitudeFixture({ upperFirst: true, phase: 0.8, upperPhase: 2.1 })],
    ['near-apex circle shared by a cap and a cone', buildDegenerateSharedConeFixture({ rotated: true })],
    ['spherical cap with a closed rational latitude', buildClosedSphericalSplineFixture({ phase: 0.43, sameSense: false })],
    ['split spherical trim sharing cylinder arcs', buildSharedSphereCylinderFixture({ splitArc: true, placement })],
    ['spherical pole and rational meridians', buildPolarSphericalTrimFixture({ latitude: -0.8, wireRotation: 1 })],
    ['reverse-oriented mixed spherical boundary', buildMixedSphericalTrimStep(true)],
    ['tilted spherical spline trims', buildCircularSphericalTrimFixture({ splineArcs: true, splitArc: true, ...placement })],
    ['elliptic extrusion with a rotated seam', buildPeriodicNotchedExtrusionFixture({ seam: 1.1, axis: [0, 1, 0] })],
    [
        'circular extrusion with a curved notch',
        buildPeriodicNotchedExtrusionFixture({ circle: true, curvedTrim: true, faceSameSense: false })
    ],
    ['paired closed extrusion rails', buildPeriodicNotchedExtrusionFixture({ closedCompanion: true, height: 8.7 })],
    [
        'long dense extrusion with split planar return',
        buildBsplineExtrusionWireFixture({ cap: { returnSegments: 12 }, rational: true }).bytes
    ],
    [
        'reversed extrusion with leading planar cap',
        buildBsplineExtrusionWireFixture({ cap: { first: true, returnSegments: 4 }, reverseLoop: true }).bytes
    ],
    ['shared circular annulus', buildSplitAnnulusOwnerFixture({ radius: 5.7, phase: 0.83, reverse: true })],
    ['shared elliptical annulus', buildSplitEllipseOwnerFixture({ ratio: 0.74, rotated: true })],
    ['toroidal meridian split at oblique arcs', buildSplitMeridianTorusFixture({ rotated: true, splitAngle: 0.93 })],
    ['notched toroidal band', buildPeriodicNotchedTorusFixture({ lowerFirst: true, seam: 1.15 })],
    ['quarter-turn toroidal sector', buildToroidalRectangleFixture({ u0: 0, u1: Math.PI / 2, ...placement })],
    ['direct cubic patch on natural boundaries', buildNaturalBsplineSurfaceFixture(0.65, true)],
    ['short direct spline with four mixed rails', buildArcBsplineFixture({ count: 3, span: 1.15 * Math.PI })],
    ['reverse spline with five mixed rails', buildArcBsplineFixture({ count: 4, reversed: true })],
    ['trimmed rational support', buildTrimmedBsplineBoundaryFixture({ rational: true })],
    ['transposed direct spline with planar conic trims', buildConicTrimmedBsplineFixture({ swapped: true, hyperbola: true })],
    [
        'reversed cubic with interior knots and two holes',
        buildMultiwireBsplineFixture({ reverseCurves: true, rotate: true, vInteriorKnot: 0.4 })
    ],
    [
        'tight rounded band with shifted parameters',
        buildPeriodicBsplineCircleBandFixture({ scale: 0.42, parameterOffset: 0.5, splineRails: true })
    ],
    [
        'two inner trims bounded by meridians and arcs',
        buildPeriodicBsplineInnerWiresFixture({
            holes: [
                { quarterTurn: 1, first: 0.14, last: 0.38 },
                { quarterTurn: 2, first: 0.54, last: 0.85 }
            ]
        })
    ],
    ['stored spline pcurves across a reversed face', buildPeriodicBsplineStoredPcurvesFixture({ reverseFace: true })],
    ['shared vertices across independently supported patches', buildSharedVertexFixture(6)],
    ['separate trims sharing one shape budget', buildMultiFaceFixture(6)],
    ['placed spline boundaries at three occurrences', buildRepeatedStepInstanceFixture(buildMultiwireBsplineFixture(), placements)],
    ['spherical trims at three occurrences', buildRepeatedStepInstanceFixture(buildSharedSphereCylinderFixture(), placements)]
]) {
    for (const [mode, params] of [
        ['shape ratio', null],
        [
            'absolute tolerance in inches',
            { linearUnit: 'inch', linearDeflectionType: 'absolute_value', linearDeflection: 0.001, angularDeflection: 0.64 }
        ],
        [
            'relative tolerance in meters',
            { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.003, angularDeflection: 0.39 }
        ]
    ]) {
        test(`${family} with ${mode}`, async () => {
            const expected = stock.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes.some((mesh) => mesh.index.array.length > 0))
            const result = await ReadStepFile(bytes, params, params === null ? undefined : { parallelMesh: clonedJobs })
            checkMeshes(result, expected)
        })
    }
}

for (const basis of ['line', 'circle', 'ellipse', 'bspline', 'rational-bspline']) {
    for (const linearUnit of ['millimeter', 'inch']) {
        test(`finite ${basis} extrusion in ${linearUnit} geometry preserves basis parameters and trim lengths`, async () => {
            const bytes = buildFiniteExtrusionFixture(linearUnit === 'inch', basis)
            const params = { linearUnit, linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.55 }
            const expected = stock.ReadStepFile(bytes, params)
            assert.equal(expected.success, true)
            assert.ok(expected.meshes[0].index.array.length > 0)
            checkMeshes(await ReadStepFile(bytes, params), expected)
        })
    }
}
