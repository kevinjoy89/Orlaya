import { useState } from "react";
import PropTypes from "prop-types";
import { Button, Modal } from "@/shared/components";
import { translate } from "@/i18n/runtime";
import {
  PING_SCHEDULE_DEFAULTS,
  getLocalTimezone,
  getScheduleSlotLabels,
  maxSlotsPerDay,
  parseAnchor,
} from "@/shared/services/quotaPingSchedule";

const MODE_OPTIONS = [
  { value: "off", label: "Off", icon: "block" },
  { value: "reset", label: "On reset", icon: "bolt" },
  { value: "schedule", label: "Schedule", icon: "schedule" },
];

function toFormState(schedule, reactive) {
  return {
    mode: schedule?.enabled === true ? "schedule" : reactive === true ? "reset" : "off",
    anchor: schedule?.anchor || PING_SCHEDULE_DEFAULTS.anchor,
    timezone: getLocalTimezone(),
    windowHours: String(schedule?.windowHours ?? PING_SCHEDULE_DEFAULTS.windowHours),
    slotsPerDay: String(schedule?.slotsPerDay ?? PING_SCHEDULE_DEFAULTS.slotsPerDay),
  };
}

export default function AutoPingScheduleModal({ isOpen, onClose, onSave, connection, reactive = false, schedule = null }: any) {
  // Mounted only while the modal is open, so the initial state is always fresh.
  const [form, setForm] = useState(() => toFormState(schedule, reactive));

  const windowHours = Number(form.windowHours);
  const slotsPerDay = Number(form.slotsPerDay);
  const anchorValid = Boolean(parseAnchor(form.anchor));
  const windowValid = Number.isFinite(windowHours) && windowHours >= 0.5 && windowHours <= 24;
  const slotsMax = windowValid ? maxSlotsPerDay(windowHours) : 24;
  const slotsValid = Number.isInteger(slotsPerDay) && slotsPerDay >= 1 && slotsPerDay <= slotsMax;
  const canSaveSchedule = anchorValid && windowValid && slotsValid;
  const canSave = form.mode !== "schedule" || canSaveSchedule;

  const previewSlots = canSaveSchedule
    ? getScheduleSlotLabels({ enabled: true, ...form, windowHours, slotsPerDay })
    : [];

  // Last slot's window end — the moment coverage stops until the next anchor.
  const coverageEnd = previewSlots.length && windowValid
    ? (() => {
      const { hour, minute } = parseAnchor(form.anchor);
      const total = Math.round(hour * 60 + minute + slotsPerDay * windowHours * 60) % 1440;
      return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
    })()
    : "";

  const update = (patch) => setForm((prev) => ({ ...prev, ...patch }));

  const handleSave = () => {
    if (!canSave) return;
    onSave({
      reactive: form.mode === "reset",
      schedule: form.mode === "schedule"
        ? {
          enabled: true,
          anchor: form.anchor,
          timezone: form.timezone,
          windowHours,
          slotsPerDay,
        }
        : { enabled: false },
    });
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={translate("Auto-ping settings")}
      subtitle={
        connection?.name
          ? translate(`Automated quota pings for ${connection.name}`)
          : translate("Automated quota pings for this connection")
      }
      icon="bolt"
      className="pa-modal"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">schedule</span>
            {translate("Runs from the local gateway")}
          </span>
          <Button variant="ghost" size="sm" onClick={onClose}>{translate("Cancel")}</Button>
          <Button size="sm" onClick={handleSave} disabled={!canSave}>{translate("Save")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="pa-mode-switch">
          {MODE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={form.mode === opt.value ? "is-on" : ""}
              onClick={() => update({ mode: opt.value })}
            >
              <span className="material-symbols-outlined">{opt.icon}</span>
              {translate(opt.label)}
            </button>
          ))}
        </div>

        {form.mode === "off" && (
          <div className="pa-callout">
            <span className="material-symbols-outlined">block</span>
            <span className="pa-callout-desc">
              {translate("No automatic pings. Quota windows start on your first request.")}
            </span>
          </div>
        )}

        {form.mode === "reset" && (
          <div className="pa-callout">
            <span className="material-symbols-outlined">bolt</span>
            <span className="pa-callout-desc">
              {translate("Pings right after the 5h quota window resets, so a new window starts immediately.")}
            </span>
          </div>
        )}

        {form.mode === "schedule" && (
          <div className="pa-form-grid">
            <div className="pa-half flex flex-col">
              <span className="pa-field-label">{translate("Anchor time")}</span>
              <input
                type="time"
                value={form.anchor}
                onChange={(e) => update({ anchor: e.target.value })}
              />
              <span className={`pa-hint ${anchorValid ? "" : "is-error"}`}>
                {anchorValid ? translate("First ping of the day") : translate("Use HH:MM")}
              </span>
            </div>
            <div className="pa-half flex flex-col">
              <span className="pa-field-label">{translate("Window (hours)")}</span>
              <input
                type="number"
                min="0.5"
                max="24"
                step="0.5"
                value={form.windowHours}
                onChange={(e) => update({ windowHours: e.target.value })}
              />
              <span className={`pa-hint ${windowValid ? "" : "is-error"}`}>
                {windowValid ? translate("Length of one quota window") : translate("0.5 – 24")}
              </span>
            </div>
            <div className="pa-full flex flex-col">
              <span className="pa-field-label">{translate("Pings per day")}</span>
              <input
                type="number"
                min="1"
                max={String(slotsMax)}
                step="1"
                value={form.slotsPerDay}
                onChange={(e) => update({ slotsPerDay: e.target.value })}
              />
              <span className={`pa-hint ${slotsValid ? "" : "is-error"}`}>
                {slotsValid ? translate(`Max ${slotsMax} per day`) : translate(`1 – ${slotsMax}`)}
              </span>
            </div>

            {previewSlots.length > 0 && (
              <div className="pa-slots">
                <div className="pa-slots-head">
                  <span className="pa-field-label">{translate("Daily slots")}</span>
                  <span className="pa-slots-tz">{form.timezone}</span>
                </div>
                <div className="pa-slots-list">
                  {previewSlots.map((slot) => (
                    <span key={slot} className="pa-tag-sm pa-tag-green">{slot}</span>
                  ))}
                </div>
                <p className="pa-slots-foot">
                  {translate("Covers")} {previewSlots[0]} – {coverageEnd}{translate(", then pauses until")} {previewSlots[0]} {translate("next day.")}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

AutoPingScheduleModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onSave: PropTypes.func.isRequired,
  connection: PropTypes.object,
  reactive: PropTypes.bool,
  schedule: PropTypes.object,
};
