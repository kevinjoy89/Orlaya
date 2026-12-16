import { pinLabel, pinTitle } from "./pinCopy";

/** Pushpin outline icon for the header control. */
const PIN_ICON = "M9 4h6l-1 6 3 2v1H7v-1l3-2zM12 13v7";

export interface QuickPanelPinButtonProps {
  /** Active UI locale tag */
  locale: string;
  /** Session pin state */
  pinned: boolean;
  /** Toggle the session pin state */
  onToggle?: () => void;
}

/**
 * Header pushpin button that pins the quick panel above other windows and
 * turns the header into a native drag handle.
 *
 * @param props Active locale, pin state and toggle callback
 * @return The rendered pin toggle
 */
export function QuickPanelPinButton({ locale, pinned, onToggle }: QuickPanelPinButtonProps) {
  const label = pinLabel(locale, pinned);
  return (
    <button
      type="button"
      className={pinned ? "qp-icon-button qp-icon-button-active" : "qp-icon-button"}
      data-testid="qp-pin"
      data-pinned={pinned ? "true" : "false"}
      aria-label={label}
      aria-pressed={pinned}
      title={pinTitle(locale, pinned)}
      onClick={() => onToggle?.()}
    >
      <svg
        width={17}
        height={17}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={PIN_ICON} />
      </svg>
    </button>
  );
}

export default QuickPanelPinButton;
