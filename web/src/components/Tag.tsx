const KIND: Record<string, string> = {
  Confirmed: 'good', Packed: 'good', 'Ready to pack': 'info', Pending: 'info',
  'Under Review': 'warn', 'Not called yet': 'warn', 'On Hold': 'bad', Cancelled: 'muted',
  'Not needed (prepaid)': 'muted', COD: 'info', Prepaid: 'muted',
};
export default function Tag({ v }: { v: string | null | undefined }) {
  if (!v) return null;
  return <span className={`tag ${KIND[v] ?? 'muted'}`}>{v}</span>;
}
