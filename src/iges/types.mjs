/**
 * @typedef {object} IgesEntity
 * @property {number} id Odd sequence number of the first directory record.
 * @property {number} type IGES entity type number.
 * @property {number} form Entity form number, or zero when omitted.
 * @property {string} label Directory label, trimmed of field padding.
 * @property {number|null} subscript Numeric qualifier of the label, or null for a blank field.
 * @property {number} transform Directory pointer to the placement matrix, or zero for identity.
 * @property {number} color Standard color number, negative color definition pointer, or zero for no color.
 * @property {number} subordinate Subordinate switch from the directory status field.
 * @property {(number|string|null)[]} params Values in specification order with the entity type at index zero and null for defaulted values.
 */

/**
 * @typedef {object} IgesDocument
 * @property {number} scale Millimetres per model coordinate after applying the global scale.
 * @property {Map<number, IgesEntity>} entities Directory entries in file order keyed by their sequence numbers.
 */

export {}
