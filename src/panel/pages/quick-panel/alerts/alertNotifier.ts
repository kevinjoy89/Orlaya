// Panel-side notification driver for the quick panel.
//
// The panel observes its own data and reports *which* anomaly kind escalated;
// the shell owns the copy, the permission prompt and the delivery. This module
// therefore never builds a user-visible string and never queries a provider: it
// only reads the shell preference and forwards observations, so enabling
// notifications cannot add a background quota collection of its own.
//
// The escalation memory is kept here as well as in the shell. The panel needs it
// to avoid sending the same observation on every visible poll; the shell needs
// it because it is the last gate before the OS. Both derive from the same
// severity ladders, so they agree about what an escalation is.
import { quickPanelBridge, type QuickPanelNotifyPreference } from "../bridge";
import {
  computeAlertLevels,
  type AlertInputs,
  type AlertKind,
  type AlertLevels,
} from "./levels";
import {
  createAlertNotifyState,
  planAlertNotifications,
  recordAlertNotification,
  type AlertNotifyState,
} from "./notifyState";

/** One observation forwarded to the shell */
export interface AlertNotifyRequest {
  kind: AlertKind;
  level: string;
  levels: { kind: AlertKind; level: string }[];
}

/** One answer from the shell */
export interface AlertNotifyResult {
  outcome: string;
  permission: string;
}

/** The narrow IPC surface the notifier needs */
export interface AlertNotifyBridge {
  preference: () => Promise<QuickPanelNotifyPreference>;
  requestPermission: () => Promise<QuickPanelNotifyPreference>;
  alert: (request: AlertNotifyRequest) => Promise<AlertNotifyResult>;
}

export interface AlertNotifierOptions {
  bridge?: AlertNotifyBridge;
}

export interface AlertNotifier {
  /**
   * Fold one observation into the escalation state and forward any escalation.
   *
   * @param inputs Session status, refresh outcome, routing counters and quota level
   */
  observe: (inputs: AlertInputs) => Promise<void>;
  /** Whether notifications are currently enabled in the shell */
  isEnabled: () => boolean;
  /**
   * Forget the cached preference so the next observation re-reads it.
   *
   * The main window writes the switch, and this window cannot see that write;
   * the settings event is what tells it to look again.
   */
  reloadPreference: () => void;
}

const defaultBridge: AlertNotifyBridge = {
  preference: () => quickPanelBridge.notifyPreference(),
  requestPermission: () => quickPanelBridge.notifyRequestPermission(),
  alert: (request) =>
    quickPanelBridge.notifyAlert(request as unknown as Record<string, unknown>),
};

/**
 * Flatten the levels of every kind into the payload the shell expects.
 *
 * @param levels Levels observed now
 * @return One kind/level pair per tracked kind
 */
function observedLevels(levels: AlertLevels): { kind: AlertKind; level: string }[] {
  return (Object.keys(levels) as AlertKind[]).map((kind) => ({
    kind,
    level: String(levels[kind]),
  }));
}

/**
 * Create the notification driver for one panel session.
 *
 * @param options Bridge override for tests and embedding
 * @return The driver the panel calls after each observation
 */
export function createAlertNotifier(options: AlertNotifierOptions = {}): AlertNotifier {
  const bridge = options.bridge ?? defaultBridge;
  let state: AlertNotifyState = createAlertNotifyState();
  let enabled: boolean | null = null;
  let permissionAsked = true;
  let reading: Promise<void> | null = null;

  // The preference is read once per session: the panel already has a settings
  // event for a change made in the main window, and polling the shell here
  // would add a request the issue explicitly rules out
  const readPreference = async (): Promise<void> => {
    if (reading) return reading;
    reading = bridge
      .preference()
      .then((preference) => {
        enabled = preference.enabled === true;
        permissionAsked = preference.permissionAsked === true;
      })
      .catch(() => {
        // An unreadable preference keeps notifications off: a missing answer is
        // not consent to interrupt the user
        enabled = false;
      })
      .finally(() => {
        reading = null;
      });
    return reading;
  };

  const observe = async (inputs: AlertInputs): Promise<void> => {
    try {
      if (enabled === null) await readPreference();
      const levels = computeAlertLevels(inputs);
      if (enabled !== true) {
        // The memory still advances while notifications are off, so turning
        // them on does not replay anomalies the user already saw in the panel
        state = recordAlertNotification(state, [], levels);
        return;
      }

      const plan = planAlertNotifications(state, levels);
      // Ask for the OS permission the first time a real escalation needs it;
      // the shell records that it prompted, so this never re-prompts
      if (plan.length > 0 && !permissionAsked) {
        permissionAsked = true;
        const answer = await bridge.requestPermission().catch(() => null);
        if (answer) enabled = answer.enabled === true;
      }

      const observed = observedLevels(levels);
      for (const item of plan) {
        await bridge
          .alert({ kind: item.kind, level: item.level, levels: observed })
          .catch(() => null);
      }
      state = recordAlertNotification(state, plan, levels);
    } catch {
      // A failed notification must never break the panel
    }
  };

  return {
    observe,
    isEnabled: () => enabled === true,
    reloadPreference: () => {
      enabled = null;
    },
  };
}
