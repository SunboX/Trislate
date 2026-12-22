import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { StepEdgeParameters } from '../../../src/brep/transfer/edge-parameter.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepUnits } from '../../../src/assembly/semantic-builder/units.mjs'
import assert from 'node:assert/strict'
import { LengthUnitUtils } from '../../../src/mesh/settings/length-unit-utils.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

/** Returns a dimension-independent Euclidean distance between control points or vertices. */
function distance(a, b) {
    return Math.hypot(...a.map((value, index) => value - b[index]))
}

/**
 * Finds the untrimmed end pole whose compact B-spline basis support is strictly outside
 * the entire increasing interval between the declared start and end vertices.
 */
function unusedSeamPole(edge, curve, options) {
    if (!curve || curve.periodic) return null
    const { controlPoints, degree, domain: [lower, upper], knotVector } = curve
    const first = controlPoints[0]
    const last = controlPoints.at(-1)
    const gap = distance(first, last)
    const precision = options.modelPrecision
    if (!(gap > 0 && gap < precision)) return null
    // Only endpoints of a clamped basis interpolate their corresponding poles.
    if (knotVector[degree] !== knotVector[0] || knotVector[controlPoints.length] !== knotVector.at(-1)) return null
    let vertices = edge.linkedArgs.slice(1, 3).map((vertex) => vertex.linkedArgs[1].linkedArgs[1])
    if (edge.args[4] === '.F.') vertices = vertices.toReversed()
    const atSeam = vertices.map((point) => Math.max(distance(first, point), distance(last, point)) < precision)
    if (atSeam[0] === atSeam[1]) return null
    const parameters = vertices.map((point) => StepEdgeParameters.projectStepBsplineEdgeParameter(curve, point, options))
    if (!parameters.every(Number.isFinite) || parameters[0] <= parameters[1]) return null
    // 3D edge parameter adjustment already selects the opposite end knot for a projection within
    // the parameter tolerance of the seam, including after unit conversion.
    if (Math.abs(parameters[0] - upper) < 1e-9 || Math.abs(parameters[1] - lower) < 1e-9) return null
    const interior = parameters[atSeam[0] ? 1 : 0]
    assert.ok(distance(BsplineCurve.evaluatePoint(curve, interior), vertices[atSeam[0] ? 1 : 0]) <= precision)
    const active = atSeam[0] ? [lower, interior] : [interior, upper]
    const pole = atSeam[0] ? controlPoints.length - 1 : 0
    // N_i,p is identically zero outside [U_i, U_(i+p+1)]. Consequently changing this
    // pole cannot alter any point or derivative anywhere on the authored trimmed edge.
    const basis = [knotVector[pole], knotVector[pole + degree + 1]]
    assert.ok(active[0] < active[1] && (active[1] < basis[0] || active[0] > basis[1]), 'Terminal pole influences the trimmed interval')
    const neighbor = controlPoints[pole === 0 ? 1 : pole - 1]
    const terminal = controlPoints[pole]
    const length = distance(terminal, neighbor)
    assert.ok(length > 0)
    // The existing seam separation supplies the displacement scale. Staying inside
    // the model uncertainty also retains the reference classification of the full basis.
    const fraction = Math.min(gap, (precision - gap) / 2, length / 2) / length
    return { pole, point: terminal.map((value, index) => value + fraction * (neighbor[index] - value)) }
}

/**
 * Supplies a separate input for ambiguous projections at a 3D edge seam.
 * Each affected EDGE_CURVE gets a private copy of its basis, with only an unused end
 * pole moved off the competing vertex projection. Original shared geometry, declared
 * vertices, knot sequences and every point on all used edge intervals are preserved.
 * @param {Uint8Array} bytes Repository-owned STEP input.
 * @param {object|null} [parameters=null] Reference working-unit settings.
 * @returns {Uint8Array} Equivalent STEP definition for the reference oracle.
 */
export function materializeClosedSplineTrims(bytes, parameters = null) {
    const source = new TextDecoder().decode(bytes)
    const document = StepEntityLinker.link(parseStep(source))
    const unit = StepUnits.resolveLength(document)
    const modelPrecision = StepUnits.resolveLengthPrecision(document, unit)
    if (!(modelPrecision > 0)) return bytes
    const lengthUnitScale = LengthUnitUtils.transferUnitScale(unit, parameters?.linearUnit)
    const options = { modelPrecision, lengthUnitScale, stepEdgeParameterCache: new Map() }
    const replacements = new Map()
    const additions = []
    let nextId = 1
    for (const id of document.entities.keys()) nextId = Math.max(nextId, id + 1)
    StepGeometryScope.withScope(() => {
        for (const edge of document.entities.values()) {
            if (edge.name !== 'EDGE_CURVE') continue
            const original = edge.linkedArgs[3]
            if (original?.name !== 'B_SPLINE_CURVE_WITH_KNOTS') continue
            const unused = unusedSeamPole(edge, AnalyticGeometry.describeCurve(original), options)
            if (!unused) continue
            const [label, degree, poles, form, closed, intersects, multiplicities, knots, knotType] = original.args
            const pointId = nextId++
            const curveId = nextId++
            const poleRefs = poles.map(({ id }, i) => `#${i === unused.pole ? pointId : id}`)
            additions.push(`#${pointId}=CARTESIAN_POINT('',(${unused.point.join(',')}));`)
            additions.push(`#${curveId}=B_SPLINE_CURVE_WITH_KNOTS('${label.replaceAll("'", "''")}',${degree},(${poleRefs}),` +
                `${form},${closed},${intersects},(${multiplicities}),(${knots}),${knotType});`)
            // Neither fresh ID occurs in the source. Exactly one new basis references
            // the new pole and exactly one existing edge is redirected to that basis.
            replacements.set(edge.id, `#${edge.id}=EDGE_CURVE('${edge.args[0].replaceAll("'", "''")}',` +
                `#${edge.args[1].id},#${edge.args[2].id},#${curveId},${edge.args[4]});`)
        }
    }, lengthUnitScale)
    if (!replacements.size) return bytes
    const rewritten = source.replace(/^#(\d+)\s*=\s*EDGE_CURVE\s*\((?:'[^']*(?:''[^']*)*'|[^';])*\);/gm, (record, id) => {
        const replacement = replacements.get(Number(id))
        replacements.delete(Number(id))
        return replacement ?? record
    })
    assert.equal(replacements.size, 0, 'Every privately cloned support belongs to exactly one authored edge')
    const terminator = /ENDSEC;\s*END-ISO-10303-21;\s*$/
    assert.match(rewritten, terminator)
    const explicit = rewritten.replace(terminator, `${additions.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(explicit)
}
