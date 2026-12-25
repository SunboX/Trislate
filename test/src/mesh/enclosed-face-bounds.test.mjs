import assert from 'node:assert/strict'
import test from 'node:test'
import { LineRevolutionGeometry } from '../../../src/brep/surfaces/analytic/adaptors/revolution-parameters.mjs'
import { WorkingSurfaceBounds } from '../../../src/mesh/bounds/working.mjs'
import { PcurveApproximation } from '../../../src/mesh/sampler/bspline/projected-pcurves/approximation.mjs'
import { BsplineFaceBounds, SphericalFaceBounds } from '../../../src/mesh/sampler/geometry/bounds/bounds.mjs'
import { resolveTrimmedRuledAnalyticFaceBoundingBox } from '../../../src/mesh/sampler/ruled-surfaces/face-bounds.mjs'
import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import { buildConicalTransferFixture } from '../helpers/conical-transfer-fixture.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { PlacedFaces } from '../helpers/placed-faces.mjs'
import { createRandom } from '../helpers/repeatable-random.mjs'
import { transferFaces } from '../helpers/transferred-faces.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

const identity = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
]

/**
 * Turns the axes of the file at random.
 * @param {() => number} random Source of numbers between 0 and 1.
 * @returns {number[][]} Perpendicular axes of length 1.
 */
function turnAxes(random) {
    const values = [0, 1, 2, 3].map(() => random() - 0.5)
    const [w, x, y, z] = values.map((value) => value / Math.hypot(...values))
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
        [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
        [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)]
    ]
}

/**
 * Builds a shape of faces at random places.
 * @param {number} seed Seed of the shape. Every third shape has faces along the axes only.
 * @param {number} count Number of faces.
 * @returns {object[]} Transferred faces of one shape.
 */
function buildShape(seed, count) {
    const random = createRandom(seed)
    const file = new GeneratedStepFaces()
    const kinds = PlacedFaces.kinds()
    for (let index = 0; index < count; index += 1) {
        const origin = [0, 1, 2].map(() => 16 * random() - 8)
        const axes = seed % 3 === 0 ? identity : turnAxes(random)
        new PlacedFaces(file, origin, axes).add(kinds[index % kinds.length], 0.5 + 2.5 * random(), random)
    }
    return transferFaces(file.bytes()).map(({ face }) => face)
}

/**
 * Unites the boxes of single faces.
 * @param {{min: number[], max: number[]}[]} boxes Boxes in the same coordinates.
 * @returns {{min: number[], max: number[]}} Smallest common box.
 */
function unite(boxes) {
    return {
        min: [0, 1, 2].map((axis) => Math.min(...boxes.map(({ min }) => min[axis]))),
        max: [0, 1, 2].map((axis) => Math.max(...boxes.map(({ max }) => max[axis])))
    }
}

/**
 * Resolves the box of a shape and the boxes of its faces one by one.
 * @param {object[]} faces Faces of the shape.
 * @param {number} [scale=1] Working units per unit of the file.
 * @param {number[][]} [matrix] Placement, by default none.
 * @returns {{shape: object, faces: object[]}} Boxes in working units. A single face never lies inside of a box.
 */
function resolveBoxes(faces, scale = 1, matrix = undefined) {
    const scope = { pcurveBoundingFaces: faces, workingLengthScale: scale, modelPrecision: 1e-7 }
    return {
        shape: WorkingSurfaceBounds.resolveBounds(faces, scale, matrix, scope),
        faces: faces.map((face) => WorkingSurfaceBounds.resolveBounds([face], scale, matrix, scope))
    }
}

test('a shape has the common box of all its faces', () => {
    for (let seed = 1; seed <= 36; seed += 1) {
        const faces = buildShape(seed, 16)
        assert.equal(faces.length, 16)
        const axes = turnAxes(createRandom(1000 + seed))
        const [below, above] = [-1, 1].map((side) => [...axes.map((row, axis) => [...row, side * (70 + 100 * axis)]), [0, 0, 0, 1]])
        for (const [scale, placement] of [
            [1, undefined],
            [25.4, above],
            [0.001, below]
        ]) {
            const boxes = resolveBoxes(faces, scale, placement)
            assert.deepEqual({ min: boxes.shape.min, max: boxes.shape.max }, unite(boxes.faces), `Shape ${seed} with scale ${scale}`)
        }
    }
})

