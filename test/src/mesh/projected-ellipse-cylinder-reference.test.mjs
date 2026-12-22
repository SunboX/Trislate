import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { resolveCylinderBoundaryIsoEndpointUvs } from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/cylinder-boundary-iso.mjs'
import { PcurveInterpolation } from '../../../src/mesh/sampler/bspline/projected-pcurves/pcurve-interpolation.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { AnalyticPcurveProjection } from '../../../src/mesh/sampler/pcurves/projected-analytic-curve-on-bspline-surface.mjs'
import { EllipsePcurveTransfer } from '../../../src/mesh/sampler/pcurves/prepared-ellipse-pcurve.mjs'
import { EllipseCylinderPcurve } from '../../../src/mesh/sampler/pcurves/projected-ellipse-cylinder-pcurve.mjs'
import { LengthUnitUtils } from '../../../src/mesh/settings/length-unit-utils.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

const POINT_COUNT = 23
const STEP_TEXT = `ISO-10303-21;HEADER;ENDSEC;DATA;
#1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
#4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=CYLINDRICAL_SURFACE('',#4,2.);
#6=CARTESIAN_POINT('',(0.,0.,1.));#7=DIRECTION('',(0.,0.6,0.8));#8=DIRECTION('',(0.,0.8,-0.6));
#9=AXIS2_PLACEMENT_3D('',#6,#7,#8);#10=ELLIPSE('',#9,2.5,2.);
ENDSEC;END-ISO-10303-21;`

/**
 * Branch counters filled by the reference, so the test can prove that its inputs reach each compared code path.
 * @typedef {object} ReferenceStats
 * @property {number} nonFinite Lattices rejected for a non-finite projected coordinate.
 * @property {number} onlyUNonFinite Rejections whose angular coordinate alone is non-finite.
 * @property {number} onlyVNonFinite Rejections whose axial coordinate alone is non-finite.
 * @property {number} shifted Lattices recentred by one turn.
 * @property {number} firstStationDecidesShift Lattices whose recentring changes when the first station is ignored.
 * @property {number} lastStationDecidesShift Lattices whose recentring changes when the last station is ignored.
 * @property {number} interpolated Lattices that produced an interpolated pcurve.
 * @property {number} prepared Lattices read from retained line fitting samples.
 */

/**
 * Creates zeroed branch counters for one test.
 * @returns {ReferenceStats} Fresh counters owned by the caller.
 */
function createStats() {
    return {
        nonFinite: 0,
        onlyUNonFinite: 0,
        onlyVNonFinite: 0,
        shifted: 0,
        firstStationDecidesShift: 0,
        lastStationDecidesShift: 0,
        interpolated: 0,
        prepared: 0
    }
}

/**
 * Centers the angular interval by shifting its midpoint by at most one turn.
 * @param {number[]} values Angular coordinates in station order.
 * @param {boolean} isFromCache Whether a cached first endpoint suppresses recentring.
 * @returns {number} Zero, or one signed turn to add to every station.
 */
function recenteringShift(values, isFromCache) {
    const middle = 0.5 * (Math.min(...values) + Math.max(...values))
    return isFromCache ? 0 : middle > Math.PI * 2 ? -Math.PI * 2 : middle < 0 ? Math.PI * 2 : 0
}

/**
 * Reference for the cylinder branch of EllipseCylinderPcurve.buildProjectedPcurve. It keeps the
 * element-wise predicate, the entry iteration, the variadic extrema and an independently copied sample capture.
 * @param {object} ellipse Analytic ellipse in document coordinates.
 * @param {object} surface Supporting cylinder in document coordinates.
 * @param {number} startParameter Increasing interval start.
 * @param {number} endParameter Increasing interval end.
 * @param {object} settings Reference working-unit settings.
 * @param {ReferenceStats} stats Receives the branches taken.
 * @returns {object|null} Stored pcurve, or null for an unsupported projection.
 */
