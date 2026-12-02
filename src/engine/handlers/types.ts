export type ItemStatus = 'done' | 'skipped' | 'failed';

export interface HandlerResult {
  status: ItemStatus;
  /** Why it was skipped or failed, or a note on a done item. */
  reason?: string;
  evidence?: unknown;
  ms: number;
}
