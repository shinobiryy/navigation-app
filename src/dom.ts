export type Child = Node | string | null | false | undefined;

/** Builds elements from text nodes only, so place names can never be read as HTML. */
export function h(tag: string, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'onclick') node.addEventListener('click', v as EventListener);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : String(v));
  }
  node.append(...children.filter((c): c is Node | string => c != null && c !== false));
  return node;
}
