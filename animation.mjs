// Keeps canvas games and other heavy animations from starving the page. Blood Browser draws without a GPU, so one
// frame can take over a second, and back-to-back frames leave no time for loading or for taking the picture.

// Runs in the page before its own scripts.
function tameAnimation() {
  const request = window.requestAnimationFrame.bind(window);
  const waiting = new Map();
  let nextId = 1;
  let scheduled = false;
  let paused = false;
  let notBefore = 0;
  let slow = false;

  const schedule = () => {
    if (scheduled || paused || !waiting.size) return;
    scheduled = true;
    const wait = notBefore - performance.now();
    if (wait > 1) setTimeout(() => request(frame), wait);
    else request(frame);
  };
  const frame = (time) => {
    scheduled = false;
    if (paused) return;
    const batch = [...waiting];
    const started = performance.now();
    for (const [id, callback] of batch) {
      if (!waiting.delete(id)) continue; // Cancelled by an earlier callback
      try {
        callback(time);
      } catch (error) {
        reportError(error);
      }
    }
    // Quick frames run at full speed. After a slow one, leave the page free for four times as long as it took.
    const took = performance.now() - started;
    slow ||= took > 200;
    notBefore = took > 30 ? performance.now() + Math.min(took * 4, 3000) : 0;
    schedule();
  };
  window.requestAnimationFrame = (callback) => {
    const id = nextId++;
    waiting.set(id, callback);
    schedule();
    return id;
  };
  window.cancelAnimationFrame = (id) => void waiting.delete(id);
  Object.defineProperty(window, Symbol.for('screenshots.pause'), {
    value: (value) => {
      paused = value === 'if slow' ? slow : value;
      schedule();
    },
  });
}

export const installAnimationControl = (context) => context.addInitScript(tameAnimation);

// paused: true, false, or 'if slow' to pause only pages that have had very slow frames.
export async function pauseAnimation(page, paused) {
  // A frame that hasn't loaded yet, such as a lazy video further down, never answers. Pausing is only a help, so move on.
  await Promise.all(page.frames().map((frame) => {
    let timer;
    const limit = new Promise((resolve) => { timer = setTimeout(resolve, frame === page.mainFrame() ? 10000 : 1000); });
    const work = frame.evaluate((value) => window[Symbol.for('screenshots.pause')]?.(value), paused).catch(() => {});
    return Promise.race([work, limit]).finally(() => clearTimeout(timer));
  }));
}
