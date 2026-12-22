import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'

import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { compareGeneratedSurface } from '../compat/surface-mesh-comparison.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { sampleReferencePureSplineReplay } from './reference-pure-spline-replay-test-helpers.mjs'
import { AnalyticGeometry, PlanarTopology } from './surface-sampler-test-helpers.mjs'

/**
 * @typedef {object} Patch
 * @property {number[]} radii Three meridian control radii in millimetres. A zero endpoint lies on the rotation axis.
 * @property {number} height Distance between the two end planes in millimetres.
 * @property {number} weight Weight of the middle meridian control point.
 * @property {boolean} [reverse=false] Reverse the boundary traversal.
 * @property {boolean} [joined=false] Add the other half of the shell using the same two meridian edges.
 * @property {boolean} [hole=false] Cut out the middle half of each parameter interval on the first quadrant.
 */

/** @type {Map<string, Patch>} */
const patches = new Map([
    ['full knot domain', { radii: [2, 3, 1], height: 2, weight: 0.8 }],
    ['collapsed upper boundary', { radii: [2, 3, 0], height: 3, weight: 0.8 }],
    ['two-edge lens', { radii: [0, 3, 0], height: 3, weight: 0.65, reverse: true }],
    ['short reversed wire', { radii: [1, 1.2, 1.05], height: 0.1, weight: 1.15, reverse: true }],
    ['shared meridian edges', { radii: [2, 2, 1.5], height: 2, weight: Math.SQRT1_2, joined: true }],
    ['interior rational trim', { radii: [2, 3, 1], height: 2, weight: 0.8, hole: true }]
])

/**
 * Restricts a rational quadratic Bézier span to [1/4, 3/4] by evaluating its blossom in homogeneous coordinates.
 * @param {number[][]} poles Three planar control points, each stored as [x, y, weight].
 * @returns {number[][]} Restricted planar control points with their new weights.
 */
