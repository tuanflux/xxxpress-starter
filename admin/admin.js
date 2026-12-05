import "../js/board-renderer.js?v=4";
import "./match-preview.js?v=12";
import { initializeAdminTabs } from "./admin-core.js";
import { initImportTab } from "./tabs/tab-import.js";
import { initCrawlerTab } from "./tabs/tab-crawler.js";
import { initLibraryTab } from "./tabs/tab-library.js";
import { initMatchesTab } from "./tabs/tab-matches.js";
import { initKydaoTab } from "./tabs/tab-kydao.js?v=2";

initializeAdminTabs([
  { name: "pgn", init: initImportTab },
  { name: "crawler", init: initCrawlerTab },
  { name: "library", init: initLibraryTab },
  { name: "matches", init: initMatchesTab },
  { name: "kydao", init: initKydaoTab },
]);
