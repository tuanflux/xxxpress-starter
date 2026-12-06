#!/usr/bin/env node

import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_BASE_URL = "http://localhost:8787";

function parseArgs(args) {
  let target = "both";
  let headed = false;
  let forceHeadless = false;
  let baseUrl = process.env.CHESSPRESS_BASE_URL || DEFAULT_BASE_URL;
  let timestampOptionUsed = false;
  let timestamp = null;
  let outDir = null;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      return { help: true };
    }
    if (arg === "--headed" || arg === "--headful") {
      headed = true;
      continue;
    }
    if (arg === "--headless") {
      forceHeadless = true;
      continue;
    }

    const option = arg.startsWith("--") ? arg.slice(2).split("=", 1)[0] : "";
    if (option === "timestamp") {
      timestampOptionUsed = true;
      const equalsAt = arg.indexOf("=");
      if (equalsAt >= 0) timestamp = arg.slice(equalsAt + 1);
      continue;
    }

    if (option === "target" || option === "mode" || option === "base-url" || option === "out-dir") {
      const equalsAt = arg.indexOf("=");
      let value = equalsAt >= 0 ? arg.slice(equalsAt + 1) : args[index + 1];
      if (equalsAt < 0) index += 1;
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for --${option}`);
      }
      if (option === "base-url") {
        baseUrl = value;
      } else if (option === "out-dir") {
        outDir = value;
      } else {
        target = value.toLowerCase();
      }
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  if (!["mobile", "desktop", "both"].includes(target)) {
    throw new Error(`Invalid target "${target}". Use mobile, desktop, or both.`);
  }
  if (outDir && timestampOptionUsed) {
    throw new Error("Use either --timestamp or --out-dir, not both.");
  }
  if (timestamp !== null && !isValidTimestamp(timestamp)) {
    throw new Error(`Invalid timestamp "${timestamp}". Use YYYYMMDD_HHmmss.`);
  }

  let parsedBaseUrl;
  try {
    parsedBaseUrl = new URL(baseUrl).origin;
  } catch {
    throw new Error(`Invalid base URL: ${baseUrl}`);
  }

  return {
    help: false,
    targets: target === "both" ? ["mobile", "desktop"] : [target],
    headless: forceHeadless || !headed,
    baseUrl: parsedBaseUrl,
    timestamp,
    timestampOptionUsed,
    outDir,
  };
}

function formatTimestamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function isValidTimestamp(value) {
  if (!/^\d{8}_\d{6}$/u.test(value)) return false;
  const [datePart, timePart] = value.split("_");
  const date = new Date(
    Number(datePart.slice(0, 4)),
    Number(datePart.slice(4, 6)) - 1,
    Number(datePart.slice(6, 8)),
    Number(timePart.slice(0, 2)),
    Number(timePart.slice(2, 4)),
    Number(timePart.slice(4, 6)),
  );
  return formatTimestamp(date) === value;
}

async function createOutputDirectory(options) {
  if (options.outDir) {
    const outputDirectory = path.resolve(SCRIPT_DIR, options.outDir);
    const relative = path.relative(SCRIPT_DIR, outputDirectory);
    if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
      throw new Error("--out-dir must point to a new directory inside scripts/.");
    }
    await mkdir(path.dirname(outputDirectory), { recursive: true });
    await mkdir(outputDirectory);
    return outputDirectory;
  }

  const explicitTimestamp = options.timestamp !== null;
  const date = explicitTimestamp ? (() => {
    const value = options.timestamp;
    const [datePart, timePart] = value.split("_");
    return new Date(
      Number(datePart.slice(0, 4)),
      Number(datePart.slice(4, 6)) - 1,
      Number(datePart.slice(6, 8)),
      Number(timePart.slice(0, 2)),
      Number(timePart.slice(2, 4)),
      Number(timePart.slice(4, 6)),
    );
  })() : new Date();

  for (;;) {
    const outputDirectory = path.join(SCRIPT_DIR, formatTimestamp(date));
    try {
      await mkdir(outputDirectory);
      return outputDirectory;
    } catch (error) {
      if (error.code !== "EEXIST" || explicitTimestamp) throw error;
      date.setSeconds(date.getSeconds() + 1);
    }
  }
}

function printHelp() {
  console.log(`Usage: node scripts/check_mobile_ui.mjs [options]

Options:
  --target, --mode <mobile|desktop|both>  Test target (default: both)
  --headed, --headful                     Show the browser window
  --headless                              Force headless mode
  --base-url <url>                        App URL (default: http://localhost:8787)
  --timestamp[=YYYYMMDD_HHmmss]           Save screenshots under scripts/<timestamp>/
  --out-dir <path>                        Save screenshots under a new scripts/<path>/ directory
  --help                                  Show this help

Examples:
  node scripts/check_mobile_ui.mjs
  node scripts/check_mobile_ui.mjs --target mobile
  node scripts/check_mobile_ui.mjs --mode=desktop --headed
  node scripts/check_mobile_ui.mjs --target both --headless`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function verifyPcbPngExport(page, outputDirectory) {
  const before = await page.evaluate(() => {
    const canvas = document.querySelector("#bookPcbCanvas");
    const scroll = document.querySelector("#bookPcbScroll");
    return {
      zoom: document.querySelector("#bookPcbZoomLevel")?.textContent,
      panX: canvas?.style.getPropertyValue("--book-pcb-pan-x"),
      panY: canvas?.style.getPropertyValue("--book-pcb-pan-y"),
      liveChoiceCount: canvas?.querySelectorAll(".book-pcb-choice").length || 0,
      contentLength: canvas?.innerHTML.length || 0,
      scrollLeft: scroll?.scrollLeft || 0,
      scrollTop: scroll?.scrollTop || 0,
    };
  });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.locator("#bookPcbExport").click(),
  ]);
  const file = await download.path();
  assert(file, "The PNG download did not produce a local file.");
  const image = await readFile(file);
  assert(image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    "The exported file is not a valid PNG.");
  const width = image.readUInt32BE(16);
  const height = image.readUInt32BE(20);
  const suggestedFilename = download.suggestedFilename();
  assert(/so-do-bien-tran-.+-.+-\d{8}_\d{6}\.png$/u.test(suggestedFilename),
    `The PNG filename is missing the game name/slug or timestamp: ${suggestedFilename}`);
  assert(width > 0 && height > 0 && width <= 16000 && height <= 16000 && width * height <= 40000000,
    `The exported PNG dimensions exceed the safe output limits: ${width}x${height}`);
  const styleSamples = JSON.parse(await page.locator("#bookPcbExport").getAttribute("data-export-style-samples") || "{}");
  assert(styleSamples.regular && styleSamples.branch,
    "The export did not include both ordinary-move and branch-node style samples.");
  const rasterStyles = await page.evaluate(async ({ base64, samples }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 5;
    canvas.height = 5;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const inspect = (sample) => {
      context.clearRect(0, 0, 5, 5);
      context.drawImage(image, sample.x - 2, sample.y - 2, 5, 5, 0, 0, 5, 5);
      const pixels = context.getImageData(0, 0, 5, 5).data;
      const target = sample.color.match(/[0-9a-f]{2}/giu).map((part) => Number.parseInt(part, 16));
      let exactColorPixels = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index] === target[0] && pixels[index + 1] === target[1]
          && pixels[index + 2] === target[2] && pixels[index + 3] === 255) exactColorPixels += 1;
      }
      return exactColorPixels;
    };
    context.drawImage(image, 0, 0, 5, 5, 0, 0, 5, 5);
    const background = [...context.getImageData(1, 1, 1, 1).data];
    return {
      background,
      regularPixels: inspect(samples.regular),
      branchPixels: inspect(samples.branch),
    };
  }, { base64: image.toString("base64"), samples: styleSamples });
  assert(rasterStyles.background[0] >= 250 && rasterStyles.background[1] >= 250
    && rasterStyles.background[2] >= 250 && rasterStyles.background[3] === 255,
  `The exported PNG background is not white: ${JSON.stringify(rasterStyles.background)}`);
  assert(rasterStyles.regularPixels > 0 && rasterStyles.branchPixels > rasterStyles.regularPixels,
    `The PNG does not clearly distinguish thin dark move borders from thicker branch accents: ${JSON.stringify(rasterStyles)}`);
  const after = await page.evaluate(() => {
    const canvas = document.querySelector("#bookPcbCanvas");
    const scroll = document.querySelector("#bookPcbScroll");
    return {
      zoom: document.querySelector("#bookPcbZoomLevel")?.textContent,
      panX: canvas?.style.getPropertyValue("--book-pcb-pan-x"),
      panY: canvas?.style.getPropertyValue("--book-pcb-pan-y"),
      liveChoiceCount: canvas?.querySelectorAll(".book-pcb-choice").length || 0,
      contentLength: canvas?.innerHTML.length || 0,
      scrollLeft: scroll?.scrollLeft || 0,
      scrollTop: scroll?.scrollTop || 0,
    };
  });
  assert(JSON.stringify(after) === JSON.stringify(before),
    `PNG export changed the live PCB viewport or rendered content: ${JSON.stringify({ before, after })}`);
  const moveCount = Number(await page.locator("#bookPcbExport").getAttribute("data-export-move-count"));
  assert(moveCount > before.liveChoiceCount,
    `The PNG export did not expand the full move tree (${moveCount} exported moves vs ${before.liveChoiceCount} live junction cards).`);
  await copyFile(file, path.join(outputDirectory, "book-full-variation-export.png"));
  return `${moveCount} moves, ${width}x${height}px, ${suggestedFilename}`;
}

async function launchBrowser(headless) {
  try {
    return await chromium.launch({ headless });
  } catch (bundledError) {
    try {
      const browser = await chromium.launch({ headless, channel: "chrome" });
      console.warn("Playwright Chromium is unavailable; using installed Chrome.");
      return browser;
    } catch (chromeError) {
      throw new Error(
        `Could not launch Playwright Chromium or installed Chrome. Run "npx playwright install chromium".\n${bundledError.message}\n${chromeError.message}`,
      );
    }
  }
}

function attachDiagnostics(page, diagnostics) {
  page.on("pageerror", (error) => {
    diagnostics.pageErrors.push({ message: error.message, stack: error.stack || "" });
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    diagnostics.consoleErrors.push({
      message: message.text(),
      location: message.location(),
    });
  });
  page.on("response", (response) => {
    if (response.status() < 400) return;
    diagnostics.httpErrors.push({
      status: response.status(),
      method: response.request().method(),
      url: response.url(),
    });
  });
}

async function fetchJsonInPage(page, url) {
  const result = await page.evaluate(async (resourceUrl) => {
    const response = await fetch(resourceUrl);
    let body;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }, url);
  assert(result.status >= 200 && result.status < 300, `GET ${url} returned HTTP ${result.status}`);
  assert(result.body && typeof result.body === "object", `GET ${url} did not return JSON`);
  return result.body;
}

async function discoverBook(page) {
  const catalog = await fetchJsonInPage(page, "/api/ky-pho");
  const books = Array.isArray(catalog.books) ? catalog.books : [];
  assert(books.length > 0, "The Book catalog is empty.");

  const preferred = books.find((book) => /phao dau/i.test(book.title || "") || book.slug === "phao-dau");
  const candidates = preferred
    ? [preferred, ...books.filter((book) => book.slug !== preferred.slug)]
    : books;

  for (const book of candidates) {
    const chapter = book.chapters?.[0];
    if (!chapter?.slug) continue;
    const detail = await fetchJsonInPage(
      page,
      `/api/ky-pho/${encodeURIComponent(book.slug)}/${encodeURIComponent(chapter.slug)}`,
    );
    const game = (detail.games || []).find((item) => item.hasVariations);
    if (game) return { book, chapter, game };
  }

  throw new Error("No first chapter containing a game with variations was found in the Book catalog.");
}

async function openPcbRegressionGame(page, baseUrl) {
  const catalog = await fetchJsonInPage(page, "/api/ky-pho");
  const book = (catalog.books || []).find((item) => item.slug === "cam-nang-tan-cuoc");
  assert(book, "The Cẩm nang tàn cuộc Book is missing from the catalog.");
  const chapter = (book.chapters || []).find((item) => item.slug === "16-song-xe");
  assert(chapter, "The Song Xe chapter is missing from Cẩm nang tàn cuộc.");
  const detail = await fetchJsonInPage(
    page,
    `/api/ky-pho/${encodeURIComponent(book.slug)}/${encodeURIComponent(chapter.slug)}`,
  );
  const game = (detail.games || []).find((item) => /^VÁN 288\b/iu.test(item.title || "") && item.hasVariations);
  assert(game, "The live Ván 288 game with variations is missing from the Song Xe chapter.");
  const route = `#/ky-pho/${encodeURIComponent(book.slug)}/${encodeURIComponent(chapter.slug)}/games/${encodeURIComponent(game.slug)}`;
  await page.goto(`${baseUrl}/${route}`, { waitUntil: "networkidle" });
  await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
  await page.waitForFunction(() => /^VÁN 288\b/iu.test(document.querySelector("#gameTitle")?.textContent?.trim() || ""), null, { timeout: 20000 });
  await page.locator("#bookPcbOverlay").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForFunction(() => {
    const canvas = document.querySelector("#bookPcbCanvas");
    const choice = canvas?.querySelector('.book-pcb-choice[data-pcb-branch="3"][data-pcb-global-ply="1"] strong');
    return canvas?.dataset.cameraReady === "true" && choice?.textContent.trim() === "車8.3";
  }, null, { timeout: 10000 });
  await page.waitForTimeout(240);
  return { book, chapter, game };
}

async function pinchPcb(page, initialDistance, finalDistance) {
  await page.locator("#bookPcbScroll").evaluate((element, distances) => {
    element.setPointerCapture = () => {};
    const bounds = element.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + bounds.height / 2;
    const dispatch = (type, pointerId, clientX) => element.dispatchEvent(new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId,
      pointerType: "touch",
      isPrimary: pointerId === 11,
      clientX,
      clientY: y,
      buttons: type === "pointerup" ? 0 : 1,
    }));
    dispatch("pointerdown", 11, x - distances.initialDistance / 2);
    dispatch("pointerdown", 12, x + distances.initialDistance / 2);
    dispatch("pointermove", 11, x - distances.finalDistance / 2);
    dispatch("pointermove", 12, x + distances.finalDistance / 2);
    dispatch("pointerup", 11, x - distances.finalDistance / 2);
    dispatch("pointerup", 12, x + distances.finalDistance / 2);
  }, { initialDistance, finalDistance });
}

async function openEmptyRootPcbGame(page, baseUrl, ordinal) {
  const detail = await fetchJsonInPage(page, "/api/ky-pho/cam-nang-tan-cuoc/16-song-xe");
  const game = detail.games?.[ordinal - 1];
  assert(game && !game.hasVariations, `Song Xe game ${ordinal} should have no variations for the empty-root PCB regression.`);
  const route = `#/ky-pho/cam-nang-tan-cuoc/16-song-xe/games/${encodeURIComponent(game.slug)}`;
  await page.goto(`${baseUrl}/${route}`, { waitUntil: "networkidle" });
  await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
  await page.waitForFunction((title) => document.querySelector("#gameTitle")?.textContent?.trim() === title,
    game.title.trim(), { timeout: 20000 });
  await page.waitForFunction(() => {
    const canvas = document.querySelector("#bookPcbCanvas");
    return canvas?.dataset.cameraReady === "true"
      && canvas.querySelector("[data-pcb-start]")
      && canvas.querySelector("[data-pcb-leaf-branch]");
  }, null, { timeout: 10000 });
  return game;
}

async function openNestedVariationRegressionGame(page, baseUrl) {
  const bookSlug = "cam-nang-tan-cuoc";
  const chapterSlug = "01-chot";
  const detail = await fetchJsonInPage(
    page,
    `/api/ky-pho/${encodeURIComponent(bookSlug)}/${encodeURIComponent(chapterSlug)}`,
  );
  const game = (detail.games || []).find((item) => item.slug === "cam-nang-tan-cuoc-01-chot-0001");
  assert(game, "Ván 1 with the nested Nhánh 2 variation is missing from 01 Chốt.");
  const route = `#/ky-pho/${encodeURIComponent(bookSlug)}/${encodeURIComponent(chapterSlug)}/games/${encodeURIComponent(game.slug)}`;
  await page.goto(`${baseUrl}/${route}`, { waitUntil: "networkidle" });
  await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
  await page.waitForFunction(() => /^VÁN 1\b/iu.test(document.querySelector("#gameTitle")?.textContent?.trim() || ""), null, { timeout: 20000 });
  await page.locator("#bookPcbOverlay").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForFunction(() => {
    const canvas = document.querySelector("#bookPcbCanvas");
    const choice = canvas?.querySelector('.book-pcb-choice[data-pcb-branch="2"][data-pcb-global-ply="13"] strong');
    return canvas?.dataset.cameraReady === "true" && choice?.textContent.trim() === "士5.4";
  }, null, { timeout: 10000 });
  await page.waitForTimeout(240);
  return { game };
}

