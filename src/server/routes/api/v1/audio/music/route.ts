import { handleMusicGenerate } from "@/server/inference/handlers/musicGeneration";

/** POST /v1/audio/music — music generation (async upstream, awaited to completion) */
export async function POST(request: Request) {
  return await handleMusicGenerate(request);
}
