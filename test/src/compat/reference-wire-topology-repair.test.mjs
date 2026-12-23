import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { PeriodicWireCases } from '../helpers/periodic-wire-cases.mjs'
import { buildOpenCylinderFixture } from '../helpers/open-cylinder-frontier.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { buildDegeneratePeriodicSurfaceFixture } from '../helpers/degenerate-periodic-surface-fixture.mjs'
import { REFERENCE_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceReady = createRequire(import.meta.url)(REFERENCE_MODULE)({ print: () => {}, printErr: () => {} })

for (const [name, bytes] of [
    ['open chord across a nearly singular revolution', PeriodicWireCases.pin(0.0007, true)],
    ['small rim and curved meridian', PeriodicWireCases.pin(0.0007)],
    ['two pcurves on a geometrically closed U seam', PeriodicWireCases.spline(false, 3.8, 2.7)],
    ['two pcurves on a geometrically closed V seam', PeriodicWireCases.spline(true, 3.8, 2.7)],
    ['two tangent cylinders sharing a circle', PeriodicWireCases.stacked(2.4)],
    ['split circular rails on independent meridians', PeriodicWireCases.cylinder({ split: true, phase: 0.4, reverse: true })],
    ['reused meridian without a supplied pcurve', PeriodicWireCases.cylinder({ seam: 'shared', reverse: true })],
    ['two explicit seam pcurves', PeriodicWireCases.cylinder({ seam: 'shared', pcurves: 'exact' })],
    ['spline meridian crossing the seam', PeriodicWireCases.cylinder({ seam: 'spline', phase: 0.61 })]
]) {
    test(`recovered periodic geometry occupies the expected extent for ${name}`, async () => {
        await assertReferenceSurfaceCoverage(bytes)
    })
}

for (const vInteriorKnot of [0.12, 0.46, 0.88]) {
    test(`trimmed spline keeps only the occupied region with an interior knot at ${vInteriorKnot}`, async () => {
        // The middle knot is inside this trim. The others should not extend the active V range.
        const outer = [0.17, 0.22, 0.73, 0.78]
        const bytes = buildMultiwireBsplineFixture({ outer, holes: [], vInteriorKnot })
        await assertReferenceSurfaceCoverage(bytes)
        await assertReference(bytes)
    })
}

for (const gap of [2.3e-8, 6.1e-8]) {
    test(`distinct vertices within the document tolerance close a three-edge wire at gap ${gap}`, async () => {
        const { bytes } = createPlanarWireFixture(
            [[0, 0, 0], [4.3, 0, 0], [4.3, 2.1, 0], [gap, gap, 0]],
            [[0, 1, 2, 3]],
            { openLoops: [0], lengthUncertainty: 1e-7 }
        )
        await assertReferenceSurfaceCoverage(bytes)
        const result = await assertReference(bytes)
        assert.ok(Math.abs(surfaceArea(result) - 4.3 * 2.1 / 2) < 1e-6)
    })
}

for (const [name, bytes, isolated] of [
    ['finite circular sector', PeriodicWireCases.cylinder({ sweep: 1.75, phase: 0.22 }), false],
    ['closed rails with independent meridians', PeriodicWireCases.cylinder(), false],
    ['complementary arcs', buildOpenCylinderFixture(), true],
    ['complementary arcs with a period shift', PeriodicWireCases.cylinder({
        complement: true, sweep: 1.75, phase: 0.22, pcurves: 'shifted'
    }), true],
    ['complementary arcs with a skewed UV line', PeriodicWireCases.cylinder({
        complement: true, sweep: 1.75, phase: 0.63, pcurves: 'skewed'
    }), true]
]) {
    test(`cylinder occurrences retain directed links and unused nodes for ${name}`, async () => {
        const actual = await assertReference(bytes)
        const [mesh] = actual.meshes
        assert.ok(mesh.index.array.length > 0)
        const unused = mesh.attributes.position.array.length / 3 - new Set(mesh.index.array).size
        assert.equal(unused > 0, isolated)
    })
}

for (const pcurves of ['shifted', 'skewed']) {
    test(`a ${pcurves} pcurve recovers the original sector in document coordinates`, async () => {
        const sector = { phase: 0.22, sweep: 1.75 }
        const baseline = await assertReference(PeriodicWireCases.cylinder({ ...sector, pcurves: 'exact' }))
        const repaired = await assertReference(PeriodicWireCases.cylinder({ ...sector, pcurves }))
        assert.deepEqual(repaired, baseline)
    })
}

for (const [scale, offset, millimetersPerUnit] of [
    [0.83, [0, 0], 1],
    [1.31, [0.4, -0.7], 1],
    [0.91, [-0.3, 0.2], 25.4]
]) {
    test(`partial straight retraces retain the reference thin planar material: scale=${scale}, unit=${millimetersPerUnit}`, async () => {
        const { bytes } = createPlanarWireFixture(
            [
                [0, 0, 0],
                [1, 1e-8 / millimetersPerUnit, 0],
                [2, 0, 0]
            ].map(([x, y, z]) => [x * scale + offset[0], y * scale + offset[1], z]),
            [[0, 1, 2]],
            { millimetersPerUnit }
        )
        await assertReferenceSurfaceCoverage(bytes)
        const actual = await ReadStepFile(bytes, null),
            expected = (await referenceReady).ReadStepFile(bytes, null)
        const comparison = compareReferenceResults(actual, expected, { exactAttributes: false })
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
    })
}

for (const [width, height] of [[2.6, 1.9], [3.1, 2.4]]) {
    test(`self-crossed spline trims retain both repaired lobes and their normals at width ${width}`, async () => {
        const bytes = PeriodicWireCases.crossed(width, height)
        const expected = (await referenceReady).ReadStepFile(bytes, null)
        const actual = await ReadStepFile(bytes, null)
        const comparison = compareReferenceResults(actual, expected, { strictRender: true, exactAttributes: false })
        assert.equal(comparison.equal, true, JSON.stringify(comparison))
        // The intersection is at the center. Each triangular lobe occupies one quarter of the rectangle.
        assert.equal(actual.meshes.length, 2)
        for (const mesh of actual.meshes) {
            assert.ok(Math.abs(surfaceArea({ meshes: [mesh] }) - width * height / 4) < 1e-12)
        }
    })
}

for (const [radius, height] of [[3.8, 2.7], [1.7, 3.2]]) {
    test(`transposed spline supports preserve the cylinder after closed-curve reversal at radius ${radius}`, async () => {
        const bytes = PeriodicWireCases.spline(true, radius, height)
        const expected = (await referenceReady).ReadStepFile(bytes, null)
        const actual = await assertReference(bytes)
        await assertReferenceSurfaceCoverage(bytes)
        assert.deepEqual(
            actual.meshes.map((mesh) => mesh.attributes.position.array.length),
            expected.meshes.map((mesh) => mesh.attributes.position.array.length)
        )
        assert.deepEqual(
            actual.meshes.map((mesh) => mesh.index.array.length),
            expected.meshes.map((mesh) => mesh.index.array.length)
        )
        assert.ok(Math.abs(surfaceArea(actual) - surfaceArea(expected)) <= Math.max(1, surfaceArea(expected)) * 1e-12)
    })
}

for (const [major, minor, digits] of [[0.8, 1.3, 6], [1.3, 1.9, 5]]) {
    test(`spindle pcurves rounded to ${digits} places repair the collapsed UV rectangle`, async () => {
        const bytes = PeriodicWireCases.spindle(major, minor, digits)
        const actual = await assertReference(bytes)
        await assertReferenceSurfaceCoverage(bytes)
        assert.ok(surfaceArea(actual) > 0)
    })
}

for (const options of [
    { type: 'torus', radius: 0.73, minorRadius: 1.19 },
    { type: 'torus', radius: 0.61, minorRadius: 1.47, rotated: true },
    { type: 'cone', radius: 2.3, angle: 0.43 },
    { type: 'cone', radius: 1.73, angle: 0.61, rotated: true }
]) {
    test(`periodic degenerate-wire repair matches reference surface geometry: ${JSON.stringify(options)}`, async () => {
        const bytes = buildDegeneratePeriodicSurfaceFixture(options)
        await assertReferenceSurfaceCoverage(bytes)
        const actual = await ReadStepFile(bytes, null),
            expected = (await referenceReady).ReadStepFile(bytes, null)
        const comparison = compareReferenceResults(actual, expected)
        if (options.type === 'cone') {
            assert.equal(comparison.equal, true, JSON.stringify(comparison))
        } else {
            // Near-tied toroidal grid cells can select another diagonal under
            // double roundoff, changing accumulated mesh normals too.
            // Verify node data exactly at render precision and material area
            // within the default reference relative deflection (0.001).
            for (const mesh of comparison.meshes) {
                assert.equal(mesh.retainedNodes.source, mesh.retainedNodes.reference)
                assert.equal(mesh.triangles.source, mesh.triangles.reference)
                assert.equal(mesh.attributes.position.float32DifferentScalars, 0)
                assert.ok(mesh.attributes.position.maximumDistance <= 1e-10)
            }
            assert.ok(Math.abs(surfaceArea(actual) - surfaceArea(expected)) <= Math.max(1, surfaceArea(expected)) * 0.001)
        }
    })
}

/**
 * Measures material area without depending on vertex order or triangle diagonals.
 * @param {object} result Successful public import.
 * @returns {number} Total triangle area in square output units.
 */
function surfaceArea(result) {
    let area = 0
    for (const mesh of result.meshes) {
        const points = mesh.attributes.position.array
        for (let i = 0; i < mesh.index.array.length; i += 3) {
            const [a, b, c] = mesh.index.array.slice(i, i + 3).map((node) => points.slice(node * 3, node * 3 + 3))
            const u = b.map((value, axis) => value - a[axis]),
                v = c.map((value, axis) => value - a[axis])
            area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2
        }
    }
    return area
}

test('confused vertices around a discarded edge retain the reference closed wire', async () => {
    const { bytes } = createPlanarWireFixture(
        [
            [0, 0, 0],
            [3, 0, 0],
            [3, 2, 0],
            [0, 2, 0]
        ],
        [[0, 1, 2, 3]]
    )
    let text = new TextDecoder().decode(bytes)
    const first = text.match(/(#\d+)=EDGE_CURVE\('',(#\d+),(#\d+),(#\d+),\.T\.\);/)
    const vertex = text.match(new RegExp(`${first[2]}=VERTEX_POINT\\('',(#\\d+)\\);`))
    const duplicate = '#10001',
        collapsed = '#10002',
        occurrence = '#10003'
    text = text.replace(first[0], first[0].replace(first[2] + ',', duplicate + ','))
    text = text.replace(/EDGE_LOOP\('',\(([^)]+)\)\)/, (unused, references) => {
        const edges = references.split(',')
        edges.splice(2, 0, occurrence)
        return `EDGE_LOOP('',(${edges.join(',')}))`
    })
    const additions = `${duplicate}=VERTEX_POINT('',${vertex[1]});\n${collapsed}=EDGE_CURVE('',${first[2]},${duplicate},${first[4]},.T.);\n${occurrence}=ORIENTED_EDGE('',*,*,${collapsed},.T.);\n`
    const end = text.lastIndexOf('ENDSEC;')
    text = text.slice(0, end) + additions + text.slice(end)
    await assertReference(new TextEncoder().encode(text))
})

/**
 * Checks geometry, normals, topology, unused nodes and the complete public hierarchy.
 * @param {Uint8Array} bytes Generated STEP document.
 * @returns {Promise<object>} Verified public result for further geometric checks.
 */
async function assertReference(bytes) {
    const actual = await ReadStepFile(bytes, null)
    const expected = (await referenceReady).ReadStepFile(bytes, null)
    const comparison = compareReferenceResults(actual, expected, { strictRender: true })
    assert.equal(comparison.equal, true, JSON.stringify(comparison))
    return actual
}

for (const [offset, reversed] of [
    [0, false],
    [0.83, true]
]) {
    test(`open crossing wires retain fixed internal links: offset=${offset}, reversed=${reversed}`, async () => {
        const { bytes } = createPlanarWireFixture(
            [
                [0, 0, 0],
                [6, 0, 0],
                [6, 4, 0],
                [0, 4, 0],
                [1.7, 0, 0],
                [1.7, 4, 0],
                [0, 1.3, 0],
                [6, 1.3, 0]
            ],
            [
                [0, 1, 2, 3],
                [4, 5],
                [6, 7]
            ],
            { openLoops: [1, 2], lineParameterOffset: offset, reverseLineCurves: reversed, lineVectorMagnitude: 3.1 }
        )
        const actual = await assertReference(bytes)
        let area = 0
        for (const mesh of actual.meshes) {
            const points = mesh.attributes.position.array
            for (let index = 0; index < mesh.index.array.length; index += 3) {
                const [a, b, c] = mesh.index.array.slice(index, index + 3).map((node) => points.slice(node * 3, node * 3 + 3))
                area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2
            }
        }
        assert.ok(Math.abs(area - 24) < 1e-10, `Missing planar coverage: ${area}`)
    })
}

for (const [scale, shift] of [
    [0.72, [0, 0]],
    [1.37, [2.4, -1.7]]
]) {
    test(`connected spline vertices and self-loop removal preserve reference geometry: scale=${scale}`, async () => {
        /**
         * Applies the same rigid shift and scale to the spline poles and wire vertices.
         * @param {number[]} point Local Cartesian coordinates.
         * @returns {number[]} Coordinates in document units.
         */
        const transform = ([x, y, z]) => [shift[0] + scale * x, shift[1] + scale * y, scale * z]
        const poles = [
            [0, 0, 0],
            [1.2, 0.8, 0],
            [1.9, 1.1, 0],
            [2.7, 0, 0],
            [0, 0.0013, 0]
        ].map(transform)
        const { bytes } = createPlanarWireFixture(
            [
                [-0.4, -0.6, 0],
                [3.6, -0.6, 0],
                [3.6, 1.7, 0],
                [-0.4, 1.7, 0],
                [0, 0, 0],
                [0, 0.0013, 0]
            ].map(transform),
            [
                [0, 1, 2, 3],
                [4, 5]
            ],
            { openLoops: [1], edgeCurves: { 4: { type: 'bspline', degree: 3, poles, knots: [0, 0.43, 1], multiplicities: [4, 1, 4] } } }
        )
        await assertReference(bytes)
    })
}

test('retained and regenerated pcurves split self-crossed trims on spline supports', async () => {
    const { bytes } = createPlanarWireFixture(
        [
            [0, 0, 0],
            [3, 2, 0],
            [3, 0, 0],
            [0, 2, 0]
        ],
        [[0, 1, 2, 3]],
        { providedPlanePcurves: true }
    )
    let text = new TextDecoder().decode(bytes)
    let next = Math.max(...Array.from(text.matchAll(/#(\d+)=/g), (match) => Number(match[1]))) + 1
    const records = []
    const poles = [
        [0, 0, 0],
        [0, 2, 0],
        [3, 0, 0],
        [3, 2, 0]
    ].map((point) => {
        const reference = `#${next++}`
        records.push(`${reference}=CARTESIAN_POINT('',(${point.join(',')}));`)
        return reference
    })
    text = text.replace(
        /(#\d+)=PLANE\([^;]+;/,
        (unused, reference) =>
            `${reference}=B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((${poles[0]},${poles[1]}),(${poles[2]},${poles[3]})),.PLANE_SURF.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);`
    )
    const end = text.lastIndexOf('ENDSEC;')
    text = text.slice(0, end) + records.join('\n') + '\n' + text.slice(end)
    await assertReference(new TextEncoder().encode(text))
})

/**
 * Requires finite indexed surface geometry and the reference occupied extent.
 * @param {Uint8Array} bytes Generated STEP document.
 * @param {object|null} [parameters=null] Common meshing options or the default import settings.
 * @returns {Promise<void>} Resolves after checking all coordinates and index ranges.
 */
async function assertReferenceSurfaceCoverage(bytes, parameters = null) {
    const expected = (await referenceReady).ReadStepFile(bytes, parameters)
    const actual = await ReadStepFile(bytes, parameters)
    assert.equal(expected.success, true)
    assert.equal(actual.success, true)
    assert.equal(actual.meshes.length, expected.meshes.length)
    /**
     * Measures referenced geometry, excluding retained unused nodes.
     * @param {object} result Successful import.
     * @returns {{lower: number[], upper: number[]}} Cartesian limits of the triangles.
     */
    function extent(result) {
        const lower = [Infinity, Infinity, Infinity],
            upper = [-Infinity, -Infinity, -Infinity]
        let triangles = 0
        for (const mesh of result.meshes) {
            const positions = mesh.attributes.position.array
            assert.ok(positions.every(Number.isFinite))
            assert.ok(mesh.attributes.normal.array.every(Number.isFinite))
            triangles += mesh.index.array.length / 3
            for (const node of mesh.index.array) {
                assert.ok(Number.isInteger(node) && node >= 0 && node * 3 + 2 < positions.length)
                for (let axis = 0; axis < 3; axis++) {
                    lower[axis] = Math.min(lower[axis], positions[node * 3 + axis])
                    upper[axis] = Math.max(upper[axis], positions[node * 3 + axis])
                }
            }
        }
        assert.ok(triangles > 0)
        return { lower, upper }
    }
    const referenceExtent = extent(expected),
        sourceExtent = extent(actual)
    const tolerance = Math.max(...referenceExtent.upper.map((value, axis) => value - referenceExtent.lower[axis])) * 0.01 + 1e-7
    for (const side of ['lower', 'upper']) {
        for (let axis = 0; axis < 3; axis++) {
            assert.ok(
                Math.abs(referenceExtent[side][axis] - sourceExtent[side][axis]) < tolerance,
                `Lost surface extent: ${side}[${axis}] ${sourceExtent[side][axis]} versus ${referenceExtent[side][axis]}`
            )
        }
    }
}

for (const [scale, supplied] of [
    [0.81, false],
    [1.29, true]
]) {
    test(`periodic natural boundaries survive rejected pcurves and cache continuation: scale=${scale}, supplied=${supplied}`, async () => {
        /**
         * Places generated support poles and wire vertices in the same model frame.
         * @param {number[]} point Local coordinates.
         * @returns {number[]} Coordinates in document units.
         */
        const place = ([x, y, z]) => [scale * (x + 0.27), scale * (y - 0.42), scale * (z + 0.13)]
        const { bytes } = createPlanarWireFixture(
            [
                [0, 0, 0],
                [2.6, 0, 0],
                [2.6, 1.8, 0],
                [0, 1.8, 0]
            ].map(place),
            [[0, 1, 2, 3]],
            { providedPlanePcurves: supplied }
        )
        let text = new TextDecoder().decode(bytes)
        let next = Math.max(...Array.from(text.matchAll(/#(\d+)=/g), (match) => Number(match[1]))) + 1
        const records = []
        const rows = Array.from({ length: 3 }, (unused, u) =>
            Array.from({ length: 3 }, (unused, v) => {
                const reference = `#${next++}`
                const point = place([1.3 * u, 0.9 * v, 0.21 * (u * (2 - u) + v * (2 - v))])
                records.push(`${reference}=CARTESIAN_POINT('',(${point.join(',')}));`)
                return reference
            })
        )
        text = text.replace(
            /(#\d+)=PLANE\([^;]+;/,
            (unused, reference) =>
                `${reference}=B_SPLINE_SURFACE_WITH_KNOTS('',2,2,(${rows.map((row) => `(${row.join(',')})`).join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(2,1,2),(2,1,2),(0.,1.,2.),(0.,1.,2.),.UNSPECIFIED.);`
        )
        const end = text.lastIndexOf('ENDSEC;')
        text = text.slice(0, end) + records.join('\n') + '\n' + text.slice(end)
        await assertReferenceSurfaceCoverage(new TextEncoder().encode(text), {
            linearDeflectionType: 'absolute_value',
            linearDeflection: scale * 0.03,
            angularDeflection: 0.7
        })
    })
}
