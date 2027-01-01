// Shared Menubar interactions. Imported by the page entry points so the
// module is emitted under the same-origin /collections/_astro asset path.
export {};

const top = document.getElementById("ef-top");

if (top) {
  const triggers = Array.from(
    top.querySelectorAll<HTMLElement>("[data-menu]"),
  );
  const panels = Array.from(top.querySelectorAll<HTMLElement>(".mega"));
  let openName: string | null = null;
  const canHover = () => window.matchMedia("(hover:hover)").matches;

  const setExpanded = (name: string | null) => {
    for (const trigger of triggers) {
      trigger.setAttribute("aria-expanded", String(trigger.dataset.menu === name));
    }
  };

  const setMenuOpen = (open: boolean) => {
    document.body.classList.toggle("menu-open", open);
    document.documentElement.classList.toggle("menu-open", open);
  };

  const closeAll = () => {
    for (const panel of panels) panel.classList.remove("open");
    setMenuOpen(false);
    openName = null;
    setExpanded(null);
  };

  const openMenu = (name: string) => {
    const panel = document.getElementById(`mega-${name}`);
    if (!panel) return;
    if (openName === name) {
      closeAll();
      return;
    }
    closeAll();
    panel.classList.add("open");
    setMenuOpen(true);
    openName = name;
    setExpanded(name);
  };

  for (const trigger of triggers) {
    const name = trigger.dataset.menu ?? "";
    if (trigger.closest("nav")) {
      trigger.addEventListener("mouseenter", () => {
        if (canHover() && openName !== name) openMenu(name);
      });
    }
    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      openMenu(name);
    });
  }

  top.addEventListener("mouseleave", () => {
    if (canHover()) closeAll();
  });
  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest("#ef-top")) closeAll();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const wasOpen = openName;
    closeAll();
    if (wasOpen) triggers.find((trigger) => trigger.dataset.menu === wasOpen)?.focus();
  });
}
