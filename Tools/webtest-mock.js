// TEST ONLY: a fake JUCE backend so web/bridge.js runs in a normal browser (window.__mock records the events)
window.__mock = { sent: [], listeners: {}, captureBin: null };
window.__JUCE__ = { backend: {
  emitEvent(id, p) { __mock.sent.push([id, p]); __mock.onEmit && __mock.onEmit(id, p); },
  addEventListener(id, fn) { (__mock.listeners[id] = __mock.listeners[id] || []).push(fn); return [id, 0]; },
}};
__mock.fire = (id, d) => (__mock.listeners[id] || []).forEach((f) => f(d));
const realFetch = window.fetch.bind(window);
window.fetch = (u, o) => {
  if (String(u).startsWith('state.json')) return Promise.resolve(new Response('null'));
  if (String(u).startsWith('capture.bin')) return Promise.resolve(new Response(__mock.captureBin));
  return realFetch(u, o);
};
