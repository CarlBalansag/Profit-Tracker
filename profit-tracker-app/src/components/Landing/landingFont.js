const HREF =
  'https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@100,600..800&display=swap';

// The landing page's heading font. It gets its own <link> instead of an @import
// in landing.css: the landing and sign-in pages load late and wait for
// landing.css, so a blocked font there took the whole page down. This way they
// open with the fallback font.
export function loadLandingFont() {
  if (document.querySelector(`link[href="${HREF}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = HREF;
  document.head.append(link);
}
