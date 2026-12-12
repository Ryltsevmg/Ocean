/** Client dictionaries for the setup panel; DSH owns language selection and fallback. @module */
import en from './locales/en.js'
import ru from './locales/ru.js'
import zh from './locales/zh.js'
import ja from './locales/ja.js'
import es from './locales/es.js'
import fr from './locales/fr.js'
import de from './locales/de.js'
import pt from './locales/pt.js'

export const NS = 'browserControl.setup'
export const dictionaries = Object.freeze({ en, ru, zh, ja, es, fr, de, pt })
