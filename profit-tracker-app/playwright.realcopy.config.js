// `npm run e2e:real`: the Playwright checks on the QA copy of the real
// database (qa/realcopy/serve.mjs, started for you if it isn't running).
// Signs in with the local dev sign-in; the copy has no keys to outside services.
import { makeConfig } from './e2e/config.js'

export default makeConfig({ realCopy: true })
