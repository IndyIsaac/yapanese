'use strict';

/**
 * The Yapanese mark: the closing quotation mark of Newsreader Bold (the face
 * the app's text is set in), white on a vermilion squircle. Everything
 * Yapanese writes is something you said.
 *
 * The glyph is outlined from newsreader-latin-700-normal.woff2 (SIL OFL 1.1),
 * so the icon does not depend on the font being installed. Font units, y up;
 * bounds x 85..894, y 787..1372.
 *
 * iconSvg({ small, variant }) returns the icon as SVG markup (viewBox 0..100).
 *   small    true for 16-24 px: a bigger mark, flatter light, no soft shadow
 *   variant  'brand' (the app icon, tray idle), 'recording' (inverted, so a
 *            live microphone is obvious in the tray), 'transcribing' (dark)
 */

const QUOTE = 'M85 873Q186 918 219.5 961.0Q253 1004 253 1044Q253 1076 229.5 1098.5Q206 1121 175.0 1138.5Q144 1156 120.5 1171.0Q97 1186 97 1203Q97 1274 145.0 1323.0Q193 1372 273 1372Q356 1372 405.0 1321.5Q454 1271 454 1181Q454 1096 423.5 1026.5Q393 957 321.5 899.0Q250 841 126 787ZM525 873Q626 918 659.5 961.0Q693 1004 693 1044Q693 1076 669.5 1098.5Q646 1121 615.0 1138.5Q584 1156 560.5 1171.0Q537 1186 537 1203Q537 1274 585.0 1323.0Q633 1372 713 1372Q796 1372 845.0 1321.5Q894 1271 894 1181Q894 1096 863.5 1026.5Q833 957 761.5 899.0Q690 841 566 787Z';
const BOUNDS = { x: 85, y: 787, w: 809, h: 585 };

// A continuous-corner squircle.
const TILE = 'M23 0H77C90.5 0 100 9.5 100 23V77C100 90.5 90.5 100 77 100H23C9.5 100 0 90.5 0 77V23C0 9.5 9.5 0 23 0Z';

const VARIANTS = {
  brand:        { tile: ['#ff7a5a', '#e2381d', '#9e1e0b'], mark: ['#ffffff', '#ffe9e2'], shade: '#5a0f04' },
  recording:    { tile: ['#ffffff', '#f4f6f9', '#dfe4ea'], mark: ['#ff6a4d', '#c8321f'], shade: '#7a8591' },
  transcribing: { tile: ['#39424a', '#1f262c', '#0c1014'], mark: ['#e6ece9', '#b9c2c0'], shade: '#000000' },
};

function iconSvg({ small = false, variant = 'brand' } = {}) {
  const v = VARIANTS[variant] || VARIANTS.brand;
  const w = small ? 66 : 58;
  const s = w / BOUNDS.w;
  const tx = 50 - (BOUNDS.x + BOUNDS.w / 2) * s;
  const ty = 50 + (BOUNDS.y + BOUNDS.h / 2) * s + (small ? 0 : 1.5);
  const sheen = small ? 0.18 : 0.38;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<defs>
<linearGradient id="t" x1=".2" y1="0" x2=".8" y2="1"><stop offset="0" stop-color="${v.tile[0]}"/><stop offset=".55" stop-color="${v.tile[1]}"/><stop offset="1" stop-color="${v.tile[2]}"/></linearGradient>
<radialGradient id="h" cx=".28" cy="0" r=".95"><stop offset="0" stop-color="#fff" stop-opacity="${sheen}"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/></radialGradient>
<linearGradient id="q" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${v.mark[0]}"/><stop offset="1" stop-color="${v.mark[1]}"/></linearGradient>
<linearGradient id="r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".45"/><stop offset=".3" stop-color="#fff" stop-opacity=".06"/><stop offset="1" stop-color="#000" stop-opacity=".18"/></linearGradient>
<filter id="d" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="${small ? 1 : 2.2}" stdDeviation="${small ? 0.5 : 2.2}" flood-color="${v.shade}" flood-opacity=".45"/></filter>
</defs>
<path d="${TILE}" fill="url(#t)"/><path d="${TILE}" fill="url(#h)"/>
<path d="${QUOTE}" fill="url(#q)" filter="url(#d)" transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${s.toFixed(5)} ${(-s).toFixed(5)})"/>
<path d="${TILE}" fill="none" stroke="url(#r)" stroke-width="${small ? 1.4 : 0.8}" transform="translate(.4 .4) scale(.992)"/>
</svg>`;
}

module.exports = { iconSvg, QUOTE, TILE, VARIANTS };
