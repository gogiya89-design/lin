// Plays a short, clear triple chime via Web Audio API when the buff timer expires.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'PLAY_BUFF_ALARM') return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      sendResponse({ ok: false });
      return;
    }
    const ctx = new AudioCtx();
    const notes = [880, 1174.66, 880];
    const now = ctx.currentTime;
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.22);
      gain.gain.setValueAtTime(0.001, now + idx * 0.22);
      gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.22 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.22 + 0.19);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.22);
      osc.stop(now + idx * 0.22 + 0.2);
    });
    setTimeout(() => ctx.close().catch(() => {}), 900);
    sendResponse({ ok: true });
  } catch {
    sendResponse({ ok: false });
  }
  return true;
});
