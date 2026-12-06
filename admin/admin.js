import "/js/xiangqi-rules.js?v=2";
import "/js/board-renderer.js?v=5";
import "/admin-assets/match-preview.js?v=14";
import { initializeAdminTabs } from "/admin-assets/admin-core.js?v=2";
import { initImportTab } from "/admin-assets/tabs/tab-import.js";
import { initCrawlerTab } from "/admin-assets/tabs/tab-crawler.js";
import { initLibraryTab } from "/admin-assets/tabs/tab-library.js";
import { initMatchesTab } from "/admin-assets/tabs/tab-matches.js";
import { initKydaoTab } from "/admin-assets/tabs/tab-kydao.js?v=4";
import { initSiteMenuTab } from "/admin-assets/tabs/tab-site-menu.js?v=6";
import { initUsersTab } from "/admin-assets/tabs/tab-users.js?v=1";
import { initAdminAccess } from "/admin-assets/admin-access.js?v=1";

initializeAdminTabs([
  { name: "pgn", init: initImportTab },
  { name: "crawler", init: initCrawlerTab },
  { name: "library", init: initLibraryTab },
  { name: "matches", init: initMatchesTab },
  { name: "kydao", init: initKydaoTab },
  { name: "siteMenu", init: initSiteMenuTab },
  { name: "users", init: initUsersTab },
]);

initAdminAccess();
