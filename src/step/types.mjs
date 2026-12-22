/**
 * @typedef {object} StepEntity
 * @property {'entity'|'complex_entity'} type Part 21 entity record form.
 * @property {number} id Numeric record identity, initially the label following `#`.
 * @property {string|null} name Canonical EXPRESS name, or null for a complex wrapper.
 * @property {unknown[]} args Arguments, or component parts for a complex record.
 * @property {unknown[]} rawArgs Original argument list before reference linking.
 * @property {unknown[]} linkedArgs Arguments after linking, including resolved entity objects and nested aggregates.
 * @property {object[]} parts Component records of a complex entity.
 */

/**
 * @typedef {{type: 'header_entry', name: string, args: unknown[], rawArgs: unknown[]}} StepHeaderEntry
 * @typedef {{name: 'HEADER'|'DATA', start: number, end: number, entries: (StepHeaderEntry|StepEntity)[]}} StepSection
 * @typedef {{stage: string, message: string, offset?: number, entityId?: number}} StepDiagnostic
 */

/**
 * @typedef {object} StepDocument
 * @property {{fileDescription: StepHeaderEntry|null, fileName: StepHeaderEntry|null, fileSchema: StepHeaderEntry|null, entries: StepHeaderEntry[]}} header Header records and their shortcuts.
 * @property {Map<number, StepEntity>} entities Entity lookup. Parsed documents retain the first entry for a reused source label.
 * @property {StepSection[]} sections Section records in file order, including duplicate source labels.
 * @property {Map<unknown[], unknown[]>} [argumentLists] Recovery alternatives keyed by the original argument array.
 * @property {StepDiagnostic[]} [diagnostics] Parser or linker diagnostics, when present.
 */

/**
 * @typedef {{type: 'entity_ref', id: number}} StepEntityReference Unlinked Part 21 entity label used as an argument.
 */

/**
 * @typedef {object} StepToken
 * @property {'keyword'|'identifier'|'punctuation'|'string'|'entity_ref'|'enum'|'number'|'misc_number'|'numeric_aggregate'|'reference_aggregate'|'invalid'} type Token category.
 * @property {string|number[]|StepEntityReference[]} value Token text, decoded string, or complete homogeneous argument sublist.
 * @property {number} [id] Decoded entity label when requested by the parser.
 * @property {number} start Inclusive offset in the decoded source.
 * @property {number} end Exclusive offset in the decoded source.
 * @property {string} [error] Lexical error retained in recovery mode.
 */

/**
 * @typedef {object} StepEntityRecordToken
 * @property {'entity_record'} type Marks a DATA instance read without lexical tokens.
 * @property {StepEntity} value Entity built exactly as the token parser builds it.
 * @property {number} start Offset of the leading `#` of the instance label.
 * @property {number} end Exclusive offset just past the terminating semicolon.
 */

/**
 * @typedef {StepToken|StepEntityRecordToken} StepParserToken Lexical token or complete DATA record at a parser boundary.
 * @typedef {Iterator<StepParserToken[], void, ((record: StepEntityRecordToken) => void)|undefined>} StepRecordIterator
 * Scanner whose optional resume callback accepts complete DATA instances up to the next lexical record.
 */

/**
 * @typedef {object} StepRecordReaderOptions
 * @property {boolean} recover Whether strings use STEP lexical grammar delimiter lookahead, as in the token scanner.
 * @property {object} omitted Parser marker returned for `$`.
 * @property {object} derived Parser marker returned for `*`.
 * @property {function(string): string} normalizeName Expands ISO 10303 short entity names.
 */

/**
 * @typedef {(id: number) => StepEntity|undefined} ResolveEntity
 */

export {}
