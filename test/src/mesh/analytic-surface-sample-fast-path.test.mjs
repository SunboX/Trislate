import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { AnalyticSurfacePosition } from '../../../src/brep/surfaces/analytic/position.mjs'
import { Trigonometry } from '../../../src/brep/surfaces/analytic/numeric/trigonometry.mjs'
import { CurveGeometry, GeometryMath } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import { Vector3 } from '../../../src/brep/placement/vector3-utils.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

// Right-handed orthonormal frame with no axis-aligned component, so every scalar term of the
// fast evaluators contributes to each output coordinate.
const Z_AXIS = [1 / 3, 2 / 3, 2 / 3]
const X_AXIS = [2 / 3, 1 / 3, -2 / 3]
const Y_AXIS = [-2 / 3, 2 / 3, -1 / 3]
const ORIGIN = [1.25, -0.5, 3]

const UV_SAMPLES = [
    [0, 0],
    [0.3, 0.7],
    [-1.1, 0.25],
    [Math.PI / 2, -0.4],
    [2.9, 1.3]
]

/**
 * Builds a frame-backed analytic surface descriptor with fresh axis arrays.
 * @param {string} type Analytic surface type.
 * @param {object} extra Type-specific radii or basis curve fields.
 * @returns {object} Surface descriptor in the shape consumed by AnalyticGeometry.evaluateSurface().
 */
function frameSurface(type, extra) {
    return {
        type,
        origin: ORIGIN.slice(),
        xAxis: X_AXIS.slice(),
        yAxis: Y_AXIS.slice(),
        zAxis: Z_AXIS.slice(),
        ...extra
    }
}

/**
 * Creates one representative descriptor per scalar fast path.
 * @returns {Array<{name: string, surface: object}>} Named surfaces covering plane, cylinder, cone, sphere, torus and revolutions.
 */
function representativeSurfaces() {
    return [
        { name: 'plane', surface: frameSurface('plane', {}) },
        { name: 'cylinder', surface: frameSurface('cylinder', { radius: 2.5 }) },
        { name: 'cone', surface: frameSurface('cone', { radius: 1.5, semiAngle: 0.35 }) },
        { name: 'sphere', surface: frameSurface('sphere', { radius: 4 }) },
        { name: 'torus', surface: frameSurface('torus', { majorRadius: 5, minorRadius: 1.25 }) },
        {
            name: 'line revolution',
            surface: frameSurface('surface_of_revolution', {
                basisCurve: { type: 'line', origin: [3, 1, 2], direction: [0.6, 0, 0.8] }
            })
        },
        {
            name: 'circle revolution',
            surface: frameSurface('surface_of_revolution', {
                basisCurve: {
                    type: 'circle',
                    radius: 0.75,
                    origin: [4, 0, 1],
                    xAxis: [1, 0, 0],
                    yAxis: [0, 0, 1],
                    zAxis: [0, -1, 0]
                }
            })
        }
    ]
}

/**
 * Asserts that two numeric vectors have the same length and Object.is-identical components.
 * @param {number[]} actual Vector under test.
 * @param {number[]} expected Reference vector.
 * @param {string} message Assertion context.
 * @returns {void}
 */
function assertIdentical(actual, expected, message) {
    assert.equal(actual.length, expected.length, `${message}: length`)
    for (let axis = 0; axis < expected.length; axis++) {
        assert.ok(Object.is(actual[axis], expected[axis]), `${message}: component ${axis} ${actual[axis]} vs ${expected[axis]}`)
    }
}

/**
 * Computes the Euclidean distance from a point to the line defined by an origin and a unit direction.
 * @param {number[]} point Point in model space.
 * @param {number[]} origin Point on the axis.
 * @param {number[]} axis Unit axis direction.
 * @returns {{radial: number, axial: number}} Radial distance and signed axial coordinate.
 */
function axisDistance(point, origin, axis) {
    const offset = [point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]]
    const axial = offset[0] * axis[0] + offset[1] * axis[1] + offset[2] * axis[2]
    const radial = Math.hypot(offset[0] - axial * axis[0], offset[1] - axial * axis[1], offset[2] - axial * axis[2])
    return { radial, axial }
}

/**
 * Applies the general vector-helper formulation that the scalar cone, sphere and torus evaluators replace.
 * @param {object} surface Cone, sphere or torus descriptor.
 * @param {number} u First surface parameter in radians.
 * @param {number} v Second surface parameter.
 * @returns {{position: number[], normal: number[]}} Reference sample built from Vector3 and map() expressions.
 */
