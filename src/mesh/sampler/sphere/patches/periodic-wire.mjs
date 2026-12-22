import { SphericalCircleTransfer } from './boundaries/circle-transfer.mjs'
import { SphericalPoleSeam } from './boundaries/pole-seam-anchor.mjs'
import { AnalyticGeometry } from '../../../../brep/surfaces/analytic/core.mjs'
import { CylinderSplineCuts } from '../../cylinder/periodic-spline-cuts.mjs'
import { EdgeSampleChainUtils } from '../../sampling/edge-sample-chain-utils.mjs'
import { splitPeriodicSphericalCircle } from './periodic-circular-frontier.mjs'
import { buildSphericalPoleMeridian } from './boundaries/pole-meridian.mjs'

const PERIOD = 2 * Math.PI

/**
 * Composes open circular and B-spline sphere wires from their stored pcurves.
 * Shell assembly cuts each physical curve before discretization and allocates both
 * occurrences of the shared pole seam together, independently of classifier traversal.
 * @param {object} face Original single-bound face.
 * @param {object} surface Spherical support.
 * @param {object} settings Transfer and meshing settings.
 * @param {object[][]} chains Original source-oriented pcurve polygons before mesh healing.
 * @returns {object[]} Classifier loop carrying physical frontier chains, or an unsupported wire.
 */
export function buildPeriodicSphericalWire(face, surface, settings, chains) {
    if (!chains?.length || chains.some((chain) => !chain[0]?.projectedUvEvaluator)) {
        return []
    }
    const reverseWire = (face.sameSense !== false) !== (face.bounds[0].sameSense !== false)
    const order = chains.map((unused, index) => index)
    if (reverseWire) {
        order.reverse()
    }
    const winding = order.reduce((sum, index) => {
        const chain = chains[index]
        return sum + (chain.at(-1).uv[0] - chain[0].uv[0]) * (reverseWire ? -1 : 1)
    }, 0)
    if (Math.abs(Math.abs(winding) - PERIOD) >= 0.1 * PERIOD) {
        return []
    }
    const rangeU = SphericalPoleSeam.resolveWirePoleSeamRange(order.map((index) => {
        const chain = chains[index]
        return chain[0].projectedUvEvaluator.evaluateRaw(chain[reverseWire ? 0 : chain.length - 1].parameter)[0]
    }))
    const seam = rangeU[0]
    const pieces = order.flatMap((index) => {
        const edge = face.bounds[0].edges[index]
        const curve = AnalyticGeometry.describeCurve(edge.curve)
        const oriented = reverseWire ? chains[index].toReversed() : chains[index]
        if (curve.type === 'circle') {
            const later = SphericalCircleTransfer.resolveLaterSphericalCircleReplacements(edge, curve, face.id, settings)
            return splitPeriodicSphericalCircle(oriented, curve, surface, seam, settings, later).map((piece) => ({ ...piece, edge, curve }))
        }
        const reversed = oriented[0].parameter > oriented.at(-1).parameter
        const samples = oriented.toSorted((first, last) => first.parameter - last.parameter).map((sample) => ({
            ...sample,
            pcurve: sample.projectedUvEvaluator.surfacePcurve
        }))
        const chain = { edge, curve, reversed, samples, domain: [samples[0].parameter, samples.at(-1).parameter] }
        return CylinderSplineCuts.splitPeriodicCylinderSplineChain(chain, seam, surface, settings) ?? []
    })
    if (globalThis.process?.env?.TRACE_CAD_SPHERICAL_PERIODIC_FACE_ID === String(face.id)) {
        console.error('TRACE_SPHERICAL_PERIODIC_PIECES', JSON.stringify({ faceId: face.id, winding, seam,
            pieces: pieces.map((piece) => ({ reversed: piece.reversed,
                endpoints: [piece.samples[0].uv, piece.samples.at(-1).uv],
                domain: [piece.samples[0].parameter, piece.samples.at(-1).parameter] })) }))
    }
    if (!pieces.length) {
        return []
    }
    const physical = []
    const classifier = []
    let inserted = false
    for (const [index, piece] of pieces.entries()) {
        physical.push(piece)
        classifier.push(piece)
        const next = pieces[(index + 1) % pieces.length]
        const end = piece.samples[piece.reversed ? 0 : piece.samples.length - 1]
        const start = next.samples[next.reversed ? next.samples.length - 1 : 0]
        if (Math.abs(Math.abs(end.uv[0] - start.uv[0]) - PERIOD) >= 1e-7) {
            continue
        }
        const meridian = buildSphericalPoleMeridian(surface, settings, seam, end, start, Math.sign(winding) * Math.PI / 2, rangeU)
        if (!meridian) {
            return []
        }
        physical.push(...meridian.physical)
        classifier.push(...meridian.classifier)
        inserted = true
    }
    if (!inserted) {
        return []
    }
    const healed = EdgeSampleChainUtils.healOrderedWire(classifier)
    classifier.forEach((chain, index) => { chain.samples = healed[index].samples })
    const boundary = classifier.flatMap((chain) => (chain.reversed ? chain.samples.toReversed() : chain.samples).slice(0, -1))
    Object.defineProperty(boundary, 'surfaceDomain', { value: { uDomain: rangeU, vDomain: [-Math.PI / 2, Math.PI / 2] } })
    Object.defineProperty(boundary, 'computedFrontierChains', { value: physical })
    Object.defineProperty(boundary, 'classifierChains', { value: classifier })
    return boundary
}
