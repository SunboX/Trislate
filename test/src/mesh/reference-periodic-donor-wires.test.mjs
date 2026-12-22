import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import { PeriodicSeam } from '../../../src/mesh/sampler/periodic/missing-seam.mjs'
import { CylinderSplineCuts } from '../../../src/mesh/sampler/cylinder/periodic-spline-cuts.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildPeriodicCylinderEllipseChains } from '../../../src/mesh/sampler/cylinder/periodic-ellipse-chains.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Reads the exact original-pass grid curves in the reference face healing chronology. */
function recordGridCurve(stages, projected, line) {
    const values = Object.fromEntries(line.split('|').slice(1).map((field) => field.split('=')))
    if (line.startsWith('MISSING_SEAM_DECISION|stage=selected|')) stages.push({ seam: Number(values.u), curves: [] })
    if (line.startsWith('TRACE_COMPOSE_PCURVE|') || line.startsWith('PROJECTED_PCURVE|')) {
        const tuples = (value) => value.split(';').map((tuple) => tuple.split(',').map(Number))
        const destination = line.startsWith('PROJECTED_PCURVE|') ? projected : stages.at(-1).curves
        destination.push({
            degree: Number(values.degree),
            poles: tuples(values.poles),
            knots: tuples(values.knots).flatMap(([knot, multiplicity]) => Array(multiplicity).fill(knot))
        })
    } else if (line.startsWith('TRACE_COMPOSE_LINE|')) {
        stages.at(-1).curves.push({
            origin: values.origin.split(',').map(Number),
            direction: values.direction.split(',').map(Number),
            range: values.range.split(',').map(Number)
        })
    }
}

/** Compares a repaired physical occurrence to the corresponding reference vertical-grid operand. */
function checkWorkingCurve(entry, operands) {
    const pcurve = entry.pcurve
    if (pcurve.type === 'line') {
        const line = operands.find((item) => item.range?.every((value, index) => Object.is(value, entry.domain[index])))
        assert.ok(line)
        assert.equal(pcurve.origin[1], line.origin[1])
        assert.deepEqual(pcurve.direction.slice(0, 2), line.direction)
        return
    }
    // Locate the reference operand by the complete parameterization of its physical child.
    const curve = operands.find(
        (item) => item.knots?.length === pcurve.knotVector.length && item.knots.every((value, index) => Object.is(value, pcurve.knotVector[index]))
    )
    assert.ok(curve)
    assert.equal(pcurve.degree, curve.degree)
    // Wire splitting along a line may translate the stored coefficients to the adjoining U grid.
    const period = 2 * Math.PI
    const turns = Math.round((curve.poles[0][0] - pcurve.controlPoints[0][0]) / period)
    const poles = pcurve.controlPoints.map(([u, v], index) => [turns === 0 ? u : u + turns * period, v, pcurve.weights?.[index] ?? 1])
    assert.deepEqual(poles, curve.poles)
}

/** Verifies the same prepared curve and copied interval are handed to shell assembly in physical wire order. */
function checkWire(bytes, linearUnit, reference, projected) {
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(document)
    const { faces } = PlanarTopology.build(document, semantic.roots[0].representation, { fixPlanarIntersections: false })
    const settings = buildMeshingSettings(faces, { linearUnit }, semantic.units.length)
    const edge = faces[0].bounds.flatMap((bound) => bound.edges).find((candidate) => candidate.curveType === 'ELLIPSE')
    const owner = settings.edgeOwnerSamplingInputs.get(edge.id).at(-1)
    const face = faces.find((item) => item.id === owner.faceId)
    const railBound = face.bounds.find((bound) => bound.edges.some((item) => item.id === edge.id))
    const rail = railBound.edges.find((item) => item.id === edge.id)
    const reversed = (rail.curveMatchesEdgeOrientation === false) !== ((face.sameSense !== false) !== (railBound.sameSense !== false))
    const pieces = buildPeriodicCylinderEllipseChains(rail, owner.surface, settings, face.id, reversed, { onlyReplaced: false })
    for (const piece of pieces) {
        const stored = piece.samples[0].pcurve
        const working = stored.workingUnitPcurve ?? stored
        const transferredCurve = projected.find((curve) =>
            curve.knots.length === working.knotVector.length &&
            curve.knots.every((knot, index) => Object.is(knot, working.knotVector[index])) &&
            Object.is(curve.poles[0][1], working.controlPoints[0][1])
        )
        assert.ok(transferredCurve)
        assert.deepEqual(working.controlPoints.map((pole) => pole.slice(0, 2)), transferredCurve.poles)
    }
    const wires = new Map()
    const seam = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, owner.surface, Math.PI * 2, { ...settings, includeSingleClosedRail: true }, wires)
    const stage = reference.findLast((item) => Object.is(item.seam, seam))
    assert.ok(stage)
    const donor = CylinderSplineCuts.readPeriodicConicDonorWires(face, owner.surface, settings, wires)
    assert.ok(donor)
    const complete = CylinderWirePcurveContext.buildContext(face, owner.surface, {
        ...settings,
        replaySharedEdgeReplacements: true,
        samplePolygons: false
    })
    // The full projector can attach its four discarded line fitting probes to a line.
    // Both a 2D line and a B-spline expose these basis fields on the completed edge.
    const records = ({ entries }) => entries.map(({ edge, domain, pcurve }) => ({
        id: edge.id,
        domain,
        type: pcurve.type,
        origin: pcurve.origin,
        direction: pcurve.direction,
        degree: pcurve.degree,
        poles: pcurve.controlPoints,
        knots: pcurve.knotVector,
        weights: pcurve.weights,
        periodic: pcurve.periodic
    }))
    assert.deepEqual(records(donor), records(complete))
    const occurrences = [...wires.values()].flatMap((wire) => wire.occurrences)
    for (const entry of donor.entries) {
        assert.ok(occurrences.some((occurrence) => occurrence.sourceEdgeId === entry.edge.id &&
            (occurrence.pcurve.workingUnitPcurve ?? occurrence.pcurve) === entry.pcurve))
        checkWorkingCurve(entry, stage.curves)
    }
    assert.equal(CylinderSplineCuts.readPeriodicConicDonorWires(face, owner.surface, settings, new Map()), null)
    const [bound, ...rest] = face.bounds
    const repeated = { ...bound, edges: [...bound.edges, bound.edges[0]] }
    const repeatedWires = new Map(wires).set(repeated, wires.get(bound))
    assert.equal(CylinderSplineCuts.readPeriodicConicDonorWires({ ...face, bounds: [repeated, ...rest] }, owner.surface, settings, repeatedWires), null)
}

