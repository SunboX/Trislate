import { CircularTorusPcurve } from './pcurves/circular-pcurve.mjs'
import { ComposedTorusPcurves } from './pcurves/composed-pcurves.mjs'
import { TorusFacePcurveContext } from './pcurves/face-pcurve-context.mjs'
import { TorusSeamPlacement } from './missing-seam-placement.mjs'
import { PeriodicReplacementRange } from '../../periodic/replacement-range.mjs'
import { TorusPcurveWire } from './pcurves/periodic-pcurve-wire.mjs'
import { TorusPeriodicSampling } from './periodic-sample-utils.mjs'
import { selectToroidalMissingSeam } from './missing-seam-selection.mjs'

const TAU = Math.PI * 2
const PARAMETRIC_COINCIDENCE_TOLERANCE = 1e-9
// Line-line intersection's determinant threshold.
const LINE_ANGULAR_TOLERANCE = 1e-15

/**
 * Resolves a toroidal face bounded by a U-open complete latitude and a companion wire.
 * The domain comes from STEP's oriented working pcurves before tessellation.
 * @param {object} face Face descriptor.
 * @param {object} surface Toroidal surface.
 * @param {object} settings Working units and shared owner records.
 * @returns {object|null} Oriented physical occurrences and the curve used by the two seam pcurves.
 */
export function resolveFullPeriodToroidalBandWithInnerLoopConfig(face, surface, settings) {
    if (surface?.type !== 'torus' || face?.bounds?.length !== 2) {
        return null
    }
    const wires = TorusFacePcurveContext.buildProjectedPcurveWires(face, surface, settings)
    const selection = selectToroidalMissingSeam(wires)
    if (!selection) {
        return null
    }
    const vBounds = wires.map((wire) => TorusFacePcurveContext.wireBounds(wire.chains)[1])
    const placement = TorusSeamPlacement.resolveTorusWirePlacement(wires, vBounds)
    if (!placement) {
        return null
    }
    const { fullWireIndex, companionWireIndex, seamU } = selection
    const full = wires[fullWireIndex].chains[0]
    const companion = wires[companionWireIndex].chains
    const fullShift = placement.shifts[fullWireIndex]
    const companionShift = placement.shifts[companionWireIndex]
    const companionBounds = vBounds[companionWireIndex]
    const fullV = TorusPcurveWire.intersectLatitudeAtSeam(full, seamU, fullShift)
    const fullIsUpper = fullV > 0.5 * (companionBounds[0] + companionBounds[1]) + companionShift
    const outerV = companionBounds[fullIsUpper ? 0 : 1] + companionShift
    let companionV = resolveToroidalClosingRailV(companion, seamU, companionShift) ?? outerV
    if (selection.sourceWireIndex === companionWireIndex || selection.foundCommonU) {
        companionV = clipSeamToToroidalCompanion(companion, seamU, companionV, companionShift, fullIsUpper)
    }
    const first = Math.min(companionV, fullV)
    const last = Math.max(companionV, fullV)
    if (!(last > first)) {
        return null
    }
    const seamRange = PeriodicReplacementRange.copyEdgeReplacementRange(first, last, first, last)
    const contacts = fullWireIndex === 0 ? [fullV, companionV] : [companionV, fullV]
    const patch = ComposedTorusPcurves.composeToroidalPcurves(wires, seamU, seamRange, contacts, placement)
    if (!patch) {
        return null
    }
    return { ...patch, seamU, seamRange, seamCurveU: patch.curveOrigin[0] }
}

/**
 * Clips the inserted seam to the companion wire. Wire splitting along a line retains the end
 * of a coincident segment in its intersection events. The line intersection routine averages
 * the incident pcurve representatives only for an ordinary junction on the cut.
 * @param {object[]} chains Ordered companion wire in its projected parameter chart.
 * @param {number} seamU Longitude of the cutting line.
 * @param {number} lowerV Start of the band.
 * @param {number} shiftV Translation applied by missing seam repair.
 * @param {boolean} fullIsUpper Whether material lies above the companion.
 * @returns {number} First V of the created seam segment.
 */
function clipSeamToToroidalCompanion(chains, seamU, lowerV, shiftV, fullIsUpper) {
    let lower
    for (let index = 0; index < chains.length; index += 1) {
        const previous = chains[(index + chains.length - 1) % chains.length]
        const current = chains[index]
        let junctionV
        for (const [chain, sample, otherEnd] of [[previous, previous.at(-1), previous[0]], [current, current[0], current.at(-1)]]) {
            const cutU = seamU + TAU * Math.round((sample.uv[0] - seamU) / TAU)
            if (Math.abs(sample.uv[0] - cutU) >= PARAMETRIC_COINCIDENCE_TOLERANCE) {
                continue
            }
            const pcurve = chain.pcurve
            const v =
                shiftV && pcurve.origin ? pcurve.origin[1] + shiftV + sample.parameter * pcurve.direction[1] : sample.uv[1] + shiftV
            if (pcurve.direction) {
                // Use the parameter tolerance as a lower bound for intersections. Parallel
                // lines compare origins. Otherwise test both trim ends
                // against the same cutting line.
                const overlap =
                    Math.abs(pcurve.direction[0]) < LINE_ANGULAR_TOLERANCE
                        ? Math.abs(pcurve.origin[0] - cutU) <= PARAMETRIC_COINCIDENCE_TOLERANCE
                        : Math.abs(otherEnd.uv[0] - cutU) < PARAMETRIC_COINCIDENCE_TOLERANCE
                if (overlap) {
                    junctionV = v
                    break
                }
            }
            junctionV = junctionV === undefined ? v : 0.5 * (junctionV + v)
        }
        if (junctionV !== undefined) {
            lower = lower === undefined ? junctionV : (fullIsUpper ? Math.max : Math.min)(lower, junctionV)
        }
    }
    return lower ?? lowerV
}

/**
 * Resolves the seam intersection latitude from its stored circle pcurve rather than XYZ reprojection.
 * @param {object[]} chains Retained companion pcurve chains after wire repair.
 * @param {number} seamU Retained full-circle origin.
 * @param {number} shiftV Translation applied to this pcurve before intersection.
 * @returns {number|null} Exact closing rail latitude in the requested V period.
 */
function resolveToroidalClosingRailV(chains, seamU, shiftV) {
    for (const chain of chains) {
        if (chain.curve?.type !== 'circle') {
            continue
        }
        const range = chain.circleRange
        const pcurve = chain.pcurve
        if (!pcurve?.direction || Math.abs(pcurve.direction[1]) > 1e-12) {
            continue
        }
        const firstU = seamU + TorusPeriodicSampling.normalizeUToFullPeriod(CircularTorusPcurve.evaluate(pcurve, range.startParameter)[0] - seamU)
        const lastU = seamU + TorusPeriodicSampling.normalizeUToFullPeriod(CircularTorusPcurve.evaluate(pcurve, range.endParameter)[0] - seamU)
        if (lastU >= firstU) {
            continue
        }
        let parameter = (seamU - pcurve.origin[0]) / pcurve.direction[0]
        while (parameter < Math.min(range.startParameter, range.endParameter)) {
            parameter += TAU
        }
        while (parameter > Math.max(range.startParameter, range.endParameter)) {
            parameter -= TAU
        }
        // Shell assembly intersects the shifted line, before translating the split support.
        // Translating a previously evaluated point discards the line's small V slope.
        return CircularTorusPcurve.evaluate({ ...pcurve, origin: [pcurve.origin[0], pcurve.origin[1] + shiftV] }, parameter)[1]
    }
    return null
}
