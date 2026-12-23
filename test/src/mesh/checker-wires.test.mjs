import assert from 'node:assert/strict'
import test from 'node:test'
import { MeshRepairCheckerWires } from '../../../src/mesh/sampler/wires/mesh-repair-checker-wires.mjs'
import { PlanarAnalyticPcurve } from '../../../src/brep/planar/geometry/analytic-pcurve.mjs'
import { PlanarWireReversal } from '../../../src/brep/planar/wires/wire-orientation-state.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { transferPolyloopLine } from '../../../src/brep/curves/polyloop-line.mjs'
import { haveCommonEdgeVertex } from '../../../src/brep/topology/wires/edge-common-vertex.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { EdgeSampleChainUtils } from '../../../src/mesh/sampler/sampling/edge-sample-chain-utils.mjs'
import { PlanarAmplificationCurves } from '../../../src/mesh/sampler/planar/amplification-curves.mjs'

/**
 * Reference shared vertex lookup replay: the array- and closure-based form that preceded the
 * allocation-free one.
 * @param {object} first First edge occurrence.
 * @param {object} second Second edge occurrence.
 * @param {object} settings Length unit and vertex tolerance context.
 * @returns {boolean} Whether both edges share a vertex.
 */
function referenceSharesVertex(first, second, settings) {
    const firstIds = [first.startVertexId, first.endVertexId]
    const secondIds = [second.startVertexId, second.endVertexId]
    if (![...firstIds, ...secondIds].every(Number.isFinite)) {
        return false
    }
    if (first.id === second.id) {
        return firstIds[0] === firstIds[1]
    }
    if (firstIds.some((id) => secondIds.includes(id))) {
        return true
    }
    const scale = Number(settings.lengthUnitScale) || 1
    /**
     * Reads one vertex tolerance.
     * @param {object} edge Edge occurrence.
     * @param {number} index Vertex slot.
     * @returns {number} Tolerance.
     */
    const tolerance = (edge, index) =>
        Math.max(
            1e-7 / scale,
            edge.vertexTolerances?.[index] ?? 0,
            settings.vertexToleranceById?.get([edge.startVertexId, edge.endVertexId][index]) ?? 0
        )
    const secondTolerance = Math.max(tolerance(second, 0), tolerance(second, 1))
    return [first.start, first.end].some((point, index) =>
        [second.start, second.end].some(
            (other) => PlanarAmplificationCurves.pointDistance(point, other) < tolerance(first, index) + secondTolerance
        )
    )
}

/**
 * Reference occurrence order of physical replacement intervals.
 * @param {object} entry Discrete edge with optional `parts`.
 * @param {object} edge Edge occurrence.
 * @returns {object[]} Intervals in occurrence order.
 */
function referenceOrderParts(entry, edge) {
    const parts = entry.parts ?? [entry]
    const closed = Number.isFinite(edge.startVertexId) && edge.startVertexId === edge.endVertexId
    return edge.curveMatchesEdgeOrientation === false && !closed ? parts.toReversed() : parts
}

/**
 * Reference checker wire builder: creates one sample record per UV node and lets the endpoint healer
 * see every sample, as before only the endpoint records were lent.
 * @param {object} face Checked face.
 * @param {object[]} bound Edge occurrences of the wire.
 * @param {number} boundIndex Wire index.
 * @param {Map<number, object>} curves Discrete edges by identity.
 * @param {object} settings Checker settings.
 * @returns {{edgeId: number|symbol, points: number[][]}[]} Checker wire.
 */
