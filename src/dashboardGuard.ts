// Compatibility re-export: the guard logic lives in src/server/guard.ts
// (framework-agnostic). Route modules and the login limiter keep importing
// from "@/dashboardGuard" so the service layer stays stable across the
// migration.
export {
  dispatchGuard,
  isAuthenticated,
  isLocalRequest,
  hasValidCliToken,
  GUARD_PATH_LISTS,
  __test__,
} from "./server/guard.js";
