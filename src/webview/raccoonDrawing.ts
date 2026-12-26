import type { RaccoonMood } from '../shared/protocol.ts';

/** The head of the icon, without the eyes. */
const face = (x: number, y: number, scale: number): string => `<g transform="translate(${x} ${y}) scale(${scale})">
<path fill="#c9d0de" stroke="#c9d0de" stroke-width="10" stroke-linejoin="round" d="M-74-74-32-58Q0-68 32-58L74-74 71-18 83 17 0 78-83 17-71-18Z"/>
<path fill="#8e99b0" d="M-66-62-42-52-62-34ZM66-62 42-52 62-34Z"/>
<path fill="#f5f7fb" d="M0-52 20-18 76 18 0 72-76 18-20-18Z"/>
<path fill="#1f2430" stroke="#1f2430" stroke-width="6" stroke-linejoin="round" d="M-63 5-17-19-10 16-44 31ZM63 5 17-19 10 16 44 31Z"/>
<path fill="#1f2430" stroke="#1f2430" stroke-width="5" stroke-linejoin="round" d="M-10 45H10L0 57Z"/></g>`;

const eyes = (left: number, right: number, y: number, r: number): string =>
  `<g class="rc-eyes"><circle cx="${left}" cy="${y}" r="${r}"/><circle cx="${right}" cy="${y}" r="${r}"/></g>`;

const tail = (path: string, dashes: string, tip: string, width: number): string => `<g class="rc-tail">
<path fill="none" stroke="#aab3c6" stroke-width="${width}" stroke-linecap="round" d="${path}"/>
<path fill="none" stroke="#3a4256" stroke-width="${width}" stroke-dasharray="${dashes}" d="${path}"/>${tip}</g>`;

const shadow = (x: number, width: number): string => `<ellipse cx="${x}" cy="140" rx="${width}" ry="5" fill="#8e99b0" opacity=".3"/>`;

const BIN_TAIL = tail('M128 126Q166 128 164 98', '0 14 8 9 8 9 8 40', '<circle cx="164" cy="96" r="8.500" fill="#3a4256"/>', 17);

const BIN = `<path fill="#66718a" d="M66 82H134L128 134Q127.500 138 123 138H77Q72.500 138 72 134Z"/>
<path fill="none" stroke="#525c74" stroke-width="4" stroke-linecap="round" d="M84 94 87 127M100 94V127M116 94 113 127"/>
<rect x="61" y="76" width="78" height="10" rx="5" fill="#7d89a4"/>`;

const PAWS = '<rect x="66" y="74" width="21" height="14" rx="5" fill="#3a4256"/><rect x="113" y="74" width="21" height="14" rx="5" fill="#3a4256"/>';

const SITTING = `${tail('M116 128Q152 132 149 102', '0 14 8 8 8 8 8 40', '<circle cx="149" cy="101" r="8" fill="#3a4256"/>', 16)}
<path fill="#aab3c6" d="M80 94H120L128 130Q129 139 120 139H80Q71 139 72 130Z"/>
<path fill="#f5f7fb" d="M100 100 114 116 111 139H89L86 116Z"/>
<rect x="75" y="132" width="19" height="9" rx="4.500" fill="#3a4256"/><rect x="106" y="132" width="19" height="9" rx="4.500" fill="#3a4256"/>`;

const SMILE = '<path d="M92 101Q100 109 108 101" fill="none" stroke="#1f2430" stroke-width="2.200" stroke-linecap="round"/>';

const line = (name: string, x: number, width: number, color: string): string =>
  `<rect class="rc-line ${name}" x="${x}" y="62" width="${width}" height="7" rx="3.500" fill="${color}"/>`;

