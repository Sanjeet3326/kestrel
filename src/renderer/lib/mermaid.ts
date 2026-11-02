// Mermaid is large, so it's loaded only the first time a diagram needs rendering.
type MermaidApi = { initialize(o: object): void; render(id: string, src: string): Promise<{ svg: string }> };
let loading: Promise<MermaidApi> | null = null;

function load(): Promise<MermaidApi> {
  loading ??= import('mermaid').then((m) => {
    const mermaid = m.default as unknown as MermaidApi;
    mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'strict' });
    return mermaid;
  });
  return loading;
}

/** Replace every `.mermaid-src` placeholder inside root with the rendered SVG (source stays visible on errors). */
export async function renderMermaid(root: HTMLElement | null) {
  if (!root) return;
  const nodes = [...root.querySelectorAll<HTMLElement>('.mermaid-src')];
  if (!nodes.length) return;
  const mermaid = await load();
  for (const el of nodes) {
    try {
      const { svg } = await mermaid.render('m' + Math.random().toString(36).slice(2), el.dataset.src ?? '');
      el.innerHTML = svg;
    } catch { /* leave the source visible if it does not parse */ }
  }
}