function referenceBuild(face, bound, boundIndex, curves, settings) {
    if (face.checkerWires) {
        const wire = face.checkerWires[boundIndex]
        const chains = wire.flatMap(({ edge, evaluation, uvScale }, index) => {
            const parts = referenceOrderParts(curves.get(edge.id), edge)
            return parts.map((part, partIndex) => ({
                edgeId: part.key ?? edge.id,
                topologyConnected:
                    (partIndex > 0 || haveCommonEdgeVertex(wire[(index + wire.length - 1) % wire.length].edge, edge, settings)) &&
                    (partIndex < parts.length - 1 || haveCommonEdgeVertex(edge, wire[(index + 1) % wire.length].edge, settings)),
                samples: part.parameters.map((parameter) => {
                    const uv = evaluation.evaluateUv(parameter)
                    return { uv: uvScale ? (WorkingUv.read(uv, uvScale) ?? uv.map((v, i) => v * uvScale[i])) : uv }
                })
            }))
        })
        return EdgeSampleChainUtils.healOwnedEndpointCopies(chains).map((chain) => ({
            edgeId: chain.edgeId,
            points: chain.samples.map((sample) => sample.uv)
        }))
    }
    const ordered = bound.flatMap((edge, index) => {
        const entry = curves.get(edge.id)
        const scale = Number(settings.lengthUnitScale) || 1
        const pcurve =
            transferPolyloopLine(edge, face.surface, scale)?.pcurve ??
            PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(entry.curve, face.surface, settings, {
                adaptorBounds: [entry.start, entry.end]
            })
        const parts = referenceOrderParts(entry, edge)
        /**
         * Evaluates the samples of one interval.
         * @param {object} part Interval.
         * @returns {{uv: number[]}[]} Samples.
         */
        const makeSamples = (part) =>
            part.parameters.map((parameter, sampleIndex) => {
                const curveParameterValue = part.curveParameterValues?.[sampleIndex] ?? parameter
                if (pcurve) {
                    return { uv: pcurve.evaluateUv(curveParameterValue) }
                }
                const position = entry.curve
                    ? PlanarAmplificationCurves.evaluateCurvePoint(entry.curve, curveParameterValue)
                    : parameter === 0
                      ? edge.start
                      : edge.end
                return { uv: AnalyticGeometry.projectToSurface(face.surface, position).map((value) => value * scale) }
            })
        return parts.map((part, partIndex) => ({ edgeId: part.key ?? edge.id, samples: makeSamples(part), edge, index, partIndex }))
    })
    const reversed = PlanarWireReversal.resolvePlanarOwnerWireReversal(face, boundIndex)
    if (reversed) {
        ordered.reverse()
    }
    // The nodes of an edge run along its curve. The wire order needs the ends in the direction of the traversal.
    const ends = ordered.map(({ edge, samples }) => {
        const alongCurve = [samples[0], samples.at(-1)]
        const alongWire = edge.curveMatchesEdgeOrientation === false ? alongCurve.toReversed() : alongCurve
        return reversed ? alongWire.toReversed() : alongWire
    })
    const sorted = EdgeSampleChainUtils.orderWireIndices(ends).map(({ sourceIndex }) => ordered[sourceIndex])
    /**
     * Tests whether a vertex joins two consecutive intervals in the stored wire order.
     * @param {object} first Interval in the sorted wire.
     * @param {object} second Following interval.
     * @returns {boolean} Whether both are neighboring parts of one occurrence or their edges share a vertex.
     */
    const isJoined = (first, second) => {
        const [before, after] = reversed ? [second, first] : [first, second]
        const isNextPart = before.index === after.index && after.partIndex === before.partIndex + 1
        return isNextPart || referenceSharesVertex(before.edge, after.edge, settings)
    }
    const connected = sorted.map(({ edgeId, samples }, position) => ({
        edgeId,
        samples,
        topologyConnected:
            isJoined(sorted[(position + sorted.length - 1) % sorted.length], sorted[position]) &&
            isJoined(sorted[position], sorted[(position + 1) % sorted.length])
    }))
    return EdgeSampleChainUtils.healOwnedEndpointCopies(connected).map((chain) => ({
        edgeId: chain.edgeId,
        points: chain.samples.map((sample) => sample.uv)
    }))
}

/**
 * Deterministic pseudo-random generator (mulberry32).
 * @param {number} seed Initial 32-bit state.
 * @returns {() => number} Generator of values in [0, 1).
 */
