function configureProductsMenu() {
  const triggers = () => document.querySelectorAll(".products-menu [aria-expanded]");
  const menuAround = (target) => target instanceof Element ? target.closest(".products-menu") : null;
  let hovered = null;

  function open(menu, isOpen) {
    for (const trigger of triggers()) {
      if (trigger.parentElement === menu) trigger.setAttribute("aria-expanded", String(isOpen));
    }
  }

  function closeAllBut(menu) {
    for (const { parentElement } of triggers()) {
      if (parentElement !== menu) open(parentElement, false);
    }
  }

  document.addEventListener("pointerover", ({ pointerType, target }) => {
    if (pointerType !== "mouse") return;
    const menu = menuAround(target);
    if (menu === hovered) return;
    open(hovered, false);
    open(menu, true);
    hovered = menu;
  });
  document.documentElement.addEventListener("pointerleave", () => {
    open(hovered, false);
    hovered = null;
  });
  document.addEventListener("click", ({ target }) => {
    const trigger = target instanceof Element ? target.closest(".products-menu [aria-expanded]") : null;
    if (trigger) open(trigger.parentElement, trigger.parentElement === hovered || trigger.ariaExpanded !== "true");
  });
  document.addEventListener("pointerdown", ({ target }) => closeAllBut(menuAround(target)));
  document.addEventListener("focusin", ({ target }) => closeAllBut(menuAround(target) ?? hovered));
  document.addEventListener("keydown", ({ key }) => {
    if (key !== "Escape") return;
    for (const trigger of triggers()) {
      if (trigger.ariaExpanded === "true") {
        const hadFocus = trigger.parentElement.contains(document.activeElement);
        open(trigger.parentElement, false);
        if (hadFocus) trigger.focus();
      }
    }
  });
}

configureProductsMenu();