function generalSample(surface, u, v) {
    switch (surface.type) {
        case 'cone': {
            const radial = GeometryMath.radialDirection(surface, u)
            const radius = surface.radius + Math.tan(surface.semiAngle) * v
            return {
                position: Vector3.add(surface.origin, Vector3.add(Vector3.scale(surface.zAxis, v), Vector3.scale(radial, radius))),
                normal: Vector3.normalize(Vector3.subtract(radial, Vector3.scale(surface.zAxis, Math.tan(surface.semiAngle))))
            }
        }
        case 'sphere': {
            const radial = AnalyticSurfacePosition.evaluateSphereRadial(surface, u, v)
            return {
                position: radial.map((value, axis) => value + surface.origin[axis]),
                normal: Vector3.normalize(radial)
            }
        }
        default: {
            const [sineU, cosineU] = Trigonometry.sinCos(u)
            const [sineV, cosineV] = Trigonometry.sinCos(v)
            const retained = AnalyticSurfacePosition.torusCoefficientsInto(surface, cosineU, sineU, cosineV, sineV, new Float64Array(3))
            const radial = surface.xAxis.map((value, axis) => value * cosineU + surface.yAxis[axis] * sineU)
            return {
                position: surface.origin.map(
                    (value, axis) =>
                        retained[0] * surface.xAxis[axis] + retained[1] * surface.yAxis[axis] + retained[2] * surface.zAxis[axis] + value
                ),
                normal: Vector3.normalize(radial.map((value, axis) => value * cosineV + surface.zAxis[axis] * sineV))
            }
        }
    }
}

test('scalar cone, sphere and torus samples are bit-identical to the general vector-helper formulation', () => {
    const extraUv = [
        [Math.PI, 0],
        [-Math.PI / 2, Math.PI / 2],
        [1e-9, -1e-9],
        [6.5, -2.75]
    ]
    for (const { name, surface } of representativeSurfaces()) {
        if (!['cone', 'sphere', 'torus'].includes(surface.type)) {
            continue
        }
        for (const uv of [...UV_SAMPLES, ...extraUv]) {
            const fast = AnalyticGeometry.evaluateSurface(surface, uv)
            const general = generalSample(surface, uv[0], uv[1])
            assertIdentical(fast.position, general.position, `${name} position at ${uv}`)
            assertIdentical(fast.normal, general.normal, `${name} normal at ${uv}`)
        }
    }
})

test('scalar analytic samples are deterministic and return Object.is-identical components on repeated calls', () => {
    for (const { name, surface } of representativeSurfaces()) {
        for (const uv of UV_SAMPLES) {
            const first = AnalyticGeometry.evaluateSurface(surface, uv)
            const second = AnalyticGeometry.evaluateSurface(surface, uv)
            assertIdentical(second.position, first.position, `${name} position at ${uv}`)
            assertIdentical(second.normal, first.normal, `${name} normal at ${uv}`)
            assert.equal(first.position.length, 3, `${name} position length`)
            assert.equal(first.normal.length, 3, `${name} normal length`)
            for (const value of [...first.position, ...first.normal]) {
                assert.ok(Number.isFinite(value), `${name} finite sample at ${uv}`)
            }
            assert.ok(Math.abs(Math.hypot(...first.normal) - 1) < 1e-12, `${name} unit normal at ${uv}`)
        }
    }
})

test('scalar analytic samples allocate fresh position and normal arrays that do not alias inputs or scratch state', () => {
    for (const { name, surface } of representativeSurfaces()) {
        const uv = [0.3, 0.7]
        const snapshot = JSON.stringify(surface)
        const first = AnalyticGeometry.evaluateSurface(surface, uv)
        const expectedPosition = first.position.slice()
        const expectedNormal = first.normal.slice()
        const second = AnalyticGeometry.evaluateSurface(surface, uv)

        assert.notEqual(first.position, second.position, `${name} position reused across calls`)
        assert.notEqual(first.normal, second.normal, `${name} normal reused across calls`)
        assert.notEqual(first.position, first.normal, `${name} position aliases normal`)
        for (const key of ['origin', 'xAxis', 'yAxis', 'zAxis']) {
            assert.notEqual(first.position, surface[key], `${name} position aliases ${key}`)
            assert.notEqual(first.normal, surface[key], `${name} normal aliases ${key}`)
        }

        // Mutating a returned sample must not leak into the descriptor or into later samples.
        first.position.fill(Number.NaN)
        first.normal.fill(Number.NaN)
        const third = AnalyticGeometry.evaluateSurface(surface, uv)
        assertIdentical(third.position, expectedPosition, `${name} position after mutation`)
        assertIdentical(third.normal, expectedNormal, `${name} normal after mutation`)
        assertIdentical(second.position, expectedPosition, `${name} earlier position after mutation`)
        assert.equal(JSON.stringify(surface), snapshot, `${name} descriptor mutated`)

        const position = AnalyticGeometry.evaluateSurfacePosition(surface, uv)
        position.fill(Number.NaN)
        assertIdentical(AnalyticGeometry.evaluateSurfacePosition(surface, uv), expectedPosition, `${name} position-only after mutation`)
        assert.equal(JSON.stringify(surface), snapshot, `${name} descriptor mutated by position-only path`)
    }
})

