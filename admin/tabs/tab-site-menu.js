import { $, api, escapeHtml, notify, openDialog, closeDialog } from "/admin-assets/admin-core.js?v=2";

export function initSiteMenuTab() {
  const form = $("#site-menu-form");
  const dialog = $("#site-menu-dialog");
  const importForm = $("#site-menu-import-form");
  const importDialog = $("#site-menu-import-dialog");
  const categoryTree = $("#site-menu-category-tree");
  let items = [];
  let categories = [];
  let flatCategories = [];

  function flatten(nodes, depth = 0, parentLabel = "") {
    return nodes.flatMap((item) => [
      { ...item, depth, parentLabel },
      ...flatten(item.children || [], depth + 1, item.label),
    ]);
  }

  function descendantsOf(itemId) {
    const descendants = new Set([itemId]);
    let changed = true;
    while (changed) {
      changed = false;
      items.forEach((item) => {
        if (descendants.has(item.parent_id) && !descendants.has(item.id)) {
          descendants.add(item.id);
          changed = true;
        }
      });
    }
    return descendants;
  }

  function subtreeHeight(itemId) {
    const children = items.filter((item) => item.parent_id === itemId);
    return 1 + Math.max(0, ...children.map((child) => subtreeHeight(child.id)));
  }

  function render() {
    const list = $("#site-menu-list");
    list.innerHTML = items.length ? `<table class="cms-table cms-menu-table"><thead><tr>
      <th>Thứ tự</th><th>Cây menu</th><th>Mục đích</th><th>Trạng thái</th><th>Cho phép bấm</th><th>Công khai</th><th>Thao tác</th>
      </tr></thead><tbody>${items.map((item) => {
        const status = item.is_published
          ? '<span class="cms-status published">Công khai</span>'
          : '<span class="cms-status draft">Ẩn / Nháp</span>';
        const holder = item.is_clickable
          ? ""
          : '<span class="cms-status holder">Giữ chỗ (Holder)</span>';
        const href = item.is_clickable ? escapeHtml(item.href) : "Không điều hướng";
        return `<tr>
          <td><input class="cms-menu-order" type="number" min="0" max="100000" value="${item.sort_order}" data-menu-sort="${item.id}" aria-label="Thứ tự của ${escapeHtml(item.label)}"></td>
          <td><div class="cms-menu-tree" style="--menu-depth:${Math.min(item.depth, 2)}"><span class="cms-menu-branch" aria-hidden="true">${item.depth ? "↳" : "◆"}</span><div><strong>${escapeHtml(item.label)}</strong><small>${href}</small>${item.parentLabel ? `<small>Menu cha: ${escapeHtml(item.parentLabel)}</small>` : ""}</div></div></td>
          <td>${escapeHtml(item.purpose || "—")}</td>
          <td><div class="cms-menu-status">${status}${holder}</div></td>
          <td><input type="checkbox" data-menu-clickable="${item.id}" ${item.is_clickable ? "checked" : ""} aria-label="Cho phép bấm ${escapeHtml(item.label)}"></td>
          <td><input type="checkbox" data-menu-publish="${item.id}" ${item.is_published ? "checked" : ""} aria-label="Công khai ${escapeHtml(item.label)}"></td>
          <td><div class="cms-row-actions"><button class="button small quiet" data-menu-edit="${item.id}">Sửa</button>
            <button class="button small danger" data-menu-delete="${item.id}">Xóa</button></div></td>
        </tr>`;
      }).join("")}</tbody></table>` : '<div class="empty-state">Chưa có mục menu nào.</div>';
  }

  async function refresh() {
    const result = await api("/api/admin/menu-items");
    items = flatten(result.items || []);
    render();
  }

  function setHrefState() {
    const clickable = form.elements.is_clickable.checked;
    const href = form.elements.href;
    href.disabled = !clickable;
    href.required = clickable;
    href.setCustomValidity(clickable && !hasMenuDestination(href.value)
      ? "Vui lòng nhập đường dẫn hợp lệ trong modal Sửa trước khi bật điều hướng."
      : "");
    $("#site-menu-href-help").textContent = clickable
      ? "Mục đang cho phép điều hướng; hãy nhập đường dẫn hợp lệ."
      : "Holder không điều hướng; đường dẫn đã lưu được giữ nguyên và có thể bật lại sau.";
  }

  function hasMenuDestination(value) {
    const destination = value.trim();
    if (!destination || destination === "#") return false;
    if (destination.startsWith("#/")) return !destination.startsWith("#//");
    if (destination.startsWith("/")) return !destination.startsWith("//");
    try {
      const url = new URL(destination);
      return url.protocol === "https:" && Boolean(url.host);
    } catch {
      return false;
    }
  }

  function populateParents(item) {
    const parentSelect = form.elements.parent_id;
    const excluded = item ? descendantsOf(item.id) : new Set();
    const height = item ? subtreeHeight(item.id) : 1;
    const candidates = items.filter((candidate) =>
      !excluded.has(candidate.id) && candidate.depth + height <= 2
    );
    parentSelect.innerHTML = '<option value="">— Menu gốc —</option>' + candidates.map((candidate) =>
      `<option value="${candidate.id}">${"　".repeat(candidate.depth)}${escapeHtml(candidate.label)}</option>`
    ).join("");
    parentSelect.value = item?.parent_id ? String(item.parent_id) : "";
  }

  function categoryHeight(category) {
    const children = importForm.elements.include_children.checked ? category.children || [] : [];
    return 1 + Math.max(0, ...children.map(categoryHeight));
  }

  function flattenLibrary(nodes, depth = 0) {
    return nodes.flatMap((category) => [
      { type: "category", id: category.id, name: category.name, depth },
      ...(category.books || []).map((book) => ({
        type: "book", id: book.id, name: book.title, depth: depth + 1,
        categoryName: category.name, firstChapterSlug: book.first_chapter_slug,
        gameCount: book.game_count, isImported: book.is_imported,
      })),
      ...flattenLibrary(category.children || [], depth + 1),
    ]);
  }

  function populateImportParents() {
    const parentSelect = importForm.elements.parent_id;
    const [itemType, itemId] = (importForm.elements.library_item_id.value || "").split(":");
    const category = itemType === "category"
      ? flatCategories.find((entry) => entry.id === Number(itemId))
      : null;
    const height = category ? categoryHeight(category) : 1;
    const candidates = items.filter((candidate) => candidate.depth + height <= 2);
    const selected = parentSelect.value;
    parentSelect.innerHTML = '<option value="">— Menu gốc —</option>' + candidates.map((candidate) =>
      `<option value="${candidate.id}">${"　".repeat(candidate.depth)}${escapeHtml(candidate.label)}</option>`
    ).join("");
    parentSelect.value = candidates.some((candidate) => String(candidate.id) === selected) ? selected : "";
    $("#site-menu-import-publish-row").hidden = itemType !== "book";
    $("#site-menu-import-children-row").hidden = itemType === "book";
  }

  function renderLibraryTree(nodes) {
    return nodes.map((category) => {
      const booksMarkup = (category.books || []).map((book) => `<li>
        <button type="button" class="cms-category-choice" data-library-choice="book:${book.id}"${book.first_chapter_slug ? "" : " disabled"}>
          [Sách] ${escapeHtml(book.title)}${book.is_imported ? ' <small>(đã có trên menu)</small>' : ""}${book.first_chapter_slug ? "" : ' <small>(chưa có chương công khai)</small>'}
        </button>
      </li>`).join("");
      const childCategories = renderLibraryTree(category.children || []);
      return `<li>
        <button type="button" class="cms-category-choice" data-library-choice="category:${category.id}">
          [Danh mục] ${escapeHtml(category.name)}${category.is_imported ? ' <small>(đã có trên menu)</small>' : ""}
        </button>
        ${booksMarkup || childCategories ? `<ul>${booksMarkup}${childCategories}</ul>` : ""}
      </li>`;
    }).join("");
  }

  async function openImportDialog() {
    try {
      const categoryResult = await api("/api/admin/menu-categories");
      categories = categoryResult.categories || [];
      flatCategories = flatten(categories);
      importForm.elements.library_item_id.innerHTML = `<option value="" selected disabled>-- Chọn Danh mục hoặc Sách --</option>${flattenLibrary(categories).map((item) =>
        `<option value="${item.type}:${item.id}"${item.type === "book" && !item.firstChapterSlug ? " disabled" : ""}>${"　".repeat(item.depth)}[${item.type === "book" ? "Sách" : "Danh mục"}] ${escapeHtml(item.name)}${item.categoryName ? ` — ${escapeHtml(item.categoryName)}` : ""}${item.isImported ? " (đã có trên menu)" : ""}${item.type === "book" ? ` · ${item.gameCount} ván` : ""}${item.type === "book" && !item.firstChapterSlug ? " (chưa có chương công khai)" : ""}</option>`
      ).join("")}`;
      categoryTree.innerHTML = categories.length ? `<ul>${renderLibraryTree(categories)}</ul>` : '<div class="empty-state">Chưa có danh mục Kỳ phổ.</div>';
      importForm.elements.include_children.checked = true;
      importForm.elements.is_published.checked = true;
      importForm.elements.library_item_id.value = "";
      populateImportParents();
      openDialog(importDialog);
    } catch (error) {
      notify("#site-menu-message", error.message, true);
    }
  }

  function editItem(item) {
    form.elements.id.value = item?.id || "";
    form.elements.label.value = item?.label || "";
    form.elements.href.value = item?.href || "";
    form.elements.purpose.value = item?.purpose || "";
    const siblings = items.filter((entry) => (entry.parent_id ?? null) === (item?.parent_id ?? null));
    form.elements.sort_order.value = item?.sort_order ?? (siblings.length ? Math.max(...siblings.map((entry) => entry.sort_order)) + 1 : 0);
    form.elements.is_published.checked = item?.is_published ?? true;
    form.elements.is_clickable.checked = item?.is_clickable ?? true;
    populateParents(item);
    setHrefState();
    $("#site-menu-dialog-title").textContent = item ? "Sửa mục menu" : "Thêm mục menu";
    openDialog(dialog);
  }

  async function updateItem(item, changes) {
    const payload = {
      label: item.label,
      href: item.href,
      purpose: item.purpose || "",
      sort_order: item.sort_order,
      is_published: item.is_published,
      is_clickable: item.is_clickable,
      parent_id: item.parent_id,
      ...changes,
    };
    await api(`/api/admin/menu-items/${item.id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
  }

  $("#menu-add").addEventListener("click", () => editItem(null));
  $("#menu-import-categories").addEventListener("click", openImportDialog);
  form.elements.is_clickable.addEventListener("change", setHrefState);
  importForm.elements.library_item_id.addEventListener("change", populateImportParents);
  importForm.elements.include_children.addEventListener("change", populateImportParents);
  form.elements.is_clickable.addEventListener("change", () => {
    setHrefState();
    if (form.elements.is_clickable.checked && !form.elements.href.checkValidity()) {
      form.elements.href.reportValidity();
    }
  });
  form.elements.href.addEventListener("input", setHrefState);
  categoryTree.addEventListener("click", (event) => {
    const choice = event.target.closest("[data-library-choice]");
    if (!choice) return;
    importForm.elements.library_item_id.value = choice.dataset.libraryChoice;
    populateImportParents();
  });
  $("#site-menu-list").addEventListener("click", async (event) => {
    const editButton = event.target.closest("[data-menu-edit]");
    if (editButton) {
      editItem(items.find((item) => item.id === Number(editButton.dataset.menuEdit)));
      return;
    }
    const deleteButton = event.target.closest("[data-menu-delete]");
    if (!deleteButton) return;
    const item = items.find((entry) => entry.id === Number(deleteButton.dataset.menuDelete));
    if (!item || !confirm(`Xóa mục menu “${item.label}” và toàn bộ mục con?`)) return;
    try {
      await api(`/api/admin/menu-items/${item.id}`, { method: "DELETE" });
      notify("#site-menu-message", "Đã xóa mục menu và các mục con.");
      await refresh();
    } catch (error) {
      notify("#site-menu-message", error.message, true);
    }
  });

  $("#site-menu-list").addEventListener("change", async (event) => {
    const checkbox = event.target.closest("[data-menu-publish]");
    if (checkbox) {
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
      return;
    }

    const clickableCheckbox = event.target.closest("[data-menu-clickable]");
    if (clickableCheckbox) {
      const item = items.find((entry) => entry.id === Number(clickableCheckbox.dataset.menuClickable));
      if (!item) return;
      if (clickableCheckbox.checked && !hasMenuDestination(item.href || "")) {
        clickableCheckbox.checked = false;
        editItem(item);
        form.elements.is_clickable.checked = true;
        setHrefState();
        form.elements.href.focus();
        form.elements.href.reportValidity();
        notify("#site-menu-message", `Mục “${item.label}” chưa có đường dẫn hợp lệ. Hãy nhập đường dẫn trong modal Sửa rồi lưu.`, true);
        return;
      }
      try {
        await updateItem(item, {
          is_clickable: clickableCheckbox.checked,
          href: item.href,
        });
        notify("#site-menu-message", "Đã cập nhật khả năng điều hướng.");
        await refresh();
      } catch (error) {
        notify("#site-menu-message", error.message, true);
        await refresh();
      }
      return;
    }

    const sortInput = event.target.closest("[data-menu-sort]");
    if (!sortInput) return;
    const item = items.find((entry) => entry.id === Number(sortInput.dataset.menuSort));
    const sortOrder = Number(sortInput.value);
    if (!item || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
      notify("#site-menu-message", "Thứ tự phải là số nguyên từ 0 đến 100000.", true);
      await refresh();
      return;
    }
    try {
      await updateItem(item, { sort_order: sortOrder });
      notify("#site-menu-message", "Đã cập nhật thứ tự menu.");
      await refresh();
    } catch (error) {
      notify("#site-menu-message", error.message, true);
      await refresh();
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const id = form.elements.id.value;
    const parentId = form.elements.parent_id.value;
    const payload = {
      label: form.elements.label.value.trim(),
      href: form.elements.href.value.trim(),
      purpose: form.elements.purpose.value.trim(),
      sort_order: Number(form.elements.sort_order.value),
      is_published: form.elements.is_published.checked,
      is_clickable: form.elements.is_clickable.checked,
      parent_id: parentId ? Number(parentId) : null,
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

  importForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const [itemType, itemId] = (importForm.elements.library_item_id.value || "").split(":");
    if (!itemType || !itemId) return;
    const parentId = importForm.elements.parent_id.value;
    try {
      const isBook = itemType === "book";
      const result = await api(isBook
        ? "/api/admin/menu-items/import-books"
        : "/api/admin/menu-items/import-categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isBook ? {
          book_id: Number(itemId),
          parent_id: parentId ? Number(parentId) : null,
          is_published: importForm.elements.is_published.checked,
        } : {
          category_id: Number(itemId),
          parent_id: parentId ? Number(parentId) : null,
          include_children: importForm.elements.include_children.checked,
        }),
      });
      closeDialog(importDialog);
      notify("#site-menu-message", isBook
        ? `Đã thêm sách “${result.item.label}” vào Menu chính.`
        : `Đã thêm ${result.imported_count} mục từ danh mục Kỳ phổ.`);
      await refresh();
    } catch (error) {
      notify("#site-menu-message", error.message, true);
    }
  });

  return { activate: refresh, refresh };
}
