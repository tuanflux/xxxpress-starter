import "../js/board-renderer.js";
import "./match-preview.js?v=4";
import { initializeAdminTabs } from "./admin-core.js";
import { initImportTab } from "./tabs/tab-import.js";
import { initCrawlerTab } from "./tabs/tab-crawler.js";
import { initLibraryTab } from "./tabs/tab-library.js";
import { initMatchesTab } from "./tabs/tab-matches.js";

initializeAdminTabs([
  { name: "pgn", init: initImportTab },
  { name: "crawler", init: initCrawlerTab },
  { name: "library", init: initLibraryTab },
  { name: "matches", init: initMatchesTab },
]);
