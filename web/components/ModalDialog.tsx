import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../src/i18n';

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  wide?: boolean;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Native <dialog> modal following modern-web-guidance:
 * - Opened via showModal() for top-layer + inert background + native Esc handling.
 * - Uses declarative closedby="any" + mandatory click-outside fallback for browsers without closedBy.
 * - Keeps an explicit visible Close button and accessible aria-labelledby.
 */
export function ModalDialog({
  open,
  onClose,
  title,
  wide = false,
  footer,
  children,
}: ModalDialogProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Mandatory fallback for browsers without native closedby support (e.g., Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const handleClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) {
        dialog.close();
      }
    };

    dialog.addEventListener('click', handleClick);
    return () => dialog.removeEventListener('click', handleClick);
  }, []);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className={`app-dialog${wide ? ' app-dialog--wide' : ''}`}
      aria-labelledby={titleId}
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-shell">
        <div className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="btn btn--ghost btn--icon"
            onClick={() => dialogRef.current?.close()}
            aria-label={t('modal.closeAria')}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-footer">{footer}</div>}
      </div>
    </dialog>
  );
}