const DRAWINGS: Record<Exclude<RaccoonMood, 'nothing'>, string> = {
  search: `${shadow(100, 66)}
${BIN_TAIL}
<g class="rc-lines">${line('rc-left', 74, 32, '#4fae5a')}${line('rc-right', 98, 26, '#e0605a')}${line('rc-left rc-later', 80, 22, '#e0605a')}${line('rc-right rc-later', 96, 34, '#4fae5a')}</g>
<g class="rc-dig">${face(100, 49.8, 0.42)}${eyes(86.6, 113.4, 52, 3.6)}</g>
<g class="rc-bin">${BIN}${PAWS}</g>
<g transform="rotate(-68 40 118)"><rect x="12" y="113" width="52" height="8" rx="4" fill="#7d89a4"/><rect x="32" y="107" width="12" height="8" rx="3" fill="#66718a"/></g>`,

  leave: `<g class="rc-gone">${shadow(100, 66)}<g class="rc-tuck">${BIN_TAIL}</g>
<g class="rc-dive">${face(100, 49.8, 0.42)}${eyes(86.6, 113.4, 52, 3.6)}</g>${BIN}<g class="rc-let-go">${PAWS}</g>
<g class="rc-lid"><rect x="59" y="69" width="82" height="9" rx="4.500" fill="#7d89a4"/><rect x="92" y="62" width="16" height="9" rx="3" fill="#66718a"/></g></g>`,

  found: `${shadow(100, 44)}<g class="rc-hop">${SITTING}
<path fill="none" stroke="#8e99b0" stroke-width="10" stroke-linecap="round" d="M80 104Q56 84 62 42M120 104Q144 84 138 42"/>
${face(100, 76.2, 0.38)}${eyes(87.8, 112.2, 78.2, 4.2)}${SMILE}
<g class="rc-prize"><rect x="55" y="8" width="90" height="34" rx="5" fill="#262c3a" stroke="#8ccf7e" stroke-width="2"/>
<rect x="63" y="15" width="38" height="4" rx="2" fill="#8e99b0"/><rect x="56" y="22" width="88" height="8" fill="#35563a"/>
<rect x="69" y="24" width="52" height="4" rx="2" fill="#8ccf7e"/><rect x="63" y="33" width="26" height="4" rx="2" fill="#8e99b0"/></g>
<rect x="55" y="36" width="14" height="11" rx="5" fill="#3a4256"/><rect x="131" y="36" width="14" height="11" rx="5" fill="#3a4256"/></g>
<g stroke="#e3b341" stroke-width="3" stroke-linecap="round"><path class="rc-spark" d="M36 22V34M30 28H42"/><path class="rc-spark rc-later" d="M166 36V50M159 43H173"/></g>`,

  sleep: `${shadow(102, 72)}<path class="rc-breathe" fill="#aab3c6" d="M50 140Q34 78 104 72 168 74 166 128 165 140 154 140Z"/>
<g class="rc-nod"><g transform="rotate(-9 74 96)">${face(71, 92.9, 0.41)}
<path d="M53.500 98Q58 102 63 97M79 97Q84 102 88.500 98" fill="none" stroke="#8ccf7e" stroke-width="2.600" stroke-linecap="round"/></g></g>
<g class="rc-tip"><path d="M154 126Q128 140 84 132" fill="none" stroke="#c0c8d8" stroke-width="21" stroke-linecap="round"/>
<path d="M154 126Q128 140 84 132" fill="none" stroke="#3a4256" stroke-width="21" stroke-dasharray="0 14 9 11 9 11 9 60"/>
<path d="M91 122.500Q72 119 68 128.500 69 139 86 142.500 93 133 91 122.500Z" fill="#3a4256"/></g>
<g fill="none" stroke="#8e99b0" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"><path class="rc-z" d="M112 58H121L112 68H121"/><path class="rc-z rc-later" d="M112 58H121L112 68H121"/></g>`,
};

/** The search ends without a find: the same raccoon in the same bin goes on from where it is. */
export function giveUp(searching: Element): void {
  for (const [name, part] of [['--dig', '.rc-dig'], ['--tail', '.rc-tail']] as const) {
    const moving = searching.querySelector<SVGElement>(part);
    if (moving) moving.style.setProperty(name, getComputedStyle(moving).transform);
  }
  searching.classList.add('rc-nothing');
}

/** The raccoon of the icon, in one of its moods. It only decorates: what it means is always said in words next to it. */
export function raccoon(mood: keyof typeof DRAWINGS): Element {
  const { documentElement } = new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg" class="rc rc-${mood}" viewBox="0 -24 200 170" aria-hidden="true">${DRAWINGS[mood]}</svg>`,
    'image/svg+xml',
  );
  return document.importNode(documentElement, true);
}
