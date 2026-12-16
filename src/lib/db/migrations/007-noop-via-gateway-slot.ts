// No-op slot kept for version-chain continuity.
//
// Migration 002 already creates `agent_usage_events.viaGateway` and its index,
// so no database migrated by this build needs the historical rename this slot
// once carried. The entry stays so databases stamped at 7 can advance to 8.
export default {
  version: 7,
  name: "noop-via-gateway-slot",
  up() {},
};
