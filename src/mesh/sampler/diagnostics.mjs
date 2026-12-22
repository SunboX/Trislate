/** Records opt-in face, input, and toroidal sampling diagnostics. */
export class FaceSamplerTrace {
    /**
     * Reads the current diagnostic selector before each event. Avoid constructing a list
     * for the ordinary import. A nonempty selector without numeric IDs traces every face.
     * @param {{id?: number|string}|null|undefined} face Topology being sampled, if available.
     * @returns {boolean} Whether this face should emit the next trace record.
     */
    static #isSelected(face) {
        const traceValue = String(globalThis.process?.env?.TRACE_CAD_FACE_SAMPLER_IDS ?? '')
        if (traceValue.length === 0) {
            return false
        }
        const tracedFaceIds = traceValue
            .split(',')
            .map((value) => Number.parseInt(value, 10))
            .filter(Number.isInteger)
        return tracedFaceIds.length === 0 || tracedFaceIds.includes(Number(face?.id))
    }

    /**
     * Emits a temporary sampler-selection trace for two-bound torus diagnostics.
     *
     * @param {object} face Face descriptor.
     * @param {string} sampler Sampler label.
     * @param {{positions: number[][], indices: number[]}} sample Sampled geometry.
     * @returns {void}
     * @internal
     */
    static traceToroidalTwoBound(face, sampler, sample) {
        if (globalThis.process?.env?.TRACE_CAD_TORUS_TWO_BOUND !== '1') {
            return
        }

        console.error(
            'TRACE_TORUS_TWO_BOUND',
            JSON.stringify({ faceId: face.id, sampler, vertices: sample.positions.length, triangles: sample.indices.length / 3 })
        )
    }

    /**
     * Emits a face-scoped sampler-selection diagnostic.
     *
     * @param {object} face Face descriptor.
     * @param {string} sampler Sampler label.
     * @param {{positions: number[][], indices: number[]}} sample Sampled geometry.
     * @param {object|null} [settings=null] Effective face settings for diagnostics.
     * @returns {void}
     * @internal
     */
    static traceFace(face, sampler, sample, settings = null) {
        if (!FaceSamplerTrace.#isSelected(face)) {
            return
        }

        const coordinateBounds = sample.positions.reduce(
            (bounds, position) => ({
                minimum: bounds.minimum.map((value, axis) => Math.min(value, position[axis])),
                maximum: bounds.maximum.map((value, axis) => Math.max(value, position[axis]))
            }),
            {
                minimum: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
                maximum: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY]
            }
        )

        console.error(
            'TRACE_FACE_SAMPLER',
            JSON.stringify({
                faceId: face.id,
                sampler,
                vertices: sample.positions.length,
                triangles: sample.indices.length / 3,
                coordinateBounds,
                settings: settings
                    ? {
                          linearDeflection: settings.linearDeflection,
                          minimumCurveLength: settings.minimumCurveLength,
                          averageBoundingBoxSize: settings.averageBoundingBoxSize,
                          maxBoundingBoxSize: settings.maxBoundingBoxSize,
                          boundingBoxGap: settings.boundingBoxGap,
                          lengthUnitScale: settings.lengthUnitScale,
                          occurrenceLinearDeflection: settings.occurrenceLinearDeflection,
                          topologyLinearDeflection: settings.topologyLinearDeflection,
                          documentLinearDeflection: settings.documentLinearDeflection
                      }
                    : null
            })
        )
    }

    /**
     * Emits topology and surface data at sampler dispatch for a selected face.
     *
     * @param {object} face Face descriptor.
     * @param {object|null} surface Resolved surface descriptor.
     * @returns {void}
     * @internal
     */
    static traceInput(face, surface) {
        if (!FaceSamplerTrace.#isSelected(face)) {
            return
        }

        console.error(
            'TRACE_FACE_SAMPLER_INPUT',
            JSON.stringify({
                faceId: face?.id ?? null,
                sameSense: face?.sameSense ?? null,
                surfaceType: surface?.type ?? null,
                sourceKind: surface?.sourceKind ?? null,
                bounds: (face?.bounds ?? []).map((bound) => ({
                    type: bound?.type ?? null,
                    sameSense: bound?.sameSense ?? null,
                    edges: (bound?.edges ?? []).map((edge) => ({
                        id: edge?.id ?? null,
                        curveType: edge?.curveType ?? null,
                        sameSense: edge?.sameSense ?? null
                    }))
                }))
            })
        )
    }
}