async function inspectPcbTopology(page) {
  return page.locator("#bookPcbCanvas").evaluate((canvas) => {
    const chips = [...canvas.querySelectorAll(".book-pcb-choice, .book-pcb-leaf")];
    const scroll = document.querySelector("#bookPcbScroll");
    const overlaps = [];
    for (let first = 0; first < chips.length; first += 1) {
      const a = chips[first].getBoundingClientRect();
      for (let second = first + 1; second < chips.length; second += 1) {
        const b = chips[second].getBoundingClientRect();
        if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) {
          overlaps.push({
            first: chips[first].dataset.pcbBranch ?? chips[first].dataset.pcbLeafBranch,
            second: chips[second].dataset.pcbBranch ?? chips[second].dataset.pcbLeafBranch,
          });
        }
      }
    }
    const obstacles = chips.map((element) => ({ element, rect: element.getBoundingClientRect() }));
    const pathPoints = (path) => {
      const length = path.getTotalLength();
      const matrix = path.getScreenCTM();
      if (!matrix || !length) return [];
      const steps = Math.max(1, Math.ceil(length / 2));
      return Array.from({ length: steps + 1 }, (_, index) => {
        const point = path.getPointAtLength(length * index / steps);
        const screenPoint = new DOMPoint(point.x, point.y).matrixTransform(matrix);
        return { x: screenPoint.x, y: screenPoint.y };
      });
    };
    const isInside = (point, rect, padding = 2) => point.x > rect.left - padding
      && point.x < rect.right + padding
      && point.y > rect.top - padding
      && point.y < rect.bottom + padding;
    const routeKeepOutCrossings = (path) => {
      const points = pathPoints(path);
      if (!points.length) return [];
      const endpointAllowance = obstacles.filter(({ rect }) =>
        [points[0], points[points.length - 1]].some((point) =>
          point.x >= rect.left - 2 && point.x <= rect.right + 2
          && point.y >= rect.top - 2 && point.y <= rect.bottom + 2,
        ),
      );
      return obstacles.filter(({ element, rect }) => !endpointAllowance.some((item) => item.element === element)
        && points.some((point) => isInside(point, rect))).map(({ element }) => ({
        branch: element.dataset.pcbBranch ?? element.dataset.pcbLeafBranch,
        label: element.querySelector("strong")?.textContent.trim() || "⚑",
        rect: {
          left: element.getBoundingClientRect().left,
          right: element.getBoundingClientRect().right,
          top: element.getBoundingClientRect().top,
          bottom: element.getBoundingClientRect().bottom,
        },
        path: path.getAttribute("d"),
      }));
    };
    const sampledRoutes = [...canvas.querySelectorAll(".book-pcb-trace:not(.is-active) path")].map((path) => {
      const length = path.getTotalLength();
      const matrix = path.getScreenCTM();
      const steps = Math.max(1, Math.ceil(length / 8));
      const points = matrix ? Array.from({ length: steps + 1 }, (_, index) => {
        const point = path.getPointAtLength(length * index / steps);
        const screenPoint = new DOMPoint(point.x, point.y).matrixTransform(matrix);
        return { x: screenPoint.x, y: screenPoint.y };
      }) : [];
      return {
        branch: path.closest("[data-pcb-branch]")?.dataset.pcbBranch || "0",
        points,
        bounds: points.reduce((rect, point) => ({
          left: Math.min(rect.left, point.x),
          right: Math.max(rect.right, point.x),
          top: Math.min(rect.top, point.y),
          bottom: Math.max(rect.bottom, point.y),
        }), { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity }),
      };
    }).filter((route) => route.points.length > 1);
    const routeCrossings = [];
    const cross = (a, b) => a.x * b.y - a.y * b.x;
    for (let first = 0; first < sampledRoutes.length; first += 1) {
      const a = sampledRoutes[first];
      for (let second = first + 1; second < sampledRoutes.length; second += 1) {
        const b = sampledRoutes[second];
        if (a.branch === b.branch
          || a.bounds.right <= b.bounds.left || b.bounds.right <= a.bounds.left
          || a.bounds.bottom <= b.bounds.top || b.bounds.bottom <= a.bounds.top) continue;
        for (let aIndex = 1; aIndex < a.points.length; aIndex += 1) {
          const a0 = a.points[aIndex - 1];
          const a1 = a.points[aIndex];
          for (let bIndex = 1; bIndex < b.points.length; bIndex += 1) {
            const b0 = b.points[bIndex - 1];
            const b1 = b.points[bIndex];
            const r = { x: a1.x - a0.x, y: a1.y - a0.y };
            const s = { x: b1.x - b0.x, y: b1.y - b0.y };
            const denominator = cross(r, s);
            if (Math.abs(denominator) < 0.01) continue;
            const q = { x: b0.x - a0.x, y: b0.y - a0.y };
            const t = cross(q, s) / denominator;
            const u = cross(q, r) / denominator;
            if (t <= 0.03 || t >= 0.97 || u <= 0.03 || u >= 0.97) continue;
            routeCrossings.push({
              branches: [a.branch, b.branch],
              point: { x: a0.x + t * r.x, y: a0.y + t * r.y },
            });
            if (routeCrossings.length >= 24) break;
          }
          if (routeCrossings.length >= 24) break;
        }
        if (routeCrossings.length >= 24) break;
      }
      if (routeCrossings.length >= 24) break;
    }
    const viaElements = [...canvas.querySelectorAll(".book-pcb-via")];
    const viaDetails = viaElements.map((via) => {
      const point = new DOMPoint(Number(via.getAttribute("cx")), Number(via.getAttribute("cy")))
        .matrixTransform(via.ownerSVGElement.getScreenCTM());
      const style = getComputedStyle(via);
      return {
        type: via.dataset.pcbVia,
        roles: (via.dataset.pcbViaRoles || via.dataset.pcbVia || "").split(/\s+/u),
        branch: via.dataset.pcbBranch,
        ply: via.dataset.pcbGlobalPly,
        x: point.x,
        y: point.y,
        radius: Number(via.getAttribute("r")),
        visible: style.visibility !== "hidden" && style.display !== "none"
          && Number(style.opacity) > 0 && style.stroke !== "none" && Number.parseFloat(style.strokeWidth) > 0,
      };
    });
    const orientation = canvas.dataset.orientation;
    const vertical = orientation === "vertical";
    const start = canvas.querySelector("[data-pcb-start]");
    const startRect = start?.getBoundingClientRect();
    const startOutput = viaDetails.find((via) => via.roles.includes("start-output"));
    const startOutputAligned = Boolean(startOutput && startRect && (vertical
      ? Math.abs(startOutput.x - (startRect.left + startRect.width / 2)) <= 2.5
        && Math.abs(startOutput.y - startRect.bottom) <= 2.5
      : Math.abs(startOutput.x - startRect.right) <= 2.5
        && Math.abs(startOutput.y - (startRect.top + startRect.height / 2)) <= 2.5));
    const viasBehindStart = startRect ? viaDetails.filter((via) => vertical
      ? via.y < startRect.bottom - 1
      : via.x < startRect.right - 1).map((via) => ({ type: via.type, x: via.x, y: via.y })) : [];
    const startBoxCrossings = startRect ? [...canvas.querySelectorAll(".book-pcb-trace path")]
      .filter((path) => pathPoints(path).some((point) => point.x > startRect.left + 0.5
        && point.x < startRect.right - 0.5
        && point.y > startRect.top + 0.5
        && point.y < startRect.bottom - 0.5))
      .map((path) => path.getAttribute("d")) : [];
    const firstChoice = chips.filter((element) => element.matches(".book-pcb-choice"))
      .sort((a, b) => Number(a.dataset.pcbGlobalPly) - Number(b.dataset.pcbGlobalPly))[0];
    const firstChoiceRect = firstChoice?.getBoundingClientRect();
    const firstChoiceGap = firstChoiceRect && startRect
      ? vertical ? firstChoiceRect.top - startRect.bottom : firstChoiceRect.left - startRect.right
      : null;
    const firstChoiceLength = firstChoiceRect ? vertical ? firstChoiceRect.height : firstChoiceRect.width : null;
    let minimumViaCenterSpacing = Infinity;
    let closestViaPair = null;
    for (let first = 0; first < viaDetails.length; first += 1) {
      for (let second = first + 1; second < viaDetails.length; second += 1) {
        const distance = Math.hypot(viaDetails[first].x - viaDetails[second].x, viaDetails[first].y - viaDetails[second].y);
        if (distance < minimumViaCenterSpacing) {
          minimumViaCenterSpacing = distance;
          closestViaPair = [viaDetails[first], viaDetails[second]];
        }
      }
    }
    const terminalGaps = [...canvas.querySelectorAll(".book-pcb-leaf")].flatMap((leaf) => {
      const branch = leaf.dataset.pcbLeafBranch;
      const choices = [...canvas.querySelectorAll(".book-pcb-choice")]
        .filter((choice) => choice.dataset.pcbBranch === branch)
        .sort((a, b) => Number(b.dataset.pcbGlobalPly) - Number(a.dataset.pcbGlobalPly));
      const lastChoice = choices[0];
      if (!lastChoice) return [];
      const choiceRect = lastChoice.getBoundingClientRect();
      const leafRect = leaf.getBoundingClientRect();
      const gap = vertical ? leafRect.top - choiceRect.bottom : leafRect.left - choiceRect.right;
      const length = vertical ? choiceRect.height : choiceRect.width;
      return [{ branch, gap, length, ratio: gap / length }];
    });
    const viaCoverage = chips.filter((element) => element.matches(".book-pcb-choice")).every((element) => {
      const rect = element.getBoundingClientRect();
      const branch = element.dataset.pcbBranch;
      const ply = element.dataset.pcbGlobalPly;
      const input = viaDetails.find((via) => via.roles.includes("choice-input") && via.branch === branch && via.ply === ply);
      const output = viaDetails.find((via) => via.roles.includes("choice-output") && via.branch === branch && via.ply === ply);
      if (!input || !output) return false;
      const expected = orientation === "vertical"
        ? { input: { x: (rect.left + rect.right) / 2, y: rect.top }, output: { x: (rect.left + rect.right) / 2, y: rect.bottom } }
        : { input: { x: rect.left, y: (rect.top + rect.bottom) / 2 }, output: { x: rect.right, y: (rect.top + rect.bottom) / 2 } };
      return Math.hypot(input.x - expected.input.x, input.y - expected.input.y) <= 2.5
        && Math.hypot(output.x - expected.output.x, output.y - expected.output.y) <= 2.5;
    });
    const activePaths = [...canvas.querySelectorAll('.book-pcb-trace.is-active[data-pcb-branch="3"] path')];
    const activeRouteCrossings = activePaths.flatMap(routeKeepOutCrossings);
    const allRouteCrossings = [...canvas.querySelectorAll(".book-pcb-trace path")].flatMap(routeKeepOutCrossings);
    const branchIds = new Set(["0", ...[...canvas.querySelectorAll(".book-pcb-choice")].map((choice) => choice.dataset.pcbBranch)]);
    const clippedLabels = [...canvas.querySelectorAll(".book-pcb-choice")].filter((choice) => {
      const label = choice.querySelector("strong");
      return choice.scrollWidth > choice.clientWidth
        || (label && label.scrollWidth > label.clientWidth)
        || `${choice.textContent} ${label?.textContent || ""}`.includes("...");
    }).map((choice) => choice.textContent.trim());
    const plyLabels = [...canvas.querySelectorAll(".book-pcb-ply-label")].map((label) => {
      const choice = [...canvas.querySelectorAll(".book-pcb-choice")].find((item) =>
        item.dataset.pcbBranch === label.dataset.pcbBranch
        && item.dataset.pcbGlobalPly === label.dataset.pcbGlobalPly,
      );
      if (!choice) return { branch: label.dataset.pcbBranch, ply: label.dataset.pcbGlobalPly, missingChoice: true };
      const labelRect = label.getBoundingClientRect();
      const choiceRect = choice.getBoundingClientRect();
      const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      return {
        branch: label.dataset.pcbBranch,
        ply: label.dataset.pcbGlobalPly,
        number: label.textContent.trim(),
        outsideCard: !overlaps(labelRect, choiceRect),
        overlapsTrace: [...canvas.querySelectorAll(".book-pcb-trace path")]
          .some((path) => pathPoints(path).some((point) => isInside(point, labelRect, 0))),
        overlapsVia: viaDetails.some((via) => via.x >= labelRect.left && via.x <= labelRect.right
          && via.y >= labelRect.top && via.y <= labelRect.bottom),
        activeMatches: label.classList.contains("is-active") === choice.classList.contains("is-active"),
        active: label.classList.contains("is-active"),
      };
    });
    const zoom = Number(canvas.style.getPropertyValue("--book-pcb-zoom") || 1);
    const panX = Number.parseFloat(canvas.style.getPropertyValue("--book-pcb-pan-x") || "0");
    const panY = Number.parseFloat(canvas.style.getPropertyValue("--book-pcb-pan-y") || "0");
    const scrollRect = scroll?.getBoundingClientRect();
    const startBounds = start?.getBoundingClientRect();
    const mainMin = Number(canvas.dataset[vertical ? "contentMinY" : "contentMinX"]);
    const mainMax = Number(canvas.dataset[vertical ? "contentMaxY" : "contentMaxX"]);
    const crossMin = Number(canvas.dataset[vertical ? "contentMinX" : "contentMinY"]);
    const crossMax = Number(canvas.dataset[vertical ? "contentMaxX" : "contentMaxY"]);
    const mainViewport = vertical ? scroll?.clientHeight || 0 : scroll?.clientWidth || 0;
    const embeddedPadding = orientation === "horizontal" && scroll
      ? Number.parseFloat(getComputedStyle(scroll).paddingBottom) || 0
      : 0;
    const crossViewport = vertical
      ? scroll?.clientWidth || 0
      : Math.max(0, (scroll?.clientHeight || 0) - embeddedPadding);
    const mainPan = vertical ? panY : panX;
    const crossPan = vertical ? panX : panY;
    const startLeading = startBounds && scrollRect
      ? (vertical
        ? startBounds.top - scrollRect.top - (scroll?.clientTop || 0)
        : startBounds.left - scrollRect.left - (scroll?.clientLeft || 0))
      : null;
    const activeChoice = canvas.querySelector(".book-pcb-choice.is-current");
    const activeRect = activeChoice?.getBoundingClientRect();
    const adaptivePaths = [...canvas.querySelectorAll('.book-pcb-trace[data-pcb-trace="junction"]:not(.is-active) path')];
    const adaptiveAngles = adaptivePaths.flatMap((path) => {
      const points = pathPoints(path);
      return points.slice(1).flatMap((point, index) => {
        const previous = points[index];
        const dx = Math.abs(point.x - previous.x);
        const dy = Math.abs(point.y - previous.y);
        if (dx < 1 || dy < 1) return [];
        const angle = Math.atan2(dx, dy) * 180 / Math.PI;
        return angle >= 24 && angle <= 61 ? [angle] : [];
      });
    });
    const camera = {
      currentPly: Number(canvas.dataset.currentGlobalPly || 0),
      zoom,
      startVisible: Boolean(startBounds && scrollRect
        && startBounds.left >= scrollRect.left + (scroll?.clientLeft || 0)
        && startBounds.right <= scrollRect.left + (scroll?.clientLeft || 0) + (scroll?.clientWidth || 0)
        && startBounds.top >= scrollRect.top + (scroll?.clientTop || 0)
        && startBounds.bottom <= scrollRect.top + (scroll?.clientTop || 0) + (scroll?.clientHeight || 0)),
      startLeading,
      mainSpan: (mainMax - mainMin) * zoom,
      mainViewport,
      mainCenterError: Math.abs(mainPan + (mainMin + mainMax) / 2 * zoom - mainViewport / 2),
      crossSpan: (crossMax - crossMin) * zoom,
      crossViewport,
      crossCenterError: Math.abs(crossPan + (crossMin + crossMax) / 2 * zoom - crossViewport / 2),
      focusMainError: Math.abs(mainPan + Number(canvas.dataset.focusMain) * zoom - mainViewport * 0.4),
      focusMainPosition: mainPan + Number(canvas.dataset.focusMain) * zoom,
      activeMainCenter: activeRect && scrollRect
        ? (vertical ? (activeRect.top + activeRect.bottom) / 2 - scrollRect.top : (activeRect.left + activeRect.right) / 2 - scrollRect.left)
        : null,
      activeFocusError: activeRect && scrollRect
        ? Math.abs((vertical ? (activeRect.top + activeRect.bottom) / 2 - scrollRect.top : (activeRect.left + activeRect.right) / 2 - scrollRect.left) - mainViewport * 0.4)
        : null,
      nativeScrollLeft: scroll?.scrollLeft || 0,
      activeVisible: Boolean(activeRect && scrollRect
        && activeRect.left >= scrollRect.left + (scroll?.clientLeft || 0)
        && activeRect.right <= scrollRect.left + (scroll?.clientLeft || 0) + (scroll?.clientWidth || 0)
        && activeRect.top >= scrollRect.top + (scroll?.clientTop || 0)
        && activeRect.bottom <= scrollRect.top + (scroll?.clientTop || 0) + (scroll?.clientHeight || 0)),
      activeMainLeading: activeRect && scrollRect
        ? (vertical ? activeRect.top - scrollRect.top : activeRect.left - scrollRect.left)
        : null,
      activeMainTrailing: activeRect && scrollRect
        ? (vertical ? activeRect.bottom - scrollRect.top : activeRect.right - scrollRect.left)
        : null,
      adaptiveAngleCount: adaptiveAngles.length,
      roundedAdaptivePathCount: adaptivePaths.filter((path) => /\bQ\s/u.test(path.getAttribute("d") || "")).length,
    };
    return {
      terminalBranches: [...canvas.querySelectorAll(".book-pcb-leaf")].map((leaf) => leaf.dataset.pcbLeafBranch).sort(),
      flagCount: canvas.querySelectorAll(".book-pcb-leaf .book-pcb-flag").length,
      branchCount: branchIds.size,
      overlaps,
      activeRouteBranches: activePaths.map((path) => path.closest("[data-pcb-branch]")?.dataset.pcbBranch),
      activeRouteCrossings,
      allRouteCrossings,
      routeCrossings,
      viaCount: viaElements.length,
      viaDetails,
      minimumViaCenterSpacing,
      closestViaPair,
      duplicateViaCoordinates: viaDetails.length - new Set(viaDetails.map((via) => `${via.x.toFixed(2)}:${via.y.toFixed(2)}`)).size,
      viaCoverage,
      startOutputAligned,
      viasBehindStart,
      startBoxCrossings,
      firstChoiceGap,
      firstChoiceLength,
      desktopDiagonalLengths: [...canvas.querySelectorAll(".book-pcb-trace path")].flatMap((path) => {
        const tokens = path.getAttribute("d")?.match(/[A-Za-z]|-?\d*\.?\d+(?:e[-+]?\d+)?/giu) || [];
        let command = "";
        let x = 0;
        let y = 0;
        const lengths = [];
        for (let index = 0; index < tokens.length;) {
          if (/^[A-Za-z]$/u.test(tokens[index])) command = tokens[index++];
          if (command === "M" || command === "L") {
            const nextX = Number(tokens[index++]);
            const nextY = Number(tokens[index++]);
            if (command === "L" && Math.abs(nextX - x) > 0.5 && Math.abs(nextY - y) > 0.5) {
              lengths.push(Math.hypot(nextX - x, nextY - y));
            }
            x = nextX;
            y = nextY;
            if (command === "M") command = "L";
          } else if (command === "Q") {
            index += 2;
            x = Number(tokens[index++]);
            y = Number(tokens[index++]);
          } else {
            break;
          }
        }
        return lengths;
      }),
      desktopRowClearances: (() => {
        if (orientation !== "vertical") return [];
        const rows = new Map();
        canvas.querySelectorAll(".book-pcb-choice").forEach((choice) => {
          const center = Number.parseFloat(choice.style.top);
          const row = rows.get(center) || { center, height: 0 };
          row.height = Math.max(row.height, choice.getBoundingClientRect().height);
          rows.set(center, row);
        });
        const ordered = [...rows.values()].sort((first, second) => first.center - second.center);
        return ordered.slice(1).map((row, index) =>
          row.center - ordered[index].center - Math.max(row.height, ordered[index].height));
      })(),
      crossLeading: crossPan + crossMin * zoom,
      crossTrailing: crossPan + crossMax * zoom,
      terminalGaps,
      activeViaCount: viaElements.filter((via) => via.classList.contains("is-active")).length,
      branchLabels: [...canvas.querySelectorAll(".book-pcb-choice")].map((choice) => ({
        branch: choice.dataset.pcbBranch,
        label: `${choice.dataset.pcbGlobalPly} ${choice.querySelector("strong")?.textContent.trim() || ""}`,
      })),
      plyLabels,
      clippedLabels,
      camera,
      minimumLaneClearance: (() => {
        const lanes = [...new Set([...canvas.querySelectorAll(".book-pcb-choice")]
          .map((choice) => Number.parseFloat(choice.style.top)))].sort((a, b) => a - b);
        return lanes.length > 1
          ? Math.min(...lanes.slice(1).map((lane, index) => lane - lanes[index])) - 34
          : null;
      })(),
      scrollWidth: scroll?.scrollWidth || 0,
      clientWidth: scroll?.clientWidth || 0,
      orientation,
    };
  });
}

