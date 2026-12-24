/**
 * One edge occurrence as a repair read it.
 * @typedef {object} RepeatedWireEdge
 * @property {string[]} keys Own field names in definition order.
 * @property {unknown[]} values Field values in the order of `keys`.
 * @property {object|undefined} start Working-coordinate registration of the start vertex position.
 * @property {object|undefined} end Working-coordinate registration of the end vertex position.
 * @property {object[]|undefined} owners Owner records that the settings map held for this edge.
 * @property {unknown} edgeTolerance Healed edge tolerance, or undefined when none was published.
 * @property {unknown} startTolerance Healed start vertex tolerance, or undefined when none was published.
 * @property {unknown} endTolerance Healed end vertex tolerance, or undefined when none was published.
 */

/**
 * Per-occurrence projector state shared by all visits that use one edge-owner map.
 * @typedef {object} ProjectorContinuation
 * @property {(number[]|null)[]|null} endpointUvs Endpoint UVs of the last projection, replaced as a whole and never edited.
 * @property {boolean} preparing Whether the predecessor projection of this occurrence is still running.
 * @property {boolean} replaced Whether the occurrence received another continuation.
 * @property {boolean} reverse Whether the projection starts at the end of the source curve.
 * @property {({state: ProjectorContinuation, endpointIndex: number}|null)[]} endpointSeedSources Endpoints of the preceding edge that the
 *     first and the last point of the curve continue, or null for an end that starts anew.
 * @property {object|null} edge Oriented edge occurrence that owns the state.
 * @property {object|null} surface Face-local projection surface.
 * @property {{point: number[], state: ProjectorContinuation, endpointIndex: number}[]} [previousProjectionCache] Both endpoints of the
 *     preceding edge in the order of its walk.
 */

/**
 * Inputs collected while one repair runs, including its nested repairs.
 * @typedef {object} RepeatedWireReads
 * @property {object} settings Settings passed to the repair.
 * @property {Map<object, RepeatedWireEdge>} edges Visited occurrences with their state at the first visit.
 * @property {Map<ProjectorContinuation, (number[]|null)[]|null|undefined>} continuations Endpoint UVs at the first read. A state that was
 *     only looked up has an undefined value, one that was replaced without being read has a shared empty list.
 * @property {Map<number, boolean>} healing Answers of the healing path by face identity.
 * @property {ProjectorContinuation|null} preparation Predecessor whose first projection is running, or null.
 * @property {boolean} open Whether the repair read state that is not compared.
 */

/**
 * Completed repair that can be applied again where its inputs recur.
 * @typedef {object} RepeatedWireRecord
 * @property {object[][]} wires Lists of the wires in visiting order.
 * @property {object[]} edges Edge occurrences of these wires at the time of the repair.
 * @property {unknown[]} inputs Additional inputs followed by the compared setting names and values.
 * @property {RepeatedWireReads} reads Collected inputs.
 * @property {[ProjectorContinuation, (number[]|null)[]][]} writes Changed continuations with their final endpoint UVs.
 * @property {unknown} result Shared repair result.
 * @property {object|null} compared Settings of a visit that found all edges unchanged after the topology was complete.
 */

/**
 * One query for the crossings of a working pcurve with a periodic grid line.
 * @typedef {object} SplineCutQuery
 * @property {import('../bspline/projected-pcurves/cache/pcurve-retention.mjs').PcurveRetentionCache} storage Bounded storage of the mesh operation.
 * @property {string} key Storage key: a numeric bucket for a plain polynomial curve, otherwise the complete exact-data key.
 * @property {Float64Array|null} inputs Every number the solve reads, or null when `key` already contains them.
 * @property {{parameter: number, lineParameter: number}[]|null} cuts Retained crossings of an identical query, or null for a new one.
 */

export {}
