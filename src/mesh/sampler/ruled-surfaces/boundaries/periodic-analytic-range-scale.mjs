import { CylinderClassifierFace } from './constrained-cylinder-classifier-face.mjs'
import { ConeRange } from '../../bands/conical/cone-range.mjs'
import { WorkingUv } from '../../geometry/working-uv.mjs'
import { Trigonometry } from '../../../../brep/surfaces/analytic/numeric/trigonometry.mjs'
import { LengthUnitUtils } from '../../../settings/length-unit-utils.mjs'

/**
 * Preserves the rectangular trimmed surface created before shell assembly.
 * @param {object[]} wires Wires in face traversal order with `flatMap`.
 * @param {unknown[]} classifier Classifier used by the operation.
 * @param {number} seam Seam used by the operation.
 * @param {object} surface Support surface descriptor for this operation.
 * @param {object} settings Meshing settings for the current face or occurrence with `lengthUnitScale`.
 * @param {number[]} compositionRangeU Composition range u used by the operation.
 * @returns {{ rangeU: number[], rangeV: number[], deltaU: number, deltaV: number, sourceScaleV: number }} Composed cylinder range scale.
 */
export function buildComposedCylinderRangeScale(wires, classifier, seam, surface, settings, compositionRangeU) {
    const rawWorkingUvs = wires.flatMap((w) =>
        w.chains.flatMap((c) => [
            ...c.samples.map(
                (s) =>
                    WorkingUv.read(s.uv, [1, LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)]) ?? [
                        s.uv[0],
                        s.uv[1] * LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
                    ]
            ),
            ...(c.samples[0].pcurve.controlPoints ?? []).map((point) => [
                point[0],
                point[1] * LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
            ])
        ])
    )
    const lowV = Math.min(...rawWorkingUvs.map((v) => v[1])),
        highV = Math.max(...rawWorkingUvs.map((v) => v[1]))
    const geometryScale = CylinderClassifierFace.buildCylinderRangeScale(
        classifier.map((s) => s.uv),
        surface,
        settings,
        { rangeU: compositionRangeU, rangeV: [lowV, lowV + (highV - lowV)] }
    )
    return geometryScale
}

/**
 * Measures slant-distance cone pcurves before registration.
 * Surface parameter subdivision evaluates the working-unit surface through its occurrence transform.
 * Conical subdivision supplies the surface lattice after the seam amplification pass.
 * @param {object[]} wires Original projected wires before composition.
 * @param {object[]} classifier Oriented classifier samples.
 * @param {object} surface Cone support in document coordinates.
 * @param {object} settings Transfer and meshing settings.
 * @param {number} seam Seam used by the operation.
 * @param {number[]} compositionRangeU Composition range u used by the operation.
 * @returns {object|null} Geometry scale and surface split steps.
 */
export function buildComposedConeRangeScale(wires, classifier, surface, settings, seam, compositionRangeU) {
    const scale = LengthUnitUtils.workingUnitScale(Number(settings.lengthUnitScale) || 1)
    const sourceScaleV = scale / Trigonometry.cos(surface.semiAngle)
    const uvs = classifier.map((sample) => WorkingUv.read(sample.uv, [1, sourceScaleV]) ?? [sample.uv[0], sample.uv[1] * sourceScaleV])
    const rangeU = [Math.min(...uvs.map(([u]) => u)), Math.max(...uvs.map(([u]) => u))]
    // Parameter range update retains the sampled lower bound and
    // caps a periodic span against the repaired rectangular surface. Even a
    // few excess ULPs change the subsequent twenty-chord metric.
    const geometricUpper = compositionRangeU[1]
    const geometricSpan = geometricUpper - seam
    if ((rangeU[0] < seam || rangeU[1] > geometricUpper) && rangeU[1] - rangeU[0] > geometricSpan) {
        rangeU[1] = rangeU[0] + geometricSpan
    }
    const rangeV = [Math.min(...uvs.map(([, v]) => v)), Math.max(...uvs.map(([, v]) => v))]
    // Missing seam repair bounds the fictive rectangular support
    // with vf + (SVL - SVF). Parameter range update then clips
    // nonperiodic V against that support, preserving the subtraction/addition.
    const originalVs = wires.flatMap((wire) => wire.chains.flatMap((chain) => chain.samples.map((sample) =>
        (WorkingUv.read(sample.uv, [1, sourceScaleV]) ?? [sample.uv[0], sample.uv[1] * sourceScaleV])[1]
    )))
    // UV bounds includes the stored B-spline's pole hull, whose
    // extremum can exceed every tessellation sample before shell assembly.
    for (const wire of wires) {
        for (const chain of wire.chains) {
        const pcurve = chain.samples[0].pcurve
        const workingPcurve = pcurve.workingUnitPcurve
        for (const pole of (workingPcurve ?? pcurve).controlPoints ?? []) {
            originalVs.push(workingPcurve ? pole[1] : pole[1] * sourceScaleV)
        }
    }
    }
    const supportFirst = Math.min(...originalVs)
    const supportLast = supportFirst + (Math.max(...originalVs) - supportFirst)
    if (rangeV[0] < supportLast && rangeV[1] > supportFirst) {
        rangeV[0] = Math.max(rangeV[0], supportFirst)
        rangeV[1] = Math.min(rangeV[1], supportLast)
    }
    const workingSurface = { ...surface, origin: surface.origin.map((value) => value * scale), radius: surface.radius * scale }
    const workingSettings = {
        ...settings,
        // Conical subdivision and seam refinement consume the face budget after
        // Mesh deflection raises it to twice maximum face tolerance, not the edge budget.
        linearDeflection:
            settings.workingFaceLinearDeflection ?? (settings.faceChordTolerance ?? settings.linearDeflection) * scale,
        lengthUnitScale: 1,
        minimumCurveLength: settings.minimumCurveLength * scale,
        supportTransform:
            settings.workingSurfaceTransform ??
            settings.supportTransform?.map((row, axis) =>
                axis < 3 ? row.map((value, column) => (column === 3 ? value * scale : value)) : row.slice()
            )
    }
    const steps = ConeRange.splitSteps(workingSurface, workingSettings, rangeU, rangeV)
    if (!steps) {
        return null
    }
    return {
        ...ConeRange.geometryScale(workingSurface, rangeU, rangeV, workingSettings),
        rangeV: rangeV.map((value) => value / sourceScaleV),
        domainBoundsU: rangeU,
        domainBoundsV: rangeV,
        splitSteps: steps,
        sourceScaleV
    }
}
