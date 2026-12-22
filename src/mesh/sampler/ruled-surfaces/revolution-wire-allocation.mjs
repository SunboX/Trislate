import { WorkingPoint } from '../geometry/working-point.mjs'
import { BsplineRangeScale } from '../bspline/refinement/range-scale.mjs'
import { BsplineSurfaceExtrema } from '../../../brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { ProjectedPcurveEvaluation } from '../bspline/projected-pcurves/iso-pcurve.mjs'
import { EdgeSampleChainUtils } from '../sampling/edge-sample-chain-utils.mjs'
import { haveCommonEdgeVertex } from '../../../brep/topology/wires/edge-common-vertex.mjs'
import { wireArea } from '../planar/loops/wire-area.mjs'
import { createUvNodeRegistry } from '../triangulation/uv-node-registry.mjs'

/**
 * Applies single-wire topology repair orientation, shape traversal ordering and mesh generation allocation.
 * Pcurve construction precedes orientation repair; the original STEP bound flag
 * therefore cannot also prescribe the later meshing allocation order.
 * @param {object} face Source single-wire face.
 * @param {object} surface Working revolution.
 * @param {object[][]} chains Source-ordered, topologically oriented retained samples.
 * @param {object} settings Working settings.
 * @param {number} positionScale Source XYZ to working XYZ.
 * @returns {object|null} Frontier, links and healed physical edge chains.
 */
export function allocateRevolutionWire(face, surface, chains, settings, positionScale) {
    const edges = face.bounds[0].edges
    const analyticEdges = chains.map((chain, index) => {
        const pcurve = chain[0]?.pcurve
        if (!pcurve) {
            return null
        }
        const parameters = chain.map((sample) => sample.parameter)
        return {
            pcurve: { ...pcurve,
                /**
                 * Evaluates UV.
                 * @param {number} parameter Parameter on the input curve, in its own parameterization.
                 * @returns {number[]} Evaluated [u, v] coordinates on the owning support.
                 */
                evaluateUv: (parameter) => ProjectedPcurveEvaluation.evaluateUv(pcurve, parameter) },
            first: Math.min(...parameters),
            last: Math.max(...parameters),
            reversed: edges[index].curveMatchesEdgeOrientation === false
        }
    })
    if (analyticEdges.some((edge) => !edge)) {
        return null
    }
    let reverseWire = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
    // Wire orientation correction calls outer boundary test, which
    // uses signed wire area for a single wire, then reverses a negative wire in place.
    if (wireArea({ face, analyticEdges }) < 0) {
        reverseWire = !reverseWire
    }
    const workingIndexes = edges.map((unused, index) => index)
    if (reverseWire) {
        workingIndexes.reverse()
    }
    const ordered = EdgeSampleChainUtils.orderConnectedWire(
        workingIndexes.map((index) => (reverseWire ? chains[index].toReversed() : chains[index]))
    )
    if (ordered.length !== edges.length) {
        return null
    }
    const physical = ordered.map((entry) => {
        const sourceIndex = workingIndexes[entry.sourceIndex]
        const reversed = ((edges[sourceIndex].curveMatchesEdgeOrientation === false) !== reverseWire) !== entry.reversed
        const samples = edges[sourceIndex].curveMatchesEdgeOrientation === false ? chains[sourceIndex].toReversed() : chains[sourceIndex]
        return { sourceIndex, reversed, samples }
    })
    const healed = EdgeSampleChainUtils.healOrderedWire(physical.map((chain, index) => ({
        ...chain,
        topologyConnected: [physical[(index + physical.length - 1) % physical.length], physical[(index + 1) % physical.length]]
            .every((neighbor) => haveCommonEdgeVertex(edges[chain.sourceIndex], edges[neighbor.sourceIndex], settings))
    })))
    const range = BsplineRangeScale.buildSurfaceRangeScale(
        surface,
        healed.flatMap((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples).slice(0, -1).map((sample) => sample.uv)),
        settings
    )
    if (!range) {
        return null
    }
    const faceTolerance = Number(settings.faceTolerance) > 0 ? Number(settings.faceTolerance) : 1e-7
    const ratio = faceTolerance / (2 * surface.basisCurve.radius)
    // Curve parameter resolution uses linear tolerance directly for a unit
    // 3D line; a circle converts that tolerance to its angular parameter.
    const resolutions = [
        faceTolerance * 0.01,
        surface.basisCurve.type === 'bspline_curve'
            ? BsplineSurfaceExtrema.resolveBsplineCurveResolution(surface.basisCurve, faceTolerance)
            : surface.basisCurve.type === 'line'
              ? faceTolerance
              : ratio <= 1
                ? 2 * Math.asin(ratio)
                : Math.PI * 2
    ]
    const ranges = [range.rangeU, range.rangeV]
    const deltas = [range.gridStepU, range.gridStepV]
    // Parameter tolerance calculation and the 14-cell allocator.
    const tolerances = ranges.map(([first, last], i) => Math.max(Math.min(1e-5, resolutions[i] * 1.1), 1e-7 * (last - first)))
    const registry = createUvNodeRegistry(tolerances[0] / deltas[0], tolerances[1] / deltas[1], {
        cellSizeU: (14 * tolerances[0]) / deltas[0],
        cellSizeV: (14 * tolerances[1]) / deltas[1]
    })
    const frontier = []
    const constraintEdges = []
    const edgePolygons = []
    for (const chain of healed) {
        const nodes = chain.samples.map((sample) => {
            const node = registry.register(sample.uv.map((value, i) => (value - ranges[i][0]) / deltas[i]))
            if (node === frontier.length) {
                frontier.push({
                    ...sample,
                    position:
                        WorkingPoint.read(sample.position, positionScale) ?? sample.position.map((value) => value * positionScale)
                })
            }
            return node
        })
        edgePolygons.push(nodes)
        for (let i = 1; i < nodes.length; i += 1) {
            if (nodes[i - 1] !== nodes[i]) {
                constraintEdges.push(chain.reversed ? [nodes[i], nodes[i - 1]] : [nodes[i - 1], nodes[i]])
            }
        }
    }
    return {
        frontier,
        healed,
        constraintEdges,
        boundaryConstraintEdges: constraintEdges.map((edge) => edge.slice()),
        sourceIndexes: healed.map((chain) => chain.sourceIndex),
        edgePolygons,
        range,
        tolerances,
        // Boundary sampling uses each directed pcurve before shared-node UV ownership.
        classifierSamples: healed.flatMap((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples).slice(0, -1))
    }
}
