export interface RequestRecorder {
  trackPendingRequest(
    model: string,
    provider: string,
    connectionId: string,
    started: boolean,
    error?: boolean,
    client?: string,
  ): void;
  appendRequestLog(entry: Record<string, unknown>): Promise<void>;
  saveRequestDetail(entry: Record<string, unknown>): Promise<void>;
  saveRequestUsage(entry: Record<string, unknown>): Promise<void>;
}

export const noopRequestRecorder: RequestRecorder = {
  trackPendingRequest() {},
  async appendRequestLog() {},
  async saveRequestDetail() {},
  async saveRequestUsage() {},
};
