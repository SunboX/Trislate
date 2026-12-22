import assert from 'node:assert/strict'
import test from 'node:test'
import { traceGeneratedMesh } from './generated-trim-geometry.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'

/**
 * Builds a cylinder with a split lower latitude, optional straight sides and a sinusoidal upper rail.
 * @param {number} span Angle in radians.
 * @param {number} arcs Number of circular edges along the base.
 * @param {number} splines Number of spline edges along the top. Zero requests an exact circle.
 * @param {boolean} [pointed=false] Join the two spline slopes directly to the lower latitude.
 * @returns {Uint8Array} STEP face bounded in both parameter directions.
 */
function cylinderSector(span, arcs, splines, pointed = false) {
    const step = new GeneratedStepFaces()
    const radius = 3
    /**
     * Maps a circumferential parameter to a point on one of the rails.
     * @param {number} angle Polar angle in radians.
     * @param {boolean} [upper=false] Select the varying height above the base.
     * @returns {number[]} Point in the cylindrical frame, in millimeters.
     */
    function point(angle, upper = false) {
        const rise = (pointed ? 2 : 0.6) * Math.sin((Math.PI * angle) / span)
        const height = (pointed ? 0 : 2) + (splines ? rise : 0)
        return [radius * Math.cos(angle), radius * Math.sin(angle), upper ? height : 0]
    }

    const base = Array.from({ length: arcs }, (_, i) =>
        step.arc([0, 0, 0], radius, point((span * i) / arcs), point((span * (i + 1)) / arcs))
    )
    const top = []
    for (let i = 0; i < splines; i += 1) {
        const start = (span * i) / splines
        const end = (span * (i + 1)) / splines
        const curve = step.interpolated((u) => point(u, true), start, end, 16)
        top.push(step.edge(curve, point(start, true), point(end, true)))
    }
    if (!splines) {
        top.push(step.arc([0, 0, 2], radius, point(0, true), point(span, true)))
    }
    const wire = [...base, ...GeneratedStepFaces.reverse(top)]
    if (!pointed) {
        wire.splice(arcs, 0, step.line(point(span), point(span, true)))
        wire.push(step.line(point(0, true), point(0)))
    }
    step.face(step.add(`CYLINDRICAL_SURFACE('',${step.placement()},3.)`), [wire])
    return step.bytes()
}

/**
 * Joins two circular coordinate curves with a spline that simultaneously varies both angles on a torus.
 * @param {number} major Major radius in millimeters.
 * @param {number} span Azimuth of the triangle, in radians.
 * @returns {Uint8Array} STEP face with a non-isoparametric closing edge.
 */
function torusTriangle(major, span) {
    const step = new GeneratedStepFaces()
    /**
     * Evaluates the unit minor circle at a diagonal UV parameter.
     * @param {number} t Fraction along the diagonal from the outer equator to the upper meridian.
     * @returns {number[]} Position in millimeters.
     */
    function point(t) {
        const radius = major + Math.cos(t)
        return [radius * Math.cos(span * t), radius * Math.sin(span * t), Math.sin(t)]
    }
    const x = [Math.cos(span), Math.sin(span), 0]
    const center = x.map((value) => value * major)
    const corner = x.map((value) => value * (major + 1))
    const base = step.arc([0, 0, 0], major + 1, point(0), corner)
    const side = step.arc(center, 1, corner, point(1), { axis: [x[1], -x[0], 0], reference: x })
    const trim = step.edge(step.interpolated(point, 0, 1, 16), point(0), point(1))
    step.face(step.add(`TOROIDAL_SURFACE('',${step.placement()},${major}.,1.)`), [[base, side, ...GeneratedStepFaces.reverse([trim])]])
    return step.bytes()
}

/**
 * Meets two meridians at the north pole without storing a degenerate pole edge.
 * @param {number} span Longitude span in radians.
 * @returns {Uint8Array} Three-edge sector of a sphere of radius two millimeters.
 */
function poleSector(span) {
    const step = new GeneratedStepFaces()
    const origin = [0, 0, 0]
    const start = [2, 0, 0]
    const end = [2 * Math.cos(span), 2 * Math.sin(span), 0]
    const pole = [0, 0, 2]
    const latitude = step.arc(origin, 2, start, end)
    const east = step.arc(origin, 2, end, pole, { axis: [end[1], -end[0], 0], reference: end })
    const west = step.arc(origin, 2, start, pole, { axis: [0, -1, 0] })
    step.face(step.add(`SPHERICAL_SURFACE('',${step.placement()},2.)`), [[latitude, east, ...GeneratedStepFaces.reverse([west])]])
    return step.bytes()
}

for (const [label, bytes] of [
    ['one circle and two splines', cylinderSector(1.2, 1, 2, true)],
    ['two circular arcs and two spline slopes', cylinderSector(1.7, 2, 2, true)],
    ['a split circular half-band', cylinderSector(Math.PI, 2, 0)],
    ['a single spline rail', cylinderSector(1.8, 1, 1)],
    ['a compound spline rail', cylinderSector(1.5, 1, 3)],
    ['a split lower rail with straight connectors', cylinderSector(2.4, 3, 2)],
    ['a mixed toroidal triangle', torusTriangle(4, 1)],
    ['a high-aspect toroidal triangle', torusTriangle(36, 0.5)],
    ['a quarter polar sector', poleSector(Math.PI / 2)],
    ['a three-quarter polar sector', poleSector(1.5 * Math.PI)]
]) {
    for (const linearUnit of ['millimeter', 'inch']) {
        test(`frontier sampling and node order for ${label} in ${linearUnit}`, async () => {
            const { faces, trace, traced, result } = await traceGeneratedMesh(bytes, { linearUnit })
            assert.equal(faces.length, 1)
            const [mesh] = result.meshes
            assert.equal(mesh.attributes.position.array.length, 3 * traced.points.length)
            assert.equal(mesh.index.array.length, traced.triangles.length)
            assert.ok(traced.frontierUvNodes.length > 3)

            // Every sampled point of the input wire belongs to the exported mesh, including spline junctions.
            const positions = new Set()
            for (let i = 0; i < mesh.attributes.position.array.length; i += 3) {
                positions.add(
                    mesh.attributes.position.array
                        .slice(i, i + 3)
                        .map(Math.fround)
                        .join(',')
                )
            }
            for (const edge of faces[0].bounds[0].edges) {
                const expected = trace.edges.find((item) => item.edgeId === edge.id)
                assert.ok(expected.finalParameters.length >= 2)
                assert.equal(expected.finalPoints.length, expected.finalParameters.length)
                for (const point of expected.finalPoints) {
                    assert.ok(positions.has(point.map(Math.fround).join(',')), `missing sample on edge ${edge.id}: ${point}`)
                }
            }
        })
    }
}
