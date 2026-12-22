// Carries the piano's notes from the server (/ws/midi) to the audio thread. In a worker, so a page that is busy
// drawing does not delay them. The page hears only about the piano itself: connected, gone, in use elsewhere.
let notes: MessagePort | null = null;
let ws: WebSocket | null = null;
let retry = 0;

function connect(url: string) {
  ws = new WebSocket(url);
  ws.onopen = () => (retry = 0);
  ws.onmessage = (e: MessageEvent<string>) => {
    const m = JSON.parse(e.data);
    if (Array.isArray(m)) notes!.postMessage(m);
    else postMessage(m);
  };
  ws.onclose = () => {
    notes!.postMessage([0xb0, 123, 0]); // no key is left sounding
    postMessage({ state: 'off', port: null });
    setTimeout(() => connect(url), Math.min(5000, 250 * 2 ** retry++));
  };
}

onmessage = (e: MessageEvent<{ url: string; notes: MessagePort } | 'refresh'>) => {
  if (e.data === 'refresh') {
    if (ws?.readyState === WebSocket.OPEN) ws.send('');
    return;
  }
  notes = e.data.notes;
  connect(e.data.url);
};
export {};