test('a face that reaches beyond the others on one side determines this side of the box', () => {
    for (const kind of PlacedFaces.kinds()) {
        for (let seed = 1; seed <= 9; seed += 1) {
            /**
             * Builds a shape of the tested face and small disks.
             * @param {number[][]} corners Centers of the disks.
             * @returns {object[]} Transferred faces. The tested one is the first.
             */
            const build = (corners) => {
                const file = new GeneratedStepFaces()
                const random = createRandom(seed)
                new PlacedFaces(file, [1, 2, 3], seed % 3 === 0 ? identity : turnAxes(random)).add(kind, 2, random)
                corners.forEach((corner) => new PlacedFaces(file, corner, identity).add('disk', 0.001, random))
                return transferFaces(file.bytes()).map(({ face }) => face)
            }
            const { min, max } = resolveBoxes(build([])).faces[0]
            for (let side = 0; side < 6; side += 1) {
                const corners = [min.map((value) => value - 50), max.map((value) => value + 50)]
                const [corner, axis] = [corners[side < 3 ? 0 : 1], side % 3]
                // The other faces end two percent before the tested one on this side, and far behind it on all others.
                corner[axis] = side < 3 ? min[axis] + 0.02 * (max[axis] - min[axis]) : max[axis] - 0.02 * (max[axis] - min[axis])
                const { shape, faces } = resolveBoxes(build(corners))
                assert.deepEqual({ min: shape.min, max: shape.max }, unite(faces), `${kind} ${seed}, side ${side}`)
            }
        }
    }
})

test('a face inside the box of the others needs no bounds of its own', (t) => {
    const evaluations = [
        t.mock.method(SphericalFaceBounds, 'resolveSphericalRangeBoundingBox'),
        t.mock.method(BsplineFaceBounds, 'resolveFaceBoundingBoxSupportPoints'),
        t.mock.method(LineRevolutionGeometry, 'rotateRevolutionMeridian')
    ]
    const file = new GeneratedStepFaces()
    const random = createRandom(1)
    for (const kind of ['cap', 'patch', 'cone', 'cylinder', 'torus', 'spline revolution', 'circle revolution']) {
        new PlacedFaces(file, [3, 2, 1], identity).add(kind, 1, random)
    }
    // Two disks far apart span the box in all directions.
    for (const side of [-20, 20]) {
        new PlacedFaces(file, [side, side, side], turnAxes(random)).add('disk', 1, random)
    }
    const faces = transferFaces(file.bytes()).map(({ face }) => face)
    evaluations.forEach((evaluation) => evaluation.mock.resetCalls())
    const box = WorkingSurfaceBounds.resolveBounds(faces, 1, undefined, { pcurveBoundingFaces: faces, workingLengthScale: 1 })
    assert.deepEqual(
        evaluations.map((evaluation) => evaluation.mock.callCount()),
        [0, 0, 0]
    )
    assert.deepEqual({ min: box.min, max: box.max }, unite(resolveBoxes(faces.slice(-2)).faces))
    assert.deepEqual(
        evaluations.map((evaluation) => evaluation.mock.callCount()),
        [0, 0, 0]
    )
    resolveBoxes(faces)
    assert.ok(evaluations.every((evaluation) => evaluation.mock.callCount() > 0))
})

test('only a shape of unlimited planes has no gap around its box', () => {
    const faces = buildShape(4, 6)
    const planes = [0, 1].map(() => ({ ...faces[0], bounds: [], unboundedFace: true }))
    assert.equal(resolveBoxes(planes).shape.computedZeroGap, true)
    for (const face of faces.slice(1)) {
        const { min, max, computedZeroGap } = resolveBoxes([...planes, face]).shape
        assert.ok(Math.min(...min) <= -1e100 && Math.max(...max) >= 1e100)
        assert.equal(computedZeroGap, undefined)
    }
})

test('a cone without edges stays unlimited inside of other faces', () => {
    const shape = buildShape(4, 12)
    const apex = -1 / Math.tan(0.32)
    const [beside, onApex] = [
        [2, 0, 0],
        [0, 0, apex]
    ].map((point) => transferFaces(buildConicalTransferFixture([{ angle: 0.32, radius: 1, point }]))[0].face)
    assert.equal(beside.bounds[0].edges.length, 0)
    const { min, max } = resolveBoxes([...shape, beside]).shape
    assert.deepEqual([...min, ...max], [-1e100, -1e100, -1e100, 1e100, 1e100, 1e100])
    const { shape: box, faces: boxes } = resolveBoxes([...shape, onApex])
    assert.deepEqual({ min: box.min, max: box.max }, unite(boxes))
})

