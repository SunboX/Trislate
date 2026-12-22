const key = 'trislate-theme'
const button = document.querySelector('#theme')
const system = window.matchMedia('(prefers-color-scheme: dark)')
let preference

try {
    const saved = localStorage.getItem(key)
    if (saved === 'light' || saved === 'dark') {
        preference = saved
    }
} catch {
    // The theme switch also works in contexts that block access to local storage.
}

/**
 * Use the system palette until the visitor chooses one, and label the button with its next action.
 * @returns {void}
 */
function displayTheme() {
    const theme = preference ?? (system.matches ? 'dark' : 'light')
    document.documentElement.dataset.theme = theme
    const action = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
    button.setAttribute('aria-label', action)
    button.title = action
}

displayTheme()
button.hidden = false
system.addEventListener('change', displayTheme)
button.addEventListener('click', () => {
    preference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
    displayTheme()
    try {
        localStorage.setItem(key, preference)
    } catch {
        // Keep the selected palette for this page when storage is disabled or full.
    }
})
