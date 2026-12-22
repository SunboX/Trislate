/** Samples the conical apex frontier using the working subdivision settings. */
export class ConicalApexFrontier {
    /**
     * Preserves working deflection scalars and occurrence translations.
     * @param {object} settings Source-coordinate meshing settings.
     * @param {number} scale Source-to-length conversion.
     * @returns {object} Settings for an already transferred cone and circular curve.
     */
    static resolveWorkingSettings(settings, scale) {
        const linearDeflection =
            Number(settings.workingDeflectionSource) === Number(settings.linearDeflection)
                ? settings.workingLinearDeflection
                : settings.linearDeflection * scale
        const minimumCurveLength =
            Number(settings.workingMinimumCurveLengthSource) === Number(settings.minimumCurveLength)
                ? settings.workingMinimumCurveLength
                : settings.minimumCurveLength * scale
        return {
            ...settings,
            lengthUnitScale: 1,
            linearDeflection,
            minimumCurveLength,
            modelPrecision: Number(settings.modelPrecision) * scale,
            repairPrecision: Number(settings.repairPrecision) * scale,
            supportTransform:
                settings.workingSurfaceTransform ??
                settings.supportTransform?.map((row, axis) =>
                    row.map((value, column) => (column === 3 && axis < 3 ? value * scale : value))
                )
        }
    }

    /**
     * Reports the near-zero cone case whose circular wire cannot acquire a singular apex edge.
     * Periodic degeneracy repair requires an opening exceeding linear tolerance.
     * This empty result is authoritative; the general conical samplers would fill the unmeshed wire.
     * @param {object} face STEP face descriptor.
     * @param {object|null} surface Transferred surface descriptor.
     * @returns {boolean} Whether the mesher skips this face with an apex and a circular edge.
     */
    static shouldSkipApexFrontier(face, surface) {
        if (surface?.type !== 'cone' || Math.abs(surface.semiAngle) > 1e-7 || face?.bounds?.length !== 2) {
            return false
        }
        return (
            face.bounds.some((bound) => bound.loopType === 'vertex') &&
            face.bounds.some(
                (bound) =>
                    bound.edges?.length === 1 &&
                    bound.edges[0].curveType === 'CIRCLE' &&
                    ConicalApexFrontier.#distance(bound.edges[0].start, bound.edges[0].end) <= 1e-9
            )
        )
    }

    /**
     * Computes a Euclidean point distance.
     * @param {unknown[]} first First sequence in the calculation.
     * @param {unknown[]} second Second sequence in the calculation.
     * @returns {number} Value.
     */
    static #distance(first, second) {
        const x = first[0] - second[0]
        const y = first[1] - second[1]
        const z = first[2] - second[2]
        return Math.sqrt(x * x + y * y + z * z)
    }
}
