import { makeKv } from "@/lib/db/helpers/kvStore.js";
import { setThoughtSignatureStorage } from "engine/services/thoughtSignatureStore.js";

export function installThoughtSignatureStorage() {
  setThoughtSignatureStorage(makeKv("gemini_thought_signatures"));
}