test('shell assembly keeps the working pcurves and copied ranges from the reference missing-seam wire', async () => {
    const stages = []
    const projected = []
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr: (line) => recordGridCurve(stages, projected, line)
    })
    for (const [first, rotated, tilt, linearUnit, scale] of [
        [false, false, 0.41, 'millimeter', 1],
        [true, false, 0.48, 'foot', 1 / 304.8],
        [false, true, 0.69, 'inch', 1 / 25.4]
    ]) {
        const bytes = buildSeparateCircularCylinderFixture({
            rotated, firstAngle: 0.31, secondAngle: 2.1, secondRailTilt: tilt,
            intersectingCylinder: { length: 3.4, meridian: 1.35, vertexAngle: 2.68, first }
        })
        stages.length = 0
        projected.length = 0
        assert.ok(reference.TraceStepTopology(bytes, { linearUnit, faceIds: [12, 130], traceSurfaceGeometry: true, traceHealing: true }).success)
        StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => checkWire(bytes, linearUnit, stages, projected)), scale)
    }
})

test('pcurve construction reverses the two-point cache only below its strict 3D point distance limit', () => {
    const cache = [{ point: [0, 0, 0], uv: [0, 0] }]
    const first = [2e-7, 0, 0]
    const endpoints = [[1, 2], [3, 4]]
    for (const [distance, reversed] of [[9.999999999999998e-8, true], [1e-7, false], [1.0000000000000001e-7, false]]) {
        const last = [distance, 0, 0]
        const result = CylinderWirePcurveContext.updateProjectionEndpointCache(cache, { first, last }, endpoints)
        assert.equal(result[0].point, reversed ? first : last)
        assert.equal(result[0].uv, reversed ? endpoints[0] : endpoints[1])
    }
})

test('shell assembly reads the verified physical spline rail from the same repaired cylindrical wire', async () => {
    const stages = []
    const projected = []
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr: (line) => recordGridCurve(stages, projected, line)
    })
    for (const [rotated, linearUnit, scale] of [[false, 'millimeter', 1], [true, 'inch', 1 / 25.4]]) {
        const bytes = buildSeparateCircularCylinderFixture({
            radius: 2.3, height: 4.5, firstAngle: 0.3, secondAngle: 0, secondRailSpline: true,
            secondRailSplineVertexKnot: 1, faceSameSense: true, forwardRailOccurrences: true, rotated
        })
        const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
        const semantic = SemanticDocumentBuilder.build(document)
        stages.length = 0
        projected.length = 0
        StepGeometryScope.withScope(() => StepMeshingScope.withPrivateStepMeshingInputs(() => {
            const { faces: [face] } = PlanarTopology.build(document, semantic.roots[0].representation, { fixPlanarIntersections: false })
            const settings = buildMeshingSettings([face], { linearUnit }, semantic.units.length)
            const owner = settings.edgeOwnerSamplingInputs.get(face.bounds[0].edges[0].id).find((item) => item.faceId === face.id)
            const wires = new Map()
            const seam = PeriodicSeam.resolvePeriodicMissingSeamAnchor(face, owner.surface, Math.PI * 2, {
                ...settings, includeSingleClosedRail: true
            }, wires)
            assert.ok(reference.TraceStepTopology(bytes, { linearUnit, faceIds: [face.id], traceSurfaceGeometry: true, traceHealing: true }).success)
            const stage = stages.findLast((item) => Object.is(item.seam, seam))
            assert.ok(stage)
            const donor = CylinderSplineCuts.readPeriodicConicDonorWires(face, owner.surface, settings, wires)
            assert.ok(donor?.entries.some((entry) => entry.edge.curveType === 'B_SPLINE_CURVE_WITH_KNOTS'))
            for (const entry of donor.entries) {
                checkWorkingCurve(entry, stage.curves)
            }
            const copies = new Map([...wires].map(([bound, wire]) => [bound, { ...wire }]))
            assert.equal(CylinderSplineCuts.readPeriodicConicDonorWires(face, owner.surface, settings, copies), null)
        }), scale)
    }
})