function middleSpan(poles) {
    return [[0.25, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([a, b]) => {
        const coefficients = [(1 - a) * (1 - b), a * (1 - b) + b * (1 - a), a * b]
        const weights = poles.map((pole, i) => pole[2] * coefficients[i])
        const total = weights[0] + weights[1] + weights[2]
        const xy = [0, 1].map((axis) => poles.reduce((sum, pole, i) => sum + pole[axis] * weights[i], 0) / total)
        return [...xy, total]
    })
}

/**
 * Builds a pair of rational quadratic spans around the axis and a weighted profile along it.
 * Only 3D curves are supplied, so the importer must construct the parameter-space boundaries.
 * @param {Patch} patch Dimensions, topology and traversal of the generated face or face pair.
 * @returns {Uint8Array} STEP shell in millimetres.
 */
function buildPatch({ radii, height, weight, reverse = false, joined = false, hole = false }) {
    const model = new GeneratedStepFaces()
    const profile = radii.map((radius, i) => [radius, (height * i) / 2, i === 1 ? weight : 1])
    const q = Math.SQRT1_2
    const halfTurn = [
        [1, 0, 1],
        [1, 1, q],
        [0, 1, 1],
        [-1, 1, q],
        [-1, 0, 1]
    ]
    /** @type {Map<string, string>} */
    const meridians = new Map()

    /**
     * Writes a quadratic trim, with a double interior knot for a complete half-turn.
     * @param {number[][]} poles Cartesian control points.
     * @param {number[][]} factors Planar generating curve with weights in its third column.
     * @returns {string} STEP edge reference in increasing parameter order.
     */
    function edge(poles, factors) {
        const points = poles.map((point) => model.point(point))
        const weights = factors.map((pole) => pole[2])
        const knots = poles.length === 5 ? '(3,2,3),(-1.,0.,1.)' : '(3,3),(0.,1.)'
        const curve = model.add(
            `(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${points}),.UNSPECIFIED.,.F.,.F.)` +
                `B_SPLINE_CURVE_WITH_KNOTS(${knots},.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()` +
                `RATIONAL_B_SPLINE_CURVE((${weights}))REPRESENTATION_ITEM(''))`
        )
        return model.edge(curve, poles[0], poles.at(-1))[0]
    }

    /**
     * Sweeps the profile along the arc. Neighbouring patches traverse their common meridians in opposite directions.
     * @param {number[][]} arc Unit-circle control points with weights.
     * @param {number[][]} section Radial and axial controls with weights.
     * @returns {{grid: number[][][], wire: import('../helpers/generated-step-faces.mjs').DirectedEdge[]}} Net and oriented loop.
     */
    function sweep(arc, section) {
        const grid = arc.map(([x, y]) => section.map(([r, z]) => [r * x, r * y, z]))
        const sides = [0, arc.length - 1].map((i) => {
            const key = arc[i].join(',')
            if (!meridians.has(key)) {
                meridians.set(key, edge(grid[i], section))
            }
            return meridians.get(key)
        })
        /** @type {import('../helpers/generated-step-faces.mjs').DirectedEdge[]} */
        const wire = []
        if (section[0][0] > 0) {
            wire.push([edge(grid.map((row) => row[0]), arc), true])
        }
        wire.push([sides[1], true])
        if (section[2][0] > 0) {
            wire.push([edge(grid.map((row) => row[2]), arc), false])
        }
        wire.push([sides[0], false])
        return { grid, wire }
    }

    for (const sign of joined ? [1, -1] : [1]) {
        const arc = halfTurn.map(([x, y, w]) => [sign * x, sign * y, w])
        const { grid, wire } = sweep(arc, profile)
        const net = grid.map((row) => `(${row.map((point) => model.point(point))})`)
        const weights = arc.map((pole) => `(${profile.map((p) => p[2] * pole[2])})`)
        const surface = model.add(
            `(BOUNDED_SURFACE()B_SPLINE_SURFACE(2,2,(${net}),.UNSPECIFIED.,.F.,.F.,.F.)` +
                'B_SPLINE_SURFACE_WITH_KNOTS((3,2,3),(3,3),(-1.,0.,1.),(0.,1.),.UNSPECIFIED.)GEOMETRIC_REPRESENTATION_ITEM()' +
                `RATIONAL_B_SPLINE_SURFACE((${weights}))REPRESENTATION_ITEM('')SURFACE())`
        )
        const wires = [reverse ? GeneratedStepFaces.reverse(wire) : wire]
        if (hole) {
            const inner = sweep(middleSpan(arc.slice(0, 3)), middleSpan(profile))
            wires.push(GeneratedStepFaces.reverse(inner.wire))
        }
        model.face(surface, wires)
    }
    return model.bytes()
}

/**
 * Compares the complete imports and the independent face sampler, including unused vertices and oriented triangles.
 * @param {Patch} patch Generated profile and trim variant.
 * @returns {Promise<void>} Resolves after checking both absolute deflection settings.
 */
async function verifyReplay(patch) {
    const bytes = buildPatch(patch)
    for (const linearDeflection of [0.065, 0.02]) {
        const parameters = { linearDeflectionType: 'absolute_value', linearDeflection, angularDeflection: 0.6 }
        const { expected } = await compareGeneratedSurface(bytes, parameters)
        const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(linked)
        const { faces } = PlanarTopology.build(linked, semantic.roots[0].representation)
        assert.equal(faces.length, patch.joined ? 2 : 1)
        assert.equal(expected.meshes.length, 1)
        const settings = buildMeshingSettings(faces, parameters, semantic.units.length)
        const positions = []
        const indices = []
        for (const face of faces) {
            assert.equal(face.bounds.length, patch.hole ? 2 : 1)
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            assert.ok(surface.weights)
            const replay = sampleReferencePureSplineReplay(face, surface, settings)
            assert.equal(replay.wireReplays.length, face.bounds.length)
            assert.ok(replay.triangulation.controlNodeDecisions.length > 0)
            const offset = positions.length / 3
            indices.push(...replay.sample.indices.map((index) => index + offset))
            positions.push(...replay.sample.positions.flat())
        }
        const mesh = expected.meshes[0]
        assert.ok(isDeepStrictEqual(positions, mesh.attributes.position.array), `retained nodes at deflection ${linearDeflection}`)
        assert.ok(isDeepStrictEqual(indices, mesh.index.array), `triangle order at deflection ${linearDeflection}`)
    }
}

// A stalled synchronous triangulation cannot process a timer on its own event loop.
if (process.argv[2] === '--verify-replay') {
    await verifyReplay(patches.get(process.argv[3]))
} else {
    const run = promisify(execFile)
    const suitePath = fileURLToPath(import.meta.url)
    for (const name of patches.keys()) {
        test(`rational B-spline half-turn replay with ${name}`, { timeout: 70000 }, async () => {
            await run(process.execPath, [suitePath, '--verify-replay', name], { timeout: 60000, killSignal: 'SIGKILL' })
        })
    }
}