function referenceProjectedPcurve(ellipse, surface, startParameter, endParameter, settings, stats) {
    if (
        surface?.type !== 'cylinder' ||
        ellipse?.type !== 'ellipse' ||
        !Number.isFinite(startParameter) ||
        !Number.isFinite(endParameter) ||
        endParameter - startParameter <= 1e-12
    ) {
        return null
    }
    const owner = StepGeometryScope.descriptorOwner(ellipse)
    const retained = owner && owner === StepGeometryScope.descriptorOwner(surface) ? {} : null
    const cylinderProjection = CylinderEndpointPcurve.preparePcurve(
        ellipse,
        surface,
        [startParameter, endParameter],
        settings,
        retained,
        null
    )
    if (cylinderProjection?.pcurve) {
        return cylinderProjection.pcurve
    }
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const workingEllipse =
        scale === 1
            ? ellipse
            : {
                  ...ellipse,
                  origin: ellipse.origin.map((value) => value * scale),
                  majorRadius: ellipse.majorRadius * scale,
                  minorRadius: ellipse.minorRadius * scale
              }
    const workingSurface =
        scale === 1
            ? surface
            : {
                  ...surface,
                  origin: surface.origin.map((value) => value * scale),
                  radius: surface.radius * scale
              }
    const prepared = CylinderEndpointPcurve.readPreparedCylinderSamples(
        retained?.samples ? retained : null,
        ellipse,
        scale,
        POINT_COUNT,
        startParameter,
        endParameter,
        false
    )
    if (prepared) {
        stats.prepared += 1
    }
    const step = (endParameter - startParameter) / (POINT_COUNT - 1)
    const samples = []
    const endpointSeeds = cylinderProjection?.endpointSeeds ?? settings.endpointProjectionSeeds
    const firstEndpointSeed = endpointSeeds?.[0]
    for (let index = 0; index < POINT_COUNT; index += 1) {
        const parameter = index === 0 ? startParameter : index === POINT_COUNT - 1 ? endParameter : startParameter + index * step
        const uv = CylinderEndpointPcurve.projectCylinderParameters(
            workingSurface,
            prepared ? prepared[index].point : AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter)
        )
        if (uv.some((value) => !Number.isFinite(value))) {
            stats.nonFinite += 1
            if (!Number.isFinite(uv[0]) && Number.isFinite(uv[1])) {
                stats.onlyUNonFinite += 1
            }
            if (Number.isFinite(uv[0]) && !Number.isFinite(uv[1])) {
                stats.onlyVNonFinite += 1
            }
            return null
        }
        samples.push({ parameter, uv })
    }
    if (cylinderProjection) {
        if (!cylinderProjection.recompute) {
            const endpoints = cylinderProjection.endpoints.map((uv) => WorkingUv.read(uv, [1, scale]) ?? [uv[0], uv[1] * scale])
            samples[0].uv = endpoints[0]
            samples.at(-1).uv = endpoints[1]
        }
    } else {
        const probes = [samples[0], samples[1], samples.at(-2), samples.at(-1)].map(({ uv }) => uv.slice())
        const savedIndex = endpointSeeds?.[1] ? 3 : firstEndpointSeed ? 0 : -1
        const savedSeed = endpointSeeds?.[savedIndex === 3 ? 1 : 0]
        const recompute = BsplinePcurveWalk.unwrapEndpointProbes(
            probes,
            0,
            Math.PI * 2,
            savedIndex,
            savedSeed?.[0] ?? 0
        )
        if (!recompute) {
            samples[0].uv = probes[0]
            samples.at(-1).uv = probes[3]
        }
    }
    const boundaryPoints = prepared
        ? [prepared[0].point, prepared.at(-1).point]
        : [startParameter, endParameter].map((parameter) => AnalyticGeometry.evaluateEllipsePoint(workingEllipse, parameter))
    const boundaryIsoUvs = resolveCylinderBoundaryIsoEndpointUvs(workingSurface, boundaryPoints)
    if (boundaryIsoUvs[0]) {
        samples[0].uv = boundaryIsoUvs[0]
    }
    if (boundaryIsoUvs[1]) {
        samples.at(-1).uv = boundaryIsoUvs[1]
    }
    const isFromCache = Array.isArray(firstEndpointSeed) && !boundaryIsoUvs[0]
    for (const [index, { uv }] of samples.entries()) {
        if (index === 0 && !isFromCache) {
            while (uv[0] < 0) {
                uv[0] += Math.PI * 2
            }
            while (uv[0] > Math.PI * 2) {
                uv[0] -= Math.PI * 2
            }
        }
        if (index === 0 && isFromCache) {
            const period = Math.PI * 2
            let first = 0
            let last = period
            while (first > firstEndpointSeed[0]) {
                first -= period
                last -= period
            }
            while (last < firstEndpointSeed[0]) {
                first += period
                last += period
            }
            const storedPeriod = last - first
            const difference = uv[0] - 0.5 * (first + last)
            if (Math.abs(difference) > 0.5 * storedPeriod) {
                uv[0] += (difference > 0 ? -storedPeriod : storedPeriod) * Math.floor(Math.abs(difference) / storedPeriod + 0.5)
            }
        }
        if (index > 0) {
            const previous = samples[index - 1].uv[0]
            if (Math.abs(uv[0] - previous) > Math.PI) {
                uv[0] = AnalyticPcurveProjection.computedInPeriod(uv[0], previous - Math.PI, previous + Math.PI)
            }
        }
    }
    const values = samples.map(({ uv }) => uv[0])
    const shift = recenteringShift(values, isFromCache)
    // An end station alone can carry the midpoint across a period bound; count those lattices for the assertions below.
    if (recenteringShift(values.slice(1), isFromCache) !== shift) {
        stats.firstStationDecidesShift += 1
    }
    if (recenteringShift(values.slice(0, -1), isFromCache) !== shift) {
        stats.lastStationDecidesShift += 1
    }
    if (shift !== 0) {
        stats.shifted += 1
        for (const { uv } of samples) {
            uv[0] += shift
        }
    }
    const workingPcurve = PcurveInterpolation.buildInterpolatedFromSamples({ domain: [startParameter, endParameter] }, samples)
    if (workingPcurve) {
        stats.interpolated += 1
    }
    if (!workingPcurve || scale === 1) {
        return workingPcurve
    }
    return {
        ...workingPcurve,
        controlPoints: workingPcurve.controlPoints.map(([u, v]) => [u, v / scale, 0]),
        workingUnitPcurve: workingPcurve,
        parameterScaleFactor: [1, scale]
    }
}