function assertInitialPcbCamera(camera, target) {
  assert(camera?.startVisible, `${target} initial PCB view clips the Play terminal: ${JSON.stringify(camera)}`);
  if (camera.mainSpan > camera.mainViewport) {
    assert(camera.startLeading >= 14 && camera.startLeading <= 22,
      `${target} long PCB is not anchored near its leading edge: ${JSON.stringify(camera)}`);
  } else {
    assert(camera.mainCenterError <= 30,
      `${target} short PCB is not centered on its main axis: ${JSON.stringify(camera)}`);
  }

  if (camera.crossSpan <= camera.crossViewport - 48) {
    assert(camera.crossCenterError <= 30,
      `${target} PCB cross-axis content is not centered: ${JSON.stringify(camera)}`);
  }
}

function assertPcbPlyLabels(topology, target) {
  assert(topology.plyLabels.length > 0, `${target} PCB move-number labels are missing.`);
  assert(topology.plyLabels.every((label) => !label.missingChoice && label.number === label.ply && label.outsideCard
    && !label.overlapsTrace && !label.overlapsVia && label.activeMatches),
  `${target} PCB move-number labels are misplaced or not synchronized with their nodes: ${JSON.stringify(topology.plyLabels.filter((label) => label.missingChoice || label.number !== label.ply || !label.outsideCard || label.overlapsTrace || label.overlapsVia || !label.activeMatches))}`);
}

function assertFocusedPcbCamera(camera, target) {
  assert(camera?.activeVisible && camera.focusMainError <= 34 && camera.activeFocusError <= 34,
    `${target} focused node is clipped or outside the context-maximizing position: ${JSON.stringify(camera)}`);
}

function assertPcbEndpointGeometry(topology, target) {
  assert(topology.startOutputAligned && topology.viasBehindStart.length === 0 && topology.startBoxCrossings.length === 0,
    `${target} PCB output is not cleanly routed forward from the Play button: ${JSON.stringify({ aligned: topology.startOutputAligned, viasBehindStart: topology.viasBehindStart, crossings: topology.startBoxCrossings })}`);
  if (target.startsWith("Desktop")) {
    assert(topology.firstChoiceGap >= 40 && topology.firstChoiceGap <= 52,
      `${target} Play-to-first-node clearance is outside the compact desktop target: ${JSON.stringify({ gap: topology.firstChoiceGap })}`);
    assert(topology.desktopRowClearances.length > 0
      && topology.desktopRowClearances.every((gap) => gap >= 36 && gap <= 56),
    `${target} vertical row spacing is outside 36–56px: ${JSON.stringify(topology.desktopRowClearances)}`);
    assert(topology.desktopDiagonalLengths.length > 0
      && Math.max(...topology.desktopDiagonalLengths) <= 32,
    `${target} contains a diagonal trace longer than the 32px ceiling: ${JSON.stringify(topology.desktopDiagonalLengths)}`);
  } else {
    assert(topology.firstChoiceGap !== null && topology.firstChoiceGap + 1 >= topology.firstChoiceLength,
      `${target} PCB Play-to-first-node clearance is shorter than one move card: ${JSON.stringify({ gap: topology.firstChoiceGap, card: topology.firstChoiceLength })}`);
    if (topology.camera.currentPly === 0) {
      assert(topology.crossLeading >= -8 && topology.crossLeading <= 32
        && topology.crossTrailing <= topology.camera.crossViewport + 32,
      `${target} opening PCB leaves excessive vertical whitespace or clips its branch lanes: ${JSON.stringify({ leading: topology.crossLeading, trailing: topology.crossTrailing, viewport: topology.camera.crossViewport })}`);
    }
  }
  assert(topology.minimumViaCenterSpacing >= 23.8,
    `${target} PCB solder pads are clustered too closely: ${topology.minimumViaCenterSpacing}px between centers at ${topology.camera.zoom}x (${JSON.stringify(topology.closestViaPair)})`);
  assert(topology.terminalGaps.length > 0 && topology.terminalGaps.every(({ ratio }) => ratio >= 0.8 && ratio <= 1),
    `${target} PCB terminal tails are not a compact 0.8–1.0 card length: ${JSON.stringify(topology.terminalGaps)}`);
}

async function openBook(page, baseUrl) {
  const selection = await discoverBook(page);
  await page.goto(`${baseUrl}/#/ky-pho`, { waitUntil: "networkidle" });
  const card = page.locator(`.book-card[data-slug="${selection.book.slug}"]`);
  await card.waitFor({ state: "visible", timeout: 20000 });
  await card.click();
  await page.locator("#bookPage").waitFor({ state: "visible", timeout: 20000 });
  const chapterEntry = page.locator(".book-page-chapter:visible").filter({ hasText: selection.chapter.title }).first();
  if (!(await chapterEntry.evaluate((chapter) => chapter.open))) await chapterEntry.locator("summary").click();
  const gameLink = page.locator(`.book-page-game:visible[href$="/games/${selection.game.slug}"]`).first();
  await gameLink.waitFor({ state: "visible", timeout: 20000 });
  await gameLink.click();
  await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
  await page.waitForFunction(() => {
    const title = document.querySelector("#gameTitle")?.textContent?.trim();
    return title && title !== "Chưa chọn ván" && document.querySelector("#board")?.children.length > 0;
  }, null, { timeout: 20000 });
  return selection;
}

async function selectAnalyzedMatch(page, baseUrl) {
  const data = await fetchJsonInPage(page, "/api/matches?page=1&limit=20&sort=newest");
  const match = (data.items || []).find((item) => item.has_ai_analysis);
  assert(match?.slug, "No analyzed match was found on the first API page.");

  await page.goto(`${baseUrl}/#/van-co`, { waitUntil: "networkidle" });
  const card = page.locator(`article.match-card[data-slug="${match.slug}"]`);
  await card.waitFor({ state: "visible", timeout: 20000 });
  await card.click({ position: { x: 5, y: 5 } });
  await page.locator("#view-reader.is-match-viewer").waitFor({ state: "visible", timeout: 20000 });
  await page.waitForFunction(() => {
    const value = document.querySelector("#moveCounter")?.textContent?.trim();
    return value && value !== "0 / 0";
  }, null, { timeout: 20000 });
  return match;
}

async function assertNoHorizontalOverflow(page) {
  const widths = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  assert(
    widths.document <= widths.viewport && widths.body <= widths.viewport,
    `Horizontal overflow: viewport=${widths.viewport}px, document=${widths.document}px, body=${widths.body}px`,
  );
}

async function capture(page, outputDirectory, filename) {
  const filepath = path.join(outputDirectory, filename);
  await page.screenshot({ path: filepath, fullPage: false, animations: "disabled" });
  console.log(`  Screenshot: ${path.relative(ROOT, filepath)}`);
}

async function runStep(results, name, action) {
  try {
    const detail = await action();
    results.push({ name, status: "PASS", detail: detail || "" });
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ name, status: "FAIL", detail: message });
    console.error(`FAIL ${name} — ${message}`);
    return false;
  }
}

