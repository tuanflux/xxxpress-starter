import { $, api, escapeHtml, formatDate, notify, openDialog, closeDialog } from "/admin-assets/admin-core.js?v=2";

const roles = { admin: "Admin", editor: "Editor", viewer: "Viewer" };

export function initUsersTab() {
  const createForm = $("#admin-user-create-form");
  const passwordForm = $("#admin-user-password-form");
  const passwordDialog = $("#admin-user-password-dialog");
  let users = [];

  function render() {
    const currentUserId = Number(window.AdminSession?.id);
    $("#admin-users-list").innerHTML = users.length ? `<table class="cms-table"><thead><tr>
      <th>Tài khoản</th><th>Vai trò</th><th>Kích hoạt</th><th>Đăng nhập gần nhất</th><th>Thao tác</th>
      </tr></thead><tbody>${users.map((user) => `<tr>
        <td><strong>${escapeHtml(user.display_name)}</strong><small>${escapeHtml(user.username)}${user.id === currentUserId ? " · Bạn" : ""}</small></td>
        <td><select data-user-role="${user.id}" aria-label="Vai trò ${escapeHtml(user.username)}">${Object.entries(roles).map(([value, label]) =>
          `<option value="${value}" ${user.role === value ? "selected" : ""}>${label}</option>`).join("")}</select></td>
        <td><input type="checkbox" data-user-active="${user.id}" ${user.is_active ? "checked" : ""} ${user.id === currentUserId ? "disabled" : ""} aria-label="Kích hoạt ${escapeHtml(user.username)}"></td>
        <td>${escapeHtml(formatDate(user.last_login_at) || "—")}</td>
        <td class="cms-row-actions"><button class="button small quiet" data-user-password="${user.id}">Đổi mật khẩu</button>
          <button class="button small danger" data-user-delete="${user.id}" ${user.id === currentUserId ? "disabled" : ""}>Xóa</button></td>
      </tr>`).join("")}</tbody></table>` : '<div class="empty-state">Chưa có tài khoản nào.</div>';
  }

  async function refresh() {
    const result = await api("/api/admin/users");
    users = result.items || [];
    render();
  }
  window.addEventListener("admin:session", render);

  async function updateUser(userId, payload) {
    try {
      await api(`/api/admin/users/${userId}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      if (Number(userId) === Number(window.AdminSession?.id)) {
        window.location.reload();
        return;
      }
      notify("#admin-users-message", "Đã cập nhật tài khoản.");
      await refresh();
    } catch (error) {
      notify("#admin-users-message", error.message, true);
      await refresh();
    }
  }

  createForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      username: createForm.elements.username.value.trim(),
      display_name: createForm.elements.display_name.value.trim(),
      role: createForm.elements.role.value,
      password: createForm.elements.password.value,
      is_active: createForm.elements.is_active.checked,
    };
    try {
      await api("/api/admin/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      createForm.reset();
      createForm.elements.is_active.checked = true;
      notify("#admin-users-message", "Đã tạo tài khoản.");
      await refresh();
    } catch (error) {
      notify("#admin-users-message", error.message, true);
    }
  });
  $("#admin-users-list").addEventListener("change", (event) => {
    const roleSelect = event.target.closest("[data-user-role]");
    if (roleSelect) {
      updateUser(roleSelect.dataset.userRole, { role: roleSelect.value });
      return;
    }
    const activeCheckbox = event.target.closest("[data-user-active]");
    if (activeCheckbox) updateUser(activeCheckbox.dataset.userActive, { is_active: activeCheckbox.checked });
  });
  $("#admin-users-list").addEventListener("click", async (event) => {
    const passwordButton = event.target.closest("[data-user-password]");
    if (passwordButton) {
      passwordForm.elements.user_id.value = passwordButton.dataset.userPassword;
      passwordForm.elements.password.value = "";
      openDialog(passwordDialog);
      return;
    }
    const deleteButton = event.target.closest("[data-user-delete]");
    if (!deleteButton) return;
    const user = users.find((item) => item.id === Number(deleteButton.dataset.userDelete));
    if (!user || !confirm(`Xóa tài khoản ${user.username}?`)) return;
    try {
      await api(`/api/admin/users/${user.id}`, { method: "DELETE" });
      notify("#admin-users-message", "Đã xóa tài khoản.");
      await refresh();
    } catch (error) {
      notify("#admin-users-message", error.message, true);
    }
  });
  passwordForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const userId = passwordForm.elements.user_id.value;
    try {
      await api(`/api/admin/users/${userId}/password`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: passwordForm.elements.password.value }),
      });
      closeDialog(passwordDialog);
      notify("#admin-users-message", "Đã đổi mật khẩu; các phiên hiện tại của tài khoản đã bị thu hồi.");
      if (Number(userId) === Number(window.AdminSession?.id)) window.location.assign("/admin/login");
    } catch (error) {
      notify("#admin-users-message", error.message, true);
    }
  });

  return { activate: refresh, refresh };
}