/**
 * Captures a result or the thrown message, so both implementations must agree on failures as well.
 * @param {() => unknown} operation Synchronous projection.
 * @returns {{value: unknown}|{error: string}} Comparable outcome.
 */
function outcome(operation) {
    try {
        return { value: operation() }
    } catch (error) {
        return { error: String(error?.message ?? error) }
    }
}

/**
 * Converts the linked ellipse and cylinder inside fresh STEP ownership, meshing and cache scopes.
 * @param {(ellipse: object, surface: object) => unknown} operation Synchronous use of the converted descriptors.
 * @returns {unknown} The operation's result.
 */
function withLinkedGeometry(operation) {
    const entities = StepEntityLinker.link(parseStep(STEP_TEXT)).entities
    return StepGeometryScope.withScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() =>
            PcurveCache.withScope(() =>
                operation(AnalyticGeometry.describeCurve(entities.get(10)), AnalyticGeometry.describeSurface(entities.get(5)))
            )
        )
    )
}

/**
 * Lists unowned cylinder frames, ellipses, trims, unit scales and continuation seeds, including invalid numbers.
 * @param {object} ellipse Plain ellipse descriptor used as the template.
 * @param {object} surface Plain cylinder descriptor used as the template.
 * @returns {{ellipse: object, surface: object, domain: number[], settings: object}[]} Projection inputs.
 */
