const svg = (body: string, turn = 0) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${turn ? ` style="transform:rotate(${turn}deg)"` : ''}>${body}</svg>`;
  return t.content.firstElementChild as SVGElement;
};

const STRAIGHT = '<path d="M12 21V4M6 10l6-6 6 6"/>';
const RIGHT = '<path d="M6 21v-8a3 3 0 0 1 3-3h10M14 5l5 5-5 5"/>';
const LEFT = '<path d="M18 21v-8a3 3 0 0 0-3-3H5M10 5l-5 5 5 5"/>';
const U_LEFT = '<path d="M18 21V9a5 5 0 0 0-10 0v7M4 12l4 4 4-4"/>';
const U_RIGHT = '<path d="M6 21V9a5 5 0 0 1 10 0v7M12 12l4 4 4-4"/>';
const ROUND = '<path d="M12 21v-4"/><circle cx="12" cy="12" r="5"/><path d="M15.500 8.500 20 4M15.500 4H20v4.500"/>';
const FERRY = '<path d="M4 14h16l-2 5H6zM7 14V8h10v6M12 8V4"/>';
const FLAG = '<path d="M6 21V4h12l-3 4 3 4H6"/>';

/** Numbers are Valhalla manoeuvre types. */
export function stepIcon(type: number): SVGElement {
  if (type >= 4 && type <= 6) return svg(FLAG);
  if ([9, 18, 20, 23, 37].includes(type)) return svg(STRAIGHT, 40);
  if ([16, 19, 21, 24, 38].includes(type)) return svg(STRAIGHT, -40);
  if (type === 10) return svg(RIGHT);
  if (type === 11) return svg(STRAIGHT, 130);
  if (type === 14) return svg(STRAIGHT, -130);
  if (type === 15) return svg(LEFT);
  if (type === 12) return svg(U_RIGHT);
  if (type === 13) return svg(U_LEFT);
  if (type === 26 || type === 27) return svg(ROUND);
  if (type === 28 || type === 29) return svg(FERRY);
  return svg(STRAIGHT);
}

export const icons = {
  play: () => svg('<path d="M8 5.500v13l10.500-6.500z" fill="currentColor"/>'),
  pause: () => svg('<path d="M8.500 6v12M15.500 6v12" stroke-width="3.500"/>'),
  voice: () => svg('<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500zM15.500 9a4.500 4.500 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11"/>'),
  layers: () => svg('<path d="M12 4 3.500 8.500 12 13l8.500-4.500zM4 12.500l8 4.200 8-4.200M4 16.300l8 4.200 8-4.200"/>'),
  close: () => svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  edit: () => svg('<path d="M4 20l1-4.500L16 4.500l3.500 3.500L8.500 19 4 20zM13.500 7l3.500 3.500"/>'),
  grip: () => svg('<path d="M5 9h14M5 15h14"/>'),
  clock: () => svg('<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>'),
  up: () => svg('<path d="M6 15l6-6 6 6"/>'),
  ride: () => svg('<circle cx="6" cy="18.500" r="2.500"/><circle cx="18" cy="5.500" r="2.500"/><path d="M8.500 18.500H15a3.250 3.250 0 0 0 0-6.500H9a3.250 3.250 0 0 1 0-6.500h6.500"/>'),
  itinerary: () => svg('<rect x="4" y="5" width="16" height="15" rx="2.500"/><path d="M4 10h16M8.500 3v4M15.500 3v4M8 14.500h5"/>'),
  people: () => svg('<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20a6.500 6.500 0 0 1 13 0M16 4.800a3.500 3.500 0 0 1 0 6.400M18.500 14.500a6.500 6.500 0 0 1 3 5.500"/>'),
  back: () => svg('<path d="M20 12H4M10 6l-6 6 6 6"/>'),
  locate: () => svg('<circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'),
};
