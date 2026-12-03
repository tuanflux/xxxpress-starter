#!/usr/bin/env node

import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BASE_URL = "http://localhost:8787";

function parseArgs(args) {
  let target = "both";
  let headed = false;
  let forceHeadless = false;
  let baseUrl = process.env.CHESSPRESS_BASE_URL || DEFAULT_BASE_URL;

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
    if (option === "target" || option === "mode" || option === "base-url") {
      const equalsAt = arg.indexOf("=");
      let value = equalsAt >= 0 ? arg.slice(equalsAt + 1) : args[index + 1];
      if (equalsAt < 0) index += 1;
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for --${option}`);
      }
      if (option === "base-url") {
        baseUrl = value;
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
  };
}

function printHelp() {
  console.log(`Usage: node scripts/check_mobile_ui.mjs [options]

Options:
  --target, --mode <mobile|desktop|both>  Test target (default: both)
  --headed, --headful                     Show the browser window
  --headless                              Force headless mode
  --base-url <url>                        App URL (default: http://localhost:8787)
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

async function openBook(page, baseUrl) {
  const selection = await discoverBook(page);
  await page.goto(`${baseUrl}/#/ky-pho`, { waitUntil: "networkidle" });
  const card = page.locator(`.book-card[data-slug="${selection.book.slug}"]`);
  await card.waitFor({ state: "visible", timeout: 20000 });
  await card.click();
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
      visibleTabs.length === 2 && visibleTabs[0] === "Rẽ nhánh" && visibleTabs[1] === "Mục lục",
      `Expected bottom tabs [Rẽ nhánh | Mục lục], got [${visibleTabs.join(" | ")}]`,
    );

    const breadcrumbLinks = page.locator("#readerBreadcrumb a:visible");
    const breadcrumbs = await breadcrumbLinks.evaluateAll((links) => links.map((link) => ({
      text: link.textContent.trim(),
      href: link.getAttribute("href"),
      mobileHref: link.dataset.mobileHref || "",
      pointerEvents: getComputedStyle(link).pointerEvents,
    })));
    assert(
      breadcrumbs.length === 2,
      `Expected two visible Book breadcrumbs, found ${breadcrumbs.length}: ${JSON.stringify(breadcrumbs)}`,
    );
    assert(breadcrumbs.every((link) => link.href && link.pointerEvents !== "none"), "A Book breadcrumb is not clickable.");
    assert(breadcrumbs[0].text === book.title && breadcrumbs[1].text === chapter.title, "Book breadcrumb labels do not match the selected book and chapter.");

    await breadcrumbLinks.nth(0).click();
    await page.locator("#view-shelf").waitFor({ state: "visible", timeout: 15000 });
    await page.locator(`.book-card[data-slug="${book.slug}"]`).click();
    await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
    await page.waitForFunction(() => document.querySelector("#gameTitle")?.textContent?.trim() !== "Chưa chọn ván");
    const secondBreadcrumb = page.locator("#readerBreadcrumb a:visible").nth(1);
    await secondBreadcrumb.click();
    await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible" });

    const panelState = await page.evaluate(() => {
      const panel = document.querySelector("#commentPanel");
      const board = document.querySelector("#board");
      const visible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return !element.hidden && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const panelRect = panel.getBoundingClientRect();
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
        boardBottom: boardRect.bottom,
        readerText,
      };
    });
    assert(panelState.panelVisible, "Book comment panel is not visible.");
    assert(panelState.panelParent === "bookMobileCommentSlot", "Book comment panel is not placed in the fixed mobile slot.");
    assert(panelState.panelTop >= panelState.boardBottom, "Book comment panel is not below the board.");
    assert(!/\b[A-E]\d{2}\s*·\s*/.test(panelState.readerText), "An ECCO code is displayed in the Book header or breadcrumb.");
    await assertNoHorizontalOverflow(page);
    await capture(page, outputDirectory, "01-book-default.png");
    return `${book.title} / ${chapter.title}; branch game ${game.slug}; two clickable breadcrumbs; comment panel below board`;
  });

  if (bookReady) {
    await runStep(results, "mobile Book horizontal move strip", async () => {
      const pcbClose = page.locator("#bookPcbClose");
      if (await pcbClose.isVisible()) await pcbClose.click();
      const counter = page.locator("#moveCounter");
      await counter.click();
      const strip = page.locator("#bookMoveStrip");
      await strip.waitFor({ state: "visible", timeout: 10000 });
      for (let move = 0; move < 4; move += 1) await page.locator("#btnNext").click();
      const metrics = await strip.evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        counter: document.querySelector("#moveCounter")?.textContent.trim(),
        chips: element.querySelectorAll(".book-move-chip").length,
      }));
      assert(metrics.scrollWidth > metrics.clientWidth, "Book move strip does not overflow horizontally.");
      assert(metrics.chips > 0, "Book move strip has no move chips.");
      const moveLabels = await strip.locator(".book-move-chip > strong").allTextContents();
      assert(moveLabels.every((text) => text.trim() && text.trim() !== "·" && !/\d{4}/u.test(text)), "Book move strip contains missing notation or raw coordinates.");
      const moveColors = await strip.locator(".book-move-chip").evaluateAll((chips) => ({
        red: chips.some((chip) => chip.classList.contains("is-red")),
        black: chips.some((chip) => chip.classList.contains("is-black")),
      }));
      assert(moveColors.red && moveColors.black, "Book move strip does not distinguish Red and Black moves.");
      await capture(page, outputDirectory, "02-book-horizontal-moves.png");
      return `counter ${metrics.counter}; horizontal strip ${metrics.clientWidth}px/${metrics.scrollWidth}px; notation clean and sides color-coded`;
    });

    await runStep(results, "mobile Book branch PCB", async () => {
      await page.goto(`${baseUrl}/#/ky-pho`, { waitUntil: "networkidle" });
      const selection = await discoverBook(page);
      await page.locator(`.book-card[data-slug="${selection.book.slug}"]`).click();
      await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
      await page.waitForFunction(() => document.querySelector("#gameTitle")?.textContent?.trim() !== "Chưa chọn ván");
      const overlay = page.locator("#bookPcbOverlay");
      await overlay.waitFor({ state: "visible", timeout: 10000 });
      assert(
        await page.locator("#view-reader").getAttribute("data-view-tab") === "variation",
        "The Book branch PCB is not selected by default.",
      );
      await page.locator("#bookPcbClose").click();
      for (let move = 0; move < 10; move += 1) await page.locator("#btnNext").click();
      await page.locator('.mobile-view-tabs [data-view-tab="variation"]').click();
      await overlay.waitFor({ state: "visible", timeout: 10000 });
      const alternate = page.locator('.book-pcb-choice[data-pcb-main="false"]').first();
      await alternate.waitFor({ state: "visible", timeout: 10000 });
      const choiceLabel = await alternate.getAttribute("aria-label");
      const initialZoom = await page.locator("#bookPcbZoomLevel").textContent();
      assert(initialZoom?.trim() === "100%", `PCB zoom did not start at 100%: ${initialZoom}`);
      const notation = await page.locator(".book-pcb-choice strong").allTextContents();
      assert(notation.every((text) => text.trim() && text.trim() !== "–" && !/^\?+$/u.test(text.trim()) && !/^(?:\d{4})+(?:\s+\d{4})*$/u.test(text.trim())), "A PCB move label is missing, unknown, or a raw coordinate.");
      const labels = await page.locator(".book-pcb-choice").evaluateAll((buttons) => buttons.map((button) => `${button.textContent} ${button.getAttribute("aria-label")}`));
      assert(labels.every((text) => !/Chưa rõ|Chính|Biến\s+\d+/u.test(text)), "PCB choices still display a branch type label or unknown notation.");
      assert((await page.locator(".book-pcb-ply").count()) > 0, "PCB move numbers are missing from the circuit vias.");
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
        const diagonal = [...canvas.querySelectorAll(".book-pcb-wires path")].some((path) => /[Ll]/u.test(path.getAttribute("d") || ""));
        return { horizontal, diagonal, width: canvas.scrollWidth, height: canvas.scrollHeight };
      });
      assert(geometry.horizontal, "Fork points on a branch are not arranged left-to-right.");
      assert(!geometry.diagonal, "PCB connectors contain diagonal segments instead of compact orthogonal routing.");
      await page.waitForFunction(() => {
        const scroll = document.querySelector("#bookPcbScroll");
        const canvas = document.querySelector("#bookPcbCanvas");
        if (!scroll || !canvas?.dataset.focusX) return false;
        const zoom = Number(canvas.style.getPropertyValue("--book-pcb-zoom") || 1);
        const xError = Math.abs(Number(canvas.dataset.focusX) * zoom - scroll.scrollLeft - scroll.clientWidth / 2);
        const yError = Math.abs(Number(canvas.dataset.focusY) * zoom - scroll.scrollTop - scroll.clientHeight / 2);
        return xError < 28 && yError < 28;
      }, null, { timeout: 5000 });
      await alternate.click();
      await page.waitForFunction(() => {
        const canvas = document.querySelector("#bookPcbCanvas");
        return Boolean(canvas?.querySelector(".book-pcb-choice.is-current"));
      }, null, { timeout: 5000 });
      await page.waitForFunction(() => {
        const scroll = document.querySelector("#bookPcbScroll");
        const canvas = document.querySelector("#bookPcbCanvas");
        if (!scroll || !canvas?.dataset.focusX) return false;
        const zoom = Number(canvas.style.getPropertyValue("--book-pcb-zoom") || 1);
        return Math.abs(Number(canvas.dataset.focusX) * zoom - scroll.scrollLeft - scroll.clientWidth / 2) < 28
          && Math.abs(Number(canvas.dataset.focusY) * zoom - scroll.scrollTop - scroll.clientHeight / 2) < 28;
      }, null, { timeout: 5000 });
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
      await capture(page, outputDirectory, "03-book-pcb-tree.png");
      for (let step = 0; step < 4; step += 1) await page.locator("#bookPcbZoomOut").click();
      const minimumZoom = (await page.locator("#bookPcbZoomLevel").textContent())?.trim();
      assert(minimumZoom === "45%", `PCB zoom minimum should be 45%, got ${minimumZoom}`);
      await page.waitForFunction(() => {
        const scroll = document.querySelector("#bookPcbScroll");
        const canvas = document.querySelector("#bookPcbCanvas");
        if (!scroll || !canvas?.dataset.focusX) return false;
        const zoom = Number(canvas.style.getPropertyValue("--book-pcb-zoom") || 1);
        const xError = Math.abs(Number(canvas.dataset.focusX) * zoom - scroll.scrollLeft - scroll.clientWidth / 2);
        const yError = Math.abs(Number(canvas.dataset.focusY) * zoom - scroll.scrollTop - scroll.clientHeight / 2);
        return xError < 28 && yError < 28;
      }, null, { timeout: 5000 });
      const metrics = await page.locator("#bookPcbScroll").evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        selected: element.querySelectorAll(".book-pcb-choice.is-current").length,
      }));
      assert(metrics.scrollWidth > metrics.clientWidth, "Book PCB tree does not scroll horizontally.");
      assert(metrics.selected > 0, "Selecting a branch did not mark a current PCB choice.");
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
      await page.locator(".book-pcb-start").click();
      await page.waitForFunction(() => /^0\s*\//u.test(document.querySelector("#moveCounter")?.textContent?.trim() || ""));
      return `${choiceLabel}; ${leafAppearance.length} compact flag-only terminals; leaf click jumps to branch end; ${pathState.activeChoices} active moves, zoom minimum ${minimumZoom}, start terminal returns to ply 0, PCB ${metrics.clientWidth}x${metrics.clientHeight}px/${metrics.scrollWidth}x${metrics.scrollHeight}px`;
    });
  }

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
    await page.goto(`${baseUrl}/#/ky-pho`, { waitUntil: "networkidle" });
    await page.locator("#view-shelf").waitFor({ state: "visible", timeout: 20000 });
    const { book, chapter } = await discoverBook(page);
    await page.locator(`.book-card[data-slug="${book.slug}"]`).click();
    await page.locator("#view-reader.is-book-viewer").waitFor({ state: "visible", timeout: 20000 });
    await page.waitForFunction(() => document.querySelector("#gameTitle")?.textContent?.trim() !== "Chưa chọn ván");
    await assertNoHorizontalOverflow(page);
    await capture(page, outputDirectory, "01-book-desktop.png");
    return `${book.title} / ${chapter.title}; home catalog and chapter loaded`;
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

  const browser = await launchBrowser(options.headless);
  const results = [];
  const targetDiagnostics = [];

  try {
    for (const target of options.targets) {
      const mobile = target === "mobile";
      const outputDirectory = path.join(ROOT, "tmp-playwright", target);
      await mkdir(outputDirectory, { recursive: true });
      const context = await browser.newContext({
        viewport: mobile ? { width: 393, height: 873 } : { width: 1440, height: 900 },
        isMobile: mobile,
        hasTouch: mobile,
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
