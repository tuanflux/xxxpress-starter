import { $, api, escapeHtml, notify, openDialog, closeDialog } from "/admin-assets/admin-core.js?v=2";

export function initSiteMenuTab() {
  const form = $("#site-menu-form");
  const dialog = $("#site-menu-dialog");
  let items = [];

  function render() {
    $("#site-menu-list").innerHTML = items.length ? `<table class="cms-table"><thead><tr>
      <th>Thứ tự</th><th>Nhãn / Đường dẫn</th><th>Mục đích</th><th>Công khai</th><th>Thao tác</th>
      </tr></thead><tbody>${items.map((item) => `<tr>
        <td>${item.sort_order}</td>
        <td><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.href)}</small></td>
        <td>${escapeHtml(item.purpose || "—")}</td>
        <td><input type="checkbox" data-menu-publish="${item.id}" ${item.is_published ? "checked" : ""} aria-label="Công khai ${escapeHtml(item.label)}"></td>
        <td class="cms-row-actions"><button class="button small quiet" data-menu-edit="${item.id}">Sửa</button>
          <button class="button small danger" data-menu-delete="${item.id}">Xóa</button></td>
      </tr>`).join("")}</tbody></table>` : '<div class="empty-state">Chưa có mục menu nào.</div>';
  }

  async function refresh() {
    const result = await api("/api/admin/menu-items");
    items = result.items || [];
    render();
  }

  function editItem(item) {
    form.elements.id.value = item?.id || "";
    form.elements.label.value = item?.label || "";
    form.elements.href.value = item?.href || "";
    form.elements.purpose.value = item?.purpose || "";
    form.elements.sort_order.value = item?.sort_order ?? (items.length ? Math.max(...items.map((entry) => entry.sort_order)) + 1 : 0);
    form.elements.is_published.checked = item?.is_published ?? true;
    $("#site-menu-dialog-title").textContent = item ? "Sửa mục menu" : "Thêm mục menu";
    openDialog(dialog);
  }

  $("#menu-add").addEventListener("click", () => editItem(null));
  $("#site-menu-list").addEventListener("click", async (event) => {
    const editButton = event.target.closest("[data-menu-edit]");
    if (editButton) {
      editItem(items.find((item) => item.id === Number(editButton.dataset.menuEdit)));
      return;
    }
    const deleteButton = event.target.closest("[data-menu-delete]");
    if (!deleteButton) return;
    const item = items.find((entry) => entry.id === Number(deleteButton.dataset.menuDelete));
    if (!item || !confirm(`Xóa mục menu “${item.label}”?`)) return;
    try {
      await api(`/api/admin/menu-items/${item.id}`, { method: "DELETE" });
      notify("#site-menu-message", "Đã xóa mục menu.");
      await refresh();
    } catch (error) {
      notify("#site-menu-message", error.message, true);
    }
  });
  $("#site-menu-list").addEventListener("change", async (event) => {
    const checkbox = event.target.closest("[data-menu-publish]");
    if (!checkbox) return;
    try {
      await api(`/api/admin/menu-items/${checkbox.dataset.menuPublish}/publish`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_published: checkbox.checked }),
      });
      notify("#site-menu-message", "Đã cập nhật trạng thái công khai.");
      await refresh();
    } catch (error) {
      notify("#site-menu-message", error.message, true);
      await refresh();
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const id = form.elements.id.value;
    const payload = {
      label: form.elements.label.value.trim(), href: form.elements.href.value.trim(),
      purpose: form.elements.purpose.value.trim(), sort_order: Number(form.elements.sort_order.value),
      is_published: form.elements.is_published.checked,
    };
    try {
      await api(id ? `/api/admin/menu-items/${id}` : "/api/admin/menu-items", {
        method: id ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      closeDialog(dialog);
      notify("#site-menu-message", "Đã lưu mục menu.");
      await refresh();
    } catch (error) {
      notify("#site-menu-message", error.message, true);
    }
  });

  return { activate: refresh, refresh };
}