function plainCases(ellipse, surface) {
    const cases = []
    const turn = Math.PI * 2
    const domains = [
        [0, Math.PI],
        [0.3, 2.9],
        [3, 6.2],
        [5.5, 7.5],
        [-1, 1],
        [0, turn],
        [6, 12],
        [-7, -5.5],
        [2, 2 + 1e-9]
    ]
    const seeds = [
        undefined,
        [[turn + 0.5, 0], null],
        [null, [-3, 1]],
        [
            [-turn - 1, 2],
            [0.25, 0]
        ]
    ]
    const rotations = [0, 0.75, 2.5, 4.4]
    for (const angle of rotations) {
        const rotated = {
            ...surface,
            xAxis: [Math.cos(angle), Math.sin(angle), 0],
            yAxis: [-Math.sin(angle), Math.cos(angle), 0]
        }
        for (const domain of domains) {
            for (const lengthUnitScale of [1, 25.4, 0.001]) {
                for (const endpointProjectionSeeds of seeds) {
                    cases.push({
                        ellipse,
                        surface: rotated,
                        domain,
                        settings: { lengthUnitScale, endpointProjectionSeeds }
                    })
                }
            }
        }
    }
    const shifted = {
        ...ellipse,
        origin: [0.25, -0.5, 3],
        majorRadius: 4,
        minorRadius: 1.5
    }
    for (const domain of domains) {
        cases.push({
            ellipse: shifted,
            surface,
            domain,
            settings: { lengthUnitScale: 1 }
        })
    }
    for (const invalid of [NaN, Infinity, -Infinity]) {
        cases.push({
            ellipse: { ...ellipse, majorRadius: invalid },
            surface,
            domain: [0, 2],
            settings: { lengthUnitScale: 1 }
        })
        cases.push({
            ellipse: { ...ellipse, origin: [0, invalid, 1] },
            surface,
            domain: [0, 2],
            settings: { lengthUnitScale: 1 }
        })
        cases.push({
            ellipse,
            surface: { ...surface, origin: [invalid, 0, 0] },
            domain: [0, 2],
            settings: { lengthUnitScale: 1 }
        })
        cases.push({
            ellipse,
            surface,
            domain: [0, invalid],
            settings: { lengthUnitScale: 1 }
        })
        cases.push({
            ellipse,
            surface,
            domain: [invalid, 2],
            settings: { lengthUnitScale: 1 }
        })
        // The line fit rejects trims shorter than 1e-9, so these lattices reach the projected coordinate check.
        for (const lengthUnitScale of [1, 25.4]) {
            cases.push({
                ellipse: { ...ellipse, majorRadius: invalid },
                surface,
                domain: [2, 2 + 1e-10],
                settings: { lengthUnitScale }
            })
            cases.push({
                ellipse: { ...ellipse, origin: [0, 0, invalid] },
                surface,
                domain: [2, 2 + 1e-10],
                settings: { lengthUnitScale }
            })
            cases.push({
                ellipse,
                surface: { ...surface, origin: [0, invalid, 0] },
                domain: [2, 2 + 1e-10],
                settings: { lengthUnitScale }
            })
        }
    }
    // Only the axial coordinate overflows here: U stays finite, so every ordinate has to be inspected.
    const overflowing = {
        ellipse: { ...ellipse, origin: [0, 0, 1e308] },
        surface: { ...surface, origin: [0, 0, -1e308] }
    }
    cases.push({
        ...overflowing,
        domain: [2, 2 + 1e-10],
        settings: { lengthUnitScale: 1 }
    })
    cases.push({
        ...overflowing,
        domain: [0, 2],
        settings: { lengthUnitScale: 1 }
    })
    // Only the angular coordinate is invalid here: the frame's X direction is NaN while the axial offset stays finite.
    for (const lengthUnitScale of [1, 25.4]) {
        cases.push({
            ellipse,
            surface: { ...surface, xAxis: [NaN, 0, 0] },
            domain: [2, 2 + 1e-10],
            settings: { lengthUnitScale }
        })
    }
    // This ellipse projects to U = t + pi/2, so these trims put the U midpoint within half a lattice step of one turn
    // and the last (or, for the mirrored trims, the first) station alone decides the recentring.
    for (let offset = 0; offset < 30; offset += 1) {
        const start = 2.6 + offset * 0.01
        for (const lengthUnitScale of [1, 25.4]) {
            cases.push({
                ellipse,
                surface,
                domain: [start, start + 4],
                settings: { lengthUnitScale }
            })
            cases.push({
                ellipse,
                surface,
                domain: [-start - 4 - Math.PI, -start - Math.PI],
                settings: { lengthUnitScale }
            })
        }
    }
    for (const start of [0, 2, 6.2, -3]) {
        for (const endpointProjectionSeeds of [undefined, [[7, 0], null], [null, [-3, 1]]]) {
            cases.push({
                ellipse,
                surface,
                domain: [start, start + 1e-10],
                settings: { lengthUnitScale: 1, endpointProjectionSeeds }
            })
        }
    }
    cases.push({ ellipse, surface, domain: [1, 1], settings: {} })
    cases.push({ ellipse, surface, domain: [2, 1], settings: {} })
    cases.push({
        ellipse,
        surface: { ...surface, type: 'plane' },
        domain: [0, 2],
        settings: {}
    })
    cases.push({
        ellipse: { ...ellipse, type: 'circle' },
        surface,
        domain: [0, 2],
        settings: {}
    })
    return cases
}

