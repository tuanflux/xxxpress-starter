(() => {
  "use strict";

  const animations = new Set();
  const timers = new Set();
  const tacticalTrails = new Set();
  let layer = null;
  let enabled = true;

  function cellKey(x, y) {
    return `[data-x="${x}"][data-y="${y}"]`;
  }

  function pieceAppearance(element) {
    if (!element || typeof getComputedStyle !== "function") return {};
    const style = getComputedStyle(element);
    return {
      color: style.color,
      fontFamily: style.fontFamily,
      fontWeight: style.fontWeight,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      border: style.border,
      borderRadius: style.borderRadius,
      background: style.background,
      boxShadow: style.boxShadow,
    };
  }

  function snapshot(boardElement, board) {
    if (!boardElement || !board) return null;
    const cells = [];
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const point = boardElement.querySelector(`.point${cellKey(x, y)}`);
        const pieceElement = point?.querySelector(".piece");
        const rect = pieceElement?.getBoundingClientRect();
        cells.push({
          x,
          y,
          piece: board[y]?.[x] || null,
          rect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
          appearance: pieceAppearance(pieceElement),
        });
      }
    }
    const rect = boardElement.getBoundingClientRect();
    return {
      board: board.map((row) => row.slice()),
      cells,
      frame: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
    };
  }

  function samePiece(a, b) {
    if (!a || !b) return a === b;
    if (a.id != null || b.id != null) return a.id === b.id;
    return a.color === b.color && a.name === b.name;
  }

  function detectMove(before, after, direction = "forward") {
    if (!before || !after) return null;
    const sources = [];
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const oldPiece = before.board[y]?.[x] || null;
        const newPiece = after[y]?.[x] || null;
        if (oldPiece && (!newPiece || direction === "backward" && oldPiece.color !== newPiece.color)) {
          sources.push({ x, y, piece: oldPiece });
        }
      }
    }
    if (sources.length !== 1) return null;
    const from = sources[0];
    const destinations = [];
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const oldPiece = before.board[y]?.[x] || null;
        const newPiece = after[y]?.[x] || null;
        if (newPiece?.color === from.piece.color && !samePiece(oldPiece, newPiece)) {
          destinations.push({ x, y, piece: newPiece });
        }
      }
    }
    if (destinations.length !== 1) return null;
    const to = destinations[0];
    const capturedPiece = before.board[to.y]?.[to.x] || null;
    if (from.x === to.x && from.y === to.y) return null;
    return { from, to, capturedPiece };
  }

  function ensureLayer() {
    if (layer?.isConnected) return layer;
    layer = document.createElement("div");
    layer.className = "board-animation-layer";
    layer.setAttribute("aria-hidden", "true");
    document.body.append(layer);
    return layer;
  }

  function makeGhost(cell, className = "") {
    if (!cell?.piece || !cell.rect) return null;
    const ghost = document.createElement("div");
    ghost.className = `board-motion-piece ${cell.piece.color}${className ? ` ${className}` : ""}`;
    ghost.textContent = cell.piece.name || "";
    Object.assign(ghost.style, cell.appearance, {
      left: `${cell.rect.left}px`,
      top: `${cell.rect.top}px`,
      width: `${cell.rect.width}px`,
      height: `${cell.rect.height}px`,
    });
    return ghost;
  }

  function trackAnimation(animation, node) {
    animations.add(animation);
    const cleanup = () => {
      animations.delete(animation);
      node?.remove();
      if (layer && !layer.childElementCount) {
        layer.remove();
        layer = null;
      }
    };
    animation.finished.then(cleanup, cleanup);
  }

  function distanceToFrameExit(point, direction, frame) {
    const candidates = [];
    if (direction.x > 0) candidates.push((frame.right - point.x) / direction.x);
    if (direction.x < 0) candidates.push((frame.left - point.x) / direction.x);
    if (direction.y > 0) candidates.push((frame.bottom - point.y) / direction.y);
    if (direction.y < 0) candidates.push((frame.top - point.y) / direction.y);
    return Math.max(0, Math.min(...candidates.filter((value) => value > 0)));
  }

  function moveSound(move, after, options) {
    const mover = move.to.piece;
    const opponent = mover.color === "red" ? "black" : "red";
    const check = options.direction !== "backward"
      && Boolean(window.XiangqiRules?.isKingInCheck(after, opponent));
    const end = options.direction !== "backward" && Boolean(options.end);
    window.ChessPressSoundManager?.playMove({
      undo: options.direction === "backward",
      end,
      check,
      capture: options.direction !== "backward" && Boolean(move.capturedPiece),
      engine: Boolean(options.engine),
    });
  }

  function animate(before, after, options = {}) {
    cancel();
    const move = detectMove(before, after, options.direction);
    if (!move) {
      if (options.direction === "backward") window.ChessPressSoundManager?.play("undo");
      return false;
    }
    if (!enabled || options.snap || typeof Element === "undefined" || typeof Element.prototype.animate !== "function") {
      moveSound(move, after, options);
      return false;
    }

    const sourceCell = before.cells[move.from.y * 9 + move.from.x];
    const capturedCell = before.cells[move.to.y * 9 + move.to.x];
    const boardElement = document.getElementById(options.boardId || "board");
    const targetElement = boardElement?.querySelector(`${cellKey(move.to.x, move.to.y)} .piece`);
    const targetRect = targetElement?.getBoundingClientRect();
    if (!sourceCell?.rect || !targetRect) {
      moveSound(move, after, options);
      return false;
    }

    targetElement.style.visibility = "hidden";
    const screenMove = {
      x: targetRect.left + targetRect.width / 2 - (sourceCell.rect.left + sourceCell.rect.width / 2),
      y: targetRect.top + targetRect.height / 2 - (sourceCell.rect.top + sourceCell.rect.height / 2),
    };
    const motionLayer = ensureLayer();
    const flipped = boardElement.classList.contains("is-board-flipped");
    const orientation = flipped ? " rotate(180deg)" : "";
    const mover = makeGhost(sourceCell, "moving");
    if (!mover) {
      targetElement.style.visibility = "";
      moveSound(move, after, options);
      return false;
    }
    motionLayer.append(mover);
    const moverAnimation = mover.animate([
      { transform: `translate(0, 0) scale(1)${orientation}`, offset: 0 },
      { transform: `translate(${screenMove.x * 0.42}px, ${screenMove.y * 0.42 - 10}px) scale(1.08) rotate(1deg)${orientation}`, offset: 0.38 },
      { transform: `translate(${screenMove.x * 0.82}px, ${screenMove.y * 0.82 - 5}px) scale(1.05) rotate(-0.5deg)${orientation}`, offset: 0.78 },
      { transform: `translate(${screenMove.x}px, ${screenMove.y}px) scale(1)${orientation}`, offset: 1 },
    ], { duration: 205, easing: "cubic-bezier(.2,.72,.28,1)", fill: "both" });
    trackAnimation(moverAnimation, mover);
    moverAnimation.finished.then(
      () => { targetElement.style.visibility = ""; },
      () => { targetElement.style.visibility = ""; },
    );

    if (options.direction !== "backward" && move.capturedPiece) {
      const captured = makeGhost(capturedCell, "captured");
      if (captured) {
        motionLayer.append(captured);
        const center = {
          x: capturedCell.rect.left + capturedCell.rect.width / 2,
          y: capturedCell.rect.top + capturedCell.rect.height / 2,
        };
        const magnitude = Math.hypot(screenMove.x, screenMove.y) || 1;
        const direction = { x: screenMove.x / magnitude, y: screenMove.y / magnitude };
        const travel = distanceToFrameExit(center, direction, before.frame) + capturedCell.rect.width;
        const angle = Math.atan2(direction.y, direction.x) * 180 / Math.PI;
        const captureAnimation = captured.animate([
          { transform: "translate(0, 0) rotate(0deg) scale(1)", opacity: 1, offset: 0 },
          { transform: `translate(${direction.x * travel * 0.35}px, ${direction.y * travel * 0.35}px) rotate(${angle * 0.08}deg) scale(.98)`, opacity: 0.9, offset: 0.3 },
          { transform: `translate(${direction.x * travel}px, ${direction.y * travel}px) rotate(${angle * 0.22}deg) scale(.86)`, opacity: 0, offset: 1 },
        ], { duration: 180, easing: "cubic-bezier(.14,.72,.38,1)", fill: "both" });
        trackAnimation(captureAnimation, captured);
      }
    }

    const impactTimer = window.setTimeout(() => moveSound(move, after, options), 112);
    timers.add(impactTimer);
    moverAnimation.finished.then(
      () => timers.delete(impactTimer),
      () => timers.delete(impactTimer),
    );
    return true;
  }

  function cancel() {
    timers.forEach((timer) => window.clearTimeout(timer));
    timers.clear();
    animations.forEach((animation) => animation.cancel());
    animations.clear();
    tacticalTrails.forEach(({ animation, element, timer }) => {
      window.clearTimeout(timer);
      animation.cancel();
      element.remove();
    });
    tacticalTrails.clear();
    layer?.remove();
    layer = null;
    document.querySelectorAll(".board .piece").forEach((piece) => {
      piece.style.visibility = "";
    });
  }

  function animateTacticalTrail(boardElement, move) {
    if (!enabled || !boardElement || !move?.from || !move?.to
      || typeof Element === "undefined" || typeof Element.prototype.animate !== "function"
      || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
    const from = boardElement.querySelector(`${cellKey(move.from.x, move.from.y)}`);
    const to = boardElement.querySelector(`${cellKey(move.to.x, move.to.y)}`);
    const boardRect = boardElement.getBoundingClientRect();
    const fromRect = from?.getBoundingClientRect();
    const toRect = to?.getBoundingClientRect();
    const width = boardElement.clientWidth;
    const height = boardElement.clientHeight;
    if (!fromRect || !toRect || !width || !height) return false;

    const point = (rect) => ({
      x: rect.left - boardRect.left - boardElement.clientLeft + rect.width / 2,
      y: rect.top - boardRect.top - boardElement.clientTop + rect.height / 2,
    });
    const start = point(fromRect);
    const end = point(toRect);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("tactical-trail-layer");
    path.setAttribute("d", `M${start.x} ${start.y} L${end.x} ${end.y}`);
    path.setAttribute("pathLength", "100");
    path.classList.add("tactical-trail-path");
    svg.append(path);
    boardElement.append(svg);

    const animation = path.animate([
      { strokeDashoffset: 100, strokeWidth: 0.8, opacity: 0 },
      { strokeDashoffset: 0, strokeWidth: 3.2, opacity: 0.9, offset: 0.62 },
      { strokeDashoffset: -18, strokeWidth: 0.6, opacity: 0 },
    ], { duration: 300, easing: "ease-out", fill: "both" });
    const trail = { animation, element: svg, timer: null };
    trail.timer = window.setTimeout(() => {
      animation.cancel();
      svg.remove();
      tacticalTrails.delete(trail);
    }, 340);
    tacticalTrails.add(trail);
    animation.finished.then(
      () => {
        window.clearTimeout(trail.timer);
        svg.remove();
        tacticalTrails.delete(trail);
      },
      () => {},
    );
    return true;
  }

  function getScreenVector(fromRect, toRect) {
    return {
      x: toRect.left + toRect.width / 2 - (fromRect.left + fromRect.width / 2),
      y: toRect.top + toRect.height / 2 - (fromRect.top + fromRect.height / 2),
    };
  }

  function setEnabled(value) {
    enabled = Boolean(value);
    if (!enabled) cancel();
  }

  window.ChessPressBoardAnimator = {
    snapshot,
    detectMove,
    animate,
    animateTacticalTrail,
    cancel,
    setEnabled,
    getScreenVector,
  };
})();
