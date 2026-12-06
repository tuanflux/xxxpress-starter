(function () {
  const MIN_ZOOM = 0.45;
  const FIT_MIN_ZOOM = 0.2;
  const MAX_ZOOM = 1.3;
  const ZOOM_STEP = 0.15;
  const MOBILE_CARD_HEIGHT = 34;
  const DESKTOP_CARD_HEIGHT = 56;
  const MOBILE_FORK_CHANNEL = 56;
  const VIA_RADIUS = 3;
  const VIA_MIN_CLEARANCE = 18;
  const VIA_MIN_CENTER_SPACING = VIA_RADIUS * 2 + VIA_MIN_CLEARANCE;
  const DESKTOP_ROW_GAP = 56;
  const DESKTOP_START_GAP = 46;
  const DESKTOP_TERMINAL_HEIGHT = 38;
  const DESKTOP_TERMINAL_STUB = DESKTOP_CARD_HEIGHT * 0.85;
  const CAMERA_PADDING = 24;
  const INITIAL_CAMERA_PADDING = 16;
  const DESKTOP_MIN_ROUTE_ANGLE = 30;
  const DESKTOP_MAX_ROUTE_ANGLE = 55;

  function create({ canvas, scroll, zoomOut, zoomIn, zoomLevel, exportButton, getExportMetadata, onStart, onJump }) {
    let zoom = 1;
    let model = null;
    let drag = null;
    const fullZoomActive = () => Boolean(scroll?.closest(".view-reader")?.classList.contains("is-pcb-fullscreen"));
    const pointers = new Map();
    let pinch = null;
    let panX = 0;
    let panY = 0;
    let suppressedDragClick = null;
    let lastTap = null;
    let contentBounds = null;
    let focusGeneration = 0;

    function cameraViewportSize(axis) {
      const size = axis === "x" ? scroll.clientWidth : scroll.clientHeight;
      if (axis !== "y" || model?.desktop || fullZoomActive()) return size;
      const embeddedPadding = Number.parseFloat(getComputedStyle(scroll).paddingBottom) || 0;
      return Math.max(0, size - embeddedPadding);
    }

    function syncZoomControls() {
      if (zoomLevel) zoomLevel.textContent = `${Math.round(zoom * 100)}%`;
      if (zoomOut) zoomOut.disabled = zoom <= MIN_ZOOM;
      if (zoomIn) zoomIn.disabled = zoom >= MAX_ZOOM;
    }

    function measureContentBounds() {
      const content = canvas?.querySelector(".book-pcb-content");
      if (!content) return null;
      const contentRect = content.getBoundingClientRect();
      const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      const include = (left, top, right, bottom) => {
        bounds.minX = Math.min(bounds.minX, left);
        bounds.minY = Math.min(bounds.minY, top);
        bounds.maxX = Math.max(bounds.maxX, right);
        bounds.maxY = Math.max(bounds.maxY, bottom);
      };
      content.querySelectorAll(".book-pcb-start, .book-pcb-choice, .book-pcb-ply-label, .book-pcb-leaf").forEach((element) => {
        const rect = element.getBoundingClientRect();
        include(
          (rect.left - contentRect.left) / zoom,
          (rect.top - contentRect.top) / zoom,
          (rect.right - contentRect.left) / zoom,
          (rect.bottom - contentRect.top) / zoom,
        );
      });
      const wires = content.querySelector(".book-pcb-wires");
      if (wires) {
        const rect = wires.getBBox();
        include(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
      }
      if (!Number.isFinite(bounds.minX)) return null;
      return {
        minX: bounds.minX - 4,
        minY: bounds.minY - 4,
        maxX: bounds.maxX + 4,
        maxY: bounds.maxY + 4,
      };
    }

    function clampPan(value, axis, padding = CAMERA_PADDING, allowUnderflow = false) {
      const viewportSize = cameraViewportSize(axis);
      const min = contentBounds?.[axis === "x" ? "minX" : "minY"] ?? 0;
      const max = contentBounds?.[axis === "x" ? "maxX" : "maxY"]
        ?? (axis === "x" ? Number(canvas.dataset.baseWidth || 0) : Number(canvas.dataset.baseHeight || 0));
      const scaledSpan = (max - min) * zoom;
      if (scaledSpan <= viewportSize && !allowUnderflow) {
        return viewportSize / 2 - (min + max) / 2 * zoom;
      }
      const low = viewportSize - max * zoom - padding;
      const high = -min * zoom + padding;
      return Math.max(low, Math.min(high, value));
    }

    function center() {
      const focusX = Number(canvas?.dataset.focusX);
      const focusY = Number(canvas?.dataset.focusY);
      if (!scroll || !contentBounds || !Number.isFinite(focusX) || !Number.isFinite(focusY)) return;
      const content = canvas.querySelector(".book-pcb-content");
      if (!content) return;
      const vertical = canvas.dataset.orientation === "vertical";
      const currentPly = Number(canvas.dataset.currentGlobalPly || 0);
      const focusMain = vertical ? focusY : focusX;
      const focusCross = vertical ? focusX : focusY;
      const mainAxis = vertical ? "y" : "x";
      const crossAxis = vertical ? "x" : "y";
      const mainStart = content.querySelector("[data-pcb-start]");
      const startRect = mainStart?.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      const startLeading = startRect
        ? (vertical ? startRect.top - contentRect.top : startRect.left - contentRect.left) / zoom
        : focusMain;
      const mainMin = contentBounds[vertical ? "minY" : "minX"];
      const mainMax = contentBounds[vertical ? "maxY" : "maxX"];
      const mainViewport = cameraViewportSize(mainAxis);
      const mainSpan = (mainMax - mainMin) * zoom;
      let mainPan;
      if (currentPly === 0 && mainSpan > mainViewport) {
        mainPan = INITIAL_CAMERA_PADDING - startLeading * zoom;
      } else {
        const target = (currentPly === 0 ? 0.5 : 0.4) * mainViewport;
        mainPan = target - focusMain * zoom;
      }
      const crossViewport = cameraViewportSize(crossAxis);
      const crossCenter = currentPly === 0 && !model.desktop
        ? (contentBounds[crossAxis === "x" ? "minX" : "minY"] + contentBounds[crossAxis === "x" ? "maxX" : "maxY"]) / 2
        : focusCross;
      const crossPan = crossViewport / 2 - crossCenter * zoom;
      if (mainAxis === "x") {
        panX = clampPan(mainPan, "x", currentPly === 0 ? INITIAL_CAMERA_PADDING : CAMERA_PADDING);
        panY = clampPan(crossPan, "y");
      } else {
        panY = clampPan(mainPan, "y", currentPly === 0 ? INITIAL_CAMERA_PADDING : CAMERA_PADDING);
        panX = clampPan(crossPan, "x");
      }
      syncCamera();
    }

    function centerCurrent() {
      focusGeneration += 1;
      if (canvas) canvas.dataset.cameraReady = "true";
      const focusX = Number(canvas?.dataset.focusX);
      const focusY = Number(canvas?.dataset.focusY);
      if (!scroll || !contentBounds || !Number.isFinite(focusX) || !Number.isFinite(focusY)) return;
      panX = clampPan(scroll.clientWidth / 2 - focusX * zoom, "x", CAMERA_PADDING, true);
      panY = clampPan(cameraViewportSize("y") / 2 - focusY * zoom, "y", CAMERA_PADDING, true);
      syncCamera();
    }

    function fit() {
      if (!scroll || !contentBounds) return;
      focusGeneration += 1;
      if (canvas) canvas.dataset.cameraReady = "true";
      contentBounds = measureContentBounds() || contentBounds;
      const width = Math.max(1, contentBounds.maxX - contentBounds.minX);
      const height = Math.max(1, contentBounds.maxY - contentBounds.minY);
      const availableWidth = Math.max(1, scroll.clientWidth - CAMERA_PADDING * 2);
      const availableHeight = Math.max(1, cameraViewportSize("y") - CAMERA_PADDING * 2);
      zoom = Math.round(Math.max(FIT_MIN_ZOOM, Math.min(MAX_ZOOM, availableWidth / width, availableHeight / height)) * 100) / 100;
      panX = clampPan(scroll.clientWidth / 2 - ((contentBounds.minX + contentBounds.maxX) / 2) * zoom, "x", 0, true);
      panY = clampPan(cameraViewportSize("y") / 2 - ((contentBounds.minY + contentBounds.maxY) / 2) * zoom, "y", 0, true);
      syncCamera();
    }

    function cancelAutoFocus() {
      focusGeneration += 1;
      scroll?.classList.add("is-manipulating");
      if (canvas) canvas.dataset.cameraReady = "true";
    }

    function scheduleCenter() {
      const generation = ++focusGeneration;
      if (canvas) canvas.dataset.cameraReady = "false";
      requestAnimationFrame(() => {
        if (generation !== focusGeneration) return;
        scroll?.classList.remove("is-manipulating");
        if (scroll) {
          scroll.style.scrollBehavior = "auto";
          scroll.scrollLeft = 0;
          scroll.scrollTop = 0;
          scroll.style.removeProperty("scroll-behavior");
        }
        center();
        window.setTimeout(() => {
          if (generation === focusGeneration && canvas) canvas.dataset.cameraReady = "true";
        }, 220);
      });
    }

    if (scroll && typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => {
        if (model && contentBounds && scroll.clientWidth && scroll.clientHeight) scheduleCenter();
      }).observe(scroll);
    }

    function canvasWidth() {
      return Number(canvas?.dataset.baseWidth || 0) * zoom;
    }

    function canvasHeight() {
      return Number(canvas?.dataset.baseHeight || 0) * zoom;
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
      panX = clampPan(anchorX - contentX * zoom, "x", CAMERA_PADDING, true);
      panY = clampPan(anchorY - contentY * zoom, "y", CAMERA_PADDING, true);
      syncCamera();
    }

    function setZoom(delta) {
      setZoomTo(zoom + delta);
    }

    function mainAxisPositions(nodes, start, extent, gapForDelta) {
      const plies = [...new Set(nodes.map((node) => node.globalPly))].sort((a, b) => a - b);
      const positions = new Map();
      let position = start;
      plies.forEach((ply, index) => {
        if (index) {
          const previousPly = plies[index - 1];
          const previousNodes = nodes.filter((node) => node.globalPly === previousPly);
          const previousExtent = previousNodes.length
            ? Math.max(...previousNodes.map(extent))
            : extent(null);
          position += previousExtent + gapForDelta(ply - previousPly, ply);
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

    function exportTree() {
      if (!model) throw new Error("Sơ đồ biến trận chưa sẵn sàng.");
      const nodes = [];
      const addNode = (node) => {
        if (nodes.length >= 12000) {
          throw new Error("Cây có hơn 12.000 nút; hãy chọn một ván nhỏ hơn để xuất PNG.");
        }
        node.children = [];
        nodes.push(node);
        return node;
      };
      const makeMove = (branch, localPly, globalPly, notation) => addNode({
        type: "move",
        branch,
        localPly,
        globalPly,
        notation: notation || "–",
      });
      const makeTerminal = (branch, globalPly) => addNode({
        type: "terminal",
        branch,
        globalPly,
        outcome: model.terminalOutcome(branch),
      });
      const makeChoice = (choice) => {
        const branch = choice.continuation;
        const branchMoves = model.branches[branch] || [];
        const node = makeMove(branch, choice.ply, choice.globalPly, choice.notation);
        node.isBranchChoice = true;
        let cursor = node;
        const lastStraightPly = choice.child ? choice.child.step - 1 : branchMoves.length;
        for (let localPly = choice.ply + 1; localPly <= lastStraightPly; localPly += 1) {
          const next = makeMove(
            branch,
            localPly,
            model.branchOriginPly(branch) + localPly,
            model.notationForMove(branch, localPly),
          );
          cursor.children = [next];
          cursor = next;
        }
        if (choice.child) {
          cursor.children = choice.child.choices.map(makeChoice);
        } else {
          cursor.children = [makeTerminal(
            branch,
            model.branchOriginPly(branch) + branchMoves.length + 1,
          )];
        }
        return node;
      };

      const start = addNode({ type: "start", branch: 0, globalPly: 0 });
      let cursor = start;
      const mainline = model.branches[0] || [];
      const firstForkStep = model.root?.step ?? mainline.length + 1;
      for (let localPly = 1; localPly < firstForkStep; localPly += 1) {
        const next = makeMove(0, localPly, localPly, model.notationForMove(0, localPly));
        cursor.children = [next];
        cursor = next;
      }
      if (model.root) {
        cursor.children = model.root.choices.map(makeChoice);
      } else {
        cursor.children = [makeTerminal(0, mainline.length + 1)];
      }

      let leafIndex = 0;
      const rowGap = 74;
      const topPadding = 70;
      const place = (node) => {
        if (!node.children.length) {
          node.y = topPadding + leafIndex * rowGap;
          leafIndex += 1;
          return node.y;
        }
        const childY = node.children.map(place);
        node.y = childY.reduce((sum, value) => sum + value, 0) / childY.length;
        return node.y;
      };
      place(start);

      const columnGap = 176;
      const leftPadding = 38;
      const rightPadding = 44;
      const cardWidth = 146;
      const cardHeight = 48;
      const xFor = (node) => leftPadding + node.globalPly * columnGap;
      const maxPly = Math.max(0, ...nodes.map((node) => node.globalPly));
      const width = Math.ceil(leftPadding + maxPly * columnGap + cardWidth / 2 + rightPadding);
      const height = Math.ceil(topPadding * 2 + Math.max(0, leafIndex - 1) * rowGap);
      const maxDimension = 16000;
      const maxPixels = 40000000;
      const scale = Math.min(
        1.5,
        maxDimension / width,
        maxDimension / height,
        Math.sqrt(maxPixels / (width * height)),
      );
      if (scale < 0.35) {
        throw new Error("Sơ đồ quá lớn để xuất PNG rõ nét trong một ảnh; hãy chọn ván có ít nhánh hơn.");
      }
      const moveCount = nodes.filter((node) => node.type === "move").length;
      if (moveCount !== model.expectedMoveCount) {
        throw new Error(`Sơ đồ xuất thiếu nước đi (${moveCount}/${model.expectedMoveCount}).`);
      }

      const branchPalette = ["#c2410c", "#0f766e", "#6d28d9", "#1d4ed8", "#be123c", "#a16207"];
      const branchColor = (branch) => branchPalette[Math.abs(Number(branch) || 0) % branchPalette.length];
      const forkColor = (node) => {
        const alternate = node.children.find((child) => child.isBranchChoice && child.branch !== node.branch);
        const choice = alternate || node.children.find((child) => child.isBranchChoice) || node.children[0];
        return branchColor(choice?.branch ?? node.branch);
      };
      const accentColor = (node) => {
        if (node.isBranchChoice) return branchColor(node.branch);
        return node.children.length > 1 ? forkColor(node) : null;
      };
      const edges = [];
      nodes.forEach((node) => node.children.forEach((child) => {
        const fromX = node.type === "start" ? xFor(node) + 22 : xFor(node) + cardWidth / 2;
        const toX = child.type === "terminal" ? xFor(child) - 12 : xFor(child) - cardWidth / 2;
        const midX = (fromX + toX) / 2;
        const stroke = child.isBranchChoice ? branchColor(child.branch)
          : node.children.length > 1 ? forkColor(node) : "#334155";
        const strokeWidth = child.isBranchChoice || node.children.length > 1 ? 3.2 : 2;
        edges.push(`<path d="M ${fromX} ${node.y} C ${midX} ${node.y}, ${midX} ${child.y}, ${toX} ${child.y}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`);
      }));
      const marks = nodes.map((node) => {
        const x = xFor(node);
        if (node.type === "start") {
          const accent = node.children.length > 1 ? forkColor(node) : "#334155";
          const strokeWidth = node.children.length > 1 ? 3.5 : 1.8;
          return `<circle cx="${x}" cy="${node.y}" r="22" fill="#ffffff" stroke="${accent}" stroke-width="${strokeWidth}"/><text x="${x}" y="${node.y + 6}" text-anchor="middle" class="start">▶</text>`;
        }
        if (node.type === "terminal") {
          return `<circle cx="${x}" cy="${node.y}" r="15" fill="#ffffff" stroke="#334155" stroke-width="1.8"/><text x="${x}" y="${node.y + 6}" text-anchor="middle" class="flag">⚑</text>`;
        }
        const moveNumber = Math.ceil(node.globalPly / 2);
        const turnLabel = node.globalPly % 2 ? `${moveNumber}.` : `${moveNumber}...`;
        const left = x - cardWidth / 2;
        const top = node.y - cardHeight / 2;
        const accent = accentColor(node);
        const stroke = accent || "#111827";
        const strokeWidth = accent ? 4 : 1.5;
        return `<g><rect x="${left}" y="${top}" width="${cardWidth}" height="${cardHeight}" rx="9" fill="#ffffff" stroke="${stroke}" stroke-width="${strokeWidth}"/><text x="${left + 11}" y="${top + 17}" class="number">${esc(turnLabel)}</text><text x="${left + 11}" y="${top + 37}" class="notation">${esc(node.notation)}</text></g>`;
      });
      const title = String(getExportMetadata?.()?.title || "Ván cờ");
      const regularNode = nodes.find((node) => node.type === "move" && !node.isBranchChoice && node.children.length <= 1);
      const branchNode = nodes.find((node) => node.type === "move" && accentColor(node));
      const samplePoint = (node, color) => ({
        x: Math.round((xFor(node) - cardWidth / 2 + 28) * scale),
        y: Math.round((node.y - cardHeight / 2) * scale),
        color,
      });
      const styleSamples = {
        background: { x: 1, y: 1, color: "#ffffff" },
        regular: regularNode ? samplePoint(regularNode, "#111827") : null,
        branch: branchNode ? samplePoint(branchNode, accentColor(branchNode)) : null,
      };
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#ffffff"/><style>text{font-family:Arial,sans-serif}.title{fill:#111827;font-size:22px;font-weight:700}.number{fill:#475569;font-size:11px}.notation{fill:#111827;font-size:16px;font-weight:700}.start,.flag{fill:#111827;font-size:20px;font-weight:700}</style><text x="${leftPadding}" y="29" class="title">${esc(title)} · Sơ đồ biến trận (${moveCount} nước)</text><g fill="none" stroke-linecap="round">${edges.join("")}</g>${marks.join("")}</svg>`;
      return {
        svg,
        width,
        height,
        scale,
        moveCount,
        title,
        styleSamples,
      };
    }

    async function downloadFullPng() {
      const diagram = exportTree();
      const outputWidth = Math.ceil(diagram.width * diagram.scale);
      const outputHeight = Math.ceil(diagram.height * diagram.scale);
      const svgUrl = URL.createObjectURL(new Blob([diagram.svg], { type: "image/svg+xml;charset=utf-8" }));
      try {
        const image = new Image();
        image.src = svgUrl;
        await image.decode();
        const output = document.createElement("canvas");
        output.width = outputWidth;
        output.height = outputHeight;
        const context = output.getContext("2d");
        if (!context) throw new Error("Trình duyệt không tạo được vùng đệm ảnh PNG.");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, outputWidth, outputHeight);
        context.drawImage(image, 0, 0, outputWidth, outputHeight);
        const blob = await new Promise((resolve) => output.toBlob(resolve, "image/png"));
        if (!blob) throw new Error("Trình duyệt không mã hóa được ảnh PNG.");
        const metadata = getExportMetadata?.() || {};
        const safePart = (value) => String(value || "")
          .normalize("NFKC")
          .replace(/[^\p{L}\p{N}-]+/gu, "-")
          .replace(/^-+|-+$/gu, "")
          .slice(0, 48) || "van-co";
        const timestamp = new Date();
        const pad = (value) => String(value).padStart(2, "0");
        const stamp = `${timestamp.getFullYear()}${pad(timestamp.getMonth() + 1)}${pad(timestamp.getDate())}_${pad(timestamp.getHours())}${pad(timestamp.getMinutes())}${pad(timestamp.getSeconds())}`;
        const code = String(metadata.slug || metadata.id || diagram.title.match(/\bVÁN\s*([\w-]+)/iu)?.[1] || "van-co");
        const fileName = `so-do-bien-tran-${safePart(diagram.title)}-${safePart(code)}-${stamp}.png`;
        const downloadUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = downloadUrl;
        link.download = fileName;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
        if (exportButton) {
          exportButton.dataset.exportMoveCount = String(diagram.moveCount);
          exportButton.dataset.exportScale = String(diagram.scale);
          exportButton.dataset.exportStyleSamples = JSON.stringify(diagram.styleSamples);
        }
      } finally {
        URL.revokeObjectURL(svgUrl);
      }
    }

    function roundedPath(points, maxRadius = 3) {
      if (points.length < 2) return "";
      let path = `M ${points[0].x} ${points[0].y}`;
      for (let index = 1; index < points.length - 1; index += 1) {
        const previous = points[index - 1];
        const corner = points[index];
        const next = points[index + 1];
        const beforeLength = Math.hypot(corner.x - previous.x, corner.y - previous.y);
        const afterLength = Math.hypot(next.x - corner.x, next.y - corner.y);
        const radius = Math.min(maxRadius, beforeLength * 0.25, afterLength * 0.25);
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

    function dogLegChannelPath(x1, y1, x2, y2, channelIndex = 0, channelCount = 1) {
      const crossDelta = x2 - x1;
      const mainDelta = y2 - y1;
      if (mainDelta <= 1 || Math.abs(crossDelta) < 1) {
        return `M ${x1} ${y1} L ${x2} ${y2}`;
      }

      const lead = Math.min(10, mainDelta * 0.2);
      const maxChannelOffset = Math.min(6, Math.max(0, mainDelta - lead * 2 - 32));
      const channelOffset = channelCount > 1
        ? maxChannelOffset * channelIndex / (channelCount - 1)
        : 0;
      const trackY = y1 + lead + 16 + channelOffset;
      const diagonalIn = trackY - (y1 + lead);
      const diagonalOut = y2 - lead - trackY;
      const maxRise = Math.max(diagonalIn, diagonalOut);
      const maxAngleByLength = Math.acos(Math.min(1, maxRise / 24)) * 180 / Math.PI;
      const maxAngleBySpacing = Math.atan2(Math.abs(crossDelta), Math.max(1, diagonalIn + diagonalOut)) * 180 / Math.PI;
      const targetAngle = DESKTOP_MIN_ROUTE_ANGLE
        + (DESKTOP_MAX_ROUTE_ANGLE - DESKTOP_MIN_ROUTE_ANGLE)
          * Math.min(1, Math.abs(crossDelta) / Math.max(1, mainDelta * 3));
      const angle = Math.min(targetAngle, maxAngleByLength, maxAngleBySpacing);
      const diagonalXIn = diagonalIn * Math.tan(angle * Math.PI / 180);
      const diagonalXOut = diagonalOut * Math.tan(angle * Math.PI / 180);
      const direction = Math.sign(crossDelta);
      const points = [
        { x: x1, y: y1 },
        { x: x1, y: y1 + lead },
        { x: x1 + direction * diagonalXIn, y: trackY },
        { x: x2 - direction * diagonalXOut, y: trackY },
        { x: x2, y: y2 - lead },
        { x: x2, y: y2 },
      ];
      return roundedPath(points, 7);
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
            return `<circle class="book-pcb-via${point.reached ? " is-active" : ""}" cx="${point.x}" cy="${point.y}" r="${VIA_RADIUS}" data-pcb-via="${point.roles[0]}" data-pcb-via-roles="${roles}" ${attributes}/>`;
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
        choice.terminalLeft = vertical
          ? left
          : left + choice.width + Math.max(choice.width * 0.85, VIA_MIN_CENTER_SPACING);
        choice.terminalTop = vertical
          ? (choice.child
              ? choice.child.forkY
            : node.y + DESKTOP_CARD_HEIGHT / 2 + DESKTOP_TERMINAL_HEIGHT / 2 + DESKTOP_TERMINAL_STUB)
          : choice.top;
        const terminalHtml = !choice.child
          ? `<button type="button" class="book-pcb-terminal book-pcb-leaf${terminal ? ` is-${terminal.kind}` : ""}${terminalReached ? " is-reached" : ""}" data-pcb-leaf-branch="${choice.continuation}" data-pcb-leaf-ply="${model.branches[choice.continuation]?.length || 0}" data-pcb-terminal="${terminal?.kind || "neutral"}" data-pcb-end-ply="${terminalPly}" style="left:${choice.terminalLeft}px;top:${choice.terminalTop}px" aria-label="Đi đến nước cuối nhánh ${terminalPly}"><i class="book-pcb-led" aria-hidden="true"></i><span class="book-pcb-flag" aria-hidden="true">⚑</span></button>`
          : "";
        choice.selected = selected;
        choice.reached = reached;
        const labelLeft = vertical ? left - choice.width / 2 - 2 : left - 2;
        const labelTop = vertical ? top - DESKTOP_CARD_HEIGHT / 2 - 8 : top - MOBILE_CARD_HEIGHT / 2 - 8;
        const plyLabel = `<span class="book-pcb-ply book-pcb-ply-label${reached ? " is-active" : ""}" data-pcb-branch="${choice.branch}" data-pcb-global-ply="${choice.globalPly}" style="left:${labelLeft}px;top:${labelTop}px" aria-hidden="true">${choice.globalPly}</span>`;
        return `${plyLabel}<button type="button" class="book-pcb-choice${reached ? " is-active" : ""}${current ? " is-current" : ""}" data-pcb-node="${esc(node.key)}" data-pcb-branch="${choice.branch}" data-pcb-ply="${choice.ply}" data-pcb-global-ply="${choice.globalPly}" data-pcb-main="${choice.branch === node.branch}" style="left:${left}px;top:${top}px;width:${choice.width}px" aria-label="${esc(`Nước ${choice.globalPly} · ${choice.notation}`)}"><strong>${esc(choice.notation)}</strong></button>${terminalHtml}`;
      }).join("")).join("");
    }

    function renderMobile(nodes, root, active, currentGlobalPly) {
      const laneGap = MOBILE_CARD_HEIGHT + 20;
      const minZoomWidth = (scroll?.clientWidth || 0) / MIN_ZOOM;
      const horizontalMargin = Math.max(24, (minZoomWidth - 62) / 2);
      const verticalMargin = 24;
      const laneValues = [...model.lanes.values()];
      const minLane = Math.min(0, ...laneValues);
      const maxLane = Math.max(0, ...laneValues);
      const laneY = (id) => verticalMargin + ((model.lanes.get(id) ?? 0) - minLane) * laneGap;
      const xByPly = mainAxisPositions(
        nodes,
        horizontalMargin,
        (node) => node ? node.width : 62,
        (delta) => delta <= 4 ? 86 : delta <= 10 ? 94 : 102,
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
      const startX = root
        ? Math.max(8, root.left - MOBILE_FORK_CHANNEL - VIA_MIN_CENTER_SPACING - root.width - 28)
        : Math.max(8, horizontalMargin - 36);
      const startOutputX = startX + 28;
      const rootEndX = root ? root.left - MOBILE_FORK_CHANNEL : startOutputX + 62;
      const mainlineTerminalRight = !root ? rootEndX + 38 : 0;
      const width = Math.max(minZoomWidth, terminalRight, mainlineTerminalRight, ...nodes.map((node) => node.left + node.width + minZoomWidth / 2));
      const height = Math.max(150, (maxLane - minLane) * laneGap + MOBILE_CARD_HEIGHT + verticalMargin * 2);
      const currentLane = laneY(model.branchId);
      const currentNode = nodes.filter((node) => node.branch === model.branchId && node.globalPly <= currentGlobalPly)
        .sort((a, b) => b.globalPly - a.globalPly)[0];
      const currentChoice = nodes.flatMap((node) => node.choices)
        .filter((choice) => choice.branch === model.branchId && choice.globalPly <= currentGlobalPly)
        .sort((a, b) => b.globalPly - a.globalPly)[0];
      const focusX = currentChoice
        ? currentChoice.left + currentChoice.width / 2
        : currentNode ? currentNode.left + currentNode.width / 2 : horizontalMargin + 31;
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
      const rootPly = root?.globalPly ?? model.mainlineLength;
      const rootProgress = Math.max(0, Math.min(1, currentGlobalPly / Math.max(1, rootPly)));
      traces.unshift(`<g class="book-pcb-trace" data-pcb-trace="root"><path d="M ${startOutputX} ${rootY} L ${rootEndX} ${rootY}"/></g>`);
      vias.add(startOutputX, rootY, currentGlobalPly > 0, 'data-pcb-via="start-output"');
      if (rootProgress > 0) traces.unshift(`<g class="book-pcb-trace is-active" data-pcb-trace="root-progress"><path d="M ${startOutputX} ${rootY} L ${startOutputX + (rootEndX - startOutputX) * rootProgress} ${rootY}"/></g>`);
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
      const cardHeight = DESKTOP_CARD_HEIGHT;
      const viewportWidth = Math.max(260, (scroll?.clientWidth || 390) / zoom);
      const viewportHeight = Math.max(200, (scroll?.clientHeight || 500) / zoom);
      const laneWidths = new Map([...model.lanes.keys()].map((id) => [id, 56]));
      nodes.forEach((node) => node.choices.forEach((choice) => {
        laneWidths.set(choice.branch, Math.max(laneWidths.get(choice.branch) || 56, choice.width));
      }));
      const laneEntries = [...model.lanes.entries()]
        .sort((first, second) => first[1] - second[1] || first[0] - second[0]);
      const laneCenters = new Map();
      const firstWidth = laneWidths.get(laneEntries[0]?.[0]) || 56;
      laneCenters.set(laneEntries[0]?.[0], firstWidth / 2);
      for (let index = 1; index < laneEntries.length; index += 1) {
        const [previousId] = laneEntries[index - 1];
        const [laneId] = laneEntries[index];
        const previousCenter = laneCenters.get(previousId);
        const previousWidth = laneWidths.get(previousId) || 56;
        const laneWidth = laneWidths.get(laneId) || 56;
        laneCenters.set(laneId, previousCenter + previousWidth / 2 + laneWidth / 2 + 24);
      }
      const lastLaneId = laneEntries[laneEntries.length - 1]?.[0];
      const treeWidth = (laneCenters.get(lastLaneId) || firstWidth / 2)
        + (laneWidths.get(lastLaneId) || firstWidth) / 2;
      const laneOffset = Math.max(24, (viewportWidth - treeWidth) / 2);
      const laneX = (id) => laneOffset + (laneCenters.get(id) ?? firstWidth / 2);
      const yByPly = mainAxisPositions(
        nodes,
        root ? 20 + 18 + DESKTOP_START_GAP + DESKTOP_CARD_HEIGHT / 2 : 62,
        () => cardHeight,
        () => DESKTOP_ROW_GAP,
      );
      const rawLastY = Math.max(62, ...yByPly.values());
      model.mainAxisPositions = yByPly;
      nodes.forEach((node) => {
        node.y = yByPly.get(node.globalPly);
        node.forkY = node.y - cardHeight / 2 - (node === root ? DESKTOP_START_GAP : DESKTOP_ROW_GAP);
      });
      const mainlineLength = Math.max(1, model.mainlineLength);
      const lastY = Math.max(62, ...yByPly.values());
      const terminalY = Math.max(lastY + 62, 148);
      model.terminalY = terminalY;
      const startX = root?.choices.length
        ? root.choices.reduce((sum, choice) => sum + laneX(choice.branch), 0) / root.choices.length
        : laneX(0);
      const branchTerminalsBottom = nodes.reduce((bottom, node) => node.choices
        .filter((choice) => !choice.child)
        .reduce((furthest) => {
          const terminalBottom = node.y + cardHeight / 2 + DESKTOP_TERMINAL_STUB + DESKTOP_TERMINAL_HEIGHT;
          return Math.max(furthest, terminalBottom);
        }, bottom), 0);
      const startY = 20;
      const emptyTerminalCenter = startY + 18 + DESKTOP_CARD_HEIGHT + DESKTOP_TERMINAL_HEIGHT / 2;
      const mainlineTerminalBottom = !root ? emptyTerminalCenter + DESKTOP_TERMINAL_HEIGHT / 2 : 0;
      const height = Math.max(viewportHeight, root ? 0 : terminalY + 40, branchTerminalsBottom, mainlineTerminalBottom);
      const width = Math.max(viewportWidth, laneOffset + treeWidth + 24);
      let choices = renderChoices(nodes, active, currentGlobalPly, laneX, true);
      const traces = [];
      const vias = createViaRegistry();
      if (root) {
        const rootX = startX;
        const rootY = root.y - cardHeight / 2;
        const rootOutputY = root.choices.length > 1 ? root.forkY : rootY;
        const progress = Math.max(0, Math.min(1, currentGlobalPly / Math.max(1, root.globalPly)));
        const path = startX === rootX
          ? octilinearPath(rootX, startY + 18, rootX, rootOutputY, true)
          : `M ${startX} ${startY + 18} L ${rootX} ${rootOutputY}`;
        traces.push(`<g class="book-pcb-trace" data-pcb-trace="root"><path d="${path}"/></g>`);
        if (progress > 0) {
          const progressX = startX + (rootX - startX) * progress;
          const progressY = startY + 18 + (rootOutputY - startY - 18) * progress;
          traces.push(`<g class="book-pcb-trace is-active" data-pcb-trace="root-progress"><path d="M ${startX} ${startY + 18} L ${progressX} ${progressY}"/></g>`);
        }
        vias.add(startX, startY + 18, currentGlobalPly > 0, 'data-pcb-via="start-output"');
        if (root.choices.length <= 1) {
          vias.add(rootX, rootY, currentGlobalPly >= root.globalPly, `data-pcb-via="choice-input" data-pcb-branch="${root.branch}" data-pcb-global-ply="${root.globalPly}"`);
        }
      }
      nodes.forEach((node) => {
        const parentX = node === root ? startX : laneX(node.branch);
        const forkY = node.forkY;
        const choicesX = node.choices.map((choice) => laneX(choice.branch));
        if (choicesX.length > 1) {
          vias.add(parentX, forkY, currentGlobalPly >= node.globalPly, 'data-pcb-via="junction"');
          const routes = node.choices.map((choice) => {
            const choiceX = laneX(choice.branch);
            const selected = active.get(node.key) === choice.branch && currentGlobalPly >= choice.globalPly;
            const branchData = `data-pcb-trace="junction" data-pcb-branch="${choice.branch}" data-pcb-ply="${choice.globalPly}"`;
            const sameSide = node.choices
              .filter((other) => Math.sign(laneX(other.branch) - parentX) === Math.sign(choiceX - parentX))
              .sort((first, second) => Math.abs(laneX(second.branch) - parentX) - Math.abs(laneX(first.branch) - parentX));
            const routeIndex = sameSide.indexOf(choice);
            const routeCount = sameSide.length;
            const path = dogLegChannelPath(parentX, forkY, choiceX, node.y - cardHeight / 2, routeIndex, routeCount);
            return { choice, selected, branchData, path, choiceX };
          });
          routes.forEach(({ choice, selected, branchData, path, choiceX }) => {
            traces.push(`<g class="book-pcb-trace" ${branchData}><path d="${path}"/></g>`);
            vias.add(laneX(choice.branch), node.y - cardHeight / 2, selected,
              `data-pcb-via="choice-input" data-pcb-branch="${choice.branch}" data-pcb-global-ply="${choice.globalPly}"`);
            if (selected) {
              traces.push(`<g class="book-pcb-trace is-active" ${branchData}><path d="${path}"/></g>`);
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
            ? choice.child.choices.length > 1 ? choice.child.forkY : choice.child.y - cardHeight / 2
            : choice.terminalTop - DESKTOP_TERMINAL_HEIGHT / 2;
          const targetX = choice.child ? laneX(choice.child.branch) : choiceX;
          const path = octilinearPath(choiceX, startY, targetX, targetY, true);
          const data = `data-pcb-trace="route" data-pcb-ply="${choice.globalPly}" data-pcb-to-ply="${targetPly}" data-pcb-branch="${choice.branch}"`;
          traces.push(`<g class="book-pcb-trace" ${data}><path d="${path}"/></g>`);
          vias.add(choiceX, startY, reached,
            `data-pcb-via="choice-output" data-pcb-branch="${choice.branch}" data-pcb-global-ply="${choice.globalPly}"`);
          if (!choice.child) {
            vias.add(choice.terminalLeft, choice.terminalTop - DESKTOP_TERMINAL_HEIGHT / 2, reached,
              `data-pcb-via="terminal" data-pcb-branch="${choice.continuation}"`);
          }
          const progress = reached ? Math.max(0, Math.min(1, (currentGlobalPly - choice.globalPly) / Math.max(1, targetPly - choice.globalPly))) : 0;
          if (progress > 0) {
            const progressY = startY + (targetY - startY) * progress;
            traces.push(`<g class="book-pcb-trace is-active" data-pcb-trace="progress" data-pcb-ply="${choice.globalPly}" data-pcb-to-ply="${targetPly}" data-pcb-progress="${progress.toFixed(3)}" data-pcb-branch="${choice.branch}"><path d="${octilinearPath(choiceX, startY, targetX, progressY, true)}"/></g>`);
          }
        });
      });
      let leafMarkup = "";
      if (!root) {
        const ratio = Math.max(0, Math.min(1, currentGlobalPly / mainlineLength));
        const leafY = emptyTerminalCenter;
        const terminal = model.terminalOutcome(0);
        const leafClass = `book-pcb-terminal book-pcb-leaf${terminal ? ` is-${terminal.kind}` : ""}${terminal?.kind === "neutral" && ratio >= 1 ? " is-reached" : ""}`;
        leafMarkup = `<button type="button" class="${leafClass}" data-pcb-leaf-branch="0" data-pcb-leaf-ply="${model.mainlineLength}" data-pcb-end-ply="${model.mainlineLength}" style="left:${laneX(0)}px;top:${leafY}px" aria-label="Đi đến nước cuối nhánh ${model.mainlineLength}"><i class="book-pcb-led" aria-hidden="true"></i><span class="book-pcb-flag" aria-hidden="true">⚑</span></button>`;
        traces.push(`<g class="book-pcb-trace" data-pcb-trace="root"><path d="${octilinearPath(laneX(0), startY + 18, laneX(0), leafY - DESKTOP_TERMINAL_HEIGHT / 2, true)}"/></g>`);
        if (ratio > 0) traces.push(`<g class="book-pcb-trace is-active" data-pcb-trace="root-progress"><path d="${octilinearPath(laneX(0), startY + 18, laneX(0), startY + 18 + (leafY - startY - 18 - DESKTOP_TERMINAL_HEIGHT / 2) * ratio, true)}"/></g>`);
        vias.add(laneX(0), startY + 18, currentGlobalPly > 0, 'data-pcb-via="start-output"');
        vias.add(laneX(0), leafY - DESKTOP_TERMINAL_HEIGHT / 2, ratio >= 1, 'data-pcb-via="terminal" data-pcb-branch="0"');
        choices = "";
      }
      const start = `<button type="button" class="book-pcb-terminal book-pcb-start" data-pcb-start style="left:${startX}px;top:${startY}px" aria-label="Về nước đầu">▶</button>`;
      const currentLaneX = laneX(model.branchId);
      let focusY = startY + 28;
      if (!root) {
        focusY += (emptyTerminalCenter - focusY) * (currentGlobalPly / mainlineLength);
      } else {
        const branchChoices = nodes.flatMap((node) => node.choices)
          .filter((choice) => choice.branch === model.branchId);
        const previous = branchChoices.filter((choice) => choice.globalPly <= currentGlobalPly)
          .sort((a, b) => b.globalPly - a.globalPly)[0];
        const next = branchChoices.filter((choice) => choice.globalPly > currentGlobalPly)
          .sort((a, b) => a.globalPly - b.globalPly)[0];
        if (previous && next) {
          const ratio = (currentGlobalPly - previous.globalPly) / Math.max(1, next.globalPly - previous.globalPly);
          focusY = previous.top + (next.top - previous.top) * ratio;
        } else if (previous) focusY = previous.top;
        else if (next) {
          const progress = Math.max(0, Math.min(1, currentGlobalPly / Math.max(1, next.globalPly)));
          focusY = startY + 28 + (next.top - startY - 28) * progress;
        }
      }
      return {
        width,
        height,
        focusX: currentGlobalPly === 0 ? startX : currentLaneX,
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
      canvas.dataset.focusMain = String(model.desktop ? layout.focusY : layout.focusX);
      canvas.dataset.focusCross = String(model.desktop ? layout.focusX : layout.focusY);
      canvas.dataset.currentGlobalPly = String(model.currentGlobalPly);
      canvas.dataset.cameraReady = "false";
      if (exportButton) exportButton.disabled = false;
      canvas.innerHTML = `<div class="book-pcb-content${model.desktop ? " is-desktop" : " is-mobile"}" style="width:${layout.width}px;height:${layout.height}px">${layout.html}</div>`;
      syncCamera();
      contentBounds = measureContentBounds();
      if (contentBounds) {
        Object.entries(contentBounds).forEach(([key, value]) => { canvas.dataset[`content${key[0].toUpperCase()}${key.slice(1)}`] = String(value); });
      }
      scheduleCenter();
    }

    zoomOut?.addEventListener("click", () => setZoom(-ZOOM_STEP));
    zoomIn?.addEventListener("click", () => setZoom(ZOOM_STEP));
    zoomLevel?.addEventListener("click", () => {
      setZoomTo(1);
      scheduleCenter();
    });
    exportButton?.addEventListener("click", async () => {
      if (exportButton.disabled) return;
      exportButton.disabled = true;
      try {
        await downloadFullPng();
      } catch (error) {
        window.alert(`Không thể xuất sơ đồ PNG: ${error.message || error}`);
      } finally {
        exportButton.disabled = false;
      }
    });
    scroll?.addEventListener("wheel", (event) => {
      if (!event.deltaY || (!fullZoomActive() && !window.matchMedia("(min-width: 901px)").matches)) return;
      event.preventDefault();
      cancelAutoFocus();
      const bounds = scroll.getBoundingClientRect();
      setZoomTo(zoom + (event.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP), {
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      });
    }, { passive: false });
    scroll?.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch" && event.button !== 0) return;
      scroll.classList.add("is-manipulating");
      if (event.pointerType === "touch") {
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (pointers.size >= 2) {
          cancelAutoFocus();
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
            focusCancelled: false,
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
          focusCancelled: false,
          targetWasButton: Boolean(event.target.closest("button")),
        };
      }
      if (!event.target.closest("button") && scroll.setPointerCapture
        && (event.pointerType !== "touch" || fullZoomActive())) {
        scroll.setPointerCapture(event.pointerId);
      }
    });
    scroll?.addEventListener("pointermove", (event) => {
      if (event.pointerType === "touch" && !fullZoomActive() && pointers.size < 2) {
        if (!drag || drag.pointerId !== event.pointerId) return;
        const deltaX = event.clientX - drag.x;
        const deltaY = event.clientY - drag.y;
        if (Math.hypot(deltaX, deltaY) <= 4 || Math.abs(deltaY) >= Math.abs(deltaX)) return;
        if (!drag.focusCancelled) {
          cancelAutoFocus();
          drag.focusCancelled = true;
        }
        drag.moved = true;
        scroll.classList.add("is-dragging");
        panX = clampPan(drag.panX + deltaX, "x", CAMERA_PADDING, true);
        panY = drag.panY;
        syncCamera();
        return;
      }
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
            panX = clampPan(centerX - initialX * zoom, "x", CAMERA_PADDING, true);
            panY = clampPan(centerY - initialY * zoom, "y", CAMERA_PADDING, true);
            syncCamera();
          }
          return;
        }
      }
      if (event.pointerType === "touch" && !fullZoomActive()) return;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const deltaX = event.clientX - drag.x;
      const deltaY = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(deltaX, deltaY) <= 4) return;
      if (!drag.focusCancelled) {
        cancelAutoFocus();
        drag.focusCancelled = true;
      }
      drag.moved = true;
      scroll.classList.add("is-dragging");
      panX = clampPan(drag.panX + deltaX, "x", CAMERA_PADDING, true);
      panY = clampPan(drag.panY + deltaY, "y", CAMERA_PADDING, true);
      syncCamera();
      event.preventDefault();
    });
    const stopDrag = (event) => {
      if (event.pointerType === "touch") {
        const endedDrag = drag?.pointerId === event.pointerId ? drag : null;
        pointers.delete(event.pointerId);
        if (pointers.size < 2) pinch = null;
        if (event.type === "pointerup" && endedDrag && !endedDrag.moved && !endedDrag.targetWasButton) {
          const now = Date.now();
          if (lastTap && now - lastTap.time < 320
            && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 24) {
            setZoomTo(1);
            scheduleCenter();
            lastTap = null;
          } else {
            lastTap = { time: now, x: event.clientX, y: event.clientY };
          }
        }
      }
      if (drag?.pointerId === event.pointerId && drag.moved) {
        suppressedDragClick = { expiresAt: Date.now() + 80, x: event.clientX, y: event.clientY };
      }
      if (drag?.pointerId === event.pointerId) drag = null;
      scroll?.classList.remove("is-dragging");
      if (!pointers.size) scroll?.classList.remove("is-manipulating");
    };
    scroll?.addEventListener("pointerup", stopDrag);
    scroll?.addEventListener("pointercancel", stopDrag);
    scroll?.addEventListener("lostpointercapture", stopDrag);
    scroll?.addEventListener("dblclick", (event) => {
      if (event.target.closest("button")) return;
      setZoomTo(1);
      scheduleCenter();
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
    return { render, center: centerCurrent, fit, setZoom };
  }

  window.BookPcbTree = { create };
})();
