// Draws one Mermaid diagram. This runs in a frame that has no access to the account, the pages or the network (see server/app.ts),
// so that a flaw in Mermaid stays in here. The page around it hears how large the diagram is, or what is wrong with it, and nothing else.
const box = document.getElementById('diagram');
const tell = (message) => window.parent.postMessage(message, '*');
let count = 0;
let last = 0;

async function draw({ source, dark, turn }) {
  last = turn;
  try {
    window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', suppressErrorRendering: true, fontFamily: 'system-ui, sans-serif', maxTextSize: 50_000, maxEdges: 500 });
    const { svg } = await window.mermaid.render(`diagram-${++count}`, source);
    if (turn !== last) return;
    box.innerHTML = svg;
    const drawing = box.firstElementChild;
    // As large as it was drawn, and smaller where there is no room for that.
    const { width, height } = drawing.viewBox.baseVal;
    drawing.setAttribute('width', width);
    drawing.style.maxWidth = '100%';
    tell({ turn, width, height });
  } catch (error) {
    if (turn === last) tell({ turn, error: String(error?.message ?? error).split('\n')[0].slice(0, 300) });
  }
}

const file = decodeURIComponent(location.hash.slice(1));
if (/^\/[\w./-]+\.js$/.test(file)) {
  const script = document.createElement('script');
  script.src = file;
  script.onload = () => {
    window.addEventListener('message', (event) => { if (event.source === window.parent) draw(event.data); });
    tell({ ready: true });
  };
  script.onerror = () => tell({ failed: true });
  document.head.append(script);
}