async function runMobile(page, outputDirectory, baseUrl, results) {
  let bookReady = false;
  bookReady = await runStep(results, "mobile Book default and breadcrumbs", async () => {
    const { book, chapter, game } = await openBook(page, baseUrl);
    const visibleTabs = await page.locator(".mobile-view-tabs [data-view-tab]").evaluateAll((buttons) =>
      buttons.filter((button) => {
        const rect = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return !button.hidden && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      }).map((button) => button.textContent.trim()),
    );
    assert(
      visibleTabs.join("|") === "Biến trận|Bình chú|Mục lục",
      `Expected bottom tabs [Biến trận | Bình chú | Mục lục], got [${visibleTabs.join(" | ")}]`,
    );

    const breadcrumbLinks = page.locator("#readerBreadcrumb a:visible");
    const breadcrumbs = await breadcrumbLinks.evaluateAll((links) => links.map((link) => ({
      text: link.textContent.trim(),
      href: link.getAttribute("href"),
      mobileHref: link.dataset.mobileHref || "",
      pointerEvents: getComputedStyle(link).pointerEvents,
    })));
    assert(
      breadcrumbs.length >= 3 && breadcrumbs[0].text === "Tủ sách",
      `Expected a clickable Book breadcrumb beginning at Tủ sách, found ${breadcrumbs.length}: ${JSON.stringify(breadcrumbs)}`,
    );
    assert(breadcrumbs.every((link) => link.href && link.pointerEvents !== "none"), "A Book breadcrumb is not clickable.");
    assert(breadcrumbs.some((link) => link.text === book.title) && breadcrumbs.some((link) => link.text === chapter.title),
      "Book breadcrumb labels do not match the selected book and chapter.");

    const bookBreadcrumb = page.locator("#readerBreadcrumb .reader-crumb-book:visible");
    const bookHref = await bookBreadcrumb.getAttribute("href");
    assert(bookHref === `#/ky-pho/sach/${book.slug}`, `Expected the Book breadcrumb to open the book contents, got ${bookHref}.`);
    await page.evaluate(() => history.back());
    await page.locator("#bookPage").waitFor({ state: "visible", timeout: 15000 });
    const restoredChapter = page.locator(`.book-page-chapter[data-chapter-slug="${chapter.slug}"]`);
    await restoredChapter.waitFor({ state: "visible" });
    assert(await restoredChapter.evaluate((chapterElement) => chapterElement.open),
      `Browser Back did not restore the open ${chapter.title} chapter.`);
    const chapterQuery = chapter.title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d");
    await page.locator("#bookPageSearch").fill(chapterQuery);
    await page.locator(".book-page-chapter[open]").waitFor({ state: "visible" });
    assert(await page.locator(".book-page-game").count() > 0, "Accent-insensitive book search returned no games.");
    await page.locator("#bookPageSearch").fill("1");
    assert(await page.locator(".book-page-game").count() > 0, "Book search by game number returned no games.");
    await page.locator("#bookPageSearch").fill("");
    await page.locator("#bookContinue").click();
    await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
    await page.waitForFunction(() => document.querySelector("#gameTitle")?.textContent?.trim() !== "Chưa chọn ván");
    await page.evaluate(() => history.back());
    await page.locator("#bookPage").waitFor({ state: "visible", timeout: 15000 });
    await page.locator("#bookContinue").click();
    await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
    await page.waitForFunction(() => document.querySelector("#gameTitle")?.textContent?.trim() !== "Chưa chọn ván");
    await page.locator("#readerBreadcrumb .reader-crumb-chapter:visible").click();
    await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"));
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open")
      && !history.state?.chessOverlay);

    const panelState = await page.evaluate(() => {
      const panel = document.querySelector("#commentPanel");
      const pcb = document.querySelector("#bookPcbOverlay");
      const board = document.querySelector("#board");
      const visible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return !element.hidden && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const panelRect = panel.getBoundingClientRect();
      const pcbRect = pcb.getBoundingClientRect();
      const boardRect = board.getBoundingClientRect();
      const readerText = [
        document.querySelector("#gameTitle")?.textContent || "",
        document.querySelector("#gameMeta")?.textContent || "",
        document.querySelector("#readerBreadcrumb")?.textContent || "",
      ].join(" ");
      return {
        panelVisible: visible(panel),
        panelParent: panel.parentElement?.id,
        panelTop: panelRect.top,
        pcbVisible: visible(pcb),
        pcbTop: pcbRect.top,
        boardBottom: boardRect.bottom,
        selectedTab: document.querySelector("#view-reader")?.dataset.viewTab,
        readerText,
      };
    });
    assert(panelState.pcbVisible && panelState.selectedTab === "variation", "Book Mobile does not open the PCB tab by default.");
    assert(panelState.panelParent === "bookMobileCommentSlot", "Book comment panel is not placed in the fixed mobile slot.");
    assert(panelState.pcbTop >= panelState.boardBottom, "Book PCB is not below the board.");
    assert(!/\b[A-E]\d{2}\s*·\s*/.test(panelState.readerText), "An ECCO code is displayed in the Book header or breadcrumb.");
    await assertNoHorizontalOverflow(page);
    await capture(page, outputDirectory, "01-book-default.png");

    await page.locator('.mobile-view-tabs [data-view-tab="contents"]').click();
    await page.waitForFunction(() => {
      const sidebar = document.querySelector(".view-reader .sidebar");
      return document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open")
        && getComputedStyle(sidebar).visibility === "visible";
    });
    const contents = await page.evaluate(() => {
      const sidebar = document.querySelector(".view-reader .sidebar");
      const breadcrumb = document.querySelector("#libraryDrawerBreadcrumb");
      const search = document.querySelector("#gameSearch");
      const tree = document.querySelector("#libraryTree");
      const gameList = document.querySelector("#gameList");
      const visible = (element) => {
        const rect = element?.getBoundingClientRect();
        const style = element && getComputedStyle(element);
        return Boolean(element && !element.hidden && rect?.width > 0 && rect?.height > 0
          && style.display !== "none" && style.visibility !== "hidden");
      };
      return {
        drawerOpen: document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"),
        breadcrumbVisible: visible(breadcrumb),
        breadcrumbLabels: [...(breadcrumb?.querySelectorAll("a, strong") || [])].map((item) => item.textContent.trim()),
        searchVisible: visible(search),
        treeVisible: visible(tree),
        gameListVisible: visible(gameList),
        gameCount: gameList?.querySelectorAll(".game-item").length || 0,
        drawerWidth: sidebar?.getBoundingClientRect().width || 0,
      };
    });
    assert(contents.drawerOpen && contents.breadcrumbVisible && contents.searchVisible,
      `Mobile Book contents drawer is missing its search or clickable breadcrumb: ${JSON.stringify(contents)}`);
    assert(!contents.treeVisible && contents.gameListVisible && contents.gameCount > 0,
      `Mobile Book contents shows a duplicate tree or no chapter game list: ${JSON.stringify(contents)}`);
    assert(contents.breadcrumbLabels[0] === "Tủ sách" && contents.breadcrumbLabels.includes(book.title)
      && contents.breadcrumbLabels.includes(chapter.title),
    `Mobile drawer breadcrumbs do not identify the current library path: ${JSON.stringify(contents.breadcrumbLabels)}`);
    await capture(page, outputDirectory, "06-book-mobile-contents.png");
    const gameItems = page.locator("#gameList .game-item");
    const gameCount = await gameItems.count();
    if (gameCount) {
      const selectedGameIndex = gameCount > 1 ? 1 : 0;
      await gameItems.nth(selectedGameIndex).click();
      await page.waitForFunction((index) => document.querySelector("#gameList .game-item.active")?.dataset.i === String(index),
        selectedGameIndex, { timeout: 10000 });
      assert(!(await page.locator("#view-reader").evaluate((reader) => reader.classList.contains("is-library-drawer-open"))),
        "Selecting a game did not close the Mobile contents sheet.");
      assert(await page.locator("#view-reader").getAttribute("data-view-tab") === "variation",
        "Selecting a game did not return Mobile Book to the variation tab.");
    }
    return `${book.title} / ${chapter.title}; clickable breadcrumbs; single Mobile chapter list; PCB tab selected by default`;
  });

  if (bookReady) {
    await runStep(results, "mobile Full Zoom Back and close", async () => {
      const { book, chapter, game } = await openPcbRegressionGame(page, baseUrl);
      const titleBefore = await page.locator("#gameTitle").textContent();
      const counterBefore = await page.locator("#moveCounter").textContent();
      const controls = await page.locator(".board-effect-controls").evaluate((group) => ({
        toolbar: group.parentElement?.id,
        onBoard: Boolean(group.closest(".board-stage")),
        count: group.querySelectorAll("[data-board-effect]").length,
        visible: [...group.querySelectorAll("[data-board-effect]")].every((button) => {
          const rect = button.getBoundingClientRect();
          return getComputedStyle(button).display !== "none" && rect.width > 0 && rect.height > 0;
        }),
      }));
      assert(controls.toolbar === "boardMobileToolbar" && !controls.onBoard && controls.count === 3 && controls.visible,
        `Mobile utility controls are not in the separate toolbar: ${JSON.stringify(controls)}`);
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.waitForFunction(() => document.querySelector(".board-effect-controls")?.parentElement?.classList.contains("controls"),
        null, { timeout: 5000 });
      await page.setViewportSize({ width: 393, height: 873 });
      await page.waitForFunction(() => document.querySelector(".board-effect-controls")?.parentElement?.id === "boardMobileToolbar",
        null, { timeout: 5000 });
      assert(!(await page.locator("#bookPcbClose").isVisible()), "The Full Zoom close button is visible in normal mode.");
      const header = await page.locator("#readerBreadcrumb").evaluate((breadcrumb) => ({
        hasShelf: Boolean(breadcrumb.querySelector(".reader-crumb-shelf")?.getBoundingClientRect().width),
        hasCategory: Boolean(breadcrumb.querySelector(".reader-crumb-category")?.getBoundingClientRect().width),
        overflowX: getComputedStyle(breadcrumb).overflowX,
        childrenUnclipped: [...breadcrumb.children].every((item) => item.scrollWidth <= item.clientWidth + 1),
        titleWhiteSpace: getComputedStyle(document.querySelector("#gameTitle")).whiteSpace,
        titleUnclipped: document.querySelector("#gameTitle").scrollHeight
          <= document.querySelector("#gameTitle").clientHeight + 1,
      }));
      assert(header.hasShelf && header.hasCategory && header.overflowX === "auto" && header.childrenUnclipped
        && header.titleWhiteSpace === "normal" && header.titleUnclipped,
      `The Book title or breadcrumb is clipped on Mobile: ${JSON.stringify(header)}`);
      assert((await page.locator("#gameMeta").textContent())?.trim() === "", "The mainline metadata is still displayed.");
      await page.locator("#bookPcbFullscreen").click();
      await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-pcb-fullscreen")
        && history.state?.chessOverlay === "diagram-fullscreen");
      assert(await page.locator("#bookPcbClose").isVisible(), "The Full Zoom close button is missing in Full Zoom mode.");
      const closeSize = await page.locator("#bookPcbClose").evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      });
      assert(closeSize.width >= 44 && closeSize.height >= 44,
        `Mobile Full Zoom close target is smaller than 44x44px: ${JSON.stringify(closeSize)}`);
      await pinchPcb(page, 100, 140);
      await page.waitForFunction(() => Number(document.querySelector("#bookPcbCanvas")?.style.getPropertyValue("--book-pcb-zoom") || 1) > 1.05,
        null, { timeout: 5000 });
      await page.locator("#bookPcbZoomLevel").click();
      await page.waitForFunction(() => {
        const canvas = document.querySelector("#bookPcbCanvas");
        const zoom = Number(canvas?.style.getPropertyValue("--book-pcb-zoom") || 0);
        return document.querySelector("#bookPcbZoomLevel")?.textContent?.trim() === "100%"
          && Math.abs(zoom - 1) < 0.001 && canvas?.dataset.cameraReady === "true";
      }, null, { timeout: 5000 });
      await page.evaluate(() => history.back());
      await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-pcb-fullscreen")
        && !history.state?.chessOverlay);
      assert(await page.locator("#gameTitle").textContent() === titleBefore
        && await page.locator("#moveCounter").textContent() === counterBefore,
      "Mobile Back changed the active game or move position while closing Full Zoom.");
      await page.locator("#bookPcbFullscreen").click();
      await page.waitForFunction(() => history.state?.chessOverlay === "diagram-fullscreen");
      await page.locator("#bookPcbClose").click();
      await page.waitForFunction(() => !history.state?.chessOverlay
        && !document.querySelector("#view-reader")?.classList.contains("is-pcb-fullscreen"));
      assert(await page.evaluate(() => location.hash) === `#/ky-pho/${book.slug}/${chapter.slug}/games/${game.slug}`,
        "Closing mobile Full Zoom changed the direct game route.");
      return `${book.title} / ${chapter.title}; Back and close preserve game state; close target ${closeSize.width}x${closeSize.height}px`;
    });

    await runStep(results, "mobile Book index opens active chapter", async () => {
      await page.locator("[data-book-game-index]").click();
      await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open")
        && history.state?.chessOverlay === "library-drawer");
      assert(await page.locator("#gameList .game-item.active").count() === 1,
        "The Mục lục drawer did not highlight the active game.");
      await page.evaluate(() => history.back());
      await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open")
        && !history.state?.chessOverlay);
      await page.locator("[data-book-game-index]").click();
      await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"));
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open")
        && !history.state?.chessOverlay);
      return "Ván X/Y opens and highlights the active chapter; browser Back and Esc both close the drawer";
    });

    await runStep(results, "mobile Book move counter toggles the move strip", async () => {
      const counter = page.locator("#moveCounter");
      await counter.click();
      await page.waitForFunction(() => document.querySelector("#moveCounter")?.getAttribute("aria-expanded") === "true"
        && !document.querySelector("#bookMoveStrip")?.hidden
        && getComputedStyle(document.querySelector("#bookPlyProgress")).display !== "none");
      assert(!(await page.locator("#view-reader").evaluate((reader) => reader.classList.contains("is-library-drawer-open"))),
        "The move counter opened the library drawer instead of the current game's move controls.");
      assert(await page.locator("#bookMoveStrip [data-book-ply]").count() > 0,
        "The move strip did not render jumpable moves.");
      const moveStripLayout = await page.locator("#bookMoveStrip").evaluate((strip) => {
        const first = strip.querySelector(".book-move-chip");
        const last = strip.querySelector(".book-move-chip:last-child");
        const stripRect = strip.getBoundingClientRect();
        const originalScrollBehavior = strip.style.scrollBehavior;
        strip.style.scrollBehavior = "auto";
        strip.scrollLeft = 0;
        const firstLeft = first?.getBoundingClientRect().left;
        strip.scrollLeft = strip.scrollWidth;
        const lastRight = last?.getBoundingClientRect().right;
        strip.style.scrollBehavior = originalScrollBehavior;
        return {
          gap: Number.parseFloat(getComputedStyle(strip).gap),
          paddingLeft: Number.parseFloat(getComputedStyle(strip).paddingLeft),
          paddingRight: Number.parseFloat(getComputedStyle(strip).paddingRight),
          firstFullyVisible: Boolean(firstLeft != null && firstLeft >= stripRect.left + 1),
          lastFullyVisible: Boolean(lastRight != null && lastRight <= stripRect.right - 1),
        };
      });
      assert(moveStripLayout.gap >= 8 && moveStripLayout.paddingLeft >= 12 && moveStripLayout.paddingRight >= 12
        && moveStripLayout.firstFullyVisible && moveStripLayout.lastFullyVisible,
      `Move chips should scroll with clear spacing and fully visible edge chips: ${JSON.stringify(moveStripLayout)}.`);
      const maxPly = Number(await page.locator("#bookPlyRange").getAttribute("max"));
      assert(maxPly > 0, "The mobile ply scrubber has no moves to seek.");
      await page.locator("#bookPlyRange").evaluate((range) => {
        range.value = "1";
        range.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.waitForFunction(() => document.querySelector("#moveCounter")?.textContent?.trim().startsWith("1 /"));
      await counter.click();
      await page.waitForFunction(() => document.querySelector("#moveCounter")?.getAttribute("aria-expanded") === "false"
        && document.querySelector("#bookMoveStrip")?.hidden
        && getComputedStyle(document.querySelector("#bookPlyProgress")).display === "none");

      await page.locator(".mobile-view-tabs [data-view-tab='contents']").click();
      await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"));
      await page.locator("#gameList").waitFor({ state: "visible" });
      assert(await page.locator("#libraryTreeActions").count() === 0,
        "Tree-wide actions should not be rendered in the library drawer.");
      assert(await page.locator("#gameList .game-item").count() > 0,
        "The mobile contents tab did not open the active chapter game list.");
      const breadcrumb = await page.locator("#libraryDrawerBreadcrumb").evaluate((element) => ({
        flexWrap: getComputedStyle(element).flexWrap,
        overflowX: getComputedStyle(element).overflowX,
        items: Array.from(element.querySelectorAll(".reader-crumb"), (item) => ({
          flexShrink: getComputedStyle(item).flexShrink,
          whiteSpace: getComputedStyle(item).whiteSpace,
        })),
      }));
      assert(breadcrumb.flexWrap === "nowrap" && breadcrumb.overflowX === "auto"
        && breadcrumb.items.length >= 2
        && breadcrumb.items.every((item) => item.flexShrink === "0" && item.whiteSpace === "nowrap"),
      `The mobile drawer breadcrumb can shrink or wrap: ${JSON.stringify(breadcrumb)}`);
      await page.locator("#librarySidebarToggle").click();
      await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"));
      return "move counter toggles scrubber and jumpable moves; Mục lục tab opens the active chapter without breadcrumb text collapsing";
    });

    await runStep(results, "mobile Book chapter bulk actions", async () => {
      const catalog = await fetchJsonInPage(page, "/api/ky-pho");
      const book = (catalog.books || []).find((item) => (item.chapters || []).length > 1);
      assert(book, "No published book with multiple chapters is available for accordion testing.");
      await page.goto(`${baseUrl}/#/ky-pho/sach/${encodeURIComponent(book.slug)}`, { waitUntil: "networkidle" });
      await page.locator("#bookPage").waitFor({ state: "visible", timeout: 15000 });
      const chapters = page.locator("#bookChapterList .book-page-chapter");
      assert(await chapters.count() > 1, "The selected book did not render multiple chapter accordions.");
      const closeAll = page.locator("[data-book-chapters-action='close']");
      const openAll = page.locator("[data-book-chapters-action='open']");
      assert(await closeAll.isVisible() && await openAll.isVisible(), "Chapter bulk-action controls are missing.");
      const buttonColors = await openAll.evaluate((button) => {
        const style = getComputedStyle(button);
        return { background: style.backgroundColor, color: style.color };
      });
      assert(buttonColors.background === "rgb(53, 39, 27)" && buttonColors.color === "rgb(240, 215, 170)",
        `Chapter actions do not use the warm brown-and-gold palette: ${JSON.stringify(buttonColors)}`);
      await closeAll.click();
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#bookChapterList .book-page-chapter"))
        .every((chapter) => !chapter.open));
      await openAll.click();
      await page.waitForFunction(() => Array.from(document.querySelectorAll("#bookChapterList .book-page-chapter"))
        .every((chapter) => chapter.open));
      return `${book.title}; ${await chapters.count()} chapters open/close together with warm dark styling`;
    });

    await runStep(results, "mobile Book Back hierarchy and adjacent games", async () => {
      const catalog = await fetchJsonInPage(page, "/api/ky-pho");
      const catalogBook = (catalog.books || []).find((item) => item.slug === "cam-nang-tan-cuoc");
      assert(catalogBook, "The Cẩm nang tàn cuộc book is missing from the catalog.");
      let chapter = null;
      let game = null;
      for (const candidate of catalogBook.chapters || []) {
        const detail = await fetchJsonInPage(
          page,
          `/api/ky-pho/${encodeURIComponent(catalogBook.slug)}/${encodeURIComponent(candidate.slug)}`,
        );
        if (detail.games?.length > 1) {
          chapter = candidate;
          game = detail.games[0];
          break;
        }
      }
      assert(chapter && game, "Cẩm nang tàn cuộc has no chapter with adjacent games.");
      await page.goto(`${baseUrl}/#/ky-pho/sach/${encodeURIComponent(catalogBook.slug)}`, { waitUntil: "networkidle" });
      await page.locator("#bookPage").waitFor({ state: "visible", timeout: 15000 });
      await page.locator("#bookPageBreadcrumb .reader-crumb-category").last().click();
      await page.locator(`.book-card[data-slug="${catalogBook.slug}"]`).waitFor({ state: "visible", timeout: 15000 });
      await page.evaluate((slug) => {
        location.hash = `#/ky-pho/sach/${encodeURIComponent(slug)}`;
      }, catalogBook.slug);
      await page.locator("#bookPage").waitFor({ state: "visible", timeout: 15000 });
      await page.locator(".book-page-chapter:visible").filter({ hasText: chapter.title }).first().evaluate((element) => {
        element.open = true;
      });
      await page.locator(`.book-page-game:visible[href$="/games/${game.slug}"]`).first().evaluate((link) => link.click());
      await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
      const initialHref = await page.evaluate(() => location.hash);
      const initialHistoryLength = await page.evaluate(() => history.length);
      const adjacent = await page.evaluate(() => {
        const next = document.querySelector("[data-book-game-next]");
        const previous = document.querySelector("[data-book-game-prev]");
        return next && !next.disabled ? "next" : previous && !previous.disabled ? "previous" : "";
      });
      assert(adjacent, "The selected book has no adjacent game to test.");
      await page.locator(`[data-book-game-${adjacent}]`).click();
      await page.waitForFunction((href) => location.hash !== href, initialHref);
      assert(await page.evaluate(() => history.length) === initialHistoryLength,
        "Changing to an adjacent book game added a browser-history entry.");
      await page.evaluate(() => history.back());
      await page.locator("#bookPage").waitFor({ state: "visible", timeout: 15000 });
      assert(await page.locator(".book-page-chapter[open]").count() > 0
        && await page.locator(".book-page-game.is-active").count() === 1,
      "Back from a book game did not restore its expanded chapter and active game.");
      await page.evaluate(() => history.back());
      await page.locator(`.book-card[data-slug="${catalogBook.slug}"]`).waitFor({ state: "visible", timeout: 15000 });
      return "Back returns game → book → category; adjacent-game selection replaces the current history entry";
    });

    await runStep(results, "mobile Book branch PCB", async () => {
      const selection = await openPcbRegressionGame(page, baseUrl);
      const overlay = page.locator("#bookPcbOverlay");
      await page.waitForFunction(() => document.querySelector("#bookPcbCanvas")?.dataset.cameraReady === "true", null, { timeout: 5000 });
      const initialTopology = await inspectPcbTopology(page);
      assertInitialPcbCamera(initialTopology.camera, "Mobile Ván 288");
      assertPcbPlyLabels(initialTopology, "Mobile");
      const exportResult = await verifyPcbPngExport(page, outputDirectory);
      assert(
        await page.locator("#view-reader").getAttribute("data-view-tab") === "variation",
        "The Book branch PCB is not selected by default.",
      );
      const mobileTabs = await page.locator(".mobile-view-tabs [data-view-tab]:visible").evaluateAll((buttons) =>
        buttons.map((button) => ({ label: button.textContent.trim(), width: button.clientWidth, scrollWidth: button.scrollWidth })),
      );
      assert(mobileTabs.length === 3 && mobileTabs.map((tab) => tab.label).join("|") === "Biến trận|Bình chú|Mục lục",
        `Book Mobile must have exactly the three requested tabs: ${JSON.stringify(mobileTabs)}`);
      assert(mobileTabs.every((tab) => tab.width >= 70 && tab.scrollWidth <= tab.width),
        `Book Mobile tabs overflow their buttons: ${JSON.stringify(mobileTabs)}`);
      const pcbPosition = await overlay.evaluate((element) => getComputedStyle(element).position);
      assert(pcbPosition !== "fixed", "Book Mobile PCB should appear inline beneath the board controls.");
      const commentsTab = page.locator('.mobile-view-tabs [data-view-tab="comments"]');
      const variationTab = page.locator('.mobile-view-tabs [data-view-tab="variation"]');
      const initialCommentState = await page.locator("#commentPanel").evaluate((panel) => !panel.classList.contains("is-empty"));
      assert(!(await variationTab.isDisabled()), "The Book Mobile Biến trận tab must always remain clickable.");
      assert((await commentsTab.isDisabled()) === !initialCommentState,
        "The Book Mobile Bình chú tab availability does not match the current move comment.");
      if (initialCommentState) {
        await commentsTab.click();
        assert(await page.locator("#view-reader").getAttribute("data-view-tab") === "comments", "The Book Mobile comment tab did not open.");
        assert(await page.locator("#commentPanel").isVisible() && await overlay.evaluate((element) => element.hidden)
          && (await page.locator("#commentBox").textContent())?.trim(),
        "Book Mobile comments are not visible in place of the PCB.");
      }
      await variationTab.click();
      assert(await page.locator("#view-reader").getAttribute("data-view-tab") === "variation" && await overlay.isVisible(),
        "Book Mobile could not switch back from comments to the PCB.");
      await page.setViewportSize({ width: 360, height: 800 });
      const narrowTabs = await page.locator(".mobile-view-tabs [data-view-tab]:visible").evaluateAll((buttons) =>
        buttons.map((button) => button.scrollWidth <= button.clientWidth && getComputedStyle(button).whiteSpace !== "normal"),
      );
      assert(narrowTabs.length === 3 && narrowTabs.every(Boolean), "The three Book Mobile tabs break or overflow at 360px.");
      await page.setViewportSize({ width: 393, height: 873 });
      const branchThree = page.locator('.book-pcb-choice[data-pcb-branch="3"][data-pcb-global-ply="1"]');
      await branchThree.waitFor({ state: "visible", timeout: 10000 });
      const choiceLabel = await branchThree.getAttribute("aria-label");
      const initialZoom = await page.locator("#bookPcbZoomLevel").textContent();
      assert(initialZoom?.trim() === "100%", `PCB zoom did not start at 100%: ${initialZoom}`);
      const notation = await page.locator(".book-pcb-choice strong").allTextContents();
      assert(notation.every((text) => text.trim() && text.trim() !== "–" && !/^\?+$/u.test(text.trim()) && !/^(?:\d{4})+(?:\s+\d{4})*$/u.test(text.trim())), "A PCB move label is missing, unknown, or a raw coordinate.");
      const labels = await page.locator(".book-pcb-choice").evaluateAll((buttons) => buttons.map((button) => `${button.textContent} ${button.getAttribute("aria-label")}`));
      assert(labels.every((text) => !/Chưa rõ|Chính|Biến\s+\d+/u.test(text)), "PCB choices still display a branch type label or unknown notation.");
      assert((await page.locator(".book-pcb-ply-label").count()) > 0, "PCB move numbers are missing from outside the move cards.");
      assert(await page.locator(".book-pcb-start").count() === 1, "PCB start terminal is missing.");
      assert(await page.locator(".book-pcb-leaf").count() > 0, "PCB leaf terminal chips are missing.");
      const leafAppearance = await page.locator(".book-pcb-leaf").evaluateAll((buttons) => buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        return {
          text: button.textContent.trim(),
          width: rect.width,
          height: rect.height,
          label: button.getAttribute("aria-label") || "",
        };
      }));
      assert(leafAppearance.every((leaf) => leaf.text === "⚑" && !/Đích/u.test(leaf.label) && leaf.width <= 32 && leaf.height <= 32),
        "PCB leaf terminals must be compact, flag-only buttons without the old 'Đích' label.");
      const geometry = await page.locator("#bookPcbCanvas").evaluate((canvas) => {
        const byBranch = new Map();
        canvas.querySelectorAll(".book-pcb-choice").forEach((button) => {
          const branch = button.dataset.pcbBranch;
          const points = byBranch.get(branch) || [];
          points.push({ ply: Number(button.dataset.pcbGlobalPly), left: Number.parseFloat(button.style.left) });
          byBranch.set(branch, points);
        });
        const horizontal = [...byBranch.values()].every((points) => {
          points.sort((a, b) => a.ply - b.ply);
          return points.every((point, index) => index === 0 || point.left > points[index - 1].left);
        });
        const paths = [...canvas.querySelectorAll(".book-pcb-wires path")].map((path) => path.getAttribute("d") || "");
        const rounded = paths.some((path) => /\bQ\s/u.test(path));
        const diagonal = paths.some((path) => {
          const tokens = path.match(/[A-Za-z]|-?\d*\.?\d+(?:e[-+]?\d+)?/giu) || [];
          let command = "";
          let x = 0;
          let y = 0;
          let hasDiagonal = false;
          for (let index = 0; index < tokens.length;) {
            if (/^[A-Za-z]$/u.test(tokens[index])) command = tokens[index++];
            if (command === "M" || command === "L") {
              const nextX = Number(tokens[index++]);
              const nextY = Number(tokens[index++]);
              if (command === "L") {
                const dx = Math.abs(nextX - x);
                const dy = Math.abs(nextY - y);
                if (dx > 0.5 && dy > 0.5 && Math.abs(dx - dy) <= 0.5) hasDiagonal = true;
              }
              x = nextX;
              y = nextY;
              if (command === "M") command = "L";
            } else if (command === "H") {
              x = Number(tokens[index++]);
            } else if (command === "V") {
              y = Number(tokens[index++]);
            } else if (command === "Q") {
              index += 2;
              x = Number(tokens[index++]);
              y = Number(tokens[index++]);
            } else {
              return false;
            }
          }
          return hasDiagonal;
        });
        return { horizontal, diagonal, rounded, width: canvas.scrollWidth, height: canvas.scrollHeight };
      });
      assert(geometry.horizontal, "Fork points on a branch are not arranged left-to-right.");
      assert(geometry.diagonal && geometry.rounded, "PCB connectors do not use rounded 45-degree routing segments.");
      const topology = await inspectPcbTopology(page);
      assertPcbPlyLabels(topology, "Mobile");
      assert(topology.flagCount === topology.branchCount && topology.terminalBranches.join(",") === "0,1,2,3",
        `Ván 288 must display one independent finish flag for each of its four lines: ${JSON.stringify(topology.terminalBranches)}`);
      assert(topology.overlaps.length === 0, `Mobile PCB nodes overlap: ${JSON.stringify(topology.overlaps)}`);
      assert(topology.duplicateViaCoordinates === 0, `Mobile PCB has duplicate solder pads at the same coordinate: ${topology.duplicateViaCoordinates}`);
      assert(topology.clippedLabels.length === 0, `Mobile PCB labels are clipped: ${JSON.stringify(topology.clippedLabels)}`);
      assert(topology.allRouteCrossings.length === 0, `Mobile PCB wires cross node keep-outs: ${JSON.stringify(topology.allRouteCrossings)}`);
      assert(topology.routeCrossings.length === 0, `Mobile PCB has crossing traces: ${JSON.stringify(topology.routeCrossings)}`);
      assert(topology.minimumLaneClearance === null || topology.minimumLaneClearance >= 18,
        `Mobile PCB lanes are too tight: ${topology.minimumLaneClearance}px of clearance`);
      assert(topology.viaCount > 0 && topology.viaCoverage && topology.viaDetails.every((via) => via.radius >= 2.8 && via.radius <= 3.2 && via.visible),
        `Mobile PCB solder pads are missing, misplaced, or invisible: ${JSON.stringify({ count: topology.viaCount, coverage: topology.viaCoverage })}`);
      assertPcbEndpointGeometry(topology, "Mobile");
      await capture(page, outputDirectory, "03-book-pcb-tree.png");
      assert(initialCommentState, "The Ván 288 opening should provide a comment for the runtime comment-tab check.");
      await commentsTab.click();
      assert(await page.locator("#commentPanel").isVisible()
        && (await page.locator("#commentBox").textContent())?.trim()
        && !(await commentsTab.evaluate((button) => button.classList.contains("has-attention"))),
        "Reading the current Book comment did not display it or clear its attention pulse.");
      await page.locator("#btnNext").click();
      assert(await page.locator("#view-reader").getAttribute("data-view-tab") === "comments",
        "Book Mobile left Bình chú automatically while stepping to a branch point.");
      assert(await variationTab.evaluate((button) => button.classList.contains("has-attention")),
        "The Book variation tab did not pulse at the Ván 288 branch point.");
      const forkMoveHasComment = !(await page.locator("#commentPanel").evaluate((panel) => panel.classList.contains("is-empty")));
      assert((await commentsTab.isDisabled()) === !forkMoveHasComment,
        "The Book Mobile Bình chú tab availability is incorrect at the Ván 288 branch point.");
      await page.locator("#btnNext").click();
      assert(await page.locator("#view-reader").getAttribute("data-view-tab") === "comments",
        "Book Mobile left Bình chú automatically while stepping through a move.");
      assert(!(await variationTab.evaluate((button) => button.classList.contains("has-attention"))),
        "The Book variation attention pulse remained after leaving its branch point.");
      const nextMoveHasComment = !(await page.locator("#commentPanel").evaluate((panel) => panel.classList.contains("is-empty")));
      assert((await commentsTab.isDisabled()) === !nextMoveHasComment,
        "The Book Mobile Bình chú tab did not follow the next move's runtime comment state.");
      await variationTab.click();
      const advancedTopology = await inspectPcbTopology(page);
      assertPcbPlyLabels(advancedTopology, "Mobile after stepping");
      assert(advancedTopology.plyLabels.some((label) => label.active),
        "Book Mobile did not light a move number after reaching a move.");
      const hasNextComment = nextMoveHasComment;
      assert((await commentsTab.isDisabled()) === !hasNextComment,
        "The Book Mobile Bình chú tab did not disable or enable with the current move's comment.");
      assert(
        (await commentsTab.evaluate((button) => button.classList.contains("has-attention"))) === hasNextComment,
        "The Book comment attention pulse does not track the current move after switching tabs.",
      );
      assert(!(await variationTab.isDisabled()), "The Book Mobile Biến trận tab became unavailable without a current fork.");
      if (hasNextComment) {
        await commentsTab.click();
        assert(await page.locator("#commentPanel").isVisible() && (await page.locator("#commentBox").textContent())?.trim(),
          "Book Mobile could not display the comment after switching tabs.");
      }
      const branchLabels = new Map(topology.branchLabels.map(({ branch, label }) => [branch, label]));
      assert(branchLabels.get("3") === "1 車8.3" && branchLabels.get("2") === "4 車4.2" && branchLabels.get("1") === "8 車4.9",
        `Ván 288 branch labels do not match the live score: ${JSON.stringify([...branchLabels])}`);
      await page.waitForFunction(() => {
        const scroll = document.querySelector("#bookPcbScroll");
        const canvas = document.querySelector("#bookPcbCanvas");
        if (!scroll || !canvas?.dataset.focusX || canvas.dataset.cameraReady !== "true") return false;
        const zoom = Number(canvas.style.getPropertyValue("--book-pcb-zoom") || 1);
        const panX = Number.parseFloat(canvas.style.getPropertyValue("--book-pcb-pan-x") || "0");
        const xError = Math.abs(panX + Number(canvas.dataset.focusX) * zoom - scroll.clientWidth * 0.4);
        return xError < 34;
      }, null, { timeout: 5000 });
      await branchThree.click();
      await page.waitForFunction(() => {
        const counter = document.querySelector("#moveCounter")?.textContent?.trim() || "";
        const meta = document.querySelector("#gameMeta")?.textContent || "";
        return /^1\s*\/\s*10$/u.test(counter) && meta.includes("Nhánh 3");
      }, null, { timeout: 5000 });
      await page.waitForFunction(() => {
        const scroll = document.querySelector("#bookPcbScroll");
        const canvas = document.querySelector("#bookPcbCanvas");
        if (!scroll || !canvas?.dataset.focusX) return false;
        const zoom = Number(canvas.style.getPropertyValue("--book-pcb-zoom") || 1);
        const panX = Number.parseFloat(canvas.style.getPropertyValue("--book-pcb-pan-x") || "0");
        return Math.abs(panX + Number(canvas.dataset.focusX) * zoom - scroll.clientWidth * 0.4) < 34;
      }, null, { timeout: 5000 });
      const selectedTopology = await inspectPcbTopology(page);
      assertFocusedPcbCamera(selectedTopology.camera, "Mobile branch selection");
      assertPcbPlyLabels(selectedTopology, "Mobile after branch selection");
      assert(selectedTopology.plyLabels.some((label) => label.active),
        "Mobile did not light a move number after selecting a branch.");
      const pathState = await page.locator("#bookPcbCanvas").evaluate((canvas) => {
        const currentPly = Number(canvas.dataset.currentGlobalPly);
        const activeChoices = [...canvas.querySelectorAll(".book-pcb-choice.is-active")];
        const progressTraces = [...canvas.querySelectorAll('.book-pcb-trace.is-active[data-pcb-trace="progress"]')];
        return {
          currentPly,
          activeChoices: activeChoices.length,
          futureChoicesLit: activeChoices.some((choice) => Number(choice.dataset.pcbGlobalPly) > currentPly),
          progressTraces: progressTraces.length,
          invalidProgress: progressTraces.some((trace) => Number(trace.dataset.pcbProgress) > 1),
        };
      });
      assert(pathState.activeChoices > 0, "The path already travelled is not highlighted.");
      assert(!pathState.futureChoicesLit, "A PCB choice after the current move is highlighted.");
      assert(!pathState.invalidProgress, "The active path extends past the current position.");
      await page.locator('.book-pcb-leaf[data-pcb-leaf-branch="3"]').click();
      await page.waitForFunction(() => /^10\s*\/\s*10$/.test(document.querySelector("#moveCounter")?.textContent?.trim() || ""), null, { timeout: 10000 });
      const activeTopology = await inspectPcbTopology(page);
      assert(activeTopology.flagCount === activeTopology.branchCount, "Finishing Ván 288's third line changed the number of finish flags.");
      assert(activeTopology.activeRouteBranches.every((branch) => branch === "3"), `The active route includes a different branch: ${JSON.stringify(activeTopology.activeRouteBranches)}`);
      assert(activeTopology.activeRouteBranches.length > 0, "The third variation's route is not illuminated.");
      assert(activeTopology.activeRouteCrossings.length === 0, `The illuminated third-variation route crosses sibling move nodes: ${JSON.stringify(activeTopology.activeRouteCrossings)}`);
      assert(activeTopology.allRouteCrossings.length === 0, `A Mobile PCB wire crosses a node keep-out: ${JSON.stringify(activeTopology.allRouteCrossings)}`);
      assert(activeTopology.routeCrossings.length === 0, `The Mobile PCB has crossing traces at the end of Nhánh 3: ${JSON.stringify(activeTopology.routeCrossings)}`);
      await capture(page, outputDirectory, "04-book-pcb-branch-3-end.png");
      await pinchPcb(page, 100, 20);
      const pinchZoom = (await page.locator("#bookPcbZoomLevel").textContent())?.trim();
      assert(pinchZoom === "45%", `Mobile pinch zoom did not reach its 45% lower bound: ${pinchZoom}`);
      await page.locator("#bookPcbZoomLevel").click();
      await page.waitForFunction(() => {
        const canvas = document.querySelector("#bookPcbCanvas");
        const zoom = Number(canvas?.style.getPropertyValue("--book-pcb-zoom") || 0);
        return document.querySelector("#bookPcbZoomLevel")?.textContent?.trim() === "100%"
          && Math.abs(zoom - 1) < 0.001 && canvas?.dataset.cameraReady === "true";
      }, null, { timeout: 5000 });
      await page.locator("#bookPcbScroll").evaluate((element) => {
        element.setPointerCapture = () => {};
        const bounds = element.getBoundingClientRect();
        const x = bounds.left + bounds.width / 2;
        const y = bounds.top + bounds.height / 2;
        const dispatch = (type, pointerId, clientX) => element.dispatchEvent(new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId,
          pointerType: "touch",
          isPrimary: pointerId === 3,
          clientX,
          clientY: y,
          buttons: type === "pointerup" ? 0 : 1,
        }));
        dispatch("pointerdown", 3, x - 50);
        dispatch("pointerdown", 4, x + 50);
        dispatch("pointermove", 3, x - 100);
        dispatch("pointermove", 4, x + 100);
        dispatch("pointerup", 3, x - 100);
        dispatch("pointerup", 4, x + 100);
      });
      const maximumPinchZoom = (await page.locator("#bookPcbZoomLevel").textContent())?.trim();
      assert(maximumPinchZoom === "130%", `Mobile pinch zoom did not reach its 130% upper bound: ${maximumPinchZoom}`);
      await page.locator("#bookPcbZoomLevel").click();
      assert((await page.locator("#bookPcbZoomLevel").textContent())?.trim() === "100%", "Tapping the zoom percentage did not reset the PCB after the maximum pinch.");
      await page.waitForFunction(() => {
        const scroll = document.querySelector("#bookPcbScroll");
        const canvas = document.querySelector("#bookPcbCanvas");
        if (!scroll || !canvas?.dataset.focusX) return false;
        const zoom = Number(canvas.style.getPropertyValue("--book-pcb-zoom") || 1);
        const panX = Number.parseFloat(canvas.style.getPropertyValue("--book-pcb-pan-x") || "0");
        const xError = Math.abs(panX + Number(canvas.dataset.focusX) * zoom - scroll.clientWidth * 0.4);
        return xError < 34;
      }, null, { timeout: 5000 });
      const metrics = await page.locator("#bookPcbScroll").evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        selected: element.querySelectorAll(".book-pcb-choice.is-current").length,
      }));
      assert(metrics.scrollWidth > metrics.clientWidth, "Book PCB tree does not scroll horizontally.");
      assert(metrics.selected === 0 && (await page.locator("#gameMeta").textContent())?.includes("Nhánh 3"),
        "The final position of the selected branch should remain on Nhánh 3 without marking a nonexistent next move.");
      const neutralLeafCount = await page.locator(".book-pcb-leaf.is-neutral").count();
      const leaf = neutralLeafCount
        ? page.locator(".book-pcb-leaf.is-neutral").first()
        : page.locator(".book-pcb-leaf").first();
      const leafPly = await leaf.getAttribute("data-pcb-leaf-ply");
      const leafBranch = await leaf.getAttribute("data-pcb-leaf-branch");
      await leaf.scrollIntoViewIfNeeded();
      await leaf.click();
      await page.waitForFunction(({ targetPly, targetBranch }) => {
        const counter = document.querySelector("#moveCounter")?.textContent?.trim() || "";
        const meta = document.querySelector("#gameMeta")?.textContent || "";
        const branchLabel = targetBranch === "0" ? "Nhánh chính" : `Nhánh ${targetBranch}`;
        return counter.startsWith(`${targetPly} /`) && meta.includes(branchLabel);
      }, { targetPly: leafPly, targetBranch: leafBranch });
      if (neutralLeafCount) {
        await page.waitForFunction(() => document.querySelector(".book-pcb-leaf.is-neutral.is-reached") !== null);
      }
      await page.locator(".book-pcb-start").evaluate((button) => button.click());
      await page.waitForFunction(() => /^0\s*\//u.test(document.querySelector("#moveCounter")?.textContent?.trim() || ""));
      await page.waitForFunction(() => document.querySelector("#bookPcbCanvas")?.dataset.cameraReady === "true", null, { timeout: 5000 });
      const panResult = await page.locator("#bookPcbScroll").evaluate((element) => {
        element.setPointerCapture = () => {};
        const canvas = document.querySelector("#bookPcbCanvas");
        const choice = canvas.querySelector(".book-pcb-choice");
        const beforeY = choice.getBoundingClientRect().top;
        const before = [
          Number.parseFloat(canvas.style.getPropertyValue("--book-pcb-pan-x") || "0"),
          Number.parseFloat(canvas.style.getPropertyValue("--book-pcb-pan-y") || "0"),
        ];
        const bounds = element.getBoundingClientRect();
        const x = bounds.left + bounds.width / 2;
        const y = bounds.top + bounds.height / 2;
        const dispatch = (type, clientX, clientY) => canvas.dispatchEvent(new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 5,
          pointerType: "touch",
          isPrimary: true,
          clientX,
          clientY,
          buttons: type === "pointerup" ? 0 : 1,
        }));
        dispatch("pointerdown", x, y);
        dispatch("pointermove", x - 24, y - 80);
        const afterMoveY = choice.getBoundingClientRect().top;
        dispatch("pointerup", x - 24, y - 80);
        return {
          nodeBeforeY: beforeY,
          nodeAfterY: afterMoveY,
          before,
          after: [
            Number.parseFloat(canvas.style.getPropertyValue("--book-pcb-pan-x") || "0"),
            Number.parseFloat(canvas.style.getPropertyValue("--book-pcb-pan-y") || "0"),
          ],
          canvasTouchAction: getComputedStyle(canvas).touchAction,
          scrollTouchAction: getComputedStyle(element).touchAction,
        };
      });
      assert(panResult.canvasTouchAction.includes("pan-y") && panResult.scrollTouchAction.includes("pan-y")
        && Math.abs(panResult.nodeAfterY - panResult.nodeBeforeY) < 1
        && Math.abs(panResult.after[1] - panResult.before[1]) < 1,
      `Embedded Mobile vertical drags should scroll the page instead of panning the PCB: ${JSON.stringify(panResult)}`);
      return `${choiceLabel}; PNG export ${exportResult}; ${leafAppearance.length} compact flag-only terminals; leaf click jumps to branch end; ${pathState.activeChoices} active moves, pinch zoom ${pinchZoom}-${maximumPinchZoom}, start terminal returns to ply 0, PCB ${metrics.clientWidth}x${metrics.clientHeight}px/${metrics.scrollWidth}x${metrics.scrollHeight}px`;
    });
  }

  await runStep(results, "mobile nested-variation replay", async () => {
    await openNestedVariationRegressionGame(page, baseUrl);
    const branchChoice = page.locator('.book-pcb-choice[data-pcb-branch="2"][data-pcb-global-ply="13"]');
    await branchChoice.waitFor({ state: "visible", timeout: 10000 });
    const pcbNotation = await branchChoice.locator("strong").textContent();
    assert(pcbNotation?.trim() === "士5.4", `Nested variation move 13 should decode as 士5.4, got "${pcbNotation}".`);
    await branchChoice.click();
    await page.waitForFunction(() => {
      const counter = document.querySelector("#moveCounter")?.textContent?.trim() || "";
      const meta = document.querySelector("#gameMeta")?.textContent || "";
      return /^1\s*\/\s*3$/u.test(counter) && meta.includes("Nhánh 2");
    }, null, { timeout: 10000 });
    const beforeEnd = await page.locator("#moveList").innerText();
    assert(!/^\s*\d{4}\s*$/mu.test(beforeEnd), "Ván 1 Nhánh 2 shows an undecoded four-digit move in the mobile move list.");
    const labels = await page.locator(".book-pcb-choice strong").allTextContents();
    assert(labels.every((text) => text.trim() && text.trim() !== "—" && !/^\d{4}$/u.test(text.trim())),
      "Ván 1 Nhánh 2 contains an empty or raw-coordinate PCB move label.");
    await page.locator("#btnEnd").click();
    await page.waitForFunction(() => /^3\s*\/\s*3$/u.test(document.querySelector("#moveCounter")?.textContent?.trim() || ""), null, { timeout: 10000 });
    const finishedLine = await page.locator("#moveList").innerText();
    assert(!/^\s*\d{4}\s*$/mu.test(finishedLine), "Ván 1 Nhánh 2 has a raw coordinate after replaying to its end.");
    const topology = await inspectPcbTopology(page);
    assertPcbPlyLabels(topology, "Mobile nested variation");
    assert(topology.clippedLabels.length === 0 && topology.overlaps.length === 0
      && topology.allRouteCrossings.length === 0 && topology.routeCrossings.length === 0
      && topology.duplicateViaCoordinates === 0,
    `Ván 1 mobile PCB geometry or labels are invalid: ${JSON.stringify(topology)}`);
    assert(topology.flagCount === topology.branchCount && topology.viaCount > 0 && topology.viaCoverage
      && topology.duplicateViaCoordinates === 0
      && topology.viaDetails.every((via) => via.radius >= 2.8 && via.radius <= 3.2 && via.visible),
    `Ván 1 mobile PCB is missing its branch flags or visible solder pads: ${JSON.stringify({ flags: topology.flagCount, branches: topology.branchCount, vias: topology.viaCount })}`);
    await capture(page, outputDirectory, "05-book-nested-variation.png");
    assertPcbEndpointGeometry(topology, "Mobile nested variation");
    return `branch 2 move 13 decoded as ${pcbNotation}; 3-move nested continuation replayed without raw coordinates or PCB collisions`;
  });

  await runStep(results, "mobile PCB vertical page scrolling", async () => {
    await openPcbRegressionGame(page, baseUrl);
    const interaction = await page.evaluate(() => {
      const scroll = document.querySelector("#bookPcbScroll");
      const canvas = document.querySelector("#bookPcbCanvas");
      const wheel = new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
      scroll.dispatchEvent(wheel);
      return {
        scrollTouchAction: getComputedStyle(scroll).touchAction,
        touchAction: getComputedStyle(canvas).touchAction,
        wheelPrevented: wheel.defaultPrevented,
        fullZoom: document.querySelector("#view-reader")?.classList.contains("is-pcb-fullscreen"),
      };
    });
    assert(!interaction.fullZoom && interaction.scrollTouchAction.includes("pan-y") && interaction.touchAction.includes("pan-y"),
      `The embedded Mobile PCB must allow vertical page panning: ${JSON.stringify(interaction)}.`);
    assert(!interaction.wheelPrevented, "The embedded Mobile PCB prevented the page's vertical wheel scroll.");
    const main = page.locator(".view-reader .main");
    const scrollRange = await main.evaluate((element) => {
      element.scrollTop = 0;
      return {
      overflowY: getComputedStyle(element).overflowY,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      };
    });
    assert(scrollRange.overflowY === "auto" && scrollRange.scrollHeight > scrollRange.clientHeight,
      `The Mobile Book page does not expose its vertical overflow for native scrolling: ${JSON.stringify(scrollRange)}.`);
    const swipe = await page.locator("#bookPcbScroll").evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const tabs = document.querySelector(".mobile-view-tabs").getBoundingClientRect();
      return {
        x: Math.round(bounds.left + bounds.width / 2),
        startY: Math.round(Math.min(bounds.bottom - 12, tabs.top - 12)),
        mainTop: document.querySelector(".view-reader .main").getBoundingClientRect().top,
      };
    });
    assert(swipe.startY > swipe.mainTop, `No visible PCB area is available for a vertical touch swipe: ${JSON.stringify(swipe)}.`);
    const touch = await page.context().newCDPSession(page);
    try {
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ id: 1, x: swipe.x, y: swipe.startY }],
      });
      for (let step = 1; step <= 5; step += 1) {
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ id: 1, x: swipe.x, y: swipe.startY - step * 20 }],
        });
        await page.waitForTimeout(16);
      }
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally {
      await touch.detach();
    }
    await page.waitForTimeout(100);
    const swipeScrollTop = await main.evaluate((element) => element.scrollTop);
    assert(swipeScrollTop > 0, `A vertical touch swipe over the embedded PCB did not scroll the Book page (scrollTop=${swipeScrollTop}).`);

    const scrollPosition = await main.evaluate((element) => {
      const previousBehavior = element.style.scrollBehavior;
      element.style.scrollBehavior = "auto";
      element.scrollTop = element.scrollHeight;
      const position = {
        scrollTop: element.scrollTop,
        maxScrollTop: element.scrollHeight - element.clientHeight,
      };
      element.style.scrollBehavior = previousBehavior;
      return position;
    });
    assert(Math.abs(scrollPosition.scrollTop - scrollPosition.maxScrollTop) <= 1,
      `The Book page did not reach its actual scroll end: ${JSON.stringify(scrollPosition)}`);
    const bottomNode = await page.locator("#bookPcbScroll").evaluate((element) => {
      const leaves = [...element.querySelectorAll(".book-pcb-leaf")];
      const leaf = leaves.reduce((lowest, candidate) =>
        !lowest || candidate.getBoundingClientRect().bottom > lowest.getBoundingClientRect().bottom ? candidate : lowest, null);
      const rect = leaf?.getBoundingClientRect();
      return {
        bottom: rect?.bottom ?? null,
        tabsTop: document.querySelector(".mobile-view-tabs").getBoundingClientRect().top,
      };
    });
    assert(bottomNode.bottom !== null && bottomNode.bottom <= bottomNode.tabsTop - 2,
      `The lowest PCB terminal remains covered by the Mobile bottom bar after scrolling to the end: ${JSON.stringify(bottomNode)}.`);
    await capture(page, outputDirectory, "07-book-pcb-bottom-mobile.png");

    await page.locator("#bookPcbFullscreen").click();
    await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-pcb-fullscreen"), null, { timeout: 5000 });
    await page.locator("#bookPcbFit").click();
    await page.waitForFunction(() => document.querySelector("#bookPcbCanvas")?.dataset.cameraReady === "true", null, { timeout: 5000 });
    const fittedTerminal = await page.locator("#bookPcbScroll").evaluate((element) => {
      const leaves = [...element.querySelectorAll(".book-pcb-leaf")];
      const leaf = leaves.reduce((lowest, candidate) =>
        !lowest || candidate.getBoundingClientRect().bottom > lowest.getBoundingClientRect().bottom ? candidate : lowest, null);
      const rect = leaf?.getBoundingClientRect();
      const viewport = element.getBoundingClientRect();
      return {
        bottom: rect?.bottom ?? null,
        top: rect?.top ?? null,
        viewportTop: viewport.top,
        viewportBottom: viewport.bottom,
        scrollTouchAction: getComputedStyle(element).touchAction,
        canvasTouchAction: getComputedStyle(element.querySelector(".book-pcb-canvas")).touchAction,
      };
    });
    assert(fittedTerminal.bottom !== null && fittedTerminal.top >= fittedTerminal.viewportTop
      && fittedTerminal.bottom <= fittedTerminal.viewportBottom,
    `Full Zoom Fit did not bring the lowest terminal into view: ${JSON.stringify(fittedTerminal)}.`);
    assert(fittedTerminal.scrollTouchAction === "none" && fittedTerminal.canvasTouchAction === "none",
      `Full Zoom must exclusively capture free pan gestures: ${JSON.stringify(fittedTerminal)}.`);
    await page.locator("#bookPcbClose").click();
    await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-pcb-fullscreen"), null, { timeout: 5000 });
    return `vertical touch scrollTop ${swipeScrollTop}px; lowest terminal clears tabs by ${Math.round(bottomNode.tabsTop - bottomNode.bottom)}px; Full Zoom Fit exposes the terminal`;
  });

  await runStep(results, "mobile Match default analysis view", async () => {
    const match = await selectAnalyzedMatch(page, baseUrl);
    const state = await page.evaluate(() => {
      const visible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return !element.hidden && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const visibleCharts = [...document.querySelectorAll(".ai-chart")].filter(visible);
      const chart = document.querySelector("#aiSparkline");
      const board = document.querySelector("#board");
      const chartRect = chart.getBoundingClientRect();
      const boardRect = board.getBoundingClientRect();
      return {
        tab: document.querySelector("#view-reader")?.dataset.viewTab,
        visibleChartCount: visibleCharts.length,
        chartVisible: visible(chart),
        chartBottom: chartRect.bottom,
        boardTop: boardRect.top,
        scoreLabel: document.querySelector("#sparklineScore")?.textContent.trim() || "",
      };
    });
    assert(state.tab === "info", `Expected default Match tab "info", got "${state.tab}".`);
    assert(state.visibleChartCount === 1 && state.chartVisible, `Expected one visible chart, got ${state.visibleChartCount}.`);
    assert(state.chartBottom <= state.boardTop, "The Match chart is not above the board.");
    assert(state.scoreLabel, "The Match advantage score label is empty.");
    await assertNoHorizontalOverflow(page);
    await capture(page, outputDirectory, "04-match-default.png");
    return `${match.slug}; info tab selected; one advantage chart above the board`;
  });

  await runStep(results, "mobile Match move-list endpoints", async () => {
    await page.locator('.mobile-view-tabs [data-view-tab="moves"]').click();
    const counter = page.locator("#moveCounter");
    const initial = await counter.innerText();
    const total = Number(initial.split("/")[1]?.trim());
    assert(Number.isFinite(total) && total > 0, `Invalid Match move counter: ${initial}`);

    await page.locator("#btnEnd").click();
    await page.waitForFunction((moveTotal) => {
      const [current, maximum] = (document.querySelector("#moveCounter")?.textContent || "").split("/").map((part) => Number(part.trim()));
      return current === moveTotal && maximum === moveTotal;
    }, total, { timeout: 10000 });
    await page.waitForTimeout(700);
    const endState = await page.evaluate(() => {
      const list = document.querySelector("#moveList");
      const current = list?.querySelector(".mv.current");
      const tabs = document.querySelector(".mobile-view-tabs");
      const moveRect = current?.getBoundingClientRect();
      const listRect = list?.getBoundingClientRect();
      const tabsRect = tabs?.getBoundingClientRect();
      return {
        counter: document.querySelector("#moveCounter")?.textContent.trim(),
        moveText: current?.textContent.trim() || "",
        moveTop: moveRect?.top,
        moveBottom: moveRect?.bottom,
        listTop: listRect?.top,
        listBottom: listRect?.bottom,
        tabsTop: tabsRect?.top,
      };
    });
    await capture(page, outputDirectory, "05-match-moves-end.png");

    await page.locator("#btnStart").click();
    await page.waitForFunction(() => /^0\s*\//.test(document.querySelector("#moveCounter")?.textContent || ""), null, { timeout: 10000 });
    await page.waitForTimeout(700);
    await capture(page, outputDirectory, "06-match-moves-start.png");
    assert(endState.moveText, "The final move is not highlighted in the move list.");
    assert(endState.moveTop >= endState.listTop && endState.moveBottom <= endState.listBottom, `The final move is clipped by the move list (move ${endState.moveTop}-${endState.moveBottom}px, list ${endState.listTop}-${endState.listBottom}px).`);
    assert(endState.moveBottom <= endState.tabsTop, "The final move is covered by the bottom tab bar.");
    return `final move ${endState.moveText} fully visible; start counter ${await counter.innerText()}`;
  });
}