test('evaluateSurfacePosition matches the complete sample position bit for bit', () => {
    for (const { name, surface } of representativeSurfaces()) {
        for (const uv of UV_SAMPLES) {
            const sample = AnalyticGeometry.evaluateSurface(surface, uv)
            const position = AnalyticGeometry.evaluateSurfacePosition(surface, uv)
            assertIdentical(position, sample.position, `${name} position-only path at ${uv}`)
        }
    }
})

test('interleaved evaluations of different surfaces do not share scratch trigonometry', () => {
    const surfaces = representativeSurfaces()
    const isolated = surfaces.map(({ surface }) => UV_SAMPLES.map((uv) => AnalyticGeometry.evaluateSurface(surface, uv)))
    // Visit the same samples in a transposed order so each call follows a different surface kind.
    for (let sampleIndex = UV_SAMPLES.length - 1; sampleIndex >= 0; sampleIndex--) {
        for (let surfaceIndex = 0; surfaceIndex < surfaces.length; surfaceIndex++) {
            const { name, surface } = surfaces[surfaceIndex]
            const sample = AnalyticGeometry.evaluateSurface(surface, UV_SAMPLES[sampleIndex])
            const expected = isolated[surfaceIndex][sampleIndex]
            assertIdentical(sample.position, expected.position, `${name} interleaved position ${sampleIndex}`)
            assertIdentical(sample.normal, expected.normal, `${name} interleaved normal ${sampleIndex}`)
        }
    }
})

test('scalar analytic samples lie on the described surfaces with outward normals', () => {
    const tolerance = 1e-12
    for (const { name, surface } of representativeSurfaces()) {
        for (const uv of UV_SAMPLES) {
            const v = uv[1]
            const { position, normal } = AnalyticGeometry.evaluateSurface(surface, uv)
            const { radial, axial } = axisDistance(position, surface.origin, surface.zAxis)
            const offset = position.map((value, axis) => value - surface.origin[axis])
            switch (surface.type) {
                case 'plane': {
                    assert.ok(Math.abs(axial) < tolerance, `${name} off plane`)
                    assertIdentical(normal, surface.zAxis, `${name} normal`)
                    break
                }
                case 'cylinder':
                case 'cone': {
                    // A cylinder is the zero-slope cone: radius = reference radius + tan(semiAngle) * v.
                    const expectedRadius = surface.radius + Math.tan(surface.semiAngle ?? 0) * v
                    assert.ok(Math.abs(radial - expectedRadius) < tolerance, `${name} radius at ${uv}`)
                    assert.ok(Math.abs(axial - v) < tolerance, `${name} axial at ${uv}`)
                    break
                }
                case 'sphere': {
                    assert.ok(Math.abs(Math.hypot(...offset) - surface.radius) < tolerance, `${name} radius at ${uv}`)
                    assert.ok(offset.every((value, axis) => Math.abs(value / surface.radius - normal[axis]) < tolerance))
                    break
                }
                case 'torus': {
                    const tube = Math.hypot(radial - surface.majorRadius, axial)
                    assert.ok(Math.abs(tube - surface.minorRadius) < 1e-11, `${name} tube radius at ${uv}`)
                    assert.ok(Math.abs(axial - surface.minorRadius * Math.sin(v)) < 1e-11, `${name} axial at ${uv}`)
                    break
                }
                default: {
                    // A revolution preserves the basis point's distance from the axis and its axial coordinate.
                    const base = axisDistance(CurveGeometry.evaluatePoint(surface.basisCurve, v), surface.origin, surface.zAxis)
                    assert.ok(Math.abs(radial - base.radial) < 1e-11, `${name} radius at ${uv}`)
                    assert.ok(Math.abs(axial - base.axial) < 1e-11, `${name} axial at ${uv}`)
                    break
                }
            }
        }
    }
})

test('malformed frames and unknown types fall back without throwing and keep both paths consistent', () => {
    for (const type of ['cylinder', 'sphere', 'plane']) {
        const surface = frameSurface(type, { radius: 2 })
        surface.origin = [1, 2]
        for (const uv of UV_SAMPLES) {
            const sample = AnalyticGeometry.evaluateSurface(surface, uv)
            const position = AnalyticGeometry.evaluateSurfacePosition(surface, uv)
            assert.ok(Array.isArray(sample.position) && Array.isArray(sample.normal), `${type} fallback arrays`)
            assert.deepEqual(position, sample.position, `${type} fallback paths diverge at ${uv}`)
            assert.notEqual(position, sample.position, `${type} fallback position reused`)
        }
    }
    const unknown = AnalyticGeometry.evaluateSurface({ type: 'unknown_surface' }, [0.2, 0.4])
    unknown.position[0] = 9
    assert.deepEqual(AnalyticGeometry.evaluateSurface(null, [0.2, 0.4]), { position: [0, 0, 0], normal: [0, 0, 1] })
})
