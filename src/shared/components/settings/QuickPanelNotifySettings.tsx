// System notification settings for the quick panel.
//
// Notifications default to off and only escalate: the switch promises that the
// user is told when something gets *worse*, never on every poll. The section
// also reports a refused OS permission honestly - a switch that looks on while
// the OS drops every notification is worse than no switch.
//
// The prompt record (`quickPanelNotifyPermissionAsked`) is shell state and is
// never written from here; the shell writes it when it actually prompts.
import { Group, Notice, Row, Switch } from "./parts";

/**
 * Stable hook for the denied-permission hint.
 *
 * Written as a constant and rendered through a JSX expression so the i18n
 * extractor does not mistake the identifier for a translatable sentence.
 */
export const PERMISSION_DENIED_HINT_ID = "notify-permission-denied";

/** Permission state the shell reports for the OS notification backend */
export type NotifyPermissionState = "granted" | "denied" | "unknown";

export interface QuickPanelNotifySettingsProps {
  /** Shell settings snapshot */
  shell?: {
    /** Whether anomaly notifications are on (default false) */
    quickPanelNotifications?: boolean;
  };
  /** Shell settings write-back */
  onSettingChange?: (key: string, value: unknown) => void | Promise<void>;
  /** Live permission state read from the OS by the shell */
  permission?: NotifyPermissionState;
}

/**
 * Copy for a refused permission, or null when there is nothing to say.
 *
 * @param permission Permission state reported by the shell
 * @return The hint text, or null when the OS is not blocking notifications
 */
export function notificationPermissionHint(
  permission: NotifyPermissionState | undefined,
): string | null {
  if (permission !== "denied") return null;
  return "System notifications are blocked for Orlaya. Allow them in your system settings to get these alerts.";
}

/**
 * The system notification switch and its honest permission hint.
 *
 * @param props Shell settings, write-back and the live permission state
 * @return The notification settings group
 */
export function QuickPanelNotifySettings({
  shell,
  onSettingChange,
  permission,
}: QuickPanelNotifySettingsProps) {
  const enabled = shell?.quickPanelNotifications === true;
  const hint = notificationPermissionHint(permission);
  return (
    <Group>
      <Row
        label="System notifications"
        hint="Only when something gets worse"
      >
        <Switch
          name="quickPanelNotifications"
          label="System notifications"
          checked={enabled}
          onChange={(value: boolean) => onSettingChange?.("quickPanelNotifications", value)}
        />
      </Row>
      <div className="px-4 pb-3 text-[11px] leading-relaxed text-text-muted">
        Alerts cover the gateway, sign-in, refresh failures, routing failures and the
        watched quotas. A repeat at the same severity stays silent; a new alert only
        follows a recovery.
      </div>
      {hint ? (
        <div className="px-4 pb-3" data-settings-hint={PERMISSION_DENIED_HINT_ID}>
          <Notice tone="info">{hint}</Notice>
        </div>
      ) : null}
    </Group>
  );
}

export default QuickPanelNotifySettings;
