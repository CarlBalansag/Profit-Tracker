// Global setup for `npm run e2e:real`: signs in on the QA copy of the real
// database (qa/realcopy/serve.mjs) with the local dev sign-in and saves the
// session for every test. Only ever talks to localhost.
import { request } from '@playwright/test'
import { REALCOPY_API, REALCOPY_APP, REALCOPY_STATE } from './config.js'

export default async function signInToQaCopy() {
  const api = await request.newContext({ baseURL: REALCOPY_API })
  const res = await api.post('/auth/dev-login', {
    // The API's CSRF check wants the app's origin and its request header.
    headers: { Origin: REALCOPY_APP, 'X-Requested-With': 'XMLHttpRequest' },
    data: {},
  })
  if (!res.ok()) throw new Error(`Dev sign-in on the QA copy failed (${res.status()}). Is it running? node qa/realcopy/serve.mjs`)
  await api.storageState({ path: REALCOPY_STATE })
  await api.dispose()
}
