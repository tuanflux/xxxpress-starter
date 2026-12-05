import { $, api, notify } from "/admin-assets/admin-core.js?v=2";

export function initAdminAccess() {
  $("#admin-logout").addEventListener("click", async () => {
    try {
      await api("/api/admin/auth/logout", { method: "POST" });
    } catch (error) {
      notify("#admin-session-name", `Không thể đăng xuất: ${error.message}`, true);
      return;
    }
    window.location.assign("/admin/login");
  });

  api("/api/admin/auth/me").then(({ user }) => {
    window.AdminSession = user;
    $("#admin-session-name").textContent = `${user.display_name} · ${user.role}`;
    window.dispatchEvent(new CustomEvent("admin:session", { detail: user }));
    if (user.role === "admin") return;
    document.querySelectorAll('.tabs [data-tab="site-menu"], .tabs [data-tab="users"]').forEach((tab) => { tab.hidden = true; });
    if (["/admin/site-menu", "/admin/users"].includes(location.pathname.replace(/\/$/, ""))) {
      window.AdminRouter.navigate("/admin/books", { replace: true });
    }
  }).catch((error) => {
    if (error.status === 401) {
      const next = encodeURIComponent(`${location.pathname}${location.search}`);
      window.location.replace(`/admin/login?next=${next}`);
      return;
    }
    notify("#admin-session-name", `Không thể xác thực phiên: ${error.message}`, true);
  });
}