test('unowned ellipse projections match the element-wise reference, including recentered and non-finite samples', (t) => {
    const interpolations = t.mock.method(PcurveInterpolation, 'buildInterpolatedFromSamples')
    const [ellipse, surface] = withLinkedGeometry((linkedEllipse, linkedSurface) => [
        JSON.parse(JSON.stringify(linkedEllipse)),
        JSON.parse(JSON.stringify(linkedSurface))
    ])
    assert.equal(ellipse.type, 'ellipse')
    assert.equal(surface.type, 'cylinder')
    const stats = createStats()
    const cases = plainCases(ellipse, surface)
    for (const { ellipse: curve, surface: support, domain, settings } of cases) {
        const rejectedBefore = stats.nonFinite
        const expected = outcome(() => referenceProjectedPcurve(curve, support, domain[0], domain[1], settings, stats))
        const interpolationsBefore = interpolations.mock.callCount()
        const actual = outcome(() => EllipseCylinderPcurve.buildProjectedPcurve(curve, support, domain[0], domain[1], settings))
        assert.deepStrictEqual(actual, expected)
        if (stats.nonFinite > rejectedBefore) {
            // The reference stops at the first non-finite projected coordinate, before the lattice reaches interpolation.
            assert.equal(interpolations.mock.callCount(), interpolationsBefore)
        }
        // A second evaluation observes no state left behind by the first one.
        assert.deepStrictEqual(
            outcome(() => EllipseCylinderPcurve.buildProjectedPcurve(curve, support, domain[0], domain[1], settings)),
            expected
        )
    }
    assert.ok(stats.interpolated > 100)
    assert.ok(stats.shifted > 0)
    assert.ok(stats.nonFinite >= 13)
    // Each coordinate alone has to be able to reject a lattice, and each end station alone to decide the recentring.
    assert.ok(stats.onlyUNonFinite > 0)
    assert.ok(stats.onlyVNonFinite > 0)
    assert.ok(stats.firstStationDecidesShift > 0)
    assert.ok(stats.lastStationDecidesShift > 0)
    assert.equal(stats.prepared, 0)
})

test('owned ellipse projections borrowing retained samples match the copying reference and leave the lattice intact', () => {
    const turn = Math.PI * 2
    const domains = [
        [0, Math.PI],
        [0.3, 2.9],
        [3, 6.2],
        [5.5, 7.5],
        [-1, 1],
        [0, turn],
        [6, 12]
    ]
    const settingsList = [
        { lengthUnitScale: 1 },
        { lengthUnitScale: 25.4 },
        { lengthUnitScale: 1, endpointProjectionSeeds: [[turn + 0.5, 0], null] }
    ]
    const stats = createStats()
    for (const domain of domains) {
        for (const settings of settingsList) {
            const expected = withLinkedGeometry((ellipse, surface) => {
                assert.ok(StepGeometryScope.descriptorOwner(ellipse))
                assert.equal(StepGeometryScope.descriptorOwner(ellipse), StepGeometryScope.descriptorOwner(surface))
                assert.ok(StepMeshingScope.getUnobservedGeometryState(ellipse))
                const result = outcome(() => referenceProjectedPcurve(ellipse, surface, domain[0], domain[1], settings, stats))
                const capture = {}
                CylinderEndpointPcurve.preparePcurve(ellipse, surface, domain, settings, capture)
                return { result, samples: capture.samples }
            })
            const actual = withLinkedGeometry((ellipse, surface) => {
                const first = outcome(() =>
                    EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, domain[0], domain[1], settings)
                )
                // The repeated call reads the retained lattice that the first call borrowed.
                const second = outcome(() =>
                    EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, domain[0], domain[1], settings)
                )
                assert.deepStrictEqual(second, first)
                const capture = {}
                CylinderEndpointPcurve.preparePcurve(ellipse, surface, domain, settings, capture)
                return { result: first, samples: capture.samples }
            })
            assert.deepStrictEqual(actual.result, expected.result)
            assert.deepStrictEqual(actual.samples, expected.samples)
        }
    }
    assert.ok(stats.prepared > 0)
    assert.ok(stats.interpolated > 0)
})

