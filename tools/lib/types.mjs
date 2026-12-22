/**
 * @typedef {object} ComparisonReport
 * @property {number} count Total field differences, including those omitted from the sample.
 * @property {object[]} samples First 50 differences for diagnostics.
 */

/**
 * @typedef {object} LabelledTriangle
 * @property {number[]} vertices Vertex indexes in winding order.
 * @property {string} label Comma-separated face owners, empty outside all face spans.
 */

/**
 * @typedef {object} MeshGraph
 * @property {LabelledTriangle[]} triangles Face-labelled triangles in stream order.
 * @property {number[][]} incident Triangle indexes per vertex, including unused vertices.
 * @property {Map<string, number>} counts Multiplicity by oriented, face-labelled triangle key.
 * @property {string[]} signatures Per-vertex incident counts by face label.
 */

/**
 * @typedef {object} ComparisonOptions
 * @property {number} [maximumAttempts] Graph assignment budget, default one million attempts.
 * @property {number} [normalTolerance] Maximum normal distance, default 1e-6.
 * @property {boolean} [strictRender] Require matching triangle order and float32 rendering values. Defaults to false.
 * @property {boolean} [exactAttributes] Require identical position and normal scalars. Defaults to false.
 * @property {boolean} [exactResult] Compare the entire ordered public result by property descriptor. Defaults to false.
 */

/**
 * @typedef {object} GalleryAuditOptions
 * @property {string|null} [folder] Restrict the manifest to one folder. Defaults to the manifest’s initial folder.
 * @property {string|null} [model] Restrict selection to one model name. Defaults to all models.
 * @property {string|null} [output] Optional report file, omitted for standard output.
 * @property {object|null} [parameters] Shared importer parameters, default null.
 * @property {boolean} [strictRender] Check float32 rendering and triangle order. Defaults to false.
 * @property {boolean} [exactAttributes] Check full precision attributes. Defaults to false.
 * @property {boolean} [exactResult] Compare the complete result. Defaults to false.
 */

/**
 * @typedef {object} GalleryReport
 * @property {boolean} complete Whether every selected model was processed.
 * @property {boolean} equal Whether all selected models passed.
 * @property {string} reference Portable label for the comparison build.
 * @property {object} settings Shared import parameters, tolerances and comparison modes.
 * @property {number} selectedModels Number of models in scope.
 * @property {number} auditedModels Number of processed models.
 * @property {number} passedModels Successful comparisons.
 * @property {number} failedModels Errors or mismatches.
 * @property {{model: string, milliseconds: number, equal: boolean, [key: string]: unknown}[]} models Per-model diagnostics.
 */

export {}
