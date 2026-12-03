(function () {
  const MIN_ZOOM = 0.45;
  const MAX_ZOOM = 1.3;
  const ZOOM_STEP = 0.15;
  const MOBILE_CARD_HEIGHT = 34;
  const DESKTOP_CARD_HEIGHT = 56;
  const MOBILE_FORK_CHANNEL = 56;

  function create({ canvas, scroll, zoomOut, zoomIn, zoomLevel, onStart, onJump }) {
    let zoom = 1;
    let model = null;
    let drag = null;
    const pointers = new Map();
    let pinch = null;
    let panX = 0;
    let panY = 0;
    let suppressedDragClick = null;
    let lastTap = null;

    function syncZoomControls() {
      if (zoomLevel) zoomLevel.textContent = `${Math.round(zoom * 100)}%`;
      if (zoomOut) zoomOut.disabled = zoom <= MIN_ZOOM;
      if (zoomIn) zoomIn.disabled = zoom >= MAX_ZOOM;
    }

    function center() {
      if (!scroll || !canvas?.dataset.focusX) return;
      panX = clampPan(scroll.clientWidth / 2 - Number(canvas.dataset.focusX) * zoom, canvasWidth(), scroll.clientWidth);
      panY = clampPan(scroll.clientHeight / 2 - Number(canvas.dataset.focusY) * zoom, canvasHeight(), scroll.clientHeight);
      syncCamera();
    }

    function canvasWidth() {
      return Number(canvas?.dataset.baseWidth || 0) * zoom;
    }

    function canvasHeight() {
      return Number(canvas?.dataset.baseHeight || 0) * zoom;
    }

    function clampPan(value, contentSize, viewportSize) {
      return contentSize >= viewportSize
        ? Math.max(viewportSize - contentSize, Math.min(0, value))
        : Math.max(0, Math.min(viewportSize - contentSize, value));
    }

    function syncCamera() {
      if (!canvas || !scroll) return;
      canvas.style.width = `${canvasWidth()}px`;
      canvas.style.height = `${canvasHeight()}px`;
      canvas.style.setProperty("--book-pcb-zoom", zoom);
      canvas.style.setProperty("--book-pcb-pan-x", `${panX}px`);
      canvas.style.setProperty("--book-pcb-pan-y", `${panY}px`);
      syncZoomControls();
    }

    function setZoomTo(value, anchor) {
      if (!canvas || !scroll) return;
      const anchorX = anchor?.x ?? scroll.clientWidth / 2;
      const anchorY = anchor?.y ?? scroll.clientHeight / 2;
      const contentX = (anchorX - panX) / zoom;
      const contentY = (anchorY - panY) / zoom;
      zoom = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value)) * 100) / 100;
      panX = clampPan(anchorX - contentX * zoom, canvasWidth(), scroll.clientWidth);
      panY = clampPan(anchorY - contentY * zoom, canvasHeight(), scroll.clientHeight);
      syncCamera();
    }

    function setZoom(delta) {
      setZoomTo(zoom + delta);
    }

    function mainAxisPositions(nodes, terminalPlies, start, extent, gapForDelta) {
      const plies = [...new Set([
        ...nodes.map((node) => node.globalPly),
        ...terminalPlies,
      ])].sort((a, b) => a - b);
      const positions = new Map();
      let position = start;
      plies.forEach((ply, index) => {
        if (index) {
          const previousPly = plies[index - 1];
          const previousNodes = nodes.filter((node) => node.globalPly === previousPly);
          const previousExtent = previousNodes.length
            ? Math.max(...previousNodes.map(extent))
            : extent(null);
          position += previousExtent + gapForDelta(ply - previousPly);
        }
        positions.set(ply, position);
      });
      return positions;
    }

    function esc(value) {
      const element = document.createElement("span");
      element.textContent = String(value ?? "");
      return element.innerHTML;
    }

    function roundedPath(points) {
      if (points.length < 2) return "";
      let path = `M ${points[0].x} ${points[0].y}`;
      for (let index = 1; index < points.length - 1; index += 1) {
        const previous = points[index - 1];
        const corner = points[index];
        const next = points[index + 1];
        const beforeLength = Math.hypot(corner.x - previous.x, corner.y - previous.y);
        const afterLength = Math.hypot(next.x - corner.x, next.y - corner.y);
        const radius = Math.min(3, beforeLength * 0.25, afterLength * 0.25);
        if (!radius) {
          path += ` L ${corner.x} ${corner.y}`;
          continue;
        }
        const before = {
          x: corner.x - (corner.x - previous.x) / beforeLength * radius,
          y: corner.y - (corner.y - previous.y) / beforeLength * radius,
        };
        const after = {
          x: corner.x + (next.x - corner.x) / afterLength * radius,
          y: corner.y + (next.y - corner.y) / afterLength * radius,
        };
        path += ` L ${before.x} ${before.y} Q ${corner.x} ${corner.y} ${after.x} ${after.y}`;
      }
      const last = points[points.length - 1];
      path += ` L ${last.x} ${last.y}`;
      return path;
    }

    function octilinearPath(x1, y1, x2, y2, vertical) {
      if (Math.abs(x1 - x2) < 1 || Math.abs(y1 - y2) < 1) {
        return `M ${x1} ${y1} L ${x2} ${y2}`;
      }
      const mainDelta = vertical ? y2 - y1 : x2 - x1;
      const crossDelta = vertical ? x2 - x1 : y2 - y1;
      if (mainDelta <= 0) return `M ${x1} ${y1} L ${x2} ${y2}`;

      const turn = Math.min(8, Math.abs(crossDelta) / 2, Math.max(0, (mainDelta - 4) / 4));
      if (!turn) return `M ${x1} ${y1} L ${x2} ${y2}`;
      const sign = Math.sign(crossDelta);
      if (vertical) {
        return roundedPath([
          { x: x1, y: y1 },
          { x: x1, y: y1 + 2 },
          { x: x1 + sign * turn, y: y1 + 2 + turn },
          { x: x2 - sign * turn, y: y1 + 2 + turn },
          { x: x2, y: y1 + 2 + turn * 2 },
          { x: x2, y: y2 },
        ]);
      }
      return roundedPath([
        { x: x1, y: y1 },
        { x: x1 + 2, y: y1 },
        { x: x1 + 2 + turn, y: y1 + sign * turn },
        { x: x2 - 2 - turn, y: y1 + sign * turn },
        { x: x2 - 2, y: y1 + sign * turn * 2 },
        { x: x2, y: y1 + sign * turn * 2 },
        { x: x2, y: y2 },
      ]);
    }

    function createViaRegistry() {
      const points = new Map();
      return {
        add(x, y, reached, data = "") {
          const key = `${Number(x).toFixed(3)}:${Number(y).toFixed(3)}`;
          let point = points.get(key);
          if (!point) {
            point = { x, y, reached: false, roles: [], attributes: new Map() };
            points.set(key, point);
          }
          point.reached ||= reached;
          for (const [, name, value] of data.matchAll(/([\w-]+)="([^"]*)"/gu)) {
            if (name === "data-pcb-via") {
              if (!point.roles.includes(value)) point.roles.push(value);
            } else {
              point.attributes.set(name, value);
            }
          }
        },
        markup() {
          return [...points.values()].map((point) => {
            const roles = point.roles.join(" ");
            const attributes = [...point.attributes]
              .map(([name, value]) => `${name}="${value}"`)
              .join(" ");
            return `<circle class="book-pcb-via${point.reached ? " is-active" : ""}" cx="${point.x}" cy="${point.y}" r="4" data-pcb-via="${point.roles[0]}" data-pcb-via-roles="${roles}" ${attributes}/>`;
          }).join("");
        },
      };
    }

    function renderChoices(nodes, active, currentGlobalPly, laneX, vertical) {
      return nodes.map((node) => node.choices.map((choice) => {
        const selected = active.get(node.key) === choice.branch;
        const reached = selected && currentGlobalPly >= choice.globalPly;
        const current = choice.branch === model.branchId && choice.ply === model.ply;
        const terminalPly = model.branchOriginPly(choice.continuation)
          + (model.branches[choice.continuation] || []).length;
        const terminal = !choice.child ? model.terminalOutcome(choice.continuation) : null;
        const terminalReached = Boolean(terminal?.kind === "neutral" && selected && currentGlobalPly >= terminalPly);
        const left = vertical ? laneX(choice.branch) : choice.left;
        const top = vertical ? node.y : choice.top;
        choice.left = left;
        choice.top = top;
        const terminalAxis = model.mainAxisPositions.get(terminalPly) ?? (choice.globalPly + choice.width + 24);
        choice.terminalLeft = vertical
          ? left
          : terminalPly <= choice.globalPly ? left + choice.width + 20 : terminalAxis + 8;
        choice.terminalTop = vertical
          ? (choice.child ? choice.child.y - DESKTOP_CARD_HEIGHT / 2 - 8 : Math.max(
            node.y + DESKTOP_CARD_HEIGHT / 2 + 20,
            terminalAxis + DESKTOP_CARD_HEIGHT / 2 + 12,
          ))
          : choice.top;
        const terminalHtml = !choice.child
          ? `<button type="button" class="book-pcb-terminal book-pcb-leaf${terminal ? ` is-${terminal.kind}` : ""}${terminalReached ? " is-reached" : ""}" data-pcb-leaf-branch="${choice.continuation}" data-pcb-leaf-ply="${model.branches[choice.continuation]?.length || 0}" data-pcb-terminal="${terminal?.kind || "neutral"}" data-pcb-end-ply="${terminalPly}" style="left:${choice.terminalLeft}px;top:${choice.terminalTop}px" aria-label="Đi đến nước cuối nhánh ${terminalPly}"><i class="book-pcb-led" aria-hidden="true"></i><span class="book-pcb-flag" aria-hidden="true">⚑</span></button>`
          : "";
        choice.selected = selected;
        choice.reached = reached;
        return `<button type="button" class="book-pcb-choice${reached ? " is-active" : ""}${current ? " is-current" : ""}" data-pcb-node="${esc(node.key)}" data-pcb-branch="${choice.branch}" data-pcb-ply="${choice.ply}" data-pcb-global-ply="${choice.globalPly}" data-pcb-main="${choice.branch === node.branch}" style="left:${left}px;top:${top}px;width:${choice.width}px" aria-label="${esc(`Nước ${choice.globalPly} · ${choice.notation}`)}"><span class="book-pcb-ply">${choice.globalPly}</span><strong>${esc(choice.notation)}</strong></button>${terminalHtml}`;
      }).join("")).join("");
    }

    function renderMobile(nodes, root, active, currentGlobalPly) {
      const laneGap = MOBILE_CARD_HEIGHT + 8;
      const minZoomWidth = (scroll?.clientWidth || 0) / MIN_ZOOM;
      const minZoomHeight = (scroll?.clientHeight || 0) / MIN_ZOOM;
      const horizontalMargin = Math.max(24, (minZoomWidth - 62) / 2);
      const verticalMargin = minZoomHeight / 2;
      const laneValues = [...model.lanes.values()];
      const minLane = Math.min(0, ...laneValues);
      const maxLane = Math.max(0, ...laneValues);
      const laneY = (id) => verticalMargin + ((model.lanes.get(id) ?? 0) - minLane) * laneGap;
      const terminalPlies = nodes.flatMap((node) => node.choices
        .filter((choice) => !choice.child)
        .map((choice) => model.branchOriginPly(choice.continuation)
          + (model.branches[choice.continuation] || []).length));
      if (!root) terminalPlies.push(model.mainlineLength);
      const xByPly = mainAxisPositions(
        nodes,
        terminalPlies,
        horizontalMargin,
        (node) => node ? node.width : 62,
        (delta) => delta <= 4 ? 64 : delta <= 10 ? 72 : 80,
      );
      model.mainAxisPositions = xByPly;
      nodes.forEach((node) => {
        node.left = xByPly.get(node.globalPly);
        node.parentY = laneY(node.branch);
        node.choices.forEach((choice) => {
          choice.left = node.left;
          choice.top = laneY(choice.branch);
        });
      });
      const choices = renderChoices(nodes, active, currentGlobalPly, null, false);
      const terminalRight = nodes.flatMap((node) => node.choices)
        .filter((choice) => !choice.child)
        .reduce((right, choice) => Math.max(right, choice.terminalLeft + 38), 0);
      const mainlineTerminalRight = !root ? (xByPly.get(model.mainlineLength) || horizontalMargin) + 38 : 0;
      const width = Math.max(minZoomWidth, terminalRight, mainlineTerminalRight, ...nodes.map((node) => node.left + node.width + minZoomWidth / 2));
      const height = Math.max(150, minZoomHeight + (maxLane - minLane) * laneGap + MOBILE_CARD_HEIGHT + 24);
      const currentLane = laneY(model.branchId);
      const currentNode = nodes.filter((node) => node.branch === model.branchId && node.globalPly <= currentGlobalPly)
        .sort((a, b) => b.globalPly - a.globalPly)[0];
      const focusX = currentNode ? currentNode.left + currentNode.width / 2 : horizontalMargin + 31;
      const traces = [];
      const vias = createViaRegistry();
      nodes.forEach((node) => {
        const junctionX = node.left - MOBILE_FORK_CHANNEL;
        const junctionReached = currentGlobalPly >= node.globalPly && active.has(node.key);
        vias.add(junctionX, node.parentY, junctionReached, `data-pcb-via="junction" data-pcb-branch="${node.branch}"`);
        node.choices.forEach((choice) => {
          const reached = choice.selected && currentGlobalPly >= choice.globalPly;
          const choicePortX = node.left - 12;
          const forkPath = `${octilinearPath(junctionX, node.parentY, choicePortX, choice.top, false)} L ${node.left} ${choice.top}`;
          const forkData = `data-pcb-trace="fork" data-pcb-ply="${choice.globalPly}" data-pcb-branch="${choice.branch}"`;
          traces.push(`<g class="book-pcb-trace" ${forkData}><path d="${forkPath}"/></g>`);
          vias.add(node.left, choice.top, reached, `data-pcb-via="choice-input" data-pcb-branch="${choice.branch}" data-pcb-global-ply="${choice.globalPly}"`);
          if (reached) traces.push(`<g class="book-pcb-trace is-active" ${forkData}><path d="${forkPath}"/></g>`);
          const startX = choice.left + choice.width;
          const endX = choice.child ? choice.child.left - MOBILE_FORK_CHANNEL : choice.terminalLeft;
          const targetPly = choice.child?.globalPly ?? model.branchOriginPly(choice.continuation)
            + (model.branches[choice.continuation] || []).length;
          const progress = reached ? Math.max(0, Math.min(1, (currentGlobalPly - choice.globalPly) / Math.max(1, targetPly - choice.globalPly))) : 0;
          traces.push(`<g class="book-pcb-trace" data-pcb-trace="route" data-pcb-ply="${choice.globalPly}" data-pcb-to-ply="${targetPly}" data-pcb-branch="${choice.branch}"><path d="${octilinearPath(startX, choice.top, endX, choice.top, false)}"/></g>`);
          vias.add(startX, choice.top, reached, `data-pcb-via="choice-output" data-pcb-branch="${choice.branch}" data-pcb-global-ply="${choice.globalPly}"`);
          if (!choice.child) {
            vias.add(choice.terminalLeft, choice.top, reached, `data-pcb-via="terminal" data-pcb-branch="${choice.continuation}"`);
          }
          if (progress > 0) traces.push(`<g class="book-pcb-trace is-active" data-pcb-trace="progress" data-pcb-ply="${choice.globalPly}" data-pcb-to-ply="${targetPly}" data-pcb-progress="${progress.toFixed(3)}" data-pcb-branch="${choice.branch}"><path d="${octilinearPath(startX, choice.top, startX + (endX - startX) * progress, choice.top, false)}"/></g>`);
        });
      });
      const rootY = laneY(root?.branch ?? 0);
      const startX = Math.max(8, horizontalMargin - 36);
      const rootEndX = root ? root.left - MOBILE_FORK_CHANNEL : (xByPly.get(model.mainlineLength) || horizontalMargin) + 8;
      const rootPly = root?.globalPly ?? model.mainlineLength;
      const rootProgress = Math.max(0, Math.min(1, currentGlobalPly / Math.max(1, rootPly)));
      traces.unshift(`<g class="book-pcb-trace" data-pcb-trace="root"><path d="M ${startX + 28} ${rootY} L ${rootEndX} ${rootY}"/></g>`);
      vias.add(startX + 28, rootY, currentGlobalPly > 0, 'data-pcb-via="start-output"');
      if (rootProgress > 0) traces.unshift(`<g class="book-pcb-trace is-active" data-pcb-trace="root-progress"><path d="M ${startX + 28} ${rootY} L ${startX + 28 + (rootEndX - startX - 28) * rootProgress} ${rootY}"/></g>`);
      if (!root) {
        const terminal = model.terminalOutcome(0);
        const endY = rootY;
        const leaf = `<button type="button" class="book-pcb-terminal book-pcb-leaf${terminal ? ` is-${terminal.kind}` : ""}${terminal?.kind === "neutral" && currentGlobalPly >= model.mainlineLength ? " is-reached" : ""}" data-pcb-leaf-branch="0" data-pcb-leaf-ply="${model.mainlineLength}" data-pcb-end-ply="${model.mainlineLength}" style="left:${rootEndX}px;top:${endY}px" aria-label="Đi đến nước cuối nhánh ${model.mainlineLength}"><i class="book-pcb-led" aria-hidden="true"></i><span class="book-pcb-flag" aria-hidden="true">⚑</span></button>`;
        vias.add(rootEndX, endY, currentGlobalPly >= model.mainlineLength, 'data-pcb-via="terminal" data-pcb-branch="0"');
        return { width: Math.max(minZoomWidth, rootEndX + 64), height, focusX: startX + 28 + (rootEndX - startX - 28) * rootProgress, focusY: currentLane, html: `<svg class="book-pcb-wires" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">${traces.join("")}${vias.markup()}</svg><button type="button" class="book-pcb-terminal book-pcb-start" data-pcb-start style="left:${startX}px;top:${rootY}px" aria-label="Về nước đầu">▶</button>${leaf}` };
      }
      const start = `<button type="button" class="book-pcb-terminal book-pcb-start" data-pcb-start style="left:${startX}px;top:${rootY}px" aria-label="Về nước đầu">▶</button>`;
      return { width, height, focusX, focusY: currentLane, html: `<svg class="book-pcb-wires" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">${traces.join("")}${vias.markup()}</svg>${start}${choices}` };
    }

    function renderDesktop(nodes, root, active, currentGlobalPly) {
      const maxCardWidth = Math.max(76, ...nodes.flatMap((node) => node.choices.map((choice) => choice.width)));
      const widthOfLane = maxCardWidth + 42;
      const cardHeight = DESKTOP_CARD_HEIGHT;
      const viewportWidth = Math.max(260, (scroll?.clientWidth || 390) / zoom);
      const viewportHeight = Math.max(200, (scroll?.clientHeight || 500) / zoom);
      const laneValue = (id) => model.lanes.get(id) ?? 0;
      const lanes = [...model.lanes.values(), 0];
      const minLane = Math.min(...lanes);
      const maxLane = Math.max(...lanes);
      const cardWidth = maxCardWidth;
      const laneSpan = (maxLane - minLane) * widthOfLane;
      const laneOffset = Math.max(24, (viewportWidth - (laneSpan + cardWidth)) / 2);
      const laneX = (id) => laneOffset + cardWidth / 2 + (laneValue(id) - minLane) * widthOfLane;
      const terminalPlies = nodes.flatMap((node) => node.choices
        .filter((choice) => !choice.child)
        .map((choice) => model.branchOriginPly(choice.continuation)
          + (model.branches[choice.continuation] || []).length));
      if (!root) terminalPlies.push(model.mainlineLength);
      const yByPly = mainAxisPositions(
        nodes,
        terminalPlies,
        62,
        () => cardHeight,
        (delta) => delta <= 4 ? 28 : delta <= 10 ? 36 : 46,
      );
      const rawLastY = Math.max(62, ...yByPly.values());
      const mainAxisOffset = Math.max(0, (viewportHeight - (rawLastY + cardHeight / 2 + 52)) / 2);
      if (mainAxisOffset) {
        yByPly.forEach((position, ply) => yByPly.set(ply, position + mainAxisOffset));
      }
      model.mainAxisPositions = yByPly;
      nodes.forEach((node) => {
        node.y = yByPly.get(node.globalPly);
      });
      const mainlineLength = Math.max(1, model.mainlineLength);
      const lastY = Math.max(62, ...yByPly.values());
      const terminalY = Math.max(lastY + 62, 148);
      model.terminalY = terminalY;
      const branchTerminalsBottom = nodes.reduce((bottom, node) => node.choices
        .filter((choice) => !choice.child)
        .reduce((furthest, choice) => {
          const endPly = model.branchOriginPly(choice.continuation)
            + (model.branches[choice.continuation] || []).length;
          const terminalTop = Math.max(
            node.y + cardHeight / 2 + 20,
            (yByPly.get(endPly) || node.y) + cardHeight / 2 + 12,
          );
          return Math.max(furthest, terminalTop + 20);
        }, bottom), 0);
      const mainlineTerminalBottom = !root
        ? Math.max(62, yByPly.get(model.mainlineLength) || 0) + cardHeight / 2 + 32
        : 0;
      const height = Math.max(viewportHeight, root ? 0 : terminalY + 40, branchTerminalsBottom, mainlineTerminalBottom);
      const width = Math.max(viewportWidth, laneOffset + laneSpan + cardWidth + 24);
      const choices = renderChoices(nodes, active, currentGlobalPly, laneX, true);
      const traces = [];
      const vias = createViaRegistry();
      if (root) {
        const rootX = laneX(root.branch);
        const rootY = root.y - cardHeight / 2;
        const startY = 20 + mainAxisOffset;
        const progress = Math.max(0, Math.min(1, currentGlobalPly / Math.max(1, root.globalPly)));
        const path = octilinearPath(rootX, startY + 14, rootX, rootY, true);
        traces.push(`<g class="book-pcb-trace" data-pcb-trace="root"><path d="${path}"/></g>`);
        if (progress > 0) traces.push(`<g class="book-pcb-trace is-active" data-pcb-trace="root-progress"><path d="${octilinearPath(rootX, startY + 14, rootX, startY + 14 + (rootY - startY - 14) * progress, true)}"/></g>`);
        vias.add(rootX, startY + 14, currentGlobalPly > 0, 'data-pcb-via="start-output"');
        vias.add(rootX, rootY, currentGlobalPly >= root.globalPly, `data-pcb-via="choice-input" data-pcb-branch="${root.branch}" data-pcb-global-ply="${root.globalPly}"`);
      }
      nodes.forEach((node) => {
        const parentX = laneX(node.branch);
        const forkY = node.y - cardHeight / 2 - 14;
        const choicesX = node.choices.map((choice) => laneX(choice.branch));
        if (choicesX.length > 1) {
          vias.add(parentX, forkY, currentGlobalPly >= node.globalPly, 'data-pcb-via="junction"');
          node.choices.forEach((choice) => {
            const choiceX = laneX(choice.branch);
            const selected = active.get(node.key) === choice.branch && currentGlobalPly >= choice.globalPly;
            const branchData = `data-pcb-trace="junction" data-pcb-branch="${choice.branch}" data-pcb-ply="${choice.globalPly}"`;
            const stem = `M ${parentX} ${forkY} H ${choiceX} V ${node.y - cardHeight / 2}`;
            traces.push(`<g class="book-pcb-trace" ${branchData}><path d="${stem}"/></g>`);
            vias.add(laneX(choice.branch), forkY, selected, `data-pcb-via="fork-output" data-pcb-branch="${choice.branch}"`);
            vias.add(laneX(choice.branch), node.y - cardHeight / 2, selected,
              `data-pcb-via="choice-input" data-pcb-branch="${choice.branch}" data-pcb-global-ply="${choice.globalPly}"`);
            if (selected) {
              traces.push(`<g class="book-pcb-trace is-active" ${branchData}><path d="${stem}"/></g>`);
            }
          });
        }
        node.choices.forEach((choice) => {
          const selected = active.get(node.key) === choice.branch;
          const reached = selected && currentGlobalPly >= choice.globalPly;
          const choiceX = laneX(choice.branch);
          const top = node.y;
          const startY = top + cardHeight / 2;
          const targetPly = choice.child?.globalPly ?? model.branchOriginPly(choice.continuation)
            + (model.branches[choice.continuation] || []).length;
          const targetY = choice.child
            ? choice.child.y - cardHeight / 2
            : choice.terminalTop - 14;
          const targetX = choice.child ? laneX(choice.child.branch) : choiceX;
          const path = octilinearPath(choiceX, startY, targetX, targetY, true);
          const data = `data-pcb-trace="route" data-pcb-ply="${choice.globalPly}" data-pcb-to-ply="${targetPly}" data-pcb-branch="${choice.branch}"`;
          traces.push(`<g class="book-pcb-trace" ${data}><path d="${path}"/></g>`);
          vias.add(choiceX, startY, reached,
            `data-pcb-via="choice-output" data-pcb-branch="${choice.branch}" data-pcb-global-ply="${choice.globalPly}"`);
          if (!choice.child) {
            vias.add(choice.terminalLeft, choice.terminalTop - 14, reached,
              `data-pcb-via="terminal" data-pcb-branch="${choice.continuation}"`);
          }
          const progress = reached ? Math.max(0, Math.min(1, (currentGlobalPly - choice.globalPly) / Math.max(1, targetPly - choice.globalPly))) : 0;
          if (progress > 0) {
            const progressY = startY + (targetY - startY) * progress;
            traces.push(`<g class="book-pcb-trace is-active" data-pcb-trace="progress" data-pcb-ply="${choice.globalPly}" data-pcb-to-ply="${targetPly}" data-pcb-progress="${progress.toFixed(3)}" data-pcb-branch="${choice.branch}"><path d="${octilinearPath(choiceX, startY, targetX, progressY, true)}"/></g>`);
          }
        });
      });
      const startX = laneX(0) - 14;
      const startY = 20 + mainAxisOffset;
      let leafMarkup = "";
      if (!root) {
        const ratio = Math.max(0, Math.min(1, currentGlobalPly / mainlineLength));
        const leafY = Math.max(
          startY + 48,
          (yByPly.get(model.mainlineLength) || terminalY) + cardHeight / 2 + 12,
        );
        const terminal = model.terminalOutcome(0);
        const leafClass = `book-pcb-terminal book-pcb-leaf${terminal ? ` is-${terminal.kind}` : ""}${terminal?.kind === "neutral" && ratio >= 1 ? " is-reached" : ""}`;
        leafMarkup = `<button type="button" class="${leafClass}" data-pcb-leaf-branch="0" data-pcb-leaf-ply="${model.mainlineLength}" data-pcb-end-ply="${model.mainlineLength}" style="left:${laneX(0) - 15}px;top:${leafY}px" aria-label="Đi đến nước cuối nhánh ${model.mainlineLength}"><i class="book-pcb-led" aria-hidden="true"></i><span class="book-pcb-flag" aria-hidden="true">⚑</span></button>`;
        traces.push(`<g class="book-pcb-trace" data-pcb-trace="root"><path d="${octilinearPath(laneX(0), startY + 14, laneX(0), leafY - 14, true)}"/></g>`);
        if (ratio > 0) traces.push(`<g class="book-pcb-trace is-active" data-pcb-trace="root-progress"><path d="${octilinearPath(laneX(0), startY + 14, laneX(0), startY + 14 + (leafY - startY - 28) * ratio, true)}"/></g>`);
        vias.add(laneX(0), startY + 14, currentGlobalPly > 0, 'data-pcb-via="start-output"');
        vias.add(laneX(0), leafY - 14, ratio >= 1, 'data-pcb-via="terminal" data-pcb-branch="0"');
        choices = "";
      }
      const start = `<button type="button" class="book-pcb-terminal book-pcb-start" data-pcb-start style="left:${startX}px;top:${startY}px" aria-label="Về nước đầu">▶</button>`;
      const currentLaneX = laneX(model.branchId);
      let focusY = startY + 28;
      if (!root) {
        focusY += (leafY - focusY) * (currentGlobalPly / mainlineLength);
      } else {
        const previous = nodes.filter((node) => node.branch === model.branchId && node.globalPly <= currentGlobalPly)
          .sort((a, b) => b.globalPly - a.globalPly)[0];
        const next = nodes.filter((node) => node.branch === model.branchId && node.globalPly > currentGlobalPly)
          .sort((a, b) => a.globalPly - b.globalPly)[0];
        if (previous && next) {
          const ratio = (currentGlobalPly - previous.globalPly) / Math.max(1, next.globalPly - previous.globalPly);
          focusY = previous.y + (next.y - previous.y) * ratio;
        } else if (previous) focusY = previous.y;
        else if (next) {
          const progress = Math.max(0, Math.min(1, currentGlobalPly / Math.max(1, next.globalPly)));
          focusY = startY + 28 + (next.y - startY - 28) * progress;
        }
      }
      return {
        width,
        height,
        focusX: currentLaneX,
        focusY,
        html: `<svg class="book-pcb-wires" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">${traces.join("")}${vias.markup()}</svg>${start}${choices}${leafMarkup}`,
      };
    }

    function render(nextModel) {
      if (!canvas || !nextModel) return;
      model = nextModel;
      const root = model.root;
      const nodes = [];
      const collect = (node) => {
        if (!node) return;
        nodes.push(node);
        node.choices.forEach((choice) => choice.child && collect(choice.child));
      };
      collect(root);
      nodes.forEach((node) => {
        node.width = Math.max(1, ...node.choices.map((choice) => {
          choice.width = model.choiceWidth(choice.notation);
          return choice.width;
        }));
      });
      const active = new Map(model.active);
      const layout = model.desktop
        ? renderDesktop(nodes, root, active, model.currentGlobalPly)
        : renderMobile(nodes, root, active, model.currentGlobalPly);
      canvas.dataset.orientation = model.desktop ? "vertical" : "horizontal";
      canvas.dataset.baseWidth = String(layout.width);
      canvas.dataset.baseHeight = String(layout.height);
      canvas.dataset.focusX = String(layout.focusX);
      canvas.dataset.focusY = String(layout.focusY);
      canvas.dataset.currentGlobalPly = String(model.currentGlobalPly);
      canvas.innerHTML = `<div class="book-pcb-content${model.desktop ? " is-desktop" : " is-mobile"}" style="width:${layout.width}px;height:${layout.height}px">${layout.html}</div>`;
      syncCamera();
      requestAnimationFrame(center);
    }

    zoomOut?.addEventListener("click", () => setZoom(-ZOOM_STEP));
    zoomIn?.addEventListener("click", () => setZoom(ZOOM_STEP));
    zoomLevel?.addEventListener("click", () => {
      setZoomTo(1);
      requestAnimationFrame(center);
    });
    scroll?.addEventListener("wheel", (event) => {
      if (!event.deltaY) return;
      event.preventDefault();
      if (!model?.desktop) return;
      const bounds = scroll.getBoundingClientRect();
      setZoomTo(zoom + (event.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP), {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      });
    }, { passive: false });
    scroll?.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch" && event.button !== 0) return;
      if (event.pointerType === "touch") {
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pointers.size >= 2) {
          const [first, second] = [...pointers.values()];
          pinch = {
            distance: Math.hypot(first.x - second.x, first.y - second.y),
            zoom,
            panX,
            panY,
            centerX: (first.x + second.x) / 2,
            centerY: (first.y + second.y) / 2,
          };
          drag = null;
          scroll.classList.remove("is-dragging");
        } else {
          drag = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            panX,
            panY,
            moved: false,
            targetWasButton: Boolean(event.target.closest("button")),
          };
        }
      } else {
        drag = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          panX,
          panY,
          moved: false,
          targetWasButton: Boolean(event.target.closest("button")),
        };
      }
      if (!event.target.closest("button") && scroll.setPointerCapture) {
        scroll.setPointerCapture(event.pointerId);
      }
    });
    scroll?.addEventListener("pointermove", (event) => {
      if (event.pointerType === "touch" && pointers.has(event.pointerId)) {
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pinch && pointers.size >= 2) {
          const [first, second] = [...pointers.values()];
          const distance = Math.hypot(first.x - second.x, first.y - second.y);
          if (pinch.distance > 0) {
            zoom = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pinch.zoom * distance / pinch.distance)) * 100) / 100;
            const bounds = scroll.getBoundingClientRect();
            const centerX = (first.x + second.x) / 2 - bounds.left;
            const centerY = (first.y + second.y) / 2 - bounds.top;
            const initialX = (pinch.centerX - bounds.left - pinch.panX) / pinch.zoom;
            const initialY = (pinch.centerY - bounds.top - pinch.panY) / pinch.zoom;
            panX = clampPan(centerX - initialX * zoom, canvasWidth(), scroll.clientWidth);
            panY = clampPan(centerY - initialY * zoom, canvasHeight(), scroll.clientHeight);
            syncCamera();
          }
          return;
        }
      }
      if (!drag || drag.pointerId !== event.pointerId) return;
      const deltaX = event.clientX - drag.x;
      const deltaY = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(deltaX, deltaY) <= 4) return;
      drag.moved = true;
      scroll.classList.add("is-dragging");
      panX = clampPan(drag.panX + deltaX, canvasWidth(), scroll.clientWidth);
      panY = clampPan(drag.panY + deltaY, canvasHeight(), scroll.clientHeight);
      syncCamera();
      event.preventDefault();
    });
    const stopDrag = (event) => {
      if (event.pointerType === "touch") {
        const endedDrag = drag?.pointerId === event.pointerId ? drag : null;
        pointers.delete(event.pointerId);
        if (pointers.size < 2) pinch = null;
        if (endedDrag && !endedDrag.moved && !endedDrag.targetWasButton) {
          const now = Date.now();
          if (lastTap && now - lastTap.time < 320
            && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 24) {
            setZoomTo(1);
            requestAnimationFrame(center);
            lastTap = null;
          } else {
            lastTap = { time: now, x: event.clientX, y: event.clientY };
          }
        }
      }
      if (drag?.pointerId === event.pointerId && drag.moved) {
        suppressedDragClick = { expiresAt: Date.now() + 80, x: event.clientX, y: event.clientY };
      }
      drag = null;
      scroll?.classList.remove("is-dragging");
    };
    scroll?.addEventListener("pointerup", stopDrag);
    scroll?.addEventListener("pointercancel", stopDrag);
    scroll?.addEventListener("lostpointercapture", stopDrag);
    scroll?.addEventListener("dblclick", (event) => {
      if (event.target.closest("button")) return;
      setZoomTo(1);
      requestAnimationFrame(center);
    });
    canvas?.addEventListener("click", (event) => {
      const recentDrag = suppressedDragClick;
      suppressedDragClick = null;
      if (recentDrag && Date.now() <= recentDrag.expiresAt
        && Math.hypot(event.clientX - recentDrag.x, event.clientY - recentDrag.y) <= 4) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.target.closest("[data-pcb-start]")) {
        onStart();
        return;
      }
      const leaf = event.target.closest("[data-pcb-leaf-branch]");
      if (leaf) {
        onJump(Number(leaf.dataset.pcbLeafBranch), Number(leaf.dataset.pcbLeafPly));
        return;
      }
      const choice = event.target.closest("[data-pcb-branch]");
      if (choice) onJump(Number(choice.dataset.pcbBranch), Number(choice.dataset.pcbPly));
    });
    syncZoomControls();
    return { render, center, setZoom };
  }

  window.BookPcbTree = { create };
})();