function random(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let value = Math.imul(state ^ (state >>> 15), 1 | state)
        value ^= value + Math.imul(value ^ (value >>> 7), 61 | value)
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * Asserts that two checker wires carry the same edge identities and bitwise identical UV nodes.
 * Face validation reads only the node coordinates, regardless of whether a caller shares or copies the array.
 * @param {{edgeId: unknown, points: number[][]}[]} actual Wire built by the module.
 * @param {{edgeId: unknown, points: number[][]}[]} expected Wire built by the reference.
 * @param {string} label Case label for failure messages.
 * @returns {void}
 */
function assertSameWire(actual, expected, label) {
    assert.equal(actual.length, expected.length, `${label}: chain count`)
    for (let chain = 0; chain < expected.length; chain += 1) {
        assert.equal(actual[chain].edgeId, expected[chain].edgeId, `${label}: chain ${chain} edge`)
        assert.deepEqual(Object.keys(actual[chain]), ['edgeId', 'points'], `${label}: chain ${chain} fields`)
        assert.equal(actual[chain].points.length, expected[chain].points.length, `${label}: chain ${chain} node count`)
        for (let node = 0; node < expected[chain].points.length; node += 1) {
            const left = actual[chain].points[node]
            const right = expected[chain].points[node]
            assert.equal(left.length, right.length, `${label}: chain ${chain} node ${node} dimension`)
            for (let axis = 0; axis < right.length; axis += 1) {
                assert.ok(Object.is(left[axis], right[axis]), `${label}: chain ${chain} node ${node} axis ${axis}`)
            }
        }
    }
}

/**
 * Builds a random parameter list in stored order.
 * @param {() => number} next Random generator.
 * @param {number} count Number of parameters.
 * @returns {number[]} Increasing parameters from about 0 to about 1.
 */
function parameters(next, count) {
    const values = Array.from({ length: count }, () => next())
    values.sort((a, b) => a - b)
    if (count >= 2) {
        values[0] = 0
        values[count - 1] = 1
    }
    return values
}

/**
 * Picks a vertex identity: mostly shared small integers, sometimes a non-finite value.
 * @param {() => number} next Random generator.
 * @returns {number|undefined|string} Vertex identity.
 */
function vertexId(next) {
    const choice = next()
    if (choice < 0.05) {
        return NaN
    }
    if (choice < 0.08) {
        return undefined
    }
    if (choice < 0.1) {
        return 'v'
    }
    return Math.floor(next() * 12)
}

/**
 * Picks a point near one of a few anchors so that spatial vertex matching hits both outcomes.
 * @param {() => number} next Random generator.
 * @returns {number[]} Source-unit point.
 */
function point(next) {
    const anchor = Math.floor(next() * 3)
    const jitter = next() < 0.5 ? 0 : (next() - 0.5) * 10 ** -Math.floor(next() * 12)
    return [anchor + jitter, anchor * 2 - jitter, next() < 0.8 ? 0 : -0]
}

/**
 * Builds the physical intervals of one discrete edge.
 * @param {() => number} next Random generator.
 * @param {object} entry Discrete edge receiving `parameters` and, sometimes, `parts`.
 * @returns {void}
 */
function addParts(next, entry) {
    entry.parameters = parameters(next, 1 + Math.floor(next() * 5))
    if (next() < 0.3) {
        entry.parts = Array.from({ length: 1 + Math.floor(next() * 3) }, () => ({
            key: Symbol('interval'),
            parameters: parameters(next, 1 + Math.floor(next() * 4)),
            curveParameterValues: next() < 0.5 ? parameters(next, 4) : undefined
        }))
    }
}

test('retained-pcurve checker wires match the full-sample endpoint healer', () => {
    const next = random(17)
    for (let trial = 0; trial < 1500; trial += 1) {
        const count = 1 + Math.floor(next() * 4)
        const curves = new Map()
        const wire = []
        for (let index = 0; index < count; index += 1) {
            const edge = {
                id: index + 1,
                startVertexId: vertexId(next),
                endVertexId: vertexId(next),
                curveMatchesEdgeOrientation: next() < 0.3 ? false : true,
                start: point(next),
                end: point(next),
                vertexTolerances: next() < 0.5 ? [next() * 1e-3, next() * 1e-3] : undefined
            }
            const entry = {}
            addParts(next, entry)
            curves.set(edge.id, entry)
            const a = next() * 4 - 2
            const b = next() * 4 - 2
            const evaluation = {
                /**
                 * Evaluates a synthetic retained pcurve.
                 * @param {number} parameter Stored 3D curve parameter.
                 * @returns {number[]} Fresh UV pair.
                 */
                evaluateUv(parameter) {
                    return [a + parameter * b, b - parameter * parameter * a]
                }
            }
            wire.push({ edge, evaluation, uvScale: next() < 0.5 ? [1, 1 + Math.floor(next() * 3)] : undefined })
        }
        const face = { checkerWires: [wire] }
        const settings = { lengthUnitScale: [1, 1000, 0.001, NaN, 0][Math.floor(next() * 5)], vertexToleranceById: new Map([[1, 0.5]]) }
        const bound = wire.map(({ edge }) => edge)
        assertSameWire(
            MeshRepairCheckerWires.build(face, bound, 0, curves, settings),
            referenceBuild(face, bound, 0, curves, settings),
            `retained ${trial}`
        )
    }
})

test('planar checker wires match the reference common-vertex and endpoint replay', () => {
    const next = random(91)
    const surface = { type: 'plane', origin: [0.25, -0.5, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    for (let trial = 0; trial < 1500; trial += 1) {
        const count = 1 + Math.floor(next() * 4)
        const curves = new Map()
        const bound = []
        for (let index = 0; index < count; index += 1) {
            // Repeated identities model a seam edge visited twice in one wire.
            const id = next() < 0.15 && index > 0 ? bound[index - 1].id : index + 1
            const start = point(next)
            const end = point(next)
            const edge = {
                id,
                curveType: 'LINE',
                startVertexId: vertexId(next),
                endVertexId: vertexId(next),
                curveMatchesEdgeOrientation: next() < 0.3 ? false : true,
                start,
                end,
                vertexTolerances: next() < 0.5 ? [next() * 1e-2, next() * 1e-2] : undefined
            }
            bound.push(edge)
            if (curves.has(id)) {
                continue
            }
            const direction = [next() - 0.5, next() - 0.5, next() < 0.2 ? next() * 0.1 : 0]
            const length = Math.hypot(...direction) || 1
            const entry = {
                curve: next() < 0.9 ? { type: 'line', origin: start, direction: direction.map((value) => value / length) } : null,
                start: 0,
                end: 1
            }
            addParts(next, entry)
            curves.set(id, entry)
        }
        const face = {
            surface,
            faceSameSense: next() < 0.5,
            faceBoundSameSenses: [next() < 0.5],
            faceBoundLocalWireOrientations: next() < 0.5 ? [['forward', 'reversed'][Math.floor(next() * 2)]] : undefined
        }
        const settings = {
            lengthUnitScale: [1, 1000, 0.001, NaN, 0][Math.floor(next() * 5)],
            vertexToleranceById:
                next() < 0.5
                    ? new Map([
                          [0, 0.3],
                          [2, 1e-9]
                      ])
                    : undefined
        }
        assertSameWire(
            MeshRepairCheckerWires.build(face, bound, 0, curves, settings),
            referenceBuild(face, bound, 0, curves, settings),
            `planar ${trial}`
        )
    }
})

for (const reversedBound of [false, true]) {
    test(`planar checker wires sort the parts of a divided edge that a neighbor stored in its own order, reversed bound ${reversedBound}`, () => {
        const corners = [
            [0, 0, 0],
            [4, 0, 0],
            [4, 3, 0],
            [0, 3, 0]
        ]
        const curves = new Map()
        const bound = corners.map((start, index) => {
            const end = corners[(index + 1) % corners.length]
            const length = Math.hypot(...end.map((value, axis) => value - start[axis]))
            const curve = { type: 'line', origin: start, direction: end.map((value, axis) => (value - start[axis]) / length) }
            curves.set(index + 1, { curve, start: 0, end: length, parameters: [0, length] })
            return { id: index + 1, curveType: 'LINE', startVertexId: index, endVertexId: (index + 1) % corners.length, start, end }
        })
        // The first edge has three parts. The owner that was cut runs against this wire.
        const parts = [
            [0, 1],
            [1, 2.5],
            [2.5, 4]
        ].map((parameters) => ({ key: Symbol(parameters.join('-')), parameters }))
        curves.get(1).parts = parts.toReversed()
        const surface = { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
        const face = { surface, faceSameSense: true, faceBoundSameSenses: [!reversedBound] }
        const wire = MeshRepairCheckerWires.build(face, bound, 0, curves, {})
        assert.equal(wire.length, 6)
        const ids = wire.map(({ edgeId }) => edgeId)
        const first = ids.indexOf(parts[0].key)
        const expected = [parts[0].key, parts[1].key, parts[2].key, 2, 3, 4]
        assert.deepEqual(
            expected.map((_, index) => ids.at((first + (reversedBound ? -index : index)) % ids.length)),
            expected
        )
        // Each part keeps its own nodes, so no end was pulled to another corner.
        for (const [index, { parameters }] of parts.entries()) {
            const { points } = wire.find(({ edgeId }) => edgeId === parts[index].key)
            assert.deepEqual(
                points.map(([u]) => u).sort((left, right) => left - right),
                parameters
            )
            assert.ok(points.every(([, v]) => v === 0))
        }
    })
}
