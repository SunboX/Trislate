import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceBuild = createRequire(import.meta.url)(REFERENCE_MODULE)()

/**
 * Constructs a lens inside a cylindrical patch. The rational quadratic arcs have the
 * same circular XY projection and opposite axial bows. Coarse sampling leaves just
 * the two common endpoints, both at exactly the same working V.
 * @param {boolean} sameSense Face orientation relative to the reference cylindrical support.
 * @returns {Uint8Array} Synthetic STEP bytes with an outer wire and a two-arc inner wire.
 */
function buildCylindricalLens(sameSense) {
    const bytes = buildSeparateCircularCylinderFixture({
        radius: 4.1,
        faceSameSense: sameSense,
        includeCircularBounds: false,
        holes: [
            { startAngle: 0.36, endAngle: 2.25, lower: -3, upper: 4 },
            { startAngle: 0.89, endAngle: 1.75, lower: 0.4, upper: 0.4, splineRails: true }
        ]
    })
    // Join the two spline rails to the same topological endpoints. Their end
    // poles coincide in XYZ, and the intermediate pole controls their bow.
    let source = new TextDecoder().decode(bytes)
        .replace("#301=EDGE_LOOP('',(#302,#303,#304,#305));", "#301=EDGE_LOOP('',(#302,#304));")
        .replace("#332=EDGE_CURVE('',#312,#313,", "#332=EDGE_CURVE('',#311,#310,")
    for (const [poleId, worldZ] of [[371, 3.84], [377, 5.04]]) {
        const elevation = new RegExp(`(#${poleId}=CARTESIAN_POINT\\('',\\([^,]+,[^,]+,)[^,)]+`)
        source = source.replace(elevation, (match, prefix) => prefix + worldZ)
    }
    return new TextEncoder().encode(source)
}

/**
 * Bounds a conical patch between a horizontal circle and an oblique elliptical section.
 * The two section planes meet at the chord x = c on the lower cap. Both ends of
 * each arc are at z = 0, so a coarse polygon can lose the entire axial range.
 *
 * @param {number} halfSweep Positive half-angle of the circular arc, in radians.
 * @param {number} slope Positive rise per unit X, small enough to give a short elliptical arc.
 * @returns {Uint8Array} STEP shell with a planar base and a conical patch.
 */
function buildConeSection(halfSweep, slope) {
    const step = new GeneratedStepFaces()
    const radius = 4.25
    const angle = 0.41
    const c = radius * Math.cos(halfSweep)
    const y = radius * Math.sin(halfSweep)
    const start = [c, -y, 0]
    const end = [c, y, 0]
    const lower = step.arc([0, 0, 0], radius, start, end)

    // Substituting z = slope * (x - c) into the cone gives x² + y² = (q + a x)².
    // Completing the square gives the ellipse center and its X radius in projection.
    const a = slope * Math.tan(angle)
    const q = radius - a * c
    const centerX = a * q / (1 - a * a)
    const xRadius = q / (1 - a * a)
    // A rational quadratic reproduces the arc exactly. Its middle pole is the
    // tangent intersection and its weight is the cosine of half the ellipse sweep.
    const weight = (c - centerX) / xRadius
    const controlX = centerX + xRadius / weight
    const control = [controlX, 0, slope * (controlX - c)]
    const poles = [start, control, end].map((point) => step.point(point))
    const ellipse = step.add(
        `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${poles.join(',')}),.UNSPECIFIED.,.F.,.F.)` +
            'B_SPLINE_CURVE_WITH_KNOTS((3,3),(0.,1.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()' +
            `RATIONAL_B_SPLINE_CURVE((1.,${weight},1.))REPRESENTATION_ITEM(''))`
    )
    const upper = step.edge(ellipse, start, end)
    const cone = step.add(`CONICAL_SURFACE('',${step.placement()},${radius},${angle})`)
    step.face(cone, [[lower, ...GeneratedStepFaces.reverse([upper])]])

    const remainder = step.arc([0, 0, 0], radius, end, start)
    const base = step.plane(step.placement([0, 0, 0], [0, 0, -1]))
    step.face(base, [GeneratedStepFaces.reverse([lower, remainder])])
    return step.bytes()
}

test('a coarse cylindrical hole retains both reference endpoints and the fixed link between them', async () => {
    const reference = await referenceBuild
    for (const sameSense of [true, false]) {
        const bytes = buildCylindricalLens(sameSense)
        for (const [linearDeflection, angularDeflection] of [[0.04, 0.4], [2, 2.9]]) {
            const params = { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection }
            const expected = reference.ReadStepFile(bytes, params)
            assert.ok(expected.meshes[0].index.array.length > 0)
            assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
        }
    }
})

test('cylinders intersecting along a shared ellipse retain the complete mesh at coarse deflection', async () => {
    const reference = await referenceBuild
    const params = { linearDeflectionType: 'absolute_value', linearDeflection: 15, angularDeflection: 3 }
    // Vary the ellipse inclination, seam directions and which face supplies the shared edge first.
    for (const [radius, height, secondRailTilt, secondRailPhase, first, rotated] of [
        [2.3, 4.7, 0.42, 0.15, true, false],
        [4.2, 6.3, 0.31, -0.87, false, true],
        [3.25, 8.4, 0.54, 1.3, true, true]
    ]) {
        const bytes = buildSeparateCircularCylinderFixture({
            radius,
            height,
            secondRailTilt,
            secondRailPhase,
            rotated,
            firstAngle: 0.89,
            secondAngle: 1.75,
            intersectingCylinder: { length: 6.7, meridian: 0.8, vertexAngle: 2.9, first }
        })
        const expected = reference.ReadStepFile(bytes, params)
        assert.equal(expected.meshes[0].brep_faces.length, 2)
        assert.ok(expected.meshes[0].brep_faces.every((face) => face.last >= face.first))
        assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
    }
})

test('coarse sampling collapses only the cone while its planar neighbor remains meshed', async () => {
    const reference = await referenceBuild
    for (const [halfSweep, slope] of [[0.23, 0.7], [0.55, 0.24]]) {
        const bytes = buildConeSection(halfSweep, slope)
        for (const [linearDeflection, angularDeflection, collapsed] of [[15, 3, true], [0.02, 0.4, false]]) {
            const params = { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection }
            const expected = reference.ReadStepFile(bytes, params)
            const faces = expected.meshes[0].brep_faces
            assert.equal(faces.length, 2)
            assert.equal(faces[0].last < faces[0].first, collapsed)
            assert.ok(faces[1].last >= faces[1].first)
            assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
        }
    }
})

test('a cone adjoining the cylinder retains physical rail cuts at coarse deflections', async () => {
    const bytes = buildSeparateCircularCylinderFixture({ coneContinuation: true })
    const reference = await referenceBuild
    for (const [linearDeflection, angularDeflection] of [[0.5, 2.5], [15, 3]]) {
        const params = { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection }
        const expected = reference.ReadStepFile(bytes, params)
        assert.ok(expected.meshes[0].index.array.length > 0)
        assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
    }
})
