// Preserve an unreadable argument's position so later fields retain their schema indices.
const MISC_PARAMETER = Object.freeze({ stepMarker: 'misc' })

/**
 * Records a second view of a list when the scanner interprets a number as a type name.
 * Recover the damaged field while preserving the original argument list for inspection.
 * @param {{values:Array,lookaheadText:string}} state Accumulated arguments and any text to prepend to the next token.
 * @param {object} token Raw argument's first token.
 * @param {*} value Raw parsed argument.
 * @param {boolean} hasFollowing Whether the scanner sees a comma following this argument.
 * @returns {void}
 */
export function appendRecoveredArgument(state, token, value, hasFollowing) {
    const prefix = state.lookaheadText
    state.lookaheadText = ''
    if (token.type === 'misc_number') {
        // In 1E-2 the type token ends at E. The signed integer that follows consumes the remaining text.
        // In 1E2 the whole spelling is one token. A following comma starts the next argument before
        // recovery clears that text, so retain it as a prefix for the next token.
        const wholeType = token.value[2] !== '+' && token.value[2] !== '-'
        if (wholeType && hasFollowing) {
            state.lookaheadText = prefix + token.value
        }
        // Consecutive damaged tokens can share a single placeholder until the next comma.
        if (!prefix || state.lookaheadText) {
            state.values.push(MISC_PARAMETER)
        }
        return
    }

    if (prefix && token.type === 'number') {
        const text = prefix + token.value
        // The same text can supply a real field or an integer field. Keep both readings
        // when the decimal and integer prefixes produce different values.
        const real = Number.parseFloat(text)
        if (!/[.Ee]/.test(token.value)) {
            const integer = Number.parseInt(text, 10)
            if (integer !== real) {
                state.values.integerValues ??= new Map()
                state.values.integerValues.set(state.values.length, integer)
            }
        }
        state.values.push(real)
    } else {
        state.values.push(prefix ? readPrefixedArgument(prefix, token, value) : value)
    }
}

/**
 * Returns the integer interpretation for a recovered parameter list.
 * An ordinary integer list keeps its existing identity and storage.
 * @param {Array|undefined} values Linked STEP arguments.
 * @returns {Array|undefined} Values for an integer schema field.
 */
export function stepIntegerArguments(values) {
    if (!values?.integerValues) {
        return values
    }
    const integers = values.slice()
    for (const [index, integer] of values.integerValues) {
        integers[index] = integer
    }
    return integers
}

/**
 * Recovers the first argument after a damaged token and a comma, preserving the following token's type.
 * @param {string} prefix Scanner's preceding error spelling.
 * @param {object} token Following lexical token.
 * @param {*} value Raw value normally assigned to that argument.
 * @returns {*} Value available to transfer.
 */
function readPrefixedArgument(prefix, token, value) {
    if (token.type === 'string') {
        // Strip the first and last characters of the combined text. The opening quote
        // of the original string now falls inside that text.
        return prefix.slice(1) + "'" + value
    }
    if (token.type === 'enum') {
        return prefix + value
    }
    if (token.type === 'entity_ref') {
        // Skip the first character and read the leading decimal digits as the entity label.
        return { type: 'entity_ref', id: Number.parseInt(prefix.slice(1) + token.value, 10) || 0 }
    }
    if (value?.type === 'typed_value') {
        return { ...value, name: prefix + value.name }
    }
    if (value?.stepMarker === 'derived') {
        return MISC_PARAMETER
    }
    // A nested list starts fresh. An omitted parameter keeps its marker.
    return value
}