test('a face without exact bounds leaves the exact box of the other faces when it lies inside', () => {
    for (const [offset, isInside] of [
        [0, true],
        [30, false]
    ]) {
        const file = new GeneratedStepFaces()
        const random = createRandom(2)
        for (const side of [-20, 20]) {
            new PlacedFaces(file, [side, side, side], turnAxes(random)).add('disk', 1, random)
        }
        new PlacedFaces(file, [offset, 0, 0], identity).add('sphere', 3, random)
        const faces = transferFaces(file.bytes()).map(({ face }) => face)
        faces[2].bounds.push({ ...faces[2].bounds[0], edges: [], loopType: 'vertex' })
        const boxes = resolveBoxes(faces)
        // The exact bounds of a sphere with a point as a further bound are not available. A caller then estimates the box from the edges.
        assert.equal(boxes.faces[2], null)
        assert.deepEqual(boxes.shape && { min: boxes.shape.min, max: boxes.shape.max }, isInside ? unite(boxes.faces.slice(0, 2)) : null)
    }
})

test('holes and the seam of a band do not change the box of a face', () => {
    const patches = {
        patch: ['patch with a hole', 'patch after its hole', 'patch with two holes'],
        'wide patch': ['wide patch with a hole']
    }
    const bands = {
        'band with a seam': [
            'band',
            'band with a hole',
            'band after its hole',
            'band with a seam and a hole',
            'band with a seam and two holes',
            'band with shifted edges',
            'band with divided edges'
        ]
    }
    const closed = { 'surface with a hole': ['surface with two holes'] }
    const outlines = {
        sphere: { ...patches, ...bands, ...closed },
        'revolved line': { ...patches, ...bands },
        'revolved circle': { ...patches, ...bands, ...closed },
        'revolved spline': { ...patches, ...bands },
        'revolved closed spline': { ...patches, ...bands, ...closed },
        // A single wire on this surface always bounds the part inside, so that no surface with a hole can be compared.
        'revolved diameter circle': { ...patches, ...bands }
    }
    for (const [support, groups] of Object.entries(outlines)) {
        for (const start of [0.4, 2.2]) {
            /**
             * Bounds a face on the support.
             * @param {string} name Name of its wires.
             * @returns {number[]} Lowest and highest coordinates.
             */
            const bound = (name) => {
                const { bytes } = WireCombinations.build(support, name, { start })
                const { min, max } = resolveBoxes(transferFaces(bytes).map(({ face }) => face)).shape
                return [...min, ...max]
            }
            for (const [outline, names] of Object.entries(groups)) {
                const expected = bound(outline)
                for (const name of names) {
                    const step = Math.max(...bound(name).map((value, side) => Math.abs(value - expected[side])))
                    assert.ok(step < 1e-9, `${support}, ${name}, ${start}: ${step}`)
                }
            }
        }
    }
})

test('the box of a revolved face with spline edges is not searched with projections that nobody reads', (t) => {
    const projections = t.mock.method(PcurveApproximation, 'build')
    for (const support of ['revolved circle', 'revolved diameter circle', 'revolved spline']) {
        const [{ face, surface }] = transferFaces(WireCombinations.perforate(support, false, { count: 2, sides: 4 }).bytes)
        assert.equal(surface.type, 'surface_of_revolution')
        projections.mock.resetCalls()
        assert.equal(resolveTrimmedRuledAnalyticFaceBoundingBox(face, surface, { modelPrecision: 1e-7, lengthUnitScale: 1 }), null)
        assert.equal(projections.mock.callCount(), 0, support)
    }
})

test('the bodies of a model find the owners of their edges in one common table', (t) => {
    const file = new GeneratedStepFaces()
    const random = createRandom(5)
    const kinds = ['cap', 'extruded circle']
    for (let index = 0; index < 12; index += 1) {
        new PlacedFaces(file, [20 * index, 0, 0], turnAxes(random)).add(kinds[index % kinds.length], 2, random)
    }
    const faces = transferFaces(file.bytes()).map(({ face }) => face)
    const options = { pcurveBoundingFaces: faces, workingLengthScale: 1, modelPrecision: 1e-7 }
    const { mock } = t.mock.method(EdgePointAccess, 'buildEdgeOwnerSamplingInputs')
    /**
     * Bounds every face as a body of its own.
     * @returns {{min: number[], max: number[]}[]} One box for each face.
     */
    const resolveBodies = () => faces.map((face) => WorkingSurfaceBounds.resolveBounds([face], 1, undefined, options))
    /**
     * Counts the tables of the whole model since the last count.
     * @returns {number} Number of tables.
     */
    const countTables = () => {
        const { length } = mock.calls.filter((call) => call.arguments[0] === faces)
        mock.resetCalls()
        return length
    }
    const single = resolveBodies()
    assert.ok(single.every(Boolean))
    assert.equal(countTables(), 12)
    assert.deepEqual(WorkingSurfaceBounds.withBoundsCache(options, resolveBodies), single)
    assert.equal(countTables(), 1)

    // The table is only valid as long as nobody changes the wires, which is no longer certain after the calculation.
    WorkingSurfaceBounds.withBoundsCache(options, resolveBodies)
    assert.equal(countTables(), 1)
})
