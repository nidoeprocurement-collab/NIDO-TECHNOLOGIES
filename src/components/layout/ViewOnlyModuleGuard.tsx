import { ReactNode, useEffect, useRef } from 'react';

const MUTATION_BUTTON_RE =
  /\b(add|create|new|edit|save|update|delete|remove|cancel|confirm|approve|reject|submit|upload|record|schedule|raise|assign|reassign|send|issue|import|generate|mark|return|archive|activate|deactivate|reset|revoke|invite)\b/i;

const SAFE_VIEW_BUTTON_RE =
  /\b(view|back|close|export|download|print|preview|details|search|filter|clear|reset filters|refresh|reload|next|previous|prev|page|show|hide|expand|collapse|track)\b/i;

function isSearchOrFilterControl(el: HTMLElement): boolean {
  if (el instanceof HTMLInputElement && el.type === 'search') return true;
  const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
  const ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase();
  return (
    placeholder.includes('search') ||
    placeholder.includes('filter') ||
    ariaLabel.includes('search') ||
    ariaLabel.includes('filter') ||
    ariaLabel.includes('page')
  );
}

function applyReadOnlyGuards(container: HTMLElement): void {
  const buttons = container.querySelectorAll<HTMLButtonElement>('button');
  buttons.forEach((btn) => {
    if (btn.dataset.allowViewOnly === 'true') return;
    if (btn.getAttribute('role') === 'tab') return;
    const text = (btn.textContent || btn.getAttribute('aria-label') || '').trim();
    if (!text) return;
    if (SAFE_VIEW_BUTTON_RE.test(text) && !MUTATION_BUTTON_RE.test(text)) return;
    if (MUTATION_BUTTON_RE.test(text) || text === '⋮') {
      btn.disabled = true;
      btn.setAttribute('aria-disabled', 'true');
      btn.style.opacity = '0.5';
      btn.style.cursor = 'not-allowed';
      if (!btn.title) {
        btn.title = 'View-only permission: you do not have edit access for this module.';
      }
    }
  });

  const inputs = container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    'input, textarea, select',
  );
  inputs.forEach((el) => {
    if (el.dataset.allowViewOnly === 'true') return;
    if (isSearchOrFilterControl(el)) return;
    if (el instanceof HTMLSelectElement) {
      el.disabled = true;
    } else if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio' || el.type === 'file')) {
      el.disabled = true;
    } else {
      el.readOnly = true;
    }
    el.style.cursor = 'not-allowed';
    if (!el.title) {
      el.title = 'View-only permission: you do not have edit access for this module.';
    }
  });
}

export default function ViewOnlyModuleGuard({
  isReadOnly,
  children,
}: {
  isReadOnly: boolean;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isReadOnly || !containerRef.current) return;
    const node = containerRef.current;
    applyReadOnlyGuards(node);

    const observer = new MutationObserver(() => {
      applyReadOnlyGuards(node);
    });
    observer.observe(node, { childList: true, subtree: true });

    const blockSubmit = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    node.addEventListener('submit', blockSubmit, true);

    return () => {
      observer.disconnect();
      node.removeEventListener('submit', blockSubmit, true);
    };
  }, [isReadOnly]);

  if (!isReadOnly) {
    return <>{children}</>;
  }

  return (
    <div ref={containerRef} className="w-full">
      <div
        role="status"
        className="mx-4 mt-3 mb-1 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-800"
      >
        <span aria-hidden="true">🔒</span>
        <span>
          View-only access: your role has view permission for this module. Create, edit, and delete actions are disabled.
        </span>
      </div>
      {children}
    </div>
  );
}
