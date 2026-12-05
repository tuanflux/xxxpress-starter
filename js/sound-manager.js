(() => {
  "use strict";

  const names = ["begin", "check", "eat", "end", "engine", "move", "pick", "undo"];
  const buffers = new Map();
  const data = new Map();
  const fallbackPlayers = new Set();
  let context = null;
  let gestureSeen = false;
  let unlockPromise = Promise.resolve();
  let enabled = true;

  function createContext() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    try {
      return new AudioContextClass();
    } catch {
      return null;
    }
  }

  function decode(name) {
    const bytes = data.get(name);
    if (!context || !bytes || buffers.has(name)) return;
    try {
      context.decodeAudioData(bytes.slice(0)).then(
        (buffer) => buffers.set(name, buffer),
        () => {},
      );
    } catch {}
  }

  function preload() {
    if (typeof fetch !== "function") return;
    names.forEach((name) => {
      fetch(`/sounds/${name}.wav`, { credentials: "same-origin" })
        .then((response) => response.ok ? response.arrayBuffer() : null)
        .then((bytes) => {
          if (!bytes) return;
          data.set(name, bytes);
          decode(name);
        })
        .catch(() => {});
    });
  }

  function unlock() {
    gestureSeen = true;
    if (!context) context = createContext();
    if (!context || context.state === "running") {
      names.forEach(decode);
      return Promise.resolve();
    }
    unlockPromise = context.resume().then(
      () => names.forEach(decode),
      () => {},
    );
    return unlockPromise;
  }

  function playFallback(name) {
    if (typeof Audio !== "function") return;
    try {
      const player = new Audio(`/sounds/${name}.wav`);
      player.preload = "auto";
      fallbackPlayers.add(player);
      const remove = () => fallbackPlayers.delete(player);
      player.addEventListener("ended", remove, { once: true });
      player.addEventListener("error", remove, { once: true });
      const result = player.play();
      if (result?.catch) result.catch((error) => {
        remove();
        if (error?.name !== "NotAllowedError") return;
      });
    } catch {}
  }

  function play(name) {
    if (!enabled || !gestureSeen || !names.includes(name)) return;
    Promise.resolve(unlockPromise).then(() => {
      if (!enabled) return;
      const buffer = buffers.get(name);
      if (context?.state === "running" && buffer) {
        try {
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          source.start(0);
          return;
        } catch {}
      }
      playFallback(name);
    }).catch(() => {});
  }

  function chooseMoveSound({ undo = false, end = false, check = false, capture = false, engine = false } = {}) {
    if (undo) return "undo";
    if (end) return "end";
    if (check) return "check";
    if (capture) return "eat";
    return engine ? "engine" : "move";
  }

  function playMove(options) {
    play(chooseMoveSound(options));
  }

  context = createContext();
  preload();
  document.addEventListener("pointerdown", unlock, { capture: true, passive: true });
  document.addEventListener("keydown", unlock, { capture: true });

  window.ChessPressSoundManager = {
    setEnabled(value) {
      enabled = Boolean(value);
    },
    isEnabled() {
      return enabled;
    },
    unlock,
    play,
    playMove,
    playEngineMove() {
      play("engine");
    },
    chooseMoveSound,
  };
})();
