import fs from 'node:fs/promises'

export async function loadFixtureBytes(relativePath) {
    return await fs.readFile(new URL(`../../../${relativePath}`, import.meta.url))
}

export async function loadFixtureText(relativePath) {
    return await fs.readFile(new URL(`../../../${relativePath}`, import.meta.url), 'utf8')
}

export function decodeFixtureText(bytes) {
    return new TextDecoder().decode(bytes)
}
