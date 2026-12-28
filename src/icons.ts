const svg = (body: string, turn = 0) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${turn ? ` style="transform:rotate(${turn}deg)"` : ''}>${body}</svg>`;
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
  back: () => svg('<path d="M20 12H4M10 6l-6 6 6 6"/>'),
  locate: () => svg('<circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'),
  auto: () => svg('<path d="M4 17v-4l2-6h12l2 6v4zM4 13h16"/><path d="M7 17v2M17 17v2"/>'),
  motor_scooter: () => svg('<circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M9 17h6l1-7-2-5h-3M5 11h6l2 6"/>'),
  bicycle: () => svg('<circle cx="6" cy="16" r="4"/><circle cx="18" cy="16" r="4"/><path d="M6 16l4-8h6l2 8M10 8l4 8H6M8 5h3M15 5h2"/>'),
  pedestrian: () => svg('<circle cx="13" cy="4" r="1.500"/><path d="M12 8l-1 6 4 3 1 5M11 14l-3 7M12 8l-4 2-1 3M12 8l3 3h3"/>'),
};
