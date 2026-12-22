import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { AnalyticPcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/analytic-pcurve-interpolation.mjs'
import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/index.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { resolveCylinderPcurveDomain } from '../../../src/mesh/sampler/cylinder/pcurve-domain.mjs'
import { evaluateProjectionCurveEndpoints } from '../../../src/mesh/sampler/bspline/rails/projection-curve-endpoints.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Returns the synthetic rational rail and the vertical line projected immediately before it. */
function createWire(startAngle) {
    const bytes = buildSeparateCircularCylinderFixture({
        radius: 3.3,
        height: 4.4,
        faceSameSense: false,
        includeCircularBounds: false,
        holes: [{ startAngle, endAngle: 0.95, splineRails: true }]
    })
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const part = [...SemanticDocumentBuilder.build(linked).nodes.values()].find((node) => node.representation)
    const face = PlanarTopology.build(linked, part.representation).faces[0]
    const [, , rail, line] = face.bounds[0].edges
    return { bytes, face, rail: AnalyticGeometry.describeCurve(rail.curve), line, surface: AnalyticGeometry.describeSurface(face.surface.entity) }
}

/** Copies the preceding 3D points and UV coordinates in cache order, last endpoint first. */
function createPreviousLineCache(edge, surface, settings) {
    const curve = AnalyticGeometry.describeCurve(edge.curve)
    const { domain, workingCurveDomain } = resolveCylinderPcurveDomain(edge, curve, settings)
    const points = evaluateProjectionCurveEndpoints(curve, domain, settings.lengthUnitScale)
    const { endpoints } = CylinderEndpointPcurve.preparePcurve(curve, surface, domain, { ...settings, workingCurveDomain })
    return [{ point: points.last, uv: endpoints[1] }, { point: points.first, uv: endpoints[0] }]
}

test('rejected cylindrical chords retain the reference projection-cache branch through interpolation', async () => {
    const require = createRequire(import.meta.url)
    const traces = []
    /** Keeps the pre-interpolation samples before subsequent wire healing translates the stored poles. */
    function collect(line) {
        if (line.startsWith('TARGET_PROJECTED_INPUT|') && line.includes('|isFromCacheLine=1|')) traces.push(line)
    }
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: collect,
        printErr: collect
    })
    const baseline = await require(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const startAngle of [-0.3, 0.2]) {
        const { bytes, face, rail, line, surface } = createWire(startAngle)
        for (const [linearUnit, lengthUnitScale] of [['millimeter', 1], ['centimeter', 0.1]]) {
            const settings = { lengthUnitScale, modelPrecision: 1e-7 }
            traces.length = 0
            const topology = reference.TraceStepTopology(bytes, {
                linearUnit,
                faceIds: [face.id],
                projectionPoints: rail.controlPoints.map((point) => point.map((value) => value * lengthUnitScale)),
                projectionPointTolerance: 1e-6
            })
            assert.equal(topology.success, true)
            assert.equal(traces.length, 1)
            assert.ok(traces[0].includes(startAngle < 0 ? '|isRecompute=1|' : '|isRecompute=0|'))
            const samples = traces[0].split('|samples=')[1].split(';').map((sample) => {
                const [parameter, , , , u, v] = sample.split(',').map(Number)
                return { parameter, uv: [u, v] }
            })
            const actual = AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve(rail, surface, {
                ...settings,
                endpointProjectionCache: createPreviousLineCache(line, surface, settings)
            })
            const expected = PcurveInterpolation.buildInterpolatedPcurve(rail, samples, {
                modelPrecision: settings.modelPrecision * lengthUnitScale
            })
            assert.equal(actual.degree, 3)
            assert.deepEqual(actual.workingUnitPcurve.controlPoints, expected.controlPoints)
            const parameters = { linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.25 }
            const referenceMesh = baseline.ReadStepFile(bytes, parameters)
            assert.equal(referenceMesh.success, true)
            assert.deepEqual(await ReadStepFile(bytes, parameters), referenceMesh)
        }
    }
})

test('recomputed cylinder endpoints keep the original projection precision below the linear tolerance', async () => {
    const { rail, line, surface } = createWire(-0.3)
    const settings = { lengthUnitScale: 1, modelPrecision: 1e-8 }
    const previous = createPreviousLineCache(line, surface, settings)
    // The offset fits inside the line tolerance but exceeds the 1e-8 projection
    // tolerance, so recomputing the endpoint must bypass the cached seed.
    for (const entry of previous) {
        entry.point[0] += 5e-8
    }
    const projection = CylinderEndpointPcurve.preparePcurve(rail, surface, rail.domain, {
        ...settings,
        endpointProjectionCache: previous
    })
    assert.equal(projection.recompute, true)
    assert.equal(projection.endpointSeeds[0], null)
    const actual = AnalyticPcurveInterpolation.buildInterpolatedCylindricalPcurve(rail, surface, { ...settings, endpointProjectionCache: previous })
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {}, printErr() {}
    })
    const knots = [...new Set(rail.knotVector)]
    const expected = reference.TraceAnalyticSurfaceParameters({
        surface,
        curve: { ...rail, knots, multiplicities: knots.map((knot) => rail.knotVector.filter((value) => value === knot).length) },
        points: rail.controlPoints,
        precision: settings.modelPrecision,
        parameters: rail.domain
    })
    assert.equal(expected.success, true)
    assert.deepEqual(actual.workingUnitPcurve.controlPoints.map((point) => point.slice(0, 2)), expected.poles)
})