async function runDesktop(page, outputDirectory, baseUrl, results) {
  await runStep(results, "desktop home and Book chapter", async () => {
    const menuToggle = page.locator(".site-nav .nav-item.has-children > .nav-row .nav-expand").first();
    await menuToggle.click();
    assert(await menuToggle.getAttribute("aria-expanded") === "true", "The Desktop Kỳ phổ menu did not open on click.");
    await page.mouse.click(1400, 850);
    await page.waitForFunction(() => !document.querySelector(".site-nav .nav-item.is-open"));
    await menuToggle.click();
    const menuLink = page.locator(".site-nav .nav-item.is-open .nav-sub a").first();
    await menuLink.click();
    await page.waitForFunction(() => !document.querySelector(".site-nav .nav-item.is-open"));

    const { book, chapter, game } = await openPcbRegressionGame(page, baseUrl);
    try {
      assert(!(await page.locator("#bookPcbClose").isVisible()), "The Full Zoom close button is visible in normal Desktop mode.");
      const titleLayout = await page.locator("#gameTitle").evaluate((title) => {
        const style = getComputedStyle(title);
        return { whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap };
      });
      assert(titleLayout.whiteSpace === "nowrap" && titleLayout.overflowWrap !== "anywhere",
        `Desktop Book game titles should stay on one line: ${JSON.stringify(titleLayout)}.`);
      await page.locator("#libraryDrawerTrigger").click();
      await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"), null, { timeout: 10000 });
      const contents = await page.evaluate(() => {
        const activeGame = document.querySelector("#libraryTree .library-game.is-active");
        const rect = activeGame?.getBoundingClientRect();
        const list = document.querySelector("#libraryTree");
        const itemBounds = activeGame?.getBoundingClientRect();
        const listBounds = list?.getBoundingClientRect();
        return {
          activeGameVisible: Boolean(itemBounds && listBounds && rect.width > 0 && rect.height > 0
            && itemBounds.bottom > listBounds.top && itemBounds.top < listBounds.bottom),
          drawerOpen: document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"),
        };
      });
      assert(contents.activeGameVisible && contents.drawerOpen,
        `Desktop contents navigation did not open the drawer around the active game: ${JSON.stringify(contents)}`);
      assert(await page.locator("#libraryTreeActions").count() === 0,
        "Tree-wide actions should not be rendered in the library drawer.");

      const searchTerm = book.title.normalize("NFD").replace(/[\u0300-\u036f]/gu, "").toLowerCase();
      await page.locator("#gameSearch").fill(searchTerm);
      await page.waitForFunction((slug) => document.querySelector(`#libraryTree .library-node-link[href*="/sach/${slug}"]`), book.slug, { timeout: 10000 });
      assert(await page.locator(`#libraryTree .library-node-link[href*="/sach/${book.slug}"]`).count() > 0,
        "Desktop library search did not match a Vietnamese book title without diacritics.");
      await page.locator("#gameSearch").fill("");
      await page.locator("#librarySidebarToggle").click();
      await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"));

      const navigation = page.locator("#bookGameNavigation");
      assert(await navigation.isVisible(), "Desktop Book game navigation is not visible.");
      const initialHash = await page.evaluate(() => location.hash);
      const initialHistoryLength = await page.evaluate(() => history.length);
      const adjacent = await page.evaluate(() => {
        const next = document.querySelector("[data-book-game-next]");
        const previous = document.querySelector("[data-book-game-prev]");
        return next && !next.disabled ? "next" : previous && !previous.disabled ? "previous" : "";
      });
      assert(adjacent, "The Desktop Book navigation has no adjacent game to test.");
      await page.locator(`[data-book-game-${adjacent}]`).click();
      await page.waitForFunction((href) => location.hash !== href, initialHash);
      assert(await page.evaluate(() => history.length) === initialHistoryLength,
        "Desktop adjacent-game navigation added a browser-history entry.");

      await page.locator("#readerBreadcrumb .reader-crumb-book").click();
      await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"));
      assert(await page.locator("#libraryTree .library-book.is-open").count() > 0,
        "The Desktop book breadcrumb did not open the matching book in the library drawer.");
      await page.locator("#librarySidebarToggle").click();
      await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"));
      await page.locator("#readerBreadcrumb .reader-crumb-chapter").click();
      await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"));
      assert(await page.locator("#libraryTree .library-chapter.is-open").count() > 0,
        "The Desktop chapter breadcrumb did not open the matching chapter in the library drawer.");
      await page.locator("#librarySidebarToggle").click();
      await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-library-drawer-open"));
      await openPcbRegressionGame(page, baseUrl);
      await capture(page, outputDirectory, "06-book-desktop-contents.png");

      await page.waitForFunction(() => {
      const column = document.querySelector(".match-analysis-column");
      const boardCluster = document.querySelector(".view-reader .board-cluster");
      const controls = document.querySelector(".view-reader .controls");
      const start = document.querySelector("#bookPcbCanvas [data-pcb-start]");
      const scroll = document.querySelector("#bookPcbScroll");
      const columnBounds = column?.getBoundingClientRect();
      const clusterBounds = boardCluster?.getBoundingClientRect();
      const controlsBounds = controls?.getBoundingClientRect();
      const startBounds = start?.getBoundingClientRect();
      const scrollBounds = scroll?.getBoundingClientRect();
      return columnBounds && clusterBounds && controlsBounds
        && Math.abs(columnBounds.top - clusterBounds.top) <= 4
        && Math.abs(columnBounds.bottom - controlsBounds.bottom) <= 4
        && startBounds && scrollBounds
        && startBounds.left >= scrollBounds.left
        && startBounds.right <= scrollBounds.right
        && startBounds.top >= scrollBounds.top
        && startBounds.bottom <= scrollBounds.bottom;
      }, undefined, { timeout: 10000 });
    } catch (error) {
      const geometry = await page.evaluate(() => {
        const bounds = (selector) => {
          const element = document.querySelector(selector);
          const rect = element?.getBoundingClientRect();
          return rect && { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
        };
        return {
          column: bounds(".match-analysis-column"),
          cluster: bounds(".view-reader .board-cluster"),
          controls: bounds(".view-reader .controls"),
          start: bounds("#bookPcbCanvas [data-pcb-start]"),
          scroll: bounds("#bookPcbScroll"),
        };
      });
      throw new Error(`${error.message}; Desktop PCB readiness geometry: ${JSON.stringify(geometry)}`);
    }
    const pcb = await page.evaluate(() => {
      const visible = (element) => {
        const bounds = element?.getBoundingClientRect();
        return Boolean(element && !element.hidden && bounds?.width > 0 && bounds?.height > 0);
      };
      const panel = document.querySelector("#bookPcbOverlay");
      const column = document.querySelector(".match-analysis-column");
      const comments = document.querySelector("#commentPanel");
      const moveColumn = document.querySelector(".sheet-moves");
      const boardCluster = document.querySelector(".view-reader .board-cluster");
      const controls = document.querySelector(".view-reader .controls");
      const scroll = document.querySelector("#bookPcbScroll");
      const start = document.querySelector("#bookPcbCanvas [data-pcb-start]");
      const choices = [...document.querySelectorAll(".book-pcb-choice")];
      const traceAlignment = choices.map((choice) => {
        const x = Number.parseFloat(choice.style.left);
        const y = Number.parseFloat(choice.style.top) + choice.offsetHeight / 2;
        const route = [...document.querySelectorAll('.book-pcb-trace[data-pcb-trace="route"] path')]
          .map((path) => path.getAttribute("d")?.match(/^M\s+([-\d.]+)\s+([-\d.]+)/u))
          .find((match) => match && Math.abs(Number(match[1]) - x) < 0.1 && Math.abs(Number(match[2]) - y) < 0.1);
        return {
          branch: choice.dataset.branch,
          globalPly: choice.dataset.globalPly,
          x,
          y,
          aligned: Boolean(route),
        };
      });
      const rect = (element) => {
        const bounds = element.getBoundingClientRect();
        return { top: bounds.top, bottom: bounds.bottom, left: bounds.left, right: bounds.right, height: bounds.height };
      };
      const reader = document.querySelector("#view-reader");
      const main = document.querySelector(".view-reader .main");
      const pcbCanvas = document.querySelector("#bookPcbCanvas");
      const rootNode = choices[0]?.dataset.pcbNode;
      const rootChoices = rootNode
        ? choices.filter((choice) => choice.dataset.pcbNode === rootNode)
        : [];
      const startCenterX = start ? (start.getBoundingClientRect().left + start.getBoundingClientRect().right) / 2 : null;
      const rootChoiceCenterX = rootChoices.length
        ? rootChoices.reduce((sum, choice) => {
          const bounds = choice.getBoundingClientRect();
          return sum + (bounds.left + bounds.right) / 2;
        }, 0) / rootChoices.length
        : null;
      const rootChoiceRects = rootChoices.map((choice) => choice.getBoundingClientRect())
        .sort((first, second) => first.left - second.left);
      const rootChoiceGaps = rootChoiceRects.slice(1)
        .map((bounds, index) => bounds.left - rootChoiceRects[index].right);
      const maxCardWidth = Math.max(0, ...choices.map((choice) => choice.getBoundingClientRect().width));
      const laneCount = new Set(choices.map((choice) => choice.dataset.pcbBranch)).size;
      return {
        panelVisible: visible(panel),
        orientation: document.querySelector("#bookPcbCanvas")?.dataset.orientation,
        panel: visible(panel) ? rect(panel) : null,
        column: visible(column) ? rect(column) : null,
        comments: visible(comments) ? rect(comments) : null,
        moveColumn: visible(moveColumn) ? rect(moveColumn) : null,
        boardCluster: visible(boardCluster) ? rect(boardCluster) : null,
        controls: visible(controls) ? rect(controls) : null,
        main: visible(main) ? rect(main) : null,
        columnMarginTop: visible(column) ? getComputedStyle(column).marginTop : null,
        columnGridRow: visible(column) ? getComputedStyle(column).gridRow : null,
        metricHeight: reader?.style.getPropertyValue("--viewer-column-height"),
        metricOffset: reader?.style.getPropertyValue("--viewer-column-offset"),
        startBounds: visible(start) ? rect(start) : null,
        scrollBounds: visible(scroll) ? rect(scroll) : null,
        startCenterX,
        rootChoiceCenterX,
        minimumRootChoiceGap: rootChoiceGaps.length ? Math.min(...rootChoiceGaps) : null,
        contentWidth: Number.parseFloat(pcbCanvas?.querySelector(".book-pcb-content")?.style.width || "0"),
        fixedLaneWidthEstimate: laneCount * maxCardWidth + Math.max(0, laneCount - 1) * 42 + 48,
        choices: choices.map((choice) => ({
          label: choice.querySelector("strong")?.textContent.trim() || "",
          branch: choice.dataset.branch,
          ply: choice.dataset.ply,
          main: choice.dataset.main,
          x: Number.parseFloat(choice.style.left),
          y: Number.parseFloat(choice.style.top),
          globalPly: Number(choice.dataset.globalPly),
          height: choice.getBoundingClientRect().height,
        })),
        tracesAlignWithChoices: traceAlignment.every(({ aligned }) => aligned),
        traceAlignmentFailures: traceAlignment.filter(({ aligned }) => !aligned).slice(0, 4),
        hasStart: Boolean(document.querySelector("#bookPcbCanvas [data-pcb-start]")),
        startY: Number.parseFloat(document.querySelector("#bookPcbCanvas [data-pcb-start]")?.style.top || "NaN"),
        hasFlag: Boolean(document.querySelector("#bookPcbCanvas [data-pcb-leaf-branch] .book-pcb-flag")),
        rawCoordinates: choices.some((choice) => /^\d{4}$/.test(choice.querySelector("strong")?.textContent.trim() || "")),
        unclearLabels: choices.some((choice) => /chưa rõ/i.test(choice.querySelector("strong")?.textContent || "")),
        viewport: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
      };
    });
    const topology = await inspectPcbTopology(page);
    const exportResult = await verifyPcbPngExport(page, outputDirectory);
    assertPcbPlyLabels(topology, "Desktop");
    assert(pcb.panelVisible, "The Desktop Book branch diagram is not open by default.");
    assert(pcb.orientation === "vertical", `Expected a top-to-bottom Desktop PCB layout, got ${pcb.orientation}.`);
    assert(pcb.panel && pcb.column, "The Desktop PCB panel is not visible in the right column.");
    assert(pcb.panel.height / pcb.column.height >= 0.58 && pcb.panel.height / pcb.column.height <= 0.76, `Expected the PCB panel to occupy about two thirds of the right column, got ${(pcb.panel.height / pcb.column.height * 100).toFixed(1)}%.`);
    assert(
      pcb.comments
        && pcb.comments.top >= pcb.panel.bottom - 2
        && pcb.comments.bottom <= pcb.column.bottom + 2,
      "The comments panel is not contained below the Desktop PCB.",
    );
    assert(
      pcb.boardCluster && pcb.controls
        && Math.abs(pcb.column.top - pcb.boardCluster.top) <= 2
        && Math.abs(pcb.column.bottom - pcb.controls.bottom) <= 4
        && pcb.comments && Math.abs(pcb.comments.bottom - pcb.controls.bottom) <= 2
        && pcb.moveColumn && Math.abs(pcb.moveColumn.bottom - pcb.controls.bottom) <= 2,
      `The right column does not align with the board and controls: ${JSON.stringify({ column: pcb.column, boardCluster: pcb.boardCluster, controls: pcb.controls, main: pcb.main, columnMarginTop: pcb.columnMarginTop, columnGridRow: pcb.columnGridRow, metricHeight: pcb.metricHeight, metricOffset: pcb.metricOffset })}`,
    );
    assert(
      pcb.panel.height / pcb.column.height >= 0.65
        && pcb.panel.height / pcb.column.height <= 0.68
        && (pcb.column.height - pcb.panel.height) / pcb.column.height >= 0.32
        && (pcb.column.height - pcb.panel.height) / pcb.column.height <= 0.35,
      `Expected PCB and comments to occupy roughly two thirds and one third, got ${(pcb.panel.height / pcb.column.height * 100).toFixed(1)}% and ${((pcb.column.height - pcb.panel.height) / pcb.column.height * 100).toFixed(1)}%.`,
    );
    assert(pcb.hasStart && pcb.hasFlag, "The PCB start terminal or finish flag is missing.");
    assert(topology.flagCount === topology.branchCount && topology.terminalBranches.join(",") === "0,1,2,3",
      `Desktop Ván 288 must display one independent finish flag for each of its four lines: ${JSON.stringify(topology.terminalBranches)}`);
    assertInitialPcbCamera(topology.camera, "Desktop Ván 288");
    assert(
      pcb.startCenterX !== null && pcb.rootChoiceCenterX !== null
        && Math.abs(pcb.startCenterX - pcb.rootChoiceCenterX) <= 2,
      `Desktop PCB start terminal is not centered over the root choices: ${JSON.stringify({ start: pcb.startCenterX, root: pcb.rootChoiceCenterX })}`,
    );
    assert(pcb.minimumRootChoiceGap === null || pcb.minimumRootChoiceGap >= 20,
      `Desktop PCB root lanes do not leave enough trace clearance: ${pcb.minimumRootChoiceGap}px gap`);
    assert(pcb.contentWidth < pcb.fixedLaneWidthEstimate * 0.92,
      `Desktop PCB layout did not compact its lane contours: ${JSON.stringify({ width: pcb.contentWidth, fixedLaneEstimate: pcb.fixedLaneWidthEstimate })}`);
    assert(topology.overlaps.length === 0, `Desktop PCB nodes overlap: ${JSON.stringify(topology.overlaps)}`);
    assert(topology.duplicateViaCoordinates === 0, `Desktop PCB has duplicate solder pads at the same coordinate: ${topology.duplicateViaCoordinates}`);
    assert(topology.clippedLabels.length === 0, `Desktop PCB labels are clipped: ${JSON.stringify(topology.clippedLabels)}`);
    assert(topology.allRouteCrossings.length === 0, `Desktop PCB wires cross node keep-outs: ${JSON.stringify(topology.allRouteCrossings)}`);
    assert(topology.routeCrossings.length === 0, `Desktop PCB has crossing traces: ${JSON.stringify(topology.routeCrossings)}`);
    assert(topology.camera.adaptiveAngleCount > 0 && topology.camera.roundedAdaptivePathCount > 0,
      `Desktop PCB branch routes do not show rounded adaptive-angle segments: ${JSON.stringify(topology.camera)}`);
    assert(topology.viaCount > 0 && topology.viaCoverage && topology.viaDetails.every((via) => via.radius >= 2.8 && via.radius <= 3.2 && via.visible),
      `Desktop PCB solder pads are missing, misplaced, or invisible: ${JSON.stringify({ count: topology.viaCount, coverage: topology.viaCoverage })}`);
    assertPcbEndpointGeometry(topology, "Desktop");
    assert(
      pcb.startBounds && pcb.scrollBounds
        && pcb.startBounds.left >= pcb.scrollBounds.left
        && pcb.startBounds.right <= pcb.scrollBounds.right
        && pcb.startBounds.top >= pcb.scrollBounds.top
        && pcb.startBounds.bottom <= pcb.scrollBounds.bottom,
      `Desktop PCB did not auto-focus the start position in its viewport: ${JSON.stringify({ start: pcb.startBounds, scroll: pcb.scrollBounds })}`,
    );
    assert(pcb.choices.length > 0, "The Desktop PCB has no branch choices.");
    assert(pcb.choices.every((choice) => choice.height >= 44), "Desktop PCB move cards have not been enlarged for desktop.");
    assert(pcb.choices.every((choice) => choice.label && !/^\d{4}$/.test(choice.label) && !/chưa rõ/i.test(choice.label)), "The Desktop PCB contains raw coordinates or an unclear move label.");
    assert(pcb.tracesAlignWithChoices, `Desktop PCB route wires do not meet the bottom edge of their move nodes: ${JSON.stringify(pcb.traceAlignmentFailures)}`);
    assert(pcb.choices.some((choice) => choice.y > pcb.startY), "PCB branch choices are not positioned below the start terminal.");
    assert(pcb.documentWidth <= pcb.viewport && pcb.bodyWidth <= pcb.viewport, "Desktop Book layout overflows horizontally.");
    await assertNoHorizontalOverflow(page);
    await capture(page, outputDirectory, "01-book-desktop.png");
    const headerState = await page.evaluate(() => {
      const title = document.querySelector("#bookPcbTitle");
      const zoomOut = document.querySelector("#bookPcbZoomOut");
      const zoomIn = document.querySelector("#bookPcbZoomIn");
      const choice = document.querySelector(".book-pcb-choice");
      return {
        titleFits: title?.scrollWidth <= title?.clientWidth,
        zoomButtonsHidden: getComputedStyle(zoomOut).display === "none" && getComputedStyle(zoomIn).display === "none",
        cardWidth: choice?.getBoundingClientRect().width || 0,
      };
    });
    assert(headerState.titleFits && headerState.zoomButtonsHidden,
      `Desktop PCB title is clipped or zoom buttons are visible: ${JSON.stringify(headerState)}`);
    assert(headerState.cardWidth >= 56, `Desktop PCB move cards are too narrow: ${headerState.cardWidth}px`);
    const alternate = page.locator('#bookPcbCanvas .book-pcb-choice[data-pcb-branch="3"][data-pcb-global-ply="1"]');
    await alternate.waitFor({ state: "visible", timeout: 10000 });
    const expectedPly = await alternate.getAttribute("data-pcb-ply");
    await alternate.click();
    await page.waitForFunction((ply) => new RegExp(`^${ply}\\s*/`).test(document.querySelector("#moveCounter")?.textContent || ""), expectedPly);
    await page.waitForFunction(() => document.querySelector("#bookPcbCanvas")?.dataset.cameraReady === "true", null, { timeout: 5000 });
    const selectedTopology = await inspectPcbTopology(page);
    assertFocusedPcbCamera(selectedTopology.camera, "Desktop branch selection");
    assertPcbPlyLabels(selectedTopology, "Desktop after branch selection");
    assert(selectedTopology.plyLabels.some((label) => label.active),
      "Desktop did not light a move number after selecting a branch.");
    const selected = await page.locator("#bookPcbCanvas .book-pcb-choice.is-current").count();
    assert(selected === 1, "Selecting a PCB variation did not synchronize the current move.");
    assert(await page.locator("#bookPcbCanvas .book-pcb-trace.is-active").count() > 0, "Selecting a PCB variation did not highlight its active route.");
    const zoom = page.locator("#bookPcbZoomLevel");
    const zoomBeforeWheel = await zoom.innerText();
    await page.locator("#bookPcbScroll").hover();
    for (let step = 0; step < 5; step += 1) await page.mouse.wheel(0, -120);
    await page.waitForFunction((value) => document.querySelector("#bookPcbZoomLevel")?.textContent !== value, zoomBeforeWheel);
    assert((await zoom.innerText()).trim() === "130%", `Desktop wheel zoom did not reach 130%: ${await zoom.innerText()}`);
    const zoomedTopology = await inspectPcbTopology(page);
     assert(zoomedTopology.clippedLabels.length === 0 && zoomedTopology.duplicateViaCoordinates === 0,
       `Desktop PCB cards clip notation or duplicate solder pads at 130%: ${JSON.stringify({ labels: zoomedTopology.clippedLabels, pads: zoomedTopology.duplicateViaCoordinates })}`);
    await zoom.click();
    assert((await zoom.innerText()).trim() === "100%", "Tapping the zoom percentage did not reset Desktop PCB zoom.");
    const scroll = page.locator("#bookPcbScroll");
    const dragPoint = await scroll.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const candidates = [
        [bounds.left + 12, bounds.top + 12],
        [bounds.right - 12, bounds.top + 12],
        [bounds.left + 12, bounds.bottom - 12],
        [bounds.right - 12, bounds.bottom - 12],
        [bounds.left + bounds.width / 2, bounds.top + 12],
        [bounds.left + bounds.width / 2, bounds.bottom - 12],
      ];
      const point = candidates.find(([x, y]) => !document.elementFromPoint(x, y)?.closest("button"));
      const canvas = document.querySelector("#bookPcbCanvas");
      const zoom = Number(canvas?.style.getPropertyValue("--book-pcb-zoom") || 1);
      const panY = Number.parseFloat(canvas?.style.getPropertyValue("--book-pcb-pan-y") || "0");
      const contentHeight = Number(canvas?.dataset.baseHeight || 0) * zoom;
      return point ? {
        x: point[0],
        y: point[1],
        panY,
        contentHeight,
        viewportHeight: element.clientHeight,
      } : null;
    });
    assert(dragPoint, "Desktop PCB has no blank area available for drag-to-pan.");
    const dragDirection = dragPoint.contentHeight <= dragPoint.viewportHeight || dragPoint.panY < -5 ? 60 : -60;
    await page.mouse.move(dragPoint.x, dragPoint.y);
    await page.mouse.down();
    await page.mouse.move(dragPoint.x, dragPoint.y + dragDirection, { steps: 5 });
    await page.mouse.up();
    await page.waitForFunction((previous) => {
      const value = Number.parseFloat(document.querySelector("#bookPcbCanvas")?.style.getPropertyValue("--book-pcb-pan-y") || "0");
      return Math.abs(value - previous) > 1;
    }, dragPoint.panY, { timeout: 5000 });
    await page.locator('.book-pcb-leaf[data-pcb-leaf-branch="3"]').click();
    await page.waitForFunction(() => /^10\s*\/\s*10$/.test(document.querySelector("#moveCounter")?.textContent?.trim() || ""), null, { timeout: 10000 });
    const activeTopology = await inspectPcbTopology(page);
    assert(activeTopology.activeRouteBranches.length > 0 && activeTopology.activeRouteBranches.every((branch) => branch === "3"),
      `Desktop active route includes a branch other than the third variation: ${JSON.stringify(activeTopology.activeRouteBranches)}`);
    assert(activeTopology.activeRouteCrossings.length === 0,
      `Desktop active route crosses sibling move nodes: ${JSON.stringify(activeTopology.activeRouteCrossings)}`);
    assert(activeTopology.allRouteCrossings.length === 0,
      `A Desktop PCB wire crosses a node keep-out: ${JSON.stringify(activeTopology.allRouteCrossings)}`);
    await capture(page, outputDirectory, "03-book-pcb-branch-3-end.png");
    await assertNoHorizontalOverflow(page);
    const columnBottomDelta = pcb.column.bottom - pcb.controls.bottom;
    const pcbShare = pcb.panel.height / pcb.column.height * 100;
    return `${book.title} / ${chapter.title}; PNG export ${exportResult}; column/control bottom delta ${columnBottomDelta.toFixed(2)}px, PCB share ${pcbShare.toFixed(1)}%, variation sync, button/wheel zoom, and drag-to-pan verified`;
  });

  await runStep(results, "desktop empty-root PCB games 5 and 9", async () => {
    const pageErrors = [];
    const onPageError = (error) => pageErrors.push(error.message);
    page.on("pageerror", onPageError);
    const games = [];
    try {
      for (const ordinal of [5, 9]) {
        games.push(await openEmptyRootPcbGame(page, baseUrl, ordinal));
      }
    } finally {
      page.off("pageerror", onPageError);
    }
    assert(pageErrors.length === 0, `Empty-root PCB games raised browser errors: ${pageErrors.join("; ")}`);
    return games.map((game, index) => `Ván ${[5, 9][index]} ${game.title.trim()}`).join("; ");
  });

  await runStep(results, "desktop nested-variation replay", async () => {
    await openNestedVariationRegressionGame(page, baseUrl);
    await page.waitForFunction(() => document.querySelector("#bookPcbCanvas")?.dataset.cameraReady === "true", null, { timeout: 5000 });
    assertInitialPcbCamera((await inspectPcbTopology(page)).camera, "Desktop Ván 1");
    const branchChoice = page.locator('.book-pcb-choice[data-pcb-branch="2"][data-pcb-global-ply="13"]');
    await branchChoice.waitFor({ state: "visible", timeout: 10000 });
    const pcbNotation = await branchChoice.locator("strong").textContent();
    assert(pcbNotation?.trim() === "士5.4", `Nested variation move 13 should decode as 士5.4, got "${pcbNotation}".`);
    await branchChoice.click();
    await page.waitForFunction(() => {
      const counter = document.querySelector("#moveCounter")?.textContent?.trim() || "";
      const meta = document.querySelector("#gameMeta")?.textContent || "";
      return /^1\s*\/\s*3$/u.test(counter) && meta.includes("Nhánh 2");
    }, null, { timeout: 10000 });
    const movesBeforeEnd = await page.locator("#moveList .mv").allTextContents();
    assert(!movesBeforeEnd.some((text) => /^\d{4}$/u.test(text.trim())),
      "Ván 1 Nhánh 2 shows an undecoded four-digit move in the Desktop move list.");
    await page.locator("#btnEnd").click();
    await page.waitForFunction(() => /^3\s*\/\s*3$/u.test(document.querySelector("#moveCounter")?.textContent?.trim() || ""), null, { timeout: 10000 });
    const movesAtEnd = await page.locator("#moveList .mv").allTextContents();
    assert(!movesAtEnd.some((text) => /^\d{4}$/u.test(text.trim())),
      "Ván 1 Nhánh 2 has a raw coordinate after replaying to its end.");
    const topology = await inspectPcbTopology(page);
    assert(topology.clippedLabels.length === 0 && topology.overlaps.length === 0
      && topology.allRouteCrossings.length === 0 && topology.routeCrossings.length === 0
      && topology.duplicateViaCoordinates === 0,
      `Ván 1 Desktop PCB geometry or labels are invalid: ${JSON.stringify(topology)}`);
    assert(topology.flagCount === topology.branchCount && topology.viaCount > 0 && topology.viaCoverage
      && topology.viaDetails.every((via) => via.radius >= 2.8 && via.radius <= 3.2 && via.visible),
    `Ván 1 Desktop PCB is missing its branch flags or visible solder pads: ${JSON.stringify({ flags: topology.flagCount, branches: topology.branchCount, vias: topology.viaCount })}`);
    assertPcbEndpointGeometry(topology, "Desktop nested variation");
    const alignment = await page.evaluate(() => {
      const comment = document.querySelector("#commentPanel")?.getBoundingClientRect();
      const controls = document.querySelector(".view-reader .controls")?.getBoundingClientRect();
      const moveList = document.querySelector(".sheet-moves")?.getBoundingClientRect();
      return {
        commentDelta: comment && controls ? Math.abs(comment.bottom - controls.bottom) : null,
        moveListDelta: comment && moveList ? Math.abs(comment.bottom - moveList.bottom) : null,
      };
    });
    assert(alignment.commentDelta !== null && alignment.commentDelta <= 2 && alignment.moveListDelta <= 2,
      `Desktop Book columns do not share a common bottom edge: ${JSON.stringify(alignment)}`);
    await capture(page, outputDirectory, "05-book-nested-variation.png");
    return `branch 2 move 13 decoded as ${pcbNotation}; 3-move nested continuation replayed without raw coordinates or PCB collisions; bottom-edge delta ${alignment.commentDelta?.toFixed(2)}px`;
  });

  await runStep(results, "desktop Full Zoom Escape", async () => {
    await openPcbRegressionGame(page, baseUrl);
    const moveCount = await page.locator("#moveList button[data-ply]").count();
    assert(moveCount > 0, "The regression book has no moves available for Full Zoom centering.");
    await page.locator("#moveList button[data-ply]").nth(Math.min(5, moveCount - 1)).click();
    await page.waitForFunction(() => document.querySelector("#bookPcbCanvas")?.dataset.currentGlobalPly === "6", null, { timeout: 10000 });
    await page.locator("#bookPcbFullscreen").click();
    await page.waitForFunction(() => document.querySelector("#view-reader")?.classList.contains("is-pcb-fullscreen")
      && history.state?.chessOverlay === "diagram-fullscreen");
    await page.locator("#bookPcbFit").click();
    await page.waitForTimeout(250);
    const fitBounds = await page.evaluate(() => {
      const scroll = document.querySelector("#bookPcbScroll");
      const rect = scroll.getBoundingClientRect();
      const viewport = {
        left: rect.left + scroll.clientLeft,
        right: rect.left + scroll.clientLeft + scroll.clientWidth,
        top: rect.top + scroll.clientTop,
        bottom: rect.top + scroll.clientTop + scroll.clientHeight,
      };
      const elements = [...document.querySelectorAll("#bookPcbCanvas .book-pcb-start, #bookPcbCanvas .book-pcb-choice, #bookPcbCanvas .book-pcb-ply-label, #bookPcbCanvas .book-pcb-leaf, #bookPcbCanvas .book-pcb-wires path, #bookPcbCanvas .book-pcb-wires circle")];
      const bounds = elements.map((element) => element.getBoundingClientRect());
      const outside = bounds.map((rect, index) => ({
        element: `${elements[index].tagName.toLowerCase()}.${elements[index].className.baseVal || elements[index].className || ""}`,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      })).filter((rect) => rect.left < viewport.left - 2 || rect.right > viewport.right + 2
        || rect.top < viewport.top - 2 || rect.bottom > viewport.bottom + 2).slice(0, 6);
      return {
        zoom: document.querySelector("#bookPcbZoomLevel")?.textContent.trim(),
        count: bounds.length,
        viewport: { left: viewport.left, right: viewport.right, top: viewport.top, bottom: viewport.bottom },
        outside,
        allVisible: bounds.length > 0 && bounds.every((rect) => rect.left >= viewport.left - 2
          && rect.right <= viewport.right + 2 && rect.top >= viewport.top - 2 && rect.bottom <= viewport.bottom + 2),
      };
    });
    assert(fitBounds.allVisible,
      `Full Zoom Fit did not bring the complete PCB into the viewport: ${JSON.stringify(fitBounds)}`);

    await page.locator("#bookPcbCenter").click();
    await page.waitForTimeout(250);
    const centered = await page.evaluate(() => {
      const scroll = document.querySelector("#bookPcbScroll");
      const canvas = document.querySelector("#bookPcbCanvas");
      const focusX = Number(canvas?.dataset.focusX);
      const focusY = Number(canvas?.dataset.focusY);
      const zoom = Number(canvas?.style.getPropertyValue("--book-pcb-zoom") || 1);
      const panX = Number.parseFloat(canvas?.style.getPropertyValue("--book-pcb-pan-x") || "0");
      const panY = Number.parseFloat(canvas?.style.getPropertyValue("--book-pcb-pan-y") || "0");
      if (!Number.isFinite(focusX) || !Number.isFinite(focusY)) return null;
      return {
        deltaX: Math.abs(panX + focusX * zoom - scroll.clientWidth / 2),
        deltaY: Math.abs(panY + focusY * zoom - scroll.clientHeight / 2),
        width: scroll.clientWidth,
        height: scroll.clientHeight,
      };
    });
    assert(centered && centered.deltaX <= centered.width * 0.35 && centered.deltaY <= centered.height * 0.35,
      `Full Zoom Center did not bring the active PCB node into the viewport center: ${JSON.stringify(centered)}`);
    const titleBefore = await page.locator("#gameTitle").textContent();
    const counterBefore = await page.locator("#moveCounter").textContent();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("#view-reader")?.classList.contains("is-pcb-fullscreen")
      && !history.state?.chessOverlay);
    assert(await page.locator("#gameTitle").textContent() === titleBefore
      && await page.locator("#moveCounter").textContent() === counterBefore,
    "Desktop Escape changed the active game or move position while closing Full Zoom.");
    return "Escape closes Full Zoom, clears its history state, and preserves the active game position";
  });

  await runStep(results, "desktop analyzed Match layout", async () => {
    const match = await selectAnalyzedMatch(page, baseUrl);
    const layout = await page.evaluate(() => {
      const isVisibleElement = (element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return !element.hidden && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const visible = (selector) => [...document.querySelectorAll(selector)].filter(isVisibleElement);
      const chart = visible("#aiChart, #aiSparkline")[0];
      const moveList = document.querySelector("#moveList");
      const board = document.querySelector("#board");
      const rect = (element) => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, width: bounds.width, height: bounds.height };
      };
      return {
        chart: chart ? rect(chart) : null,
        moveList: isVisibleElement(moveList) ? rect(moveList) : null,
        board: isVisibleElement(board) ? rect(board) : null,
        viewport: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
      };
    });
    assert(layout.chart, "No analysis chart is visible on the desktop Match view.");
    assert(layout.moveList, "The desktop move list is not visible.");
    assert(layout.board, "The desktop board is not visible.");
    assert(layout.documentWidth <= layout.viewport && layout.bodyWidth <= layout.viewport, "Desktop layout overflows horizontally.");
    for (const [name, bounds] of [["chart", layout.chart], ["move list", layout.moveList], ["board", layout.board]]) {
      assert(bounds.left >= 0 && bounds.right <= layout.viewport, `Desktop ${name} extends outside the viewport.`);
    }
    await capture(page, outputDirectory, "02-match-desktop.png");
    return `${match.slug}; chart, board, and move list visible without horizontal overflow`;
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const runOutputDirectory = await createOutputDirectory(options);
  for (const target of options.targets) {
    await mkdir(path.join(runOutputDirectory, target));
  }
  const browser = await launchBrowser(options.headless);
  const results = [];
  const targetDiagnostics = [];

  try {
    for (const target of options.targets) {
      const mobile = target === "mobile";
      const outputDirectory = path.join(runOutputDirectory, target);
      const context = await browser.newContext({
        viewport: mobile ? { width: 393, height: 873 } : { width: 1440, height: 900 },
        isMobile: mobile,
        hasTouch: mobile,
        acceptDownloads: true,
      });
      const page = await context.newPage();
      const diagnostics = { pageErrors: [], consoleErrors: [], httpErrors: [] };
      attachDiagnostics(page, diagnostics);

      console.log(`\n${target.toUpperCase()} ${mobile ? "393x873" : "1440x900"} — ${options.headless ? "headless" : "headed"}`);
      await page.goto(options.baseUrl, { waitUntil: "networkidle", timeout: 45000 });
      if (mobile) await runMobile(page, outputDirectory, options.baseUrl, results);
      else await runDesktop(page, outputDirectory, options.baseUrl, results);

      targetDiagnostics.push({ target, diagnostics });
      await context.close();
    }
  } finally {
    await browser.close();
    console.log(`\nScreenshots saved to: ${runOutputDirectory}`);
  }

  console.log("\nDIAGNOSTICS");
  for (const { target, diagnostics } of targetDiagnostics) {
    console.log(`${target}: ${diagnostics.pageErrors.length} pageerror, ${diagnostics.consoleErrors.length} console.error, ${diagnostics.httpErrors.length} HTTP response(s) >= 400`);
    for (const error of diagnostics.pageErrors) console.error(`  pageerror: ${error.message}\n${error.stack}`);
    for (const error of diagnostics.consoleErrors) console.error(`  console.error: ${error.message} (${error.location.url || "unknown URL"})`);
    for (const error of diagnostics.httpErrors) console.error(`  HTTP ${error.status} ${error.method} ${error.url}`);
  }

  const failures = results.filter((result) => result.status === "FAIL");
  console.log(`\nRESULT ${results.length - failures.length} passed, ${failures.length} failed.`);
  if (failures.length) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
