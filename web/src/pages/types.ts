import type { Mapping, View } from '../../../supabase/functions/_shared/linked.ts';
export type { Mapping, View };
export type LinkedSheet = {
  id: number; name: string; url: string; spreadsheet_id: string; tab: string; header_row: number | null;
  headers: string[]; mapping: Mapping; view: View; active: boolean; row_count: number;
  last_sync_at: string | null; last_error: string | null; created_by: string | null; created_at: string;
};