test('raw ellipse interpolation owns the returned curve and checks every station before reuse', (t) => {
    const fits = t.mock.method(PcurveInterpolation, 'buildInterpolatedFromSamples')
    const samples = Array.from({ length: 8 }, (_, index) => ({ parameter: index, uv: [index / 2, index * index] }))
    samples[2].uv[0] = 0
    const fresh = PcurveInterpolation.buildInterpolatedFromSamples({ domain: [0, 7] }, samples)
    withLinkedGeometry(() => {
        const original = EllipsePcurveTransfer.fitProjectedSamples(samples, false)
        const count = fits.mock.callCount()
        original.domain[0] += 5
        original.controlPoints[0][0] -= 3
        original.knotVector[0] += 1
        const copy = EllipsePcurveTransfer.fitProjectedSamples(samples, false)
        assert.deepStrictEqual(copy, fresh)
        assert.equal(fits.mock.callCount(), count)
        assert.deepStrictEqual(copy.projectionEndpointUvs, fresh.projectionEndpointUvs)
        assert.ok(Object.isFrozen(copy.projectionEndpointUvs[0]))
        // The same lookup bucket also covers a changed interior coordinate, sign of zero or source parameter.
        samples[2].uv[0] = -0
        EllipsePcurveTransfer.fitProjectedSamples(samples, false)
        assert.equal(fits.mock.callCount(), count + 1)
        samples[2].parameter += 0.125
        samples[2].uv[1] += 0.5
        const altered = EllipsePcurveTransfer.fitProjectedSamples(samples, false)
        assert.equal(fits.mock.callCount(), count + 2)
        assert.deepStrictEqual(altered, PcurveInterpolation.buildInterpolatedFromSamples({ domain: [0, 7] }, samples))
        const beforeTrace = fits.mock.callCount()
        EllipsePcurveTransfer.fitProjectedSamples(samples, true)
        assert.equal(fits.mock.callCount(), beforeTrace + 1)
        const flag = 'DEBUG_RATIONAL_REPLAY_FACE_ID'
        const prior = process.env[flag]
        try {
            process.env[flag] = '1'
            const diagnostic = EllipsePcurveTransfer.fitProjectedSamples(samples, false)
            assert.equal(diagnostic.debugInterpolationSamples, samples)
            assert.equal(fits.mock.callCount(), beforeTrace + 2)
        } finally {
            if (prior === undefined) {
                delete process.env[flag]
            } else {
                process.env[flag] = prior
            }
        }
        // Fill the operation's entire storage budget. The estimate for the validated curve participates in eviction.
        assert.ok(PcurveCache.getPreparedTransferStorage().set(Symbol(), null, 64 * 1024 * 1024))
        EllipsePcurveTransfer.fitProjectedSamples(samples, false)
        assert.equal(fits.mock.callCount(), beforeTrace + 3)
        StepMeshingScope.exposeGeometry()
        EllipsePcurveTransfer.fitProjectedSamples(samples, false)
        assert.equal(fits.mock.callCount(), beforeTrace + 4)
    })
    const beforeNewOwner = fits.mock.callCount()
    withLinkedGeometry(() => EllipsePcurveTransfer.fitProjectedSamples(samples, false))
    assert.equal(fits.mock.callCount(), beforeNewOwner + 1)
})

test('repeated projected ellipses retain each owner’s working units, continuation and live surface placement', () => {
    withLinkedGeometry((ellipse, surface) => {
        const domain = [0.3, 2.9]
        const stats = createStats()
        const variants = [
            { lengthUnitScale: 1 / 25.4 },
            { lengthUnitScale: 1 },
            { lengthUnitScale: 1, endpointProjectionSeeds: [[3 * Math.PI, 7], null] }
        ]
        for (const settings of variants) {
            const expected = referenceProjectedPcurve(ellipse, surface, ...domain, settings, stats)
            assert.equal(expected.type, 'bspline_curve')
            const first = EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, ...domain, settings)
            first.domain[0] -= 1
            first.controlPoints[0][0] -= 2
            first.knotVector[0] += 3
            if (first.workingUnitPcurve) {
                first.workingUnitPcurve.controlPoints[0][1] -= 4
                first.parameterScaleFactor[1] *= 2
            }
            const result = EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, ...domain, settings)
            assert.deepStrictEqual(result, expected)
            if (result.workingUnitPcurve) {
                assert.equal(result.domain, result.workingUnitPcurve.domain)
                assert.equal(result.knotVector, result.workingUnitPcurve.knotVector)
            }
        }
        // A geometry diagnostic can retain the frame and install an accessor on the published support.
        StepMeshingScope.exposeGeometry()
        const origin = surface.origin.slice()
        let reads = 0
        Object.defineProperty(surface, 'origin', {
            /**
             * Reads the current exposed cylinder placement and records the observation.
             * @returns {number[]} Mutable cylinder origin in document coordinates.
             */
            get() {
                reads++
                return origin
            }
        })
        const before = EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, ...domain, {})
        const beforeReads = reads
        origin[2] += 0.25
        const moved = EllipseCylinderPcurve.buildProjectedPcurve(ellipse, surface, ...domain, {})
        assert.ok(reads > beforeReads)
        assert.notDeepStrictEqual(before.controlPoints, moved.controlPoints)
        assert.deepStrictEqual(moved, referenceProjectedPcurve(ellipse, surface, ...domain, {}, stats))
    })
})
