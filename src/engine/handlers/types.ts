export type ItemStatus = 'done' | 'skipped' | 'failed';

export interface HandlerResult {
  status: ItemStatus;
  /** Why it was skipped or failed, or a note on a done item. */
  reason?: string;
  evidence?: unknown;
  ms: number;
  /** Library saves done inside this watch (piggyback), by entry id. */
  riders?: { id: number; result: HandlerResult }[];
}
