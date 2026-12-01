// Playwright Test: browser checks (settings live in e2e/config.js).
//
//   npm run e2e            every check on the QA fixture site (in-memory data;
//                          starts it for you)
//   npm run e2e:phone      phone sizes only (375px and 320px, dark and light)
//   npm run e2e:real       the same checks on the QA copy of the real database
//                          (playwright.realcopy.config.js; see qa/realcopy/)
//   npm run e2e:report     open the last HTML report with screenshots
//
// E2E_PORT / E2E_HMR_PORT change the fixture's ports if another copy is running.
import { makeConfig } from './e2e/config.js'

export default makeConfig({ realCopy: false })
