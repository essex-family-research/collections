/**
 * PDF viewer entry point — owned by lane C (tasks 4.1–4.4).
 *
 * Contract (frozen, task 1.4 handoff):
 *  - `initWillViewer(root?)` binds delegated listeners for
 *    `[data-wills-action="view"|"download"]` controls rendered by lane A
 *    (attributes frozen in `src/lib/wills/contracts.ts` → VIEWER_ATTR).
 *  - Must be idempotent: repeated calls must not double-bind.
 *  - Lazy-loads PDF.js only when a View/Download control is activated.
 *
 * The CSS import here (and only here) keeps `panel.css` out of modules that
 * unit tests load under Node's type stripping, and lets the bundler attach the
 * viewer stylesheet to whichever page imports this entry point.
 */
import "./panel.css";
import { bindWillViewer } from "./bind.ts";
import { createWillViewerController } from "./controller.ts";

const controller = createWillViewerController();

export function initWillViewer(root?: ParentNode): void {
  const target: ParentNode = root ?? globalThis.document;
  bindWillViewer(target, (activation) => {
    void controller.activate({
      willId: activation.willId,
      action: activation.action,
      invoker: activation.invoker,
    });
  });
}
