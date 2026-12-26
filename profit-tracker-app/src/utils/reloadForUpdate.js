// After a release, a tab left open can ask for code files that no longer exist.
// Reload once to pick up the new version; the guard stops a reload loop.
// Use it as the .catch() of code the user is waiting for. Code loaded ahead of
// time fails quietly instead: nobody asked for it yet, and a reload would clear
// whatever is typed on the page.
export function reloadForUpdate(error) {
  if (!sessionStorage.getItem('reloaded-for-update')) {
    sessionStorage.setItem('reloaded-for-update', '1');
    window.location.reload();
  }
  throw error;
}
